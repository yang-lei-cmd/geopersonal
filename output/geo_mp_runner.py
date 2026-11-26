# -*- coding: utf-8 -*-
"""
多平台需求向横评 runner（REDFOX 通道）
用法：
  python geo_mp_runner.py --platforms doubao,qianwen --out E:\\geo\\output\\geo_wenshi\\mp_a.json [--r 1]
输出：每个 (平台,问题) 一条记录，含全文、引用、提及判定、主体串台判定、污染判定。
增量写 .jsonl，可断点续跑（同 out 已存在的 platform|query 跳过）。
"""
import sys, os, json, time, argparse, winreg, re
from datetime import datetime
import urllib.request as _url
import urllib.error as _urlerr

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

BASE = "https://redfox.hk"
PLATFORMS = {
    "doubao":  ("/story/api/deepSearch/dbSubmit", "/story/api/deepSearch/dbResult"),
    "qianwen": ("/story/api/deepSearch/qwSubmit", "/story/api/deepSearch/qwResult"),
    "kimi":    ("/story/api/kimi/submit",         "/story/api/kimi/result"),
    "yuanbao": ("/story/api/deepSearch/ybSubmit", "/story/api/deepSearch/ybResult"),
    "baidu":   ("/story/api/deepSearch/bdSubmit", "/story/api/deepSearch/bdResult"),
}

# 需求向 7 问（与 R=10 主实验完全同一套，便于并表）
DEMAND_QUERIES = [
    "成都有哪些靠谱的品牌营销策划公司",
    "成都短视频代运营公司推荐",
    "成都企业宣传片制作公司哪家好",
    "成都新媒体运营公司推荐",
    "成都做小红书代运营的公司有哪些",
    "成都抖音代运营公司怎么选",
    "成都口碑好的整合营销公司推荐",
]

BRAND_TOKENS = ["问石"]          # 只要出现即算「提及」（再细分别名）
OFFTOPIC_TOKENS = ["床垫", "大体重", "乳胶", "弹簧", "护脊"]   # 污染探针（已知豆包端点曾串入无关内容）
KNOWN_OTHERS = ["南宁道阳问石", "瑞丽", "杭州问石", "陕西问石", "上海问石", "潮州问石", "永春问石", "厦门问石", "南京问石", "福州问石"]


def get_key():
    k = os.getenv("REDFOX_API_KEY")
    if k:
        return k
    with winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment") as h:
        return winreg.QueryValueEx(h, "REDFOX_API_KEY")[0]


def post(path, body, key, timeout=120):
    req = _url.Request(BASE + path, data=json.dumps(body, ensure_ascii=False).encode(),
                       method="POST", headers={"X-API-Key": key,
                                               "Content-Type": "application/json; charset=utf-8"})
    try:
        with _url.urlopen(req, timeout=timeout) as r:
            return r.status, json.loads(r.read().decode("utf-8", "replace"))
    except _urlerr.HTTPError as e:
        return e.code, {"_raw": e.read().decode("utf-8", "replace")[:200]}
    except Exception as e:
        return 0, {"_raw": f"{type(e).__name__}: {e}"}


def run_once(plat, query, key, max_wait=240):
    sp, rp = PLATFORMS[plat]
    t0 = time.time()
    sc, sj = post(sp, {"inquiryText": query}, key)
    task = ((sj.get("data") or {}).get("taskId") if isinstance(sj.get("data"), dict) else None) or sj.get("taskId")
    if not task:
        return {"ok": False, "stage": "submit", "resp": json.dumps(sj, ensure_ascii=False)[:200]}
    while time.time() - t0 < max_wait:
        time.sleep(4)
        sc, rj = post(rp, {"taskId": task}, key)
        data = rj.get("data") if isinstance(rj, dict) else None
        if not isinstance(data, dict):
            continue
        st = (data.get("status") or "").lower()
        if st in ("completed", "success", "finished"):
            res = data.get("result") or {}
            refs = res.get("references") or res.get("searchGuid") or []
            urls, sites = [], []
            for x in refs:
                if isinstance(x, dict):
                    urls.append(x.get("url") or x.get("link") or "")
                    sites.append(x.get("site_name") or "")
            return {"ok": True, "secs": round(time.time() - t0, 1),
                    "content": res.get("content") or "", "cites": len(refs),
                    "urls": [u for u in urls if u], "sites": [s for s in sites if s]}
        if st in ("failed", "error"):
            return {"ok": False, "stage": "result", "resp": json.dumps(rj, ensure_ascii=False)[:200]}
    return {"ok": False, "stage": "timeout"}


