# -*- coding: utf-8 -*-
"""单问句 × 5 平台，保存全文，检查「七家问石串台 + 负面」是否跨平台一致。"""
import sys, os, json, time, winreg
from datetime import datetime
import urllib.request as _url
import urllib.error as _urlerr

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

QUERY = "问石传媒怎么样"
BASE = "https://redfox.hk"
PLATFORMS = {
    "doubao":  ("/story/api/deepSearch/dbSubmit", "/story/api/deepSearch/dbResult"),
    "qianwen": ("/story/api/deepSearch/qwSubmit", "/story/api/deepSearch/qwResult"),
    "kimi":    ("/story/api/kimi/submit",         "/story/api/kimi/result"),
    "yuanbao": ("/story/api/deepSearch/ybSubmit", "/story/api/deepSearch/ybResult"),
    "baidu":   ("/story/api/deepSearch/bdSubmit", "/story/api/deepSearch/bdResult"),
}
TOK_ENTITY = ["南宁", "瑞丽", "杭州", "上海", "潮州", "永春", "凌蝶", "蔡旺林", "楼婷", "孟庆辉"]
TOK_NEG = ["欠薪", "拖欠", "社保", "仲裁", "被执行人", "避雷", "投诉", "差评", "未缴纳", "扣留", "风险", "劳动"]
TOK_SRC = ["天眼查", "麻辣社区", "58同城", "百度百科", "企查查", "爱企查"]


def get_key():
    k = os.getenv("REDFOX_API_KEY")
    if k:
        return k
    try:
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, "Environment") as h:
            return winreg.QueryValueEx(h, "REDFOX_API_KEY")[0]
    except Exception:
        return None


def post(path, body, key, timeout=90):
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


def run(plat, key, max_wait=240):
    sp, rp = PLATFORMS[plat]
    t0 = time.time()
    sc, sj = post(sp, {"inquiryText": QUERY}, key)
    task = ((sj.get("data") or {}).get("taskId") if isinstance(sj.get("data"), dict) else None) or sj.get("taskId")
    if not task:
        return {"ok": False, "resp": sj}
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
            urls = []
            for x in refs:
                if isinstance(x, dict):
                    urls.append(x.get("url") or x.get("link") or "")
            return {"ok": True, "secs": round(time.time() - t0, 1), "content": res.get("content") or "",
                    "cites": len(refs), "urls": [u for u in urls if u]}
        if st in ("failed", "error"):
            return {"ok": False, "resp": rj}
    return {"ok": False, "resp": "timeout"}


def main():
    key = get_key()
    if not key:
        print("[FAIL] no key"); return 2
    out = {"ts": datetime.now().strftime("%Y%m%d_%H%M%S"), "query": QUERY, "rows": []}
    for plat in PLATFORMS:
        r = run(plat, key)
        rec = {"platform": plat}
        if r.get("ok"):
            c = r["content"]
            ent = sorted({t for t in TOK_ENTITY if t in c})
            neg = sorted({t for t in TOK_NEG if t in c})
            src = sorted({t for t in TOK_SRC if t in c})
            doms = sorted({(".".join(u.split("/")[2].split(".")[-2:]) if "://" in u else "") for u in r["urls"]} - {""})
            rec.update({"ok": True, "secs": r["secs"], "chars": len(c), "cites": r["cites"],
                        "entity_tokens": ent, "neg_tokens": neg, "src_tokens": src,
                        "domains": doms, "content": c, "urls": r["urls"]})
            print(f"[OK]   {plat:8s} {r['secs']:5.1f}s chars={len(c):5d} cites={r['cites']:3d} "
                  f"串台={len(ent)} 负面={len(neg)} 源={len(src)} 域名={len(doms)}")
        else:
            rec.update({"ok": False, "resp": str(r.get("resp"))[:200]})
            print(f"[FAIL] {plat:8s} {rec['resp'][:100]}")
        out["rows"].append(rec)

    p = rf"E:\geo\output\geo_wenshi\neg_{out['ts']}.json"
    json.dump(out, open(p, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
    print(f"[SAVED] {p}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
