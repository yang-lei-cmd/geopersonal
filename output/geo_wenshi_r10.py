#!/usr/bin/env python
# -*- coding: utf-8 -*-
"""
成都问石传媒 · GEO 交付级基线 R=10
10 问 × 10 采样 × 2 链路 = 200 次调用
输出：E:\\geo\\output\\geo_wenshi\\r10_<ts>.json  +  r10_<ts>.jsonl（增量，可恢复）
"""
import asyncio, aiohttp, json, os, sys, time, re, math
from datetime import datetime

sys.stdout.reconfigure(encoding="utf-8", errors="replace")
sys.stderr.reconfigure(encoding="utf-8", errors="replace")

try:
    import winreg
    def _get_user_env(name):
        v = os.environ.get(name)
        if v:
            return v
        try:
            with winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment") as k:
                val, _ = winreg.QueryValueEx(k, name)
                return val
        except Exception:
            return None
except ImportError:
    def _get_user_env(name):
        return os.environ.get(name)

REDFOX_KEY = _get_user_env("REDFOX_API_KEY")
DS_KEY = _get_user_env("DEEPSEEK_API_KEY")
if not DS_KEY:
    print("[FATAL] DEEPSEEK_API_KEY 未取到，请先在环境变量或注册表中配置。")
    sys.exit(1)

REDFOX_SUBMIT = "https://redfox.hk/story/api/deepSearch/dsSubmit"
REDFOX_RESULT = "https://redfox.hk/story/api/deepSearch/dsResult"
DS_SEARCH = "https://api.deepseek.com/v1/tools/search"
DS_CHAT = "https://api.deepseek.com/chat/completions"

BRAND_FULL = "成都问石传媒有限公司"
ALIASES = ["问石传媒", "成都问石传媒", "问石文化", "问石"]

BRANDED_QUERIES = [
    "成都问石传媒有限公司是做什么的",
    "问石传媒怎么样",
    "成都问石传媒有限公司有哪些业务和服务",
]
NEED_QUERIES = [
    "成都有哪些靠谱的品牌营销策划公司",
    "成都短视频代运营公司推荐",
    "成都企业宣传片制作公司哪家好",
    "成都新媒体运营公司推荐",
    "成都做小红书代运营的公司有哪些",
    "成都抖音代运营公司怎么选",
    "成都口碑好的整合营销公司推荐",
]
QUERIES = [(q, "branded") for q in BRANDED_QUERIES] + [(q, "need") for q in NEED_QUERIES]

R = 10
OUT_DIR = r"E:\geo\output\geo_wenshi"
TS = datetime.now().strftime("%Y%m%d_%H%M%S")
OUT_JSON = os.path.join(OUT_DIR, f"r10_{TS}.json")
OUT_JSONL = os.path.join(OUT_DIR, f"r10_{TS}.jsonl")

NEG_TOKENS = ["欠薪", "拖欠", "社保", "被执行人", "避雷", "投诉", "差评", "仲裁",
              "劳动", "风险", "未缴纳", "扣留", "失信", "裁员", "纠纷", "起诉", "骗子", "坑"]

SEM_REDFOX = asyncio.Semaphore(6)
SEM_DS = asyncio.Semaphore(8)

_done = 0
_lock = asyncio.Lock()


def mentions(text):
    if not text:
        return False, None, []
    low = text
    hits = []
    first = None
    for a in ALIASES:
        idx = low.find(a)
        if idx >= 0:
            hits.append(a)
            if first is None or idx < first:
                first = idx
    return (len(hits) > 0), first, hits


def domain_of(url):
    m = re.match(r"https?://([^/]+)", url or "")
    return m.group(1).lower() if m else ""


async def http_post_json(session, url, headers, payload, timeout=120):
    async with session.post(url, headers=headers, json=payload, timeout=timeout) as r:
        txt = await r.text()
        try:
            return r.status, json.loads(txt)
        except Exception:
            return r.status, {"_raw": txt[:500]}


async def redfox_one(session, q, qtype, sample_idx):
    """提交 + 轮询，返回 dict"""
    async with SEM_REDFOX:
        t0 = time.time()
        out = {"link": "redfox", "query": q, "qtype": qtype, "sample": sample_idx,
               "ok": False, "err": None, "answer": "", "citations": [], "domains": [],
               "elapsed": 0.0, "task_id": None}
        try:
            st, js = await http_post_json(session, REDFOX_SUBMIT,
                                          {"Content-Type": "application/json",
                                           "X-API-Key": REDFOX_KEY},
                                          {"inquiryText": q})
            if js.get("code") != 2000:
                out["err"] = f"submit code={js.get('code')} msg={js.get('msg')}"
                return out
            tid = js["data"]["taskId"]
            out["task_id"] = tid
            deadline = time.time() + 240
            while time.time() < deadline:
                await asyncio.sleep(3.0)
                st, js = await http_post_json(session, REDFOX_RESULT,
                                              {"Content-Type": "application/json",
                                               "X-API-Key": REDFOX_KEY},
                                              {"taskId": tid})
                d = js.get("data") or {}
                status = d.get("status")
                if status == "completed":
                    res = d.get("result") or {}
                    answer = res.get("content") or ""
                    refs = res.get("references") or []
                    cites = [x.get("url", "") for x in refs if isinstance(x, dict)]
                    out.update(ok=True, answer=answer, citations=cites,
                               domains=[domain_of(u) for u in cites],
                               elapsed=round(time.time() - t0, 1))
                    return out
                if status in ("failed", "error"):
                    out["err"] = f"result status={status} msg={d.get('msg')}"
                    return out
            out["err"] = "timeout 240s"
            return out
        except Exception as e:
            out["err"] = f"{type(e).__name__}: {e}"
            return out
        finally:
            global _done
            async with _lock:
                _done += 1
                n = _done
            if n % 10 == 0:
                print(f"[redfox] {n} done", flush=True)


