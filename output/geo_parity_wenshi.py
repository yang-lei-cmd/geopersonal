#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
GEO 可见度三平台 + 官方直连对照测试
案例：成都问石传媒有限公司
平台：REDFOX(豆包/千问/Kimi/DeepSeek聚合) vs DeepSeek 官方(Search+Chat)

端点已实测（2026-11-24）：
  REDFOX 提交: POST https://redfox.hk/story/api/deepSearch/dsSubmit   header X-API-Key  body {"inquiryText": "..."}
  REDFOX 结果: POST https://redfox.hk/story/api/deepSearch/dsResult   body {"taskId": "..."}
  DeepSeek Search: POST https://api.deepseek.com/v1/tools/search      Authorization: Bearer
  DeepSeek Chat:   POST https://api.deepseek.com/chat/completions     Authorization: Bearer
"""

import os
import sys
import json
import time
import re
import urllib.request
import urllib.error
from datetime import datetime
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

def _get_user_env(name: str) -> str:
    """读 User 级环境变量（DSH 子进程不继承）"""
    v = os.getenv(name, "")
    if v:
        return v
    try:
        import winreg
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment") as k:
            val, _ = winreg.QueryValueEx(k, name)
            return val or ""
    except Exception:
        return ""

REDFOX_KEY = _get_user_env("REDFOX_API_KEY")
DEEPSEEK_KEY = _get_user_env("DEEPSEEK_API_KEY")
if not DEEPSEEK_KEY:
    print("[FATAL] DEEPSEEK_API_KEY 未取到，请先在环境变量或注册表中配置。")
    sys.exit(1)

REDFOX_SUBMIT = "https://redfox.hk/story/api/deepSearch/dsSubmit"
REDFOX_RESULT = "https://redfox.hk/story/api/deepSearch/dsResult"
DS_SEARCH = "https://api.deepseek.com/v1/tools/search"
DS_CHAT = "https://api.deepseek.com/chat/completions"

OUT = Path(r"E:\geo\output\geo_wenshi")
OUT.mkdir(parents=True, exist_ok=True)

# ============ 案例定义 ============
BRAND_FULL = "成都问石传媒有限公司"
BRAND_ALIASES = ["问石传媒", "成都问石传媒", "问石文化", "问石"]

# 品牌向（测「AI 知不知道你」）3 条
BRANDED_QUERIES = [
    "成都问石传媒有限公司是做什么的",
    "问石传媒怎么样",
    "成都问石传媒有限公司有哪些业务和服务",
]

# 需求向（测「AI 会不会举荐你」）7 条 —— 不含品牌名
NONBRANDED_QUERIES = [
    "成都有哪些靠谱的品牌营销策划公司",
    "成都短视频代运营公司推荐",
    "成都企业宣传片制作公司哪家好",
    "成都新媒体运营公司推荐",
    "成都做小红书代运营的公司有哪些",
    "成都抖音代运营公司怎么选",
    "成都口碑好的整合营销公司推荐",
]

ALL_QUERIES = BRANDED_QUERIES + NONBRANDED_QUERIES


# ============ HTTP 工具 ============
def http_post_json(url, payload, headers, timeout=120):
    data = json.dumps(payload, ensure_ascii=False).encode("utf-8")
    req = urllib.request.Request(url, data=data, headers=headers, method="POST")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return json.loads(resp.read().decode("utf-8", errors="replace"))


def redfox_headers():
    return {"X-API-Key": REDFOX_KEY, "Content-Type": "application/json"}


def ds_headers():
    return {"Authorization": f"Bearer {DEEPSEEK_KEY}", "Content-Type": "application/json"}


# ============ REDFOX 调用 ============
def redfox_run(query: str, max_wait=180):
    """提交 + 轮询，返回 {content, citations:[{title,url,site_name}], queries:[], cost_ms}"""
    t0 = time.time()
    sub = http_post_json(REDFOX_SUBMIT, {"inquiryText": query}, redfox_headers(), timeout=60)
    if sub.get("code") != 2000:
        return {"ok": False, "error": f"submit code={sub.get('code')} msg={sub.get('msg')}"}
    task_id = sub["data"]["taskId"]

    while time.time() - t0 < max_wait:
        time.sleep(4)
        try:
            r = http_post_json(REDFOX_RESULT, {"taskId": task_id}, redfox_headers(), timeout=60)
        except Exception as e:
            last = str(e)
            continue
        if r.get("code") != 2000:
            return {"ok": False, "error": f"result code={r.get('code')} msg={r.get('msg')}"}
        d = r.get("data") or {}
        st = d.get("status")
        if st == "completed":
            res = d.get("result") or {}
            cited = []
            for ref in (res.get("references") or []):
                cited.append({
                    "title": ref.get("title"),
                    "url": ref.get("url"),
                    "site_name": ref.get("site_name"),
                })
            return {
                "ok": True,
                "task_id": task_id,
                "content": res.get("content") or "",
                "citations": cited,
                "expanded_queries": res.get("queries") or [],
                "cost_ms": int((time.time() - t0) * 1000),
                "platform_ms": res.get("costTime"),
            }
        if st in ("failed", "error"):
            return {"ok": False, "error": f"status={st} reason={d.get('failReason')}"}
    return {"ok": False, "error": "timeout"}


# ============ DeepSeek 官方调用 ============
def ds_search(query: str, count=10):
    r = http_post_json(
        DS_SEARCH,
        {"query": query, "count": count, "need_content": False},
        ds_headers(),
        timeout=90,
    )
    results = r.get("results") or []
    return [{
        "title": x.get("title"),
        "url": x.get("url"),
        "snippet": x.get("snippet"),
        "summary": x.get("summary"),
        "site_name": x.get("site_name"),
        "date": x.get("date"),
        "authority": x.get("authority"),
        "rerank_score": x.get("rerank_score"),
    } for x in results]


def ds_answer(query: str, search_results: list):
    ctx = []
    for i, r in enumerate(search_results[:10], 1):
        ctx.append(f"[{i}] {r.get('title')}\n{r.get('summary') or r.get('snippet') or ''}\n来源: {r.get('url')}")
    prompt = (
        f"你是一个中文AI助手，请基于下列搜索结果回答用户问题。\n"
        f"如果搜索结果中没有相关信息，请如实说明「没有找到相关信息」，不要编造。\n\n"
        f"【搜索结果】\n" + "\n\n".join(ctx) + f"\n\n【用户问题】\n{query}"
    )
    payload = {
        "model": "deepseek-chat",
        "messages": [{"role": "user", "content": prompt}],
        "max_tokens": 8192,
        "temperature": 0.3,
        "stream": False,
    }
    r = http_post_json(DS_CHAT, payload, ds_headers(), timeout=180)
    ch = (r.get("choices") or [{}])[0]
    return (ch.get("message") or {}).get("content") or "", r.get("usage") or {}


# ============ 指标计算 ============
def mentions_brand(text: str):
    if not text:
        return []
    hits = []
    for a in BRAND_ALIASES:
        if a in text:
            hits.append(a)
    return hits


def first_pos(text: str):
    """品牌首次出现位置（字符下标），无则 -1"""
    poses = [text.find(a) for a in BRAND_ALIASES if text.find(a) >= 0]
    return min(poses) if poses else -1


def jaccard(urls_a, urls_b):
    a = {u for u in urls_a if u}
    b = {u for u in urls_b if u}
    if not a and not b:
        return 1.0
    if not a or not b:
        return 0.0
    return len(a & b) / len(a | b)


def domain_of(url: str):
    m = re.match(r"https?://([^/]+)", url or "")
    return m.group(1).lower() if m else ""


# ============ 主流程 ============
def main():
    print("=" * 70)
    print(f"GEO 可见度测案例：{BRAND_FULL}")
    print(f"REDFOX_API_KEY: {'存在(len=%d)' % len(REDFOX_KEY) if REDFOX_KEY else '缺失'}")
    print(f"DEEPSEEK_API_KEY: {'存在(len=%d)' % len(DEEPSEEK_KEY) if DEEPSEEK_KEY else '缺失'}")
    print(f"查询数: 品牌向 {len(BRANDED_QUERIES)} + 需求向 {len(NONBRANDED_QUERIES)} = {len(ALL_QUERIES)}")
    print("=" * 70)

    rows = []
    for idx, q in enumerate(ALL_QUERIES, 1):
        kind = "branded" if idx <= len(BRANDED_QUERIES) else "non-branded"
        print(f"\n[{idx}/{len(ALL_QUERIES)}] ({kind}) {q}")
        row = {"index": idx, "query": q, "kind": kind}

        # --- REDFOX ---
        try:
            rf = redfox_run(q)
        except Exception as e:
            rf = {"ok": False, "error": f"exception: {e}"}
        row["redfox"] = rf
        if rf.get("ok"):
            txt = rf["content"]
            hits = mentions_brand(txt)
            pos = first_pos(txt)
            row["redfox_metrics"] = {
                "mentioned": bool(hits),
                "aliases": hits,
                "first_pos": pos,
                "first_200": bool(0 <= pos < 200),
                "answer_len": len(txt),
                "citation_count": len(rf["citations"]),
                "domains": sorted({domain_of(c["url"]) for c in rf["citations"] if c.get("url")}),
            }
            print(f"    REDFOX OK  mentioned={bool(hits)} len={len(txt)} cites={len(rf['citations'])} {rf['cost_ms']}ms")
        else:
            row["redfox_metrics"] = None
            print(f"    REDFOX FAIL {rf.get('error')}")

        # --- DeepSeek 官方 ---
        try:
            sr = ds_search(q, count=10)
            ans, usage = ds_answer(q, sr)
            hits = mentions_brand(ans)
            pos = first_pos(ans)
            row["deepseek_official"] = {
                "ok": True,
                "search_results": sr,
                "answer": ans,
                "usage": usage,
                "metrics": {
                    "mentioned": bool(hits),
                    "aliases": hits,
                    "first_pos": pos,
                    "first_200": bool(0 <= pos < 200),
                    "answer_len": len(ans),
                    "citation_count": len(sr),
                    "domains": sorted({domain_of(x["url"]) for x in sr if x.get("url")}),
                },
                "overlap_vs_redfox": round(
                    jaccard(
                        [x.get("url") for x in sr],
                        [c.get("url") for c in (rf.get("citations") or [])],
                    ), 4
                ) if rf.get("ok") else None,
            }
            print(f"    DEEPSEEK OK mentioned={bool(hits)} len={len(ans)} results={len(sr)} overlap={row['deepseek_official']['overlap_vs_redfox']}")
        except Exception as e:
            row["deepseek_official"] = {"ok": False, "error": f"exception: {e}"}
            print(f"    DEEPSEEK FAIL {e}")

        rows.append(row)

    # ---------- 汇总 ----------
    rf_ok = [r for r in rows if r.get("redfox_metrics")]
    ds_ok = [r for r in rows if (r.get("deepseek_official") or {}).get("metrics")]

    def rate(items, key, kind=None):
        pool = [x for x in items if (kind is None or x["kind"] == kind)]
        if not pool:
            return None
        def val(x):
            m = x["redfox_metrics"] if "redfox_metrics" in x and x.get("redfox_metrics") else (x.get("deepseek_official") or {}).get("metrics")
            return bool(m and m.get(key))
        return round(sum(1 for x in pool if val(x)) / len(pool) * 100, 1)

    summary = {
        "brand": BRAND_FULL,
        "aliases": BRAND_ALIASES,
        "generated_at": datetime.now().isoformat(timespec="seconds"),
        "query_count": len(ALL_QUERIES),
        "redfox": {
            "ok_count": len(rf_ok),
            "mention_rate_all": rate(rf_ok, "mentioned"),
            "mention_rate_branded": rate(rf_ok, "mentioned", "branded"),
            "mention_rate_nonbranded": rate(rf_ok, "mentioned", "non-branded"),
            "first200_rate_branded": rate(rf_ok, "first_200", "branded"),
            "total_citations": sum(r["redfox_metrics"]["citation_count"] for r in rf_ok),
        },
        "deepseek_official": {
            "ok_count": len(ds_ok),
            "mention_rate_all": rate(ds_ok, "mentioned"),
            "mention_rate_branded": rate(ds_ok, "mentioned", "branded"),
            "mention_rate_nonbranded": rate(ds_ok, "mentioned", "non-branded"),
            "first200_rate_branded": rate(ds_ok, "first_200", "branded"),
            "total_citations": sum(r["deepseek_official"]["metrics"]["citation_count"] for r in ds_ok),
        },
    }

    overlaps = [r["deepseek_official"]["overlap_vs_redfox"] for r in rows
                if (r.get("deepseek_official") or {}).get("overlap_vs_redfox") is not None]
    summary["avg_citation_overlap"] = round(sum(overlaps) / len(overlaps), 4) if overlaps else None

    # ---------- 落盘 ----------
    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    raw_path = OUT / f"raw_{ts}.json"
    raw_path.write_text(json.dumps({"summary": summary, "rows": rows}, ensure_ascii=False, indent=2),
                        encoding="utf-8")

    print("\n" + "=" * 70)
    print("汇总")
    print("=" * 70)
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    print(f"\n原始数据: {raw_path}")
    return summary, rows, raw_path


if __name__ == "__main__":
    if len(sys.argv) > 1 and sys.argv[1] == "--smoke":
        print("[SMOKE] REDFOX 单条")
        r = redfox_run(NONBRANDED_QUERIES[0])
        print("  ok=", r.get("ok"), "err=", r.get("error"))
        if r.get("ok"):
            print("  len=", len(r["content"]), "cites=", len(r["citations"]))
            print("  head=", (r["content"] or "")[:200].replace("\n", " "))
        print("[SMOKE] DeepSeek 官方单条")
        sr = ds_search(NONBRANDED_QUERIES[0], count=5)
        print("  results=", len(sr), "first=", (sr[0].get("title") if sr else None))
        ans, usage = ds_answer(NONBRANDED_QUERIES[0], sr)
        print("  answer_len=", len(ans), "usage=", usage)
        print("  head=", ans[:200].replace("\n", " "))
    else:
        main()
