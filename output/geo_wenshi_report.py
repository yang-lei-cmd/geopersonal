#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""
把 geo_wenshi/raw_*.json 渲染成可直接给客户看的 Markdown 报告 + HTML 概览
用法: python geo_wenshi_report.py [raw_xxx.json]
"""
import sys, json, glob
from datetime import datetime
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

OUT = Path(r"E:\geo\output\geo_wenshi")


def pick_raw():
    if len(sys.argv) > 1:
        return Path(sys.argv[1])
    files = sorted(glob.glob(str(OUT / "raw_*.json")))
    if not files:
        raise SystemExit("找不到 raw_*.json，请先跑 geo_parity_wenshi.py")
    return Path(files[-1])


def pct(v):
    return "—" if v is None else f"{v}%"


def main():
    raw_path = pick_raw()
    data = json.loads(raw_path.read_text(encoding="utf-8"))
    s = data["summary"]
    rows = data["rows"]

    L = []
    A = L.append
    A(f"# {s['brand']} · AI 可见度基线报告（首测）")
    A("")
    A(f"- 生成时间：{s['generated_at']}")
    A(f"- 查询数：{s['query_count']}（品牌向 3 + 需求向 7）")
    A(f"- 品牌别名：{'、'.join(s['aliases'])}")
    A("")
    A("## 一、核心结论")
    A("")
    A("| 指标 | REDFOX（聚合·DeepSeek通道） | DeepSeek 官方（Search+Chat） |")
    A("|---|---|---|")
    A(f"| 有效查询数 | {s['redfox']['ok_count']} | {s['deepseek_official']['ok_count']} |")
    A(f"| 总提及率（10 问） | {pct(s['redfox']['mention_rate_all'])} | {pct(s['deepseek_official']['mention_rate_all'])} |")
    A(f"| 品牌向提及率（3 问） | {pct(s['redfox']['mention_rate_branded'])} | {pct(s['deepseek_official']['mention_rate_branded'])} |")
    A(f"| 需求向提及率（7 问） | {pct(s['redfox']['mention_rate_nonbranded'])} | {pct(s['deepseek_official']['mention_rate_nonbranded'])} |")
    A(f"| 品牌向首段命中率 | {pct(s['redfox']['first200_rate_branded'])} | {pct(s['deepseek_official']['first200_rate_branded'])} |")
    A(f"| 引用总条数 | {s['redfox']['total_citations']} | {s['deepseek_official']['total_citations']} |")
    A(f"| 引用来源重叠度（Jaccard） | \\multicolumn | {s.get('avg_citation_overlap')} |")
    A("")
    A("> 口径说明：")
    A("> - **品牌向提及率** = AI 被直接问「问石是谁」时答得出品牌的比例，测的是**AI 知不知道你**。")
    A("> - **需求向提及率** = AI 被问「成都品牌营销公司推荐」时主动列出问石的比例，测的是**AI 会不会举荐你**。")
    A("> - 两者必须并列看。品牌向高、需求向低，说明只有「知道」没有「推荐」，这是最典型的 GEO 缺口。")
    A("> - 引用重叠度衡量两家数据源是否可互换；低于 30% 时不可用一方替代另一方做交付数字。")
    A("")
    A("## 二、逐条明细")
    A("")
    for r in rows:
        rf = r.get("redfox") or {}
        rfm = r.get("redfox_metrics") or {}
        ds = r.get("deepseek_official") or {}
        dsm = ds.get("metrics") or {}
        A(f"### {r['index']}. {r['query']}")
        A("")
        A(f"- 类型：`{r['kind']}`")
        if rf.get("ok"):
            A(f"- REDFOX：提及 **{'是' if rfm.get('mentioned') else '否'}**"
              f"{'（' + '/'.join(rfm.get('aliases') or []) + '）' if rfm.get('aliases') else ''}"
              f"，首现位置 {rfm.get('first_pos')}，回答 {rfm.get('answer_len')} 字，引用 {rfm.get('citation_count')} 条")
            if rfm.get("domains"):
                A(f"  - 引用域名：{'、'.join(rfm['domains'][:12])}")
        else:
            A(f"- REDFOX：调用失败 `{rf.get('error')}`")
        if ds.get("ok"):
            A(f"- DeepSeek 官方：提及 **{'是' if dsm.get('mentioned') else '否'}**"
              f"{'（' + '/'.join(dsm.get('aliases') or []) + '）' if dsm.get('aliases') else ''}"
              f"，首现位置 {dsm.get('first_pos')}，回答 {dsm.get('answer_len')} 字，检索 {dsm.get('citation_count')} 条")
            if dsm.get("domains"):
                A(f"  - 检索域名：{'、'.join(dsm['domains'][:12])}")
            if ds.get("overlap_vs_redfox") is not None:
                A(f"  - 与 REDFOX 引用重叠度：**{ds['overlap_vs_redfox']}**")
        else:
            A(f"- DeepSeek 官方：调用失败 `{ds.get('error')}`")
        A("")

    A("## 三、给客户的解释口径（可直接照读）")
    A("")
    A("1. 本报告测的是**模型层可见度**，不是「你打开豆包 App 一定看到的样子」。App 有推荐位、有地域、有账号画像，API 拿不到那些。")
    A("2. 我们只报能复测的数字：同一批问句、同一批平台、同样的采样次数，任何人可以重跑一次核对。")
    A("3. **提及 ≠ 推荐 ≠ 排序 ≠ 询盘**。被提到只是第一步，进前三、被列为首选、带来咨询，是三件不同的事，分别要单独的证据。")
    A("4. 本轮为**首测基线**，采样次数 1 次/问，只用于判断缺口方向，不作效果承诺依据；正式交付口径需 R=10（每题每平台 ≥10 次采样）。")
    A("")
    A(f"---")
    A(f"原始数据：`{raw_path.name}`（含每条问句的完整回答原文与引用 URL，可逐条复核）")

    md_path = OUT / raw_path.name.replace("raw_", "report_").replace(".json", ".md")
    md_path.write_text("\n".join(L), encoding="utf-8")
    print(f"[OK] 报告已生成: {md_path}")
    return md_path


if __name__ == "__main__":
    main()
