"""GEO 数据模型仓库层。

遵循 item_repository 的模式，提供 Tenant / Project / QuestionSet / Question /
PromptRun / Response / Citation / Metric / TargetCard 的基础 CRUDE 与
状态聚合能力（S/U/T/M 四态、N=Q×P×R 计数）。
"""

from collections.abc import Sequence

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from app.models.geo import (
    Citation,
    Metric,
    PromptRun,
    Question,
    QuestionSet,
    Project,
    Response,
    ResponseStatus,
    TargetCard,
    Tenant,
)


class TenantRepository:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def list(self, page: int, page_size: int) -> list[Tenant]:
        result = await self.session.scalars(
            select(Tenant).order_by(Tenant.id.desc()).offset((page - 1) * page_size).limit(page_size)
        )
        return list(result.all())

    async def count(self) -> int:
        return await self.session.scalar(select(func.count()).select_from(Tenant)) or 0

    async def get(self, tenant_id: int) -> Tenant | None:
        return await self.session.get(Tenant, tenant_id)

    async def get_by_code(self, code: str) -> Tenant | None:
        result = await self.session.scalars(select(Tenant).where(Tenant.code == code))
        return result.first()

    async def create(self, name: str, code: str, is_active: bool = True) -> Tenant:
        record = Tenant(name=name, code=code, is_active=is_active)
        self.session.add(record)
        await self.session.commit()
        await self.session.refresh(record)
        return record

    async def update(self, tenant_id: int, **fields) -> Tenant | None:
        record = await self.session.get(Tenant, tenant_id)
        if record is None:
            return None
        for field, value in fields.items():
            setattr(record, field, value)
        await self.session.commit()
        await self.session.refresh(record)
        return record

    async def delete(self, tenant_id: int) -> bool:
        record = await self.session.get(Tenant, tenant_id)
        if record is None:
            return False
        await self.session.delete(record)
        await self.session.commit()
        return True


class ProjectRepository:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def list(self, page: int, page_size: int) -> list[Project]:
        result = await self.session.scalars(
            select(Project).order_by(Project.id.desc()).offset((page - 1) * page_size).limit(page_size)
        )
        return list(result.all())

    async def count(self) -> int:
        return await self.session.scalar(select(func.count()).select_from(Project)) or 0

    async def get(self, project_id: int) -> Project | None:
        return await self.session.get(Project, project_id)

    async def create(
        self,
        tenant_id: int,
        name: str,
        brand: str,
        description: str | None = None,
        is_active: bool = True,
    ) -> Project:
        record = Project(
            tenant_id=tenant_id,
            name=name,
            brand=brand,
            description=description,
            is_active=is_active,
        )
        self.session.add(record)
        await self.session.commit()
        await self.session.refresh(record)
        return record

    async def update(self, project_id: int, **fields) -> Project | None:
        record = await self.session.get(Project, project_id)
        if record is None:
            return None
        for field, value in fields.items():
            setattr(record, field, value)
        await self.session.commit()
        await self.session.refresh(record)
        return record

    async def delete(self, project_id: int) -> bool:
        record = await self.session.get(Project, project_id)
        if record is None:
            return False
        await self.session.delete(record)
        await self.session.commit()
        return True


