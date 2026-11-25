"""Deterministic, versioned questions and actionable website advice."""
from __future__ import annotations

import hashlib
import json
from typing import Any

from audit_config import INDUSTRIES, QUESTION_SET_VERSION, RECOMMENDATIONS


def resolve_industry(key: str, custom: str = "") -> tuple[str, str, str]:
    key = key if key in INDUSTRIES else "generic"
    label = INDUSTRIES[key]["label"]
    category = INDUSTRIES[key]["category"]
    if key == "generic" and custom.strip():
        label = " ".join(custom.strip().split())[:60]
        category = label
    return key, label, category


def question_plan(brand: str, industry_key: str, custom_industry: str = "") -> list[dict[str, str]]:
    key, _, category = resolve_industry(industry_key, custom_industry)
    return [
        {"question_group": "category_need", "question_text": INDUSTRIES[key]["discovery"].format(category=category)},
        {"question_group": "brand_awareness", "question_text": f"请介绍{brand}这家公司或品牌的主要业务、产品与可核验的公开信息。"},
    ]


def question_fingerprint(brand: str, industry_key: str, custom_industry: str = "") -> str:
    content = {"version": QUESTION_SET_VERSION, "questions": question_plan(brand, industry_key, custom_industry)}
    return hashlib.sha256(json.dumps(content, ensure_ascii=False, sort_keys=True).encode()).hexdigest()


def website_fetch_failed(raw: dict[str, Any]) -> bool:
    basis = str(raw.get("scoreBasis") or "")
    status = raw.get("status")
    try:
        status_number = int(status)
    except (TypeError, ValueError):
        status_number = 0
    return status_number >= 400 or bool(__import__("re").search(r"error response|timeout|refused|unreachable", basis, __import__("re").I))


def advice_for_issue(issue: dict[str, Any]) -> dict[str, Any]:
    issue_id = str(issue.get("id") or "")
    for fragment, (title, owner, action) in RECOMMENDATIONS.items():
        if fragment in issue_id:
            return {"title": title, "owner": owner, "action": action, "source_issue_id": issue_id}
    return {
        "title": "核对该检查项并安排修复",
        "owner": "网站与内容负责人",
        "action": "根据本项实际证据确定对应页面、文件或规则，修复后用同一网址重新体检。",
        "source_issue_id": issue_id,
    }


def website_recommendations(raw: dict[str, Any], fetch_failed: bool) -> list[dict[str, Any]]:
    if fetch_failed:
        return [advice_for_issue({"id": "home-200"})]
    issues = raw.get("issues") or []
    # Upstream order is retained; deduplicate similar recommendations.
    output: list[dict[str, Any]] = []
    seen: set[str] = set()
    for issue in issues:
        item = advice_for_issue(issue)
        if item["title"] in seen:
            continue
        seen.add(item["title"])
        item["evidence"] = str(issue.get("evidence") or issue.get("summary") or "上游未提供证据")
        item["guide_url"] = issue.get("fix_link") or issue.get("link")
        output.append(item)
        if len(output) == 5:
            break
    return output
