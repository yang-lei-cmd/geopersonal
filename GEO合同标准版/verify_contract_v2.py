"""校验 GEO 合同 V2.0 四件套：结构完整性 + 交叉引用一致性。"""
import re
import sys
from pathlib import Path

from docx import Document

# 强制 UTF-8 输出（Windows 控制台默认 GBK，无法输出 emoji 与部分符号）
try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    sys.stderr.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

OK = "[OK]"
NG = "[!!]"
WARN = "[??]"

OUT = Path(r"E:\geo\GEO合同标准版\GEO合同易读优化版V2.0")

FILES = {
    "主合同": "GEO内容与搜索优化服务合同（简明版）V2.0.docx",
    "客户附件": "GEO客户附件与填写指南V2.0.docx",
    "技术口径": "GEO监测技术口径V2.0.docx",
    "使用与风险提示": "GEO合同使用与风险提示V2.0.docx",
}


def doc_text(path):
    d = Document(path)
    parts = []
    for p in d.paragraphs:
        if p.text.strip():
            parts.append(p.text)
    for t in d.tables:
        for row in t.rows:
            for c in row.cells:
                if c.text.strip():
                    parts.append(c.text)
    return d, "\n".join(parts)


def main():
    errors = []
    warns = []
    docs = {}

    print("=" * 72)
    print("GEO 合同 V2.0 四件套校验")
    print("=" * 72)

    # 1. 存在性与结构
    for label, fname in FILES.items():
        fp = OUT / fname
        if not fp.exists():
            errors.append(f"[缺失] {label}: {fname}")
            continue
        d, txt = doc_text(fp)
        docs[label] = (d, txt, fp)
        heads = [p.text for p in d.paragraphs if p.style.name.startswith("Heading")]
        print(f"\n[{label}] {fname}")
        print(f"  段落 {len(d.paragraphs)} | 表格 {len(d.tables)} | 标题 {len(heads)} | 字符 {len(txt)}")
        if len(txt) < 2000:
            errors.append(f"[内容过少] {label} 仅 {len(txt)} 字符")
        if len(d.tables) < 3:
            errors.append(f"[表格过少] {label} 仅 {len(d.tables)} 个表")
        # 标题树
        for h in heads[:40]:
            print(f"    - {h}")
        if len(heads) > 40:
            print(f"    ... 另 {len(heads)-40} 个标题")

    if errors:
        print("\n【结构问题】")
        for e in errors:
            print("  " + e)

    # 2. 版本号一致性
    print("\n" + "=" * 72)
    print("版本号一致性")
    print("=" * 72)
    for label, (d, txt, fp) in docs.items():
        v2 = txt.count("V2.0")
        v1 = len(re.findall(r"标准版 V1\.0|V1\.0｜", txt))
        print(f"  {label}: V2.0 出现 {v2} 次, V1.0 残留 {v1} 次")
        if v1:
            warns.append(f"[版本残留] {label} 仍有 {v1} 处 V1.0 标记")
        if v2 < 3:
            errors.append(f"[版本标记不足] {label} V2.0 仅 {v2} 次")

    # 3. 主合同条款完整性
    print("\n" + "=" * 72)
    print("主合同条款完整性（V1.0 保护项逐条落地）")
    print("=" * 72)
    if "主合同" in docs:
        _, txt, _ = docs["主合同"]
        required = [
            ("服务边界三句话", "三句话读懂服务边界"),
            ("双方职责表", "甲方需要做"),
            ("启动条件", "启动条件"),
            ("费用与付款", "合同总金额、单价和付款节点"),
            ("广告档案三年", "不少于三年"),
            ("AI生成标识", "主动声明并使用平台标识功能"),
            ("特别行业暂停权", "有权暂停发布"),
            ("账号最小权限", "最小权限"),
            ("不共享主密码", "不要求甲方共享主密码"),
            ("验收四步", "确认或提问"),
            ("验收推定限制", "隐蔽缺陷"),
            ("知识产权权属", "著作财产权"),
            ("既有模板许可", "永久、全球、免许可费许可"),
            ("保密", "保密义务"),
            ("个人信息委托处理要素", "处理目的、期限、处理方式"),
            ("分包须书面同意", "分包须经甲方事先书面同意"),
            ("平台不可控", "第三方平台的抓取、索引、排序"),
            ("不可控不免除己责", "不因第三方平台变化而免除"),
            ("解除结算公式", "应退预付款"),
            ("不排除未履行责任", "不剥夺甲方依法享有的合同权利"),
            ("责任上限与例外", "累计赔偿责任以甲方就受影响服务已支付"),
            ("管辖与争议", "有管辖权的人民法院"),
            ("签署页", "签署前最后确认"),
        ]
        for name, needle in required:
            ok = needle in txt
            print(f"  {OK if ok else NG} {name}")
            if not ok:
                errors.append(f"[主合同缺项] {name} — 未找到「{needle}」")

    # 4. 附件一~六在主合同与客户附件中的一致性
    print("\n" + "=" * 72)
    print("附件编号与交叉引用一致性")
    print("=" * 72)
    annex_names = [
        "项目订单与报价单",
        "服务范围、排期与客户配合表",
        "账号权限与平台执行表",
        "内容、事实库与发布验收标准",
        "目标卡",
        "数据处理与退出交接",
    ]
    if "客户附件" in docs:
        _, ctxt, _ = docs["客户附件"]
        for i, nm in enumerate(annex_names, 1):
            ok = f"附件{'一二三四五六'[i-1]}" in ctxt and nm in ctxt
            print(f"  {OK if ok else NG} 附件{'一二三四五六'[i-1]}：{nm}")
            if not ok:
                errors.append(f"[客户附件缺项] 附件{'一二三四五六'[i-1]} {nm}")

    # 主合同引用的附件号是否都存在
    if "主合同" in docs and "客户附件" in docs:
        _, mtxt, _ = docs["主合同"]
        refs = set(re.findall(r"附件[一二三四五六]", mtxt))
        for r in sorted(refs):
            print(f"  主合同引用 {r} → 客户附件{'存在' if r in ctxt else '缺失'}")
            if r not in ctxt:
                errors.append(f"[交叉引用断裂] 主合同引用 {r}，客户附件无对应附件")

    # 5. 技术口径关键公式
    print("\n" + "=" * 72)
    print("技术口径公式与状态机")
    print("=" * 72)
    if "技术口径" in docs:
        _, ttxt, _ = docs["技术口径"]
        tech_required = [
            ("采样单元定义", "问题 ID ＋ 问题版本"),
            ("N=Q×P×R", "Q × 平台数 P × 每题重复数 R"),
            ("S/U/T/M 四态", "S 生成了可评估 AI 答案"),
            ("恒等式", "S ＋ U ＋ T ＋ M ＝ N"),
            ("监测执行率", "监测执行率 ＝"),
            ("宏平均", "问题等权宏平均"),
            ("零分母N/A", "分母为 0 时填 N/A"),
            ("品牌提及率", "品牌有效提及率"),
            ("官网引用率", "官网回答级引用率"),
            ("事实准确率", "品牌事实主张准确率"),
            ("引用支持率", "引用支持率"),
            ("问题集30题分类", "品牌与主体理解"),
            ("采样频次", "至少 10 个有效答案"),
            ("证据字段", "问题 ID、问题版本与完整原文"),
            ("标注复核比例", "随机复核 20%"),
            ("URL五档状态", "被 AI 引用"),
            ("目标卡零基线", "零基线"),
            ("未达六步", "数据质量复核"),
            ("套餐矩阵", "标准型（推荐）"),
            ("数据准入门禁T1-T12", "端到端验收测试"),
        ]
        for name, needle in tech_required:
            ok = needle in ttxt
            print(f"  {OK if ok else NG} {name}")
            if not ok:
                errors.append(f"[技术口径缺项] {name} — 未找到「{needle}」")

    # 6. 使用与风险提示关键节
    print("\n" + "=" * 72)
    print("使用与风险提示结构")
    print("=" * 72)
    if "使用与风险提示" in docs:
        _, utxt, _ = docs["使用与风险提示"]
        u_required = [
            ("四文件构成", "这套合同由四个文件组成"),
            ("客户五问", "客户只需要回答五个问题"),
            ("填写角色", "【乙方填写】"),
            ("重大利害条款", "重大利害关系条款"),
            ("可改与不可留空", "哪些可以改，哪些不能留空"),
            ("风险提示", "签约前风险提示"),
            ("服务范围风险", "服务范围风险"),
            ("效果承诺风险", "效果承诺风险"),
            ("合规风险", "合规风险"),
            ("数据安全风险", "数据与安全风险"),
            ("账号风险", "账号风险"),
            ("争议退出风险", "争议与退出风险"),
            ("二十问FAQ", "二十个问题"),
            ("使用性自检", "使用性自检"),
            ("检查表14项", "签约前检查表"),
            ("免责与限制", "使用限制与免责"),
            ("官方依据表", "民法典"),
        ]
        for name, needle in u_required:
            ok = needle in utxt
            print(f"  {OK if ok else NG} {name}")
            if not ok:
                errors.append(f"[使用提示缺项] {name} — 未找到「{needle}」")

    # 7. 关键禁止性表述（防止虚假承诺回流）
    print("\n" + "=" * 72)
    print("红线扫描：不应出现的表述")
    print("=" * 72)
    forbidden = [
        ("保证排名", "保证.{0,6}排名"),
        ("保证推荐", "保证.{0,6}推荐"),
        ("承诺提及率", "承诺.{0,6}提及率"),
        ("综合收录率", "综合收录率"),
        ("就绪度=提及率", "就绪度.{0,10}提及率.{0,4}等同"),
    ]
    for label, (d, txt, fp) in docs.items():
        for name, pat in forbidden:
            hits = re.findall(pat, txt)
            if hits:
                # 允许出现在「禁止/不得」语境中，逐一检查上下文
                bad = []
                for m in re.finditer(pat, txt):
                    ctx = txt[max(0, m.start() - 40):m.end() + 20]
                    if not re.search(r"不(保证|得|应|可)|禁止|不得|不构成|不代替|不混|不能", ctx):
                        bad.append(ctx.replace("\n", " "))
                if bad:
                    warns.append(f"[红线表述] {label}「{name}」: {bad[:2]}")
                    print(f"  {WARN} {label} / {name}: {len(bad)} 处需人工确认")
                else:
                    print(f"  {OK} {label} / {name}: 仅出现在禁止性语境")

    # 8. 汇总
    print("\n" + "=" * 72)
    print(f"结论：{len(errors)} 个错误，{len(warns)} 个待确认")
    print("=" * 72)
    for e in errors:
        print("  " + NG + " " + e)
    for w in warns:
        print("  " + WARN + "  " + w)
    return 1 if errors else 0


if __name__ == "__main__":
    sys.exit(main())
