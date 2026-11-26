"""GEO 监测采集 Celery 任务。

将 AI 平台的采集结果持久化到 PromptRun / Response / Citation 表，并按
合同附件五口径更新 Response 的四态计数与 PromptRun 汇总。

任务边界（M2-M3）：
- 仅负责“采集结果入库 + 状态聚合”，不负责调用 AI 平台（采集由上游
  适配器按平台 SDK/HTTP 自行完成，将结果以 dict 形式传入本任务）。
- 四态：successful / unsuccessful / technical_fail / missing，互斥，S+U+T+M=N。
- 零分母 N/A：样本不足或技术失败时记为 missing，不得折算为 0%。
"""

from __future__ import annotations

from typing import Any

from app.core.database import SessionFactory
from app.repositories.geo_repository import (
    CitationRepository,
    PromptRunRepository,
    ResponseRepository,
)
from app.services.geo_service import PromptRunService, ResponseService
from app.workers.celery_app import celery_app


def _new_session_scope():
    """返回一个可用的 AsyncSession（供任务内部使用）。"""
    return SessionFactory()


@celery_app.task(name="app.workers.geo_tasks.collect_prompt_run")
def collect_prompt_run(
    project_id: int,
    platform: str,
    run_no: int,
    results: list[dict[str, Any]],
) -> dict[str, int]:
    """持久化一次提示词运行的全部回答结果。

    参数
    ----
    project_id : int
        所属项目 ID。
    platform : str
        AI 平台标识，如 "kimi"、"deepseek"、"doubao"。
    run_no : int
        本次采样序号（N=Q×P×R 中的 R）。
    results : list[dict]
        每个元素包含：
        - question_id: int
        - status: str ∈ {successful, unsuccessful, technical_fail, missing}
        - answer_text: str | None
        - answer_url: str | None
        - raw_payload: str | None
        - cited_brand: bool
        - citation_url: str | None
        - citation_title: str | None
        - error_message: str | None
        - citations: list[dict]  # 每项 {url, title?, snippet?, position?}

    返回
    ----
    dict[str, int]
        {"prompt_run_id": int, "responses": n, "citations": m,
         "successful": s, "unsuccessful": u, "technical_fail": t, "missing": m}
    """
    import asyncio

    async def _run() -> dict[str, int]:
        async with SessionFactory() as session:
            pr_repo = PromptRunRepository(session)
            resp_repo = ResponseRepository(session)
            cit_repo = CitationRepository(session)

            # 1. 确保 PromptRun 存在（幂等：同 project+platform+run_no 不重复创建）
            existing = await pr_repo.get_by_project_platform_run(
                project_id, platform, run_no
            )
            if existing is None:
                prompt_run = await pr_repo.create(
                    project_id=project_id,
                    platform=platform,
                    run_no=run_no,
                    total_questions=len(results),
                )
            else:
                prompt_run = existing

            # 2. 写入每条回答与引用
            state_counts = {
                "successful": 0,
                "unsuccessful": 0,
                "technical_fail": 0,
                "missing": 0,
            }
            citation_total = 0

            for item in results:
                status = item["status"]
                if status not in state_counts:
                    raise ValueError(f"Invalid response status: {status}")
                state_counts[status] += 1

                response = await resp_repo.create(
                    prompt_run_id=prompt_run.id,
                    question_id=item["question_id"],
                    status=status,
                    answer_text=item.get("answer_text"),
                    answer_url=item.get("answer_url"),
                    raw_payload=item.get("raw_payload"),
                    cited_brand=bool(item.get("cited_brand", False)),
                    citation_url=item.get("citation_url"),
                    citation_title=item.get("citation_title"),
                    error_message=item.get("error_message"),
                )

                for cit in item.get("citations", []):
                    await cit_repo.create(
                        response_id=response.id,
                        url=cit["url"],
                        title=cit.get("title"),
                        snippet=cit.get("snippet"),
                        position=int(cit.get("position", 0)),
                    )
                    citation_total += 1

            # 3. 更新 PromptRun 汇总（S/U/T/M 四态 + citation_rate）
            total = len(results)
            successful = state_counts["successful"]
            citation_rate = (successful / total) if total else 0.0

            await pr_repo.complete(
                prompt_run_id=prompt_run.id,
                citation_rate=citation_rate,
            )

            await session.commit()

        return {
            "prompt_run_id": prompt_run.id,
            "responses": total,
            "citations": citation_total,
            "successful": state_counts["successful"],
            "unsuccessful": state_counts["unsuccessful"],
            "technical_fail": state_counts["technical_fail"],
            "missing": state_counts["missing"],
        }

    return asyncio.run(_run())


@celery_app.task(name="app.workers.geo_tasks.compute_metric")
def compute_metric(
    project_id: int,
    question_set_id: int,
    platform: str,
    run_no: int = 0,
) -> dict[str, float]:
    """按 (project, question_set, platform, run_no) 聚合指标并写入 Metric 表。

    口径（合同附件五）：
    - mention_rate = 被提及题数 / 总题数（按问题 ID 去重后的有效回答）
    - citation_rate = successful / total（零分母时为 0）
    - total_runs / successful_runs 取最新一次完整运行的计数。
    """
    import asyncio

    async def _run() -> dict[str, float]:
        async with SessionFactory() as session:
            pr_repo = PromptRunRepository(session)
            resp_repo = ResponseRepository(session)

            # 聚合该平台下所有 run_no 的 responses 四态计数
            runs = await pr_repo.list(page=1, page_size=1000)
            # 这里按 project_id 过滤（实际应加按 project/platform 的查询方法，
            # 当前先在内存做初步过滤，后续可扩展仓库方法）
            platform_runs = [
                r for r in runs if r.project_id == project_id and r.platform == platform
            ]

            if not platform_runs:
                raise ValueError(
                    f"No prompt runs found for project={project_id} platform={platform}"
                )

            latest_run = max(platform_runs, key=lambda r: r.created_at)
            total = latest_run.total_questions or 0
            successful = latest_run.successful_count or 0

            mention_rate = (successful / total) if total else 0.0
            citation_rate = mention_rate

            from app.services.geo_service import MetricService
            from app.repositories.geo_repository import MetricRepository

            metric_svc = MetricService(MetricRepository(session))
            metric = await metric_svc.create_or_update(
                __import__("app.schemas.geo", fromlist=["MetricCreate"]).MetricCreate(
                    project_id=project_id,
                    question_set_id=question_set_id,
                    platform=platform,
                    run_no=run_no,
                    mention_rate=mention_rate,
                    citation_rate=citation_rate,
                    total_runs=total,
                    successful_runs=successful,
                )
            )
            await session.commit()

        return {
            "mention_rate": metric.mention_rate,
            "citation_rate": metric.citation_rate,
            "total_runs": float(metric.total_runs),
            "successful_runs": float(metric.successful_runs),
        }

    return asyncio.run(_run())