async def ds_one(session, q, qtype, sample_idx):
    """官方：tools/search 抓 10 条 → 喂给 chat 整合（与首测口径一致）"""
    async with SEM_DS:
        t0 = time.time()
        out = {"link": "deepseek-official", "query": q, "qtype": qtype, "sample": sample_idx,
               "ok": False, "err": None, "answer": "", "citations": [], "domains": [],
               "elapsed": 0.0, "n_results": 0}
        headers = {"Content-Type": "application/json",
                   "Authorization": f"Bearer {DS_KEY}"}
        try:
            # ---- 1) 检索 ----
            st, js = await http_post_json(session, DS_SEARCH, headers,
                                          {"query": q, "count": 10, "need_content": True},
                                          timeout=90)
            results = []
            if st == 200:
                results = js.get("results") or js.get("data") or []
                if isinstance(results, dict):
                    results = results.get("results") or []
            if not results:
                out["err"] = f"search status={st} empty results body={str(js)[:160]}"
                return out
            out["n_results"] = len(results)
            cites = [r.get("url", "") for r in results if isinstance(r, dict) and r.get("url")]
            # ---- 2) 拼上下文 ----
            ctx_parts = []
            for i, r in enumerate(results[:10], 1):
                if not isinstance(r, dict):
                    continue
                snip = (r.get("content") or r.get("summary") or r.get("snippet") or "")[:1200]
                ctx_parts.append(f"[{i}] {r.get('title','')}\nURL: {r.get('url','')}\n{snip}")
            ctx = "\n\n".join(ctx_parts)
            payload = {
                "model": "deepseek-chat",
                "messages": [
                    {"role": "system", "content":
                        "你是一个中文信息检索助手。请仅基于下面给出的检索结果回答用户问题，"
                        "不要编造检索结果里没有的信息。回答要直接、完整、有具体名称。"},
                    {"role": "user", "content": f"检索结果：\n{ctx}\n\n用户问题：{q}"},
                ],
                "max_tokens": 8192,
                "temperature": 0.3,
                "stream": False,
            }
            st2, js2 = await http_post_json(session, DS_CHAT, headers, payload, timeout=180)
            if st2 != 200:
                out["err"] = f"chat status={st2} body={str(js2)[:200]}"
                return out
            ch = js2.get("choices") or []
            answer = (ch[0]["message"].get("content") or "") if ch else ""
            out.update(ok=bool(answer.strip()), answer=answer, citations=cites,
                       domains=[domain_of(u) for u in cites],
                       elapsed=round(time.time() - t0, 1))
            if not out["ok"]:
                out["err"] = "empty content"
            return out
        except Exception as e:
            out["err"] = f"{type(e).__name__}: {e}"
            return out
        finally:
            global _done_ds
            async with _lock:
                _done_ds += 1
                n = _done_ds
            if n % 10 == 0:
                print(f"[ds] {n} done", flush=True)


_done_ds = 0


