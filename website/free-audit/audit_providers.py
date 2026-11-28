"""External provider adapters. No production simulated responses."""
from __future__ import annotations

import hashlib
import json
from typing import Any

import httpx

from audit_config import (
    ALLOW_THIRD_PARTY_SCAN,
    DEEPSEEK_API_KEY,
    DEEPSEEK_BASE_URL,
    DEEPSEEK_MODEL,
    EXTERNAL_TIMEOUT_SECONDS,
    LLMENTION_URL,
)


class ProviderError(RuntimeError):
    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code


class WebsiteProvider:
    async def scan(self, website_url: str) -> dict[str, Any]:
        if not ALLOW_THIRD_PARTY_SCAN:
            # 口径：只用直接 API。这里明确报错而不是返回模拟数据 ——
            # 「没查」必须显示成「没查」，不能被写成「体检通过」。
            raise ProviderError(
                "THIRD_PARTY_DISABLED",
                "官网体检依赖的外部扫描服务已停用（FREE_AUDIT_ALLOW_THIRD_PARTY=0）",
            )
        try:
            async with httpx.AsyncClient(timeout=EXTERNAL_TIMEOUT_SECONDS, follow_redirects=True) as client:
                response = await client.get(LLMENTION_URL, params={"domain": website_url})
                response.raise_for_status()
                data = response.json()
        except httpx.TimeoutException as exc:
            raise ProviderError("WEBSITE_TIMEOUT", "官网体检服务超时，请稍后重试") from exc
        except httpx.HTTPStatusError as exc:
            raise ProviderError("WEBSITE_UPSTREAM_ERROR", f"官网体检服务返回 HTTP {exc.response.status_code}") from exc
        except (httpx.HTTPError, ValueError) as exc:
            raise ProviderError("WEBSITE_UNAVAILABLE", "官网体检服务暂时不可用") from exc
        if not isinstance(data, dict):
            raise ProviderError("WEBSITE_INVALID_RESPONSE", "官网体检服务返回了无法识别的结果")
        return data


