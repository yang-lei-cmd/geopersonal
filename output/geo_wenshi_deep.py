#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
成都问石传媒 · GEO 基线深度分析
在 raw_*.json 之上补三层判断：
  1) 品牌向是否「实质性作答」（不是回显品牌名，也不是「未找到相关信息」）
  2) 品牌向回答里负面证据占比（欠薪/社保/被执行/避雷/投诉…）
  3) 需求向 0 举荐的归因（AI 举荐了谁）
"""
import sys, json, glob, re
from pathlib import Path
from collections import Counter

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

OUT = Path(r"E:\geo\output\geo_wenshi")
ALIASES = ["问石传媒", "成都问石传媒", "问石文化", "问石"]

NEG_TOKENS = [
    "欠薪", "拖欠", "社保", "被执行人", "避雷", "投诉", "差评", "仲裁",
    "劳动", "裁员", "官司", "诉讼", "失信", "风险", "不规范", "纠纷",
    "未缴纳", "扣留", "跑路", "坑", "骗",
]

# 空答特征
EMPTY_MARKS = ["未找到相关信息", "没有找到相关信息", "无法确认", "没有公开信息", "查不到"]


def load_latest():
    files = sorted(glob.glob(str(OUT / "raw_*.json")))
    if not files:
        raise SystemExit("no raw json")
    return Path(files[-1])


def is_empty_answer(t: str) -> bool:
    if not t or len(t) < 120:
        return True
    return any(m in t[:300] for m in EMPTY_MARKS)


def neg_hits(t: str):
    return [w for w in NEG_TOKENS if w in t]


def company_names(t: str):
    """抽出回答里出现的公司名（用于看 AI 举荐了谁）"""
    pat = re.compile(r"[（(]?([\u4e00-\u9fa5A-Za-z0-9·（）()]{2,20}(?:有限公司|有限责任公司|集团|工作室|机构))")
    names = pat.findall(t or "")
    c = Counter(n.strip("（）()") for n in names)
    return [n for n, _ in c.most_common(12)]


def main():
    raw_path = load_latest()
    data = json.loads(raw_path.read_text(encoding="utf-8"))
    rows = data["rows"]

    print("=" * 74)
    print(f"深度分析：{data['summary']['brand']}   源文件 {raw_path.name}")
    print("=" * 74)

    branded = [r for r in rows if r["kind"] == "branded"]
    nonbranded = [r for r in rows if r["kind"] != "branded"]

    # ---------- 1. 品牌向：实质性作答 ----------
    print("\n【1】品牌向：AI 是否真的答得出「你是谁」")
    subst = {"redfox": 0, "ds": 0}
    for r in branded:
        rf = (r["redfox"].get("content") or "") if r["redfox"].get("ok") else ""
        ds = ((r.get("deepseek_official") or {}).get("answer") or "")
        if not is_empty_answer(rf):
            subst["redfox"] += 1
        if not is_empty_answer(ds):
            subst["ds"] += 1
        print(f"  · {r['query']}")
        print(f"      REDFOX  实质作答={not is_empty_answer(rf)}  长度={len(rf)}")
        print(f"      DS官方  实质作答={not is_empty_answer(ds)}  长度={len(ds)}")
    print(f"  → 实质作答率：REDFOX {subst['redfox']}/{len(branded)}，DS官方 {subst['ds']}/{len(branded)}")

    # ---------- 2. 品牌向：负面证据 ----------
    print("\n【2】品牌向：回答里有多少是负面/风险类证据")
    neg_stat = {"redfox": [], "ds": []}
    for r in branded:
        rf = (r["redfox"].get("content") or "") if r["redfox"].get("ok") else ""
        ds = ((r.get("deepseek_official") or {}).get("answer") or "")
        neg_stat["redfox"].append(neg_hits(rf))
        neg_stat["ds"].append(neg_hits(ds))
        print(f"  · {r['query']}")
        print(f"      REDFOX  负面词 {len(neg_hits(rf))} 个: {neg_hits(rf)}")
        print(f"      DS官方  负面词 {len(neg_hits(ds))} 个: {neg_hits(ds)}")
    rf_rate = sum(1 for h in neg_stat["redfox"] if h) / len(branded) * 100
    ds_rate = sum(1 for h in neg_stat["ds"] if h) / len(branded) * 100
    print(f"  → 回答含负面证据的比例：REDFOX {rf_rate:.0f}%，DS官方 {ds_rate:.0f}%")

    # ---------- 3. 需求向：AI 举荐了谁 ----------
    print("\n【3】需求向：AI 把位置给了谁（问石缺席）")
    winner = Counter()
    for r in nonbranded:
        rf = (r["redfox"].get("content") or "") if r["redfox"].get("ok") else ""
        ds = ((r.get("deepseek_official") or {}).get("answer") or "")
        names = set(company_names(rf) + company_names(ds))
        for n in names:
            winner[n] += 1
        print(f"  · {r['query']}")
        print(f"      出现主体: {list(names)[:8]}")
    print("\n  → 被 AI 反复点名的机构（Top 12）：")
    for n, c in winner.most_common(12):
        print(f"      {c} 次  {n}")

    # ---------- 4. 引用来源画像 ----------
    print("\n【4】引用来源画像（品牌向 vs 需求向）")
    for label, group in (("品牌向", branded), ("需求向", nonbranded)):
        doms = Counter()
        for r in group:
            rf = r["redfox"].get("citations") or []
            ds = ((r.get("deepseek_official") or {}).get("search_results") or [])
            for c in rf:
                u = c.get("url") or ""
                m = re.match(r"https?://([^/]+)", u)
                if m:
                    doms[m.group(1).lower()] += 1
            for x in ds:
                u = x.get("url") or ""
                m = re.match(r"https?://([^/]+)", u)
                if m:
                    doms[m.group(1).lower()] += 1
        print(f"  {label} Top 域名: {doms.most_common(10)}")

    # ---------- 落盘 ----------
    result = {
        "raw_file": raw_path.name,
        "branded_substantive": {
            "redfox": f"{subst['redfox']}/{len(branded)}",
            "deepseek_official": f"{subst['ds']}/{len(branded)}",
        },
        "branded_negative_rate": {
            "redfox_pct": round(rf_rate, 1),
            "deepseek_official_pct": round(ds_rate, 1),
        },
        "negative_tokens_detail": neg_stat,
        "nonbranded_winners": winner.most_common(20),
    }
    p = OUT / raw_path.name.replace("raw_", "deep_").replace(".json", ".json")
    p.write_text(json.dumps(result, ensure_ascii=False, indent=2), encoding="utf-8")
    print(f"\n[OK] 深度分析已落盘: {p}")


if __name__ == "__main__":
    main()