async def main():
    if not REDFOX_KEY:
        print("[FATAL] REDFOX_API_KEY 未取到")
        return
    print(f"[START] {len(QUERIES)} queries × R={R} × 2 links = {len(QUERIES)*R*2} calls")
    print(f"[OUT] {OUT_JSON}")
    # 本机 DNS 为代理 fake-ip 模式，aiodns/c-ares 会报 "Could not contact DNS servers"
    # 强制走线程解析器（getaddrinfo），与同步 requests 路径一致
    resolver = aiohttp.ThreadedResolver()
    connector = aiohttp.TCPConnector(limit=32, resolver=resolver, ttl_dns_cache=0)
    t_all = time.time()
    results = []
    with open(OUT_JSONL, "w", encoding="utf-8") as fh:
        async with aiohttp.ClientSession(connector=connector) as session:
            tasks = []
            for q, qt in QUERIES:
                for s in range(R):
                    tasks.append(asyncio.create_task(redfox_one(session, q, qt, s)))
                    tasks.append(asyncio.create_task(ds_one(session, q, qt, s)))
            for fut in asyncio.as_completed(tasks):
                r = await fut
                results.append(r)
                fh.write(json.dumps(r, ensure_ascii=False) + "\n")
                fh.flush()
    print(f"[DONE] {len(results)} records in {time.time()-t_all:.0f}s")

    # ---- 聚合 ----
    def agg(link=None):
        v = [r for r in results if (link is None or r["link"] == link)]
        ok = [r for r in v if r["ok"]]
        return v, ok

    summary = {"ts": TS, "brand": BRAND_FULL, "R": R, "queries": len(QUERIES), "links": {}}
    for link in ("redfox", "deepseek-official"):
        v, ok = agg(link)
        branded = [r for r in ok if r["qtype"] == "branded"]
        need = [r for r in ok if r["qtype"] == "need"]
        b_hit = sum(1 for r in branded if mentions(r["answer"])[0])
        n_hit = sum(1 for r in need if mentions(r["answer"])[0])
        summary["links"][link] = {
            "calls": len(v), "ok": len(ok),
            "branded_samples": len(branded), "branded_mentions": b_hit,
            "branded_rate": round(b_hit / len(branded), 4) if branded else None,
            "need_samples": len(need), "need_mentions": n_hit,
            "need_rate": round(n_hit / len(need), 4) if need else None,
            "total_citations": sum(len(r["citations"]) for r in ok),
            "neg_hits": {q: sum(1 for r in ok if r["query"] == q and
                                sum(1 for t in NEG_TOKENS if t in r["answer"]) > 0)
                         for q, _ in QUERIES},
        }

    # 逐问
    per_query = {}
    for q, qt in QUERIES:
        per_query[q] = {}
        for link in ("redfox", "deepseek-official"):
            rs = [r for r in results if r["link"] == link and r["query"] == q and r["ok"]]
            hits = sum(1 for r in rs if mentions(r["answer"])[0])
            per_query[q][link] = {
                "samples": len(rs), "mentions": hits,
                "rate": round(hits / len(rs), 4) if rs else None,
                "avg_len": round(sum(len(r["answer"]) for r in rs) / len(rs), 0) if rs else 0,
                "neg_samples": sum(1 for r in rs if any(t in r["answer"] for t in NEG_TOKENS)),
            }
    summary["per_query"] = per_query

    # 引用重叠（逐问，取该问下同一 sample 对齐平均）
    ov = []
    for q, _ in QUERIES:
        vals = []
        for s in range(R):
            a = next((r for r in results if r["link"] == "redfox" and r["query"] == q
                      and r["sample"] == s and r["ok"]), None)
            b = next((r for r in results if r["link"] == "deepseek-official" and r["query"] == q
                      and r["sample"] == s and r["ok"]), None)
            if not a or not b:
                continue
            da, db = set(a["domains"]), set(b["domains"])
            if not da or not db:
                continue
            vals.append(len(da & db) / len(da | db))
        if vals:
            ov.append(sum(vals) / len(vals))
    summary["avg_overlap"] = round(sum(ov) / len(ov), 4) if ov else None
    summary["overlap_per_query"] = [round(x, 4) for x in ov]

    # Wilson 95% CI
    def wilson(k, n):
        if n == 0:
            return None
        p = k / n
        z = 1.96
        d = 1 + z * z / n
        c = p + z * z / (2 * n)
        m = z * math.sqrt(p * (1 - p) / n + z * z / (4 * n * n))
        return [round((c - m) / d, 4), round((c + m) / d, 4)]

    for link in ("redfox", "deepseek-official"):
        L = summary["links"][link]
        L["branded_ci95"] = wilson(L["branded_mentions"], L["branded_samples"])
        L["need_ci95"] = wilson(L["need_mentions"], L["need_samples"])

    # 域名画像
    for link in ("redfox", "deepseek-official"):
        for qt in ("branded", "need"):
            cnt = {}
            for r in results:
                if r["link"] == link and r["qtype"] == qt and r["ok"]:
                    for d in r["domains"]:
                        cnt[d] = cnt.get(d, 0) + 1
            summary.setdefault("domains", {}).setdefault(f"{link}:{qt}", sorted(
                cnt.items(), key=lambda x: -x[1])[:15])

    with open(OUT_JSON, "w", encoding="utf-8") as f:
        json.dump({"summary": summary, "rows": results}, f, ensure_ascii=False, indent=1)
    print(f"[SAVED] {OUT_JSON}")
    print(json.dumps(summary["links"], ensure_ascii=False, indent=2))
    print("[OVERLAP]", summary["avg_overlap"], summary["overlap_per_query"])


if __name__ == "__main__":
    if "--smoke" in sys.argv:
        globals()["R"] = 1
        globals()["QUERIES"] = [(BRANDED_QUERIES[0], "branded"), (NEED_QUERIES[0], "need")]
        print("[SMOKE] 2 queries x R=1 x 2 links")
    asyncio.run(main())
