"""Application orchestration: one run, two independent measurement pipelines."""
from __future__ import annotations

import hashlib
import json
from typing import Any

from audit_config import (
    APP_VERSION,
    LIMITATIONS,
    QUESTION_SET_VERSION,
)

from audit_providers import DeepSeekProvider, ProviderError, WebsiteProvider, failed_answer
from audit_questions import question_fingerprint, question_plan, resolve_industry, website_fetch_failed, website_recommendations
from audit_security import normalize_aliases
from audit_store import AuditStore

ISSUE_LABELS = {
    "robots-present": "robots.txt 未提供",
    "robots-sitemap": "robots.txt 未声明站点地图",
    "home-200": "首页未返回 HTTP 200",
    "sitemap-valid": "未找到有效的 sitemap.xml",
    "content-signal": "robots.txt 缺少 Content-Signal",
    "jsonld-valid": "未发现有效 JSON-LD",
    "jsonld-entity": "缺少 Organization 或 WebSite 节点",
    "jsonld-content": "缺少内容类型结构化标记",
    "word-count": "正文信息不足",
    "sections": "内容未按 H2 层级分段",
    "extractables": "缺少列表或表格等可提取结构",
    "statistics": "缺少可核验的量化数据",
    "quotations": "缺少可追溯引文",
    "authority-citations": "缺少权威来源链接",
    "canonical": "未设置 canonical URL",
    "qa-headings": "未使用问答式标题",
    "faq": "缺少 FAQ 问答模块",
    "answer-first": "标题后缺少直接答案",
    "about-contact": "缺少 About 或 Contact 页面",
    "author": "未标注作者或责任主体",
    "sameas": "结构化数据缺少 sameAs",
    "h1-single": "缺少唯一 H1 标题",
    "no-js-dependency": "主要内容依赖 JavaScript 渲染",
    "title": "缺少页面 title",
    "description": "缺少 meta description",
    "opengraph": "缺少 Open Graph 标签",
    "html-lang": "HTML 未声明语言",
    "llms-txt": "缺少 llms.txt",
    "ai-context-robots": "robots.txt 不可读或为空",
    "markdown-alternate": "缺少 Markdown 替代内容",
    "date-machine": "缺少机器可读日期",
    "copyright-year": "页面年份未更新",
    "lang-region": "未声明区域语言",
    "viewport": "缺少 viewport 配置",
    "landmarks": "缺少语义化地标（header/main/footer）",
    "robots-ai-allowed": "无法验证 AI 爬虫访问权限",
}

DIMENSION_LABELS = {
    "ai-crawler-access": "AI 爬虫可达性",
    "machine-readability": "机器可读性",
    "content-depth": "内容深度",
    "citability": "可引用性与证据",
    "answer-readiness": "答案就绪度",
    "trust-authority": "信任与权威性",
    "semantic-structure": "语义结构",
    "metadata": "元数据与发现性",
    "llms-txt": "AI 上下文文件",
    "freshness": "内容新鲜度",
    "multilingual": "国际化准备",
    "delivery": "交付与移动端体验",
}


class AuditService:
    def __init__(self, store: AuditStore, website: WebsiteProvider, ai: DeepSeekProvider) -> None:
        self.store = store
        self.website = website
        self.ai = ai

    async def run_created(self, run_id: str, brand: str, website_url: str,
                          industry_key: str, custom_industry: str, aliases: list[str],
                          include_ai: bool) -> dict[str, Any]:
        try:
            raw = await self.website.scan(website_url)
            website_result = self._website_result(website_url, raw)
        except ProviderError as exc:
            website_result = {"status": "unavailable", "score": None, "grade": None,
                              "error_code": exc.code, "error_message": str(exc),
                              "recommendations": [], "limitations": ["本次官网体检未完成，未形成评分。"]}
        self.store.save_website(run_id, website_result)

        answers: list[dict[str, Any]] = []
        if include_ai and self.ai.available:
            normalized_aliases = normalize_aliases(aliases, brand)
            for question in question_plan(brand, industry_key, custom_industry):
                try:
                    answer = await self.ai.ask(question["question_text"], question["question_group"], normalized_aliases)
                except ProviderError as exc:
                    answer = failed_answer(question["question_text"], question["question_group"], exc)
                answers.append(answer)
        for answer in answers:
            self.store.save_answer(run_id, answer)

        website_ok = website_result["status"] == "completed"
        ai_requested = include_ai and self.ai.available
        ai_ok = bool(answers) and all(answer["mention_status"] in {"mentioned", "not_mentioned"} for answer in answers)
        if website_ok and (not ai_requested or ai_ok):
            status = "completed"
        elif website_ok or ai_ok:
            status = "partial"
        else:
            status = "failed"
        self.store.finish_run(run_id, status)
        snapshot = self.store.build_snapshot(run_id, APP_VERSION, QUESTION_SET_VERSION, LIMITATIONS)
        snapshot["question_set_fingerprint"] = question_fingerprint(brand, industry_key, custom_industry)
        return self.store.save_snapshot(run_id, snapshot)

    def _website_result(self, website_url: str, raw: dict[str, Any]) -> dict[str, Any]:
        failed = website_fetch_failed(raw)
        issues = [{
            "id": issue.get("id"),
            "label": ISSUE_LABELS.get(str(issue.get("id")), issue.get("title") or issue.get("label") or issue.get("id")),
            "evidence": issue.get("evidence") or issue.get("summary"),
            "guide_url": issue.get("fix_link") or issue.get("link"),
        } for issue in raw.get("issues") or []]
        return {
            "status": "fetch_failed" if failed else "completed",
            "score": None if failed else raw.get("score"),
            "grade": None if failed else raw.get("grade"),
            "checks_passed": None if failed else raw.get("checksPassed"),
            "checks_run": raw.get("checksRun"),
            "score_basis": raw.get("scoreBasis"),
            "upstream_status": raw.get("status"),
            "dimensions": [{
                "id": dim.get("id"),
                "label": DIMENSION_LABELS.get(str(dim.get("id")), dim.get("label") or dim.get("id")),
                "earned": dim.get("earned"), "possible": dim.get("possible"), "weight": dim.get("weight"),
            } for dim in raw.get("dimensions") or []],
            "issues": issues,
            "recommendations": website_recommendations(raw, failed),
            "source": {"name": "LLMention", "url": "https://llmention-geo.com/", "measurement": "website_readiness"},
            "limitations": ["抓取失败，未形成有效评分。"] if failed else [],
        }

    @staticmethod
    def _trace_digest(trace: list[dict[str, Any]]) -> str:
        return hashlib.sha256(json.dumps(trace, ensure_ascii=False, sort_keys=True).encode()).hexdigest()