class DeepSeekProvider:
    def __init__(self, api_key: str = DEEPSEEK_API_KEY, model: str = DEEPSEEK_MODEL) -> None:
        self.api_key = api_key
        self.model = model

    @property
    def available(self) -> bool:
        return bool(self.api_key)

    async def ask(self, question: str, group: str, aliases: list[str]) -> dict[str, Any]:
        if not self.available:
            raise ProviderError("AI_NOT_CONFIGURED", "真实品牌检测尚未配置模型凭证")
        payload = {
            "model": self.model,
            "temperature": 0,
            "max_tokens": 8192,
            "thinking": {"type": "disabled"},
            "tools": [
                {"type": "deepseek_web_search"},
                {"type": "deepseek_read_url"},
            ],
            "safety_check": {"level": "high"},
            "messages": [
                {"role": "system", "content": (
                    "你是严谨的品牌公开信息观察助手。使用可用的网页检索工具核对当前公开信息。"
                    "客观回答，不确定就明确说明，不编造公司、产品、排名或引用。"
                    "品牌名可能对应多个主体，歧义时必须指出。回答使用简体中文。"
                )},
                {"role": "user", "content": question},
            ],
        }
        try:
            async with httpx.AsyncClient(timeout=EXTERNAL_TIMEOUT_SECONDS * 2) as client:
                response = await client.post(
                    f"{DEEPSEEK_BASE_URL}/chat/completions",
                    headers={"Authorization": f"Bearer {self.api_key}"},
                    json=payload,
                )
                response.raise_for_status()
                data = response.json()
        except httpx.TimeoutException as exc:
            raise ProviderError("AI_TIMEOUT", "品牌检测模型响应超时") from exc
        except httpx.HTTPStatusError as exc:
            code = "AI_QUOTA" if exc.response.status_code in {402, 429} else "AI_UPSTREAM_ERROR"
            raise ProviderError(code, f"品牌检测模型返回 HTTP {exc.response.status_code}") from exc
        except (httpx.HTTPError, ValueError) as exc:
            raise ProviderError("AI_UNAVAILABLE", "品牌检测模型暂时不可用") from exc
        if data.get("error"):
            raise ProviderError("AI_RESPONSE_ERROR", "品牌检测模型未能完成回答")
        try:
            choice = data["choices"][0]
            message = choice["message"]
            content = (message.get("content") or "").strip()
        except (KeyError, IndexError, TypeError) as exc:
            raise ProviderError("AI_INVALID_RESPONSE", "品牌检测模型返回格式不完整") from exc
        if not content:
            raise ProviderError("AI_EMPTY_ANSWER", "品牌检测模型未返回有效正文")
        trace = self._tool_trace(message.get("server_tool_calls") or [])
        citations = self._citations(message, trace)
        if trace and not citations:
            citations = self._citations_from_trace(trace)
        folded = content.casefold()
        mentioned = any(alias in folded for alias in aliases)
        return {
            "question_group": group,
            "question_text": question,
            "raw_output": content,
            "mention_status": "mentioned" if mentioned else "not_mentioned",
            "provider": "deepseek",
            "model": self.model,
            "provider_response_id": data.get("id"),
            "tool_trace": trace,
            "citations": citations,
            "observation_mode": "web_assisted" if trace else "model_only",
            "error_code": None,
        }

    @staticmethod
    def _tool_trace(steps: list[dict[str, Any]]) -> list[dict[str, Any]]:
        trace: list[dict[str, Any]] = []
        for step in steps:
            for call in step.get("calls") or []:
                trace.append({
                    "id": call.get("id"),
                    "type": call.get("type"),
                    "kind": call.get("kind"),
                    "action": call.get("action"),
                    "status": call.get("status"),
                    "sources": call.get("sources") or [],
                    "page": call.get("page"),
                    "error": call.get("error"),
                })
        return trace

    @staticmethod
    def _citations_from_trace(trace: list[dict[str, Any]]) -> list[dict[str, Any]]:
        # E1/E2: when the model returns no url_citation annotations but did use
        # web tools, fall back to the tool trace's own URLs so evidence stays
        # attached to the run; never invent citations that are not in the trace.
        citations: list[dict[str, Any]] = []
        seen: set[str] = set()
        for call in trace:
            for source in call.get("sources") or []:
                url = source.get("url")
                if not (isinstance(url, str) and url.startswith(("https://", "http://")) and url not in seen):
                    continue
                seen.add(url)
                citations.append({
                    "url": url,
                    "title": source.get("title"),
                    "snippet": source.get("snippet"),
                    "site_name": source.get("site_name"),
                    "published_at": source.get("published_at") or source.get("page_age"),
                    "start_index": None,
                    "end_index": None,
                })
            page = call.get("page") or {}
            url = page.get("url")
            if isinstance(url, str) and url.startswith(("https://", "http://")) and url not in seen:
                seen.add(url)
                citations.append({"url": url, "title": page.get("title"), "published_at": page.get("published_at")})
        return citations

    @staticmethod
    def _citations(message: dict[str, Any], trace: list[dict[str, Any]]) -> list[dict[str, Any]]:
        sources: dict[str, dict[str, Any]] = {}
        for call in trace:
            for source in call.get("sources") or []:
                url = source.get("url")
                if isinstance(url, str) and url.startswith(("https://", "http://")):
                    sources[url] = {
                        "url": url,
                        "title": source.get("title"),
                        "snippet": source.get("snippet"),
                        "site_name": source.get("site_name"),
                        "published_at": source.get("published_at") or source.get("page_age"),
                    }
            page = call.get("page") or {}
            url = page.get("url")
            if isinstance(url, str) and url.startswith(("https://", "http://")):
                sources.setdefault(url, {"url": url, "title": page.get("title"), "published_at": page.get("published_at")})
        citations: list[dict[str, Any]] = []
        for annotation in message.get("annotations") or []:
            if annotation.get("type") != "url_citation":
                continue
            detail = annotation.get("url_citation") or {}
            url = detail.get("url")
            if url not in sources:
                continue
            citations.append({**sources[url], "start_index": detail.get("start_index"), "end_index": detail.get("end_index")})
        return citations


def failed_answer(question: str, group: str, error: ProviderError) -> dict[str, Any]:
    return {
        "question_group": group,
        "question_text": question,
        "raw_output": None,
        "mention_status": "unavailable",
        "provider": "deepseek",
        "model": DEEPSEEK_MODEL,
        "provider_response_id": None,
        "tool_trace": [],
        "citations": [],
        "error_code": error.code,
    }
