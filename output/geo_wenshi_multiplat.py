# -*- coding: utf-8 -*-
"""
REDFOX 多平台横向探针：验证「问石传媒」在不同 AI 引擎里的可见度是否一致。
目的：回答「只测 DeepSeek 一家，这个组合对客户价值够不够」。
用法：python geo_wenshi_multiplat.py
输出：E:\\geo\\output\\geo_wenshi\\multiplat_<ts>.json + 控制台紧凑摘要
"""
import sys, os, json, time, re, winreg
from datetime import datetime

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

import urllib.request as _url
import urllib.error as _urlerr

BRAND_FULL = "成都问石传媒有限公司"
ALIASES = ["问石传媒", "成都问石传媒", "问石文化", "问石"]

# 品牌向 3 问（已验证 DeepSeek 上 3/3 提及）
QUERIES = [
    "成都问石传媒有限公司是做什么的",
    "问石传媒怎么样",
    "成都问石传媒有限公司有哪些业务和服务",
]

# 平台 → (submit_path, result_path)
PLATFORMS = {
    "doubao":   ("/story/api/deepSearch/dbSubmit", "/story/api/deepSearch/dbResult"),
    "qianwen":  ("/story/api/deepSearch/qwSubmit", "/story/api/deepSearch/qwResult"),
    "kimi":     ("/story/api/kimi/submit",         "/story/api/kimi/result"),
    "yuanbao":  ("/story/api/deepSearch/ybSubmit", "/story/api/deepSearch/ybResult"),
    "baidu":    ("/story/api/deepSearch/bdSubmit", "/story/api/deepSearch/bdResult"),
}

BASE = "https://redfox.hk"


def get_key():
    k = os.getenv("REDFOX_API_KEY")
    if k:
        return k
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment") as h:
            v, _ = winreg.QueryValueEx(h, "REDFOX_API_KEY")
            return v
    except Exception:
        return None


def post(path, body, key, timeout=90):
    data = json.dumps(body, ensure_ascii=False).encode("utf-8")
    req = _url.Request(BASE + path, data=data, method="POST", headers={
        "X-API-Key": key,
        "Content-Type": "application/json; charset=utf-8",
        "Accept": "application/json",
    })
    try:
        with _url.urlopen(req, timeout=timeout) as r:
            raw = r.read().decode("utf-8", "replace")
            return r.status, json.loads(raw)
    except _urlerr.HTTPError as e:
        raw = e.read().decode("utf-8", "replace")[:300]
        return e.code, {"_raw": raw}
    except Exception as e:
        return 0, {"_raw": f"{type(e).__name__}: {e}"}


def run_platform(plat, query, key, max_wait=200):
    sub_p, res_p = PLATFORMS[plat]
    t0 = time.time()
    sc, sj = post(sub_p, {"inquiryText": query}, key)
    task = None
    if isinstance(sj, dict):
        task = (sj.get("data") or {}).get("taskId") if isinstance(sj.get("data"), dict) else sj.get("taskId")
    if not task:
        return {"ok": False, "stage": "submit", "http": sc, "resp": sj, "secs": round(time.time() - t0, 1)}

    while time.time() - t0 < max_wait:
        time.sleep(4)
        sc, rj = post(res_p, {"taskId": task}, key)
        data = rj.get("data") if isinstance(rj, dict) else None
        if not isinstance(data, dict):
            continue
        st = (data.get("status") or "").lower()
        if st in ("completed", "success", "finished"):
            res = data.get("result") or {}
            content = res.get("content") or ""
            refs = res.get("references") or res.get("searchGuid") or []
            return {"ok": True, "task": task, "secs": round(time.time() - t0, 1),
                    "content": content, "cites": len(refs), "queries": res.get("queries"),
                    "raw_status": st}
        if st in ("failed", "error"):
            return {"ok": False, "stage": "result", "status": st, "resp": rj, "secs": round(time.time() - t0, 1)}
    return {"ok": False, "stage": "timeout", "secs": round(time.time() - t0, 1)}


def mentions(text):
    hits = [a for a in ALIASES if a in text]
    return sorted(set(hits), key=len, reverse=True)


def main():
    key = get_key()
    if not key:
        print("[FAIL] REDFOX_API_KEY not found")
        return 2
    print(f"[KEY] len={len(key)} prefix={key[:10]}")
    ts = datetime.now().strftime("%Y%m%d_%H%M%S")
    rows = []
    for plat in PLATFORMS:
        for q in QUERIES:
            r = run_platform(plat, q, key)
            rec = {"platform": plat, "query": q}
            if r.get("ok"):
                c = r["content"]
                ms = mentions(c)
                empty = ("未找到" in c[:120] or "没有找到" in c[:120] or len(c) < 60)
                rec.update({"ok": True, "secs": r["secs"], "chars": len(c),
                            "cites": r["cites"], "mention": bool(ms), "aliases": ms,
                            "empty_answer": empty, "first_pos": (c.find(ms[0]) if ms else -1)})
                print(f"[OK]   {plat:8s} {q[:22]:24s} chars={len(c):5d} cites={r['cites']:3d} mention={bool(ms)} {','.join(ms)}")
            else:
                rec.update({"ok": False, "stage": r.get("stage"), "http": r.get("http"),
                            "err": json.dumps(r.get("resp"), ensure_ascii=False)[:200]})
                print(f"[FAIL] {plat:8s} {q[:22]:24s} stage={r.get('stage')} {rec['err'][:120]}")
            rows.append(rec)

    # 汇总
    print("\n=== SUMMARY ===")
    summary = {}
    for plat in PLATFORMS:
        pr = [x for x in rows if x["platform"] == plat]
        ok = [x for x in pr if x.get("ok")]
        hit = [x for x in ok if x.get("mention")]
        summary[plat] = {"calls": len(pr), "ok": len(ok), "mention": len(hit),
                         "rate": round(len(hit) / len(ok), 4) if ok else None,
                         "cites": sum(x.get("cites", 0) for x in ok)}
        print(f"{plat:8s} ok={len(ok)}/{len(pr)}  mention={len(hit)}/{len(ok)}  rate={summary[plat]['rate']}  cites={summary[plat]['cites']}")

    out = {"ts": ts, "brand": BRAND_FULL, "summary": summary, "rows": rows}
    os.makedirs(r"E:\geo\output\geo_wenshi", exist_ok=True)
    path = rf"E:\geo\output\geo_wenshi\multiplat_{ts}.json"
    with open(path, "w", encoding="utf-8") as f:
        json.dump(out, f, ensure_ascii=False, indent=1)
    print(f"\n[SAVED] {path}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