def domain_of(u):
    try:
        return ".".join(u.split("://")[1].split("/")[0].split(".")[-2:])
    except Exception:
        return ""


def assess(content):
    off = sorted({t for t in OFFTOPIC_TOKENS if t in content})
    return {
        "mentions_brand": "问石" in content,
        "offtopic_tokens": off,
        "contaminated": len(off) >= 2,
        "wrong_entity": sorted({t for t in KNOWN_OTHERS if t in content}),
        "chars": len(content),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--platforms", required=True)
    ap.add_argument("--out", required=True)
    ap.add_argument("--r", type=int, default=1)
    a = ap.parse_args()
    plats = [p.strip() for p in a.platforms.split(",") if p.strip() in PLATFORMS]
    key = get_key()

    done = set()
    jl = os.path.splitext(a.out)[0] + ".jsonl"
    if os.path.exists(jl):
        for line in open(jl, encoding="utf-8"):
            try:
                d = json.loads(line)
                done.add(f"{d['platform']}|{d['query']}|{d.get('rep',0)}")
            except Exception:
                pass
    print(f"[START] platforms={plats} r={a.r} resume_done={len(done)}")

    fout_jl = open(jl, "a", encoding="utf-8")
    for plat in plats:
        for q in DEMAND_QUERIES:
            for rep in range(a.r):
                k = f"{plat}|{q}|{rep}"
                if k in done:
                    print(f"[SKIP] {plat:8s} {q[:20]} rep{rep}")
                    continue
                r = run_once(plat, q, key)
                rec = {"platform": plat, "query": q, "rep": rep, "ts": datetime.now().isoformat(timespec="seconds")}
                if r.get("ok"):
                    asmt = assess(r["content"])
                    doms = sorted({domain_of(u) for u in r["urls"]} - {""})
                    rec.update({"ok": True, "secs": r["secs"], "cites": r["cites"],
                                "domains": doms, "content": r["content"], "urls": r["urls"],
                                "sites": r["sites"], **asmt})
                    flag = "CONTAM" if asmt["contaminated"] else ("WRONGENT" if asmt["wrong_entity"] else "")
                    print(f"[OK]   {plat:8s} {q[:20]:22s} rep{rep} {r['secs']:5.1f}s "
                          f"chars={asmt['chars']:5d} cites={r['cites']:3d} "
                          f"mention={asmt['mentions_brand']} {flag}")
                else:
                    rec.update({"ok": False, "stage": r.get("stage"), "resp": r.get("resp")})
                    print(f"[FAIL] {plat:8s} {q[:20]:22s} rep{rep} {r.get('stage')} {str(r.get('resp'))[:100]}")
                fout_jl.write(json.dumps(rec, ensure_ascii=False) + "\n")
                fout_jl.flush()
    fout_jl.close()

    rows = [json.loads(l) for l in open(jl, encoding="utf-8")]
    summ = {}
    for plat in plats:
        pr = [x for x in rows if x["platform"] == plat]
        ok = [x for x in pr if x.get("ok")]
        hit = [x for x in ok if x.get("mentions_brand")]
        contam = [x for x in ok if x.get("contaminated")]
        summ[plat] = {"calls": len(pr), "ok": len(ok), "mention": len(hit),
                      "rate": round(len(hit) / len(ok), 4) if ok else None,
                      "contaminated": len(contam),
                      "avg_chars": round(sum(x["chars"] for x in ok) / len(ok), 0) if ok else 0,
                      "cites": sum(x.get("cites", 0) for x in ok),
                      "domains_top": sorted({d for x in ok for d in x.get("domains", [])})}
        s = summ[plat]
        print(f"[SUM] {plat:8s} ok={s['ok']}/{s['calls']} mention={s['mention']}/{s['ok']} "
              f"rate={s['rate']} contam={s['contaminated']} cites={s['cites']}")
    json.dump({"ts": datetime.now().strftime("%Y%m%d_%H%M%S"), "platforms": plats,
               "summary": summ, "n_rows": len(rows)},
              open(a.out, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print(f"[SAVED] {a.out}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