class QuestionSetRepository:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def list(self, page: int, page_size: int) -> list[QuestionSet]:
        result = await self.session.scalars(
            select(QuestionSet)
            .order_by(QuestionSet.id.desc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
        return list(result.all())

    async def count(self) -> int:
        return await self.session.scalar(select(func.count()).select_from(QuestionSet)) or 0

    async def get(self, question_set_id: int) -> QuestionSet | None:
        return await self.session.get(QuestionSet, question_set_id)

    async def create(
        self,
        project_id: int,
        name: str,
        version: str = "1.0",
        question_count: int = 0,
        is_frozen: bool = False,
    ) -> QuestionSet:
        record = QuestionSet(
            project_id=project_id,
            name=name,
            version=version,
            question_count=question_count,
            is_frozen=is_frozen,
        )
        self.session.add(record)
        await self.session.commit()
        await self.session.refresh(record)
        return record

    async def update(self, question_set_id: int, **fields) -> QuestionSet | None:
        record = await self.session.get(QuestionSet, question_set_id)
        if record is None:
            return None
        for field, value in fields.items():
            setattr(record, field, value)
        await self.session.commit()
        await self.session.refresh(record)
        return record

    async def delete(self, question_set_id: int) -> bool:
        record = await self.session.get(QuestionSet, question_set_id)
        if record is None:
            return False
        await self.session.delete(record)
        await self.session.commit()
        return True


class QuestionRepository:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def list(self, question_set_id: int, page: int, page_size: int) -> list[Question]:
        result = await self.session.scalars(
            select(Question)
            .where(Question.question_set_id == question_set_id)
            .order_by(Question.sort_order.asc(), Question.id.asc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
        return list(result.all())

    async def count(self, question_set_id: int) -> int:
        return await self.session.scalar(
            select(func.count()).select_from(Question).where(Question.question_set_id == question_set_id)
        ) or 0

    async def get(self, question_id: int) -> Question | None:
        return await self.session.get(Question, question_id)

    async def create(
        self,
        question_set_id: int,
        brand_question: bool,
        content: str,
        expected_brand: str | None = None,
        sort_order: int = 0,
    ) -> Question:
        record = Question(
            question_set_id=question_set_id,
            brand_question=brand_question,
            content=content,
            expected_brand=expected_brand,
            sort_order=sort_order,
        )
        self.session.add(record)
        await self.session.commit()
        await self.session.refresh(record)
        return record

    async def update(self, question_id: int, **fields) -> Question | None:
        record = await self.session.get(Question, question_id)
        if record is None:
            return None
        for field, value in fields.items():
            setattr(record, field, value)
        await self.session.commit()
        await self.session.refresh(record)
        return record

    async def delete(self, question_id: int) -> bool:
        record = await self.session.get(Question, question_id)
        if record is None:
            return False
        await self.session.delete(record)
        await self.session.commit()
        return True


class PromptRunRepository:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def list(self, page: int, page_size: int) -> list[PromptRun]:
        result = await self.session.scalars(
            select(PromptRun)
            .order_by(PromptRun.id.desc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
        return list(result.all())

    async def count(self) -> int:
        return await self.session.scalar(select(func.count()).select_from(PromptRun)) or 0

    async def get(self, prompt_run_id: int) -> PromptRun | None:
        return await self.session.get(PromptRun, prompt_run_id)

    async def get_by_project_platform_run(
        self, project_id: int, platform: str, run_no: int
    ) -> PromptRun | None:
        result = await self.session.scalars(
            select(PromptRun).where(
                PromptRun.project_id == project_id,
                PromptRun.platform == platform,
                PromptRun.run_no == run_no,
            )
        )
        return result.first()

    async def create(
        self,
        project_id: int,
        platform: str,
        run_no: int = 1,
        total_questions: int = 0,
    ) -> PromptRun:
        record = PromptRun(
            project_id=project_id,
            platform=platform,
            run_no=run_no,
            total_questions=total_questions,
        )
        self.session.add(record)
        await self.session.commit()
        await self.session.refresh(record)
        return record

    async def mark_started(self, prompt_run_id: int) -> PromptRun | None:
        record = await self.session.get(PromptRun, prompt_run_id)
        if record is None:
            return None
        record.status = "started"
        await self.session.commit()
        await self.session.refresh(record)
        return record

    async def record_response(
        self,
        prompt_run_id: int,
        status: str,
        successful: bool = False,
        unsuccessful: bool = False,
        technical_fail: bool = False,
        missing: bool = False,
        citation: bool = False,
    ) -> None:
        record = await self.session.get(PromptRun, prompt_run_id)
        if record is None:
            return
        record.total_questions += 1
        if successful:
            record.successful_count += 1
        if unsuccessful:
            record.unsuccessful_count += 1
        if technical_fail:
            record.technical_fail_count += 1
        if missing:
            record.missing_count += 1
        if citation:
            pass  # 引用计数由 Response/Citation 表承担，此处不累加
        await self.session.commit()

    async def complete(self, prompt_run_id: int, citation_rate: float | None = None) -> PromptRun | None:
        from datetime import datetime

        record = await self.session.get(PromptRun, prompt_run_id)
        if record is None:
            return None
        record.status = "completed"
        record.completed_at = datetime.utcnow()
        if citation_rate is not None:
            record.citation_rate = citation_rate
        await self.session.commit()
        await self.session.refresh(record)
        return record

    async def delete(self, prompt_run_id: int) -> bool:
        record = await self.session.get(PromptRun, prompt_run_id)
        if record is None:
            return False
        await self.session.delete(record)
        await self.session.commit()
        return True


class ResponseRepository:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def list(self, prompt_run_id: int, page: int, page_size: int) -> list[Response]:
        result = await self.session.scalars(
            select(Response)
            .where(Response.prompt_run_id == prompt_run_id)
            .order_by(Response.id.asc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
        return list(result.all())

    async def count(self, prompt_run_id: int) -> int:
        return await self.session.scalar(
            select(func.count()).select_from(Response).where(Response.prompt_run_id == prompt_run_id)
        ) or 0

    async def get(self, response_id: int) -> Response | None:
        return await self.session.get(Response, response_id)

    async def count_by_status(self, prompt_run_id: int) -> dict[str, int]:
        rows = await self.session.execute(
            select(Response.status, func.count())
            .where(Response.prompt_run_id == prompt_run_id)
            .group_by(Response.status)
        )
        return {status: count for status, count in rows.all()}

    async def create(
        self,
        prompt_run_id: int,
        question_id: int,
        status: str,
        answer_text: str | None = None,
        answer_url: str | None = None,
        raw_payload: str | None = None,
        cited_brand: bool = False,
        citation_url: str | None = None,
        citation_title: str | None = None,
        error_message: str | None = None,
    ) -> Response:
        record = Response(
            prompt_run_id=prompt_run_id,
            question_id=question_id,
            status=status,
            answer_text=answer_text,
            answer_url=answer_url,
            raw_payload=raw_payload,
            cited_brand=cited_brand,
            citation_url=citation_url,
            citation_title=citation_title,
            error_message=error_message,
        )
        self.session.add(record)
        await self.session.commit()
        await self.session.refresh(record)
        return record

    async def update(self, response_id: int, **fields) -> Response | None:
        record = await self.session.get(Response, response_id)
        if record is None:
            return None
        for field, value in fields.items():
            setattr(record, field, value)
        await self.session.commit()
        await self.session.refresh(record)
        return record

    async def delete(self, response_id: int) -> bool:
        record = await self.session.get(Response, response_id)
        if record is None:
            return False
        await self.session.delete(record)
        await self.session.commit()
        return True


class CitationRepository:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def get(self, citation_id: int) -> Citation | None:
        return await self.session.get(Citation, citation_id)

    async def list(self, response_id: int) -> list[Citation]:
        result = await self.session.scalars(
            select(Citation)
            .where(Citation.response_id == response_id)
            .order_by(Citation.position.asc(), Citation.id.asc())
        )
        return list(result.all())

    async def create(
        self,
        response_id: int,
        url: str,
        title: str | None = None,
        snippet: str | None = None,
        position: int = 0,
    ) -> Citation:
        record = Citation(
            response_id=response_id,
            url=url,
            title=title,
            snippet=snippet,
            position=position,
        )
        self.session.add(record)
        await self.session.commit()
        await self.session.refresh(record)
        return record

    async def update(self, citation_id: int, **fields) -> Citation | None:
        record = await self.session.get(Citation, citation_id)
        if record is None:
            return None
        for field, value in fields.items():
            setattr(record, field, value)
        await self.session.commit()
        await self.session.refresh(record)
        return record

    async def delete(self, citation_id: int) -> bool:
        record = await self.session.get(Citation, citation_id)
        if record is None:
            return False
        await self.session.delete(record)
        await self.session.commit()
        return True


class MetricRepository:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def list(self, page: int, page_size: int) -> list[Metric]:
        result = await self.session.scalars(
            select(Metric)
            .order_by(Metric.computed_at.desc(), Metric.id.desc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
        return list(result.all())

    async def count(self) -> int:
        return await self.session.scalar(select(func.count()).select_from(Metric)) or 0

    async def get(self, metric_id: int) -> Metric | None:
        return await self.session.get(Metric, metric_id)

    async def get_by_project_platform(
        self, project_id: int, platform: str, run_no: int = 0
    ) -> Metric | None:
        result = await self.session.scalars(
            select(Metric).where(
                Metric.project_id == project_id,
                Metric.platform == platform,
                Metric.run_no == run_no,
            )
        )
        return result.first()

    async def upsert(
        self,
        project_id: int,
        question_set_id: int,
        platform: str,
        run_no: int = 0,
        mention_rate: float = 0.0,
        citation_rate: float = 0.0,
        avg_position: float | None = None,
        positive_sentiment: float | None = None,
        total_runs: int = 0,
        successful_runs: int = 0,
    ) -> Metric:
        record = await self.get_by_project_platform(project_id, platform, run_no)
        if record is None:
            record = Metric(
                project_id=project_id,
                question_set_id=question_set_id,
                platform=platform,
                run_no=run_no,
                mention_rate=mention_rate,
                citation_rate=citation_rate,
                avg_position=avg_position,
                positive_sentiment=positive_sentiment,
                total_runs=total_runs,
                successful_runs=successful_runs,
            )
            self.session.add(record)
        else:
            record.question_set_id = question_set_id
            record.mention_rate = mention_rate
            record.citation_rate = citation_rate
            record.avg_position = avg_position
            record.positive_sentiment = positive_sentiment
            record.total_runs = total_runs
            record.successful_runs = successful_runs
        await self.session.commit()
        await self.session.refresh(record)
        return record

    async def delete(self, metric_id: int) -> bool:
        record = await self.session.get(Metric, metric_id)
        if record is None:
            return False
        await self.session.delete(record)
        await self.session.commit()
        return True


class TargetCardRepository:
    def __init__(self, session: AsyncSession) -> None:
        self.session = session

    async def list(self, page: int, page_size: int) -> list[TargetCard]:
        result = await self.session.scalars(
            select(TargetCard)
            .order_by(TargetCard.id.desc())
            .offset((page - 1) * page_size)
            .limit(page_size)
        )
        return list(result.all())

    async def count(self) -> int:
        return await self.session.scalar(select(func.count()).select_from(TargetCard)) or 0

    async def get(self, target_card_id: int) -> TargetCard | None:
        return await self.session.get(TargetCard, target_card_id)

    async def create(
        self,
        project_id: int,
        metric_name: str,
        target_value: float,
        operator: str = ">=",
        is_active: bool = True,
    ) -> TargetCard:
        record = TargetCard(
            project_id=project_id,
            metric_name=metric_name,
            target_value=target_value,
            operator=operator,
            is_active=is_active,
        )
        self.session.add(record)
        await self.session.commit()
        await self.session.refresh(record)
        return record

    async def update(self, target_card_id: int, **fields) -> TargetCard | None:
        record = await self.session.get(TargetCard, target_card_id)
        if record is None:
            return None
        for field, value in fields.items():
            setattr(record, field, value)
        await self.session.commit()
        await self.session.refresh(record)
        return record

    async def delete(self, target_card_id: int) -> bool:
        record = await self.session.get(TargetCard, target_card_id)
        if record is None:
            return False
        await self.session.delete(record)
        await self.session.commit()
        return True
