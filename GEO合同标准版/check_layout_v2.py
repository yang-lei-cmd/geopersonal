"""程序化排版校验：字体、表格结构、列宽、单元格溢出风险、页面设置。"""
import sys
from pathlib import Path

try:
    sys.stdout.reconfigure(encoding="utf-8", errors="replace")
except Exception:
    pass

from docx import Document
from docx.shared import Cm

OUT = Path(r"E:\geo\GEO合同标准版\GEO合同易读优化版V2.0")
FILES = [
    "GEO内容与搜索优化服务合同（简明版）V2.0.docx",
    "GEO客户附件与填写指南V2.0.docx",
    "GEO监测技术口径V2.0.docx",
    "GEO合同使用与风险提示V2.0.docx",
]

# A4 纵向可用正文宽度 = 21 - 2.2 - 2.0 = 16.8cm
USABLE_CM = 16.8
# 单行中文正文字号 10.5pt 约每字符 0.37cm
CHAR_CM = 0.37
# 单元格两侧留白合计约 0.35cm
CELL_PAD_CM = 0.35

issues = []

for fname in FILES:
    fp = OUT / fname
    d = Document(fp)
    print("=" * 76)
    print(fname)
    print("=" * 76)

    sec = d.sections[0]
    usable = (sec.page_width - sec.left_margin - sec.right_margin) / 360000
    print(f"  页面 {sec.page_width/360000:.1f}x{sec.page_height/360000:.1f}cm | "
          f"边距 上{sec.top_margin/360000:.1f} 下{sec.bottom_margin/360000:.1f} "
          f"左{sec.left_margin/360000:.1f} 右{sec.right_margin/360000:.1f} | "
          f"可用宽 {usable:.2f}cm")

    # 字体检查
    font_issues = 0
    no_eastasia = 0
    for p in d.paragraphs:
        for r in p.runs:
            if r.font.name is None:
                font_issues += 1
    for t in d.tables:
        for row in t.rows:
            for c in row.cells:
                for p in c.paragraphs:
                    for r in p.runs:
                        if r.font.name is None:
                            font_issues += 1
    print(f"  字体未显式指定的 run: {font_issues}")
    if font_issues > 0:
        issues.append(f"{fname}: {font_issues} 个 run 未指定字体（中文可能回退）")

    # 表格列宽合计
    print(f"  表格数 {len(d.tables)}")
    over = 0
    for ti, t in enumerate(d.tables):
        widths = []
        for c in t.rows[0].cells:
            w = c.width
            widths.append((w / 360000) if w else 0)
        total = sum(widths)
        ncols = len(t.columns)
        # 单列宽度超限时，检查最长单元格文本所需行数
        risk = []
        for ci, c in enumerate(t.rows[0].cells):
            w = widths[ci] if ci < len(widths) else 0
            if w <= 0:
                continue
            maxlen = 0
            for row in t.rows[1:]:
                if ci < len(row.cells):
                    maxlen = max(maxlen, len(row.cells[ci].text))
            if maxlen:
                chars_per_line = max(1, int((w - CELL_PAD_CM) / CHAR_CM))
                lines = maxlen / chars_per_line
                if lines > 6:
                    risk.append((ci, round(w, 1), maxlen, round(lines, 1)))
        flag = ""
        if total > usable + 0.15:
            over += 1
            flag = f"  <-- 超出正文宽 {total-usable:+.2f}cm"
            issues.append(f"{fname} 表{ti}: 列宽合计 {total:.2f}cm 超出 {usable:.2f}cm")
        if risk:
            issues.append(f"{fname} 表{ti}: 高风险长文本列 {risk}")
        print(f"    表{ti:2d}: {ncols}列 合计{total:5.2f}cm{flag}"
              + (f" | 长文本列{risk}" if risk else ""))

    # 标题层级
    h_levels = {}
    for p in d.paragraphs:
        if p.style.name.startswith("Heading"):
            lvl = int(p.style.name.replace("Heading ", "") or 1)
            h_levels[lvl] = h_levels.get(lvl, 0) + 1
    print(f"  标题层级分布: {dict(sorted(h_levels.items()))}")

    # 空段落过多检查
    empty = sum(1 for p in d.paragraphs if not p.text.strip())
    print(f"  空段落 {empty}/{len(d.paragraphs)}")

print("\n" + "=" * 76)
print(f"排版校验结论：{len(issues)} 项")
print("=" * 76)
for i in issues:
    print("  [!!] " + i)
if not issues:
    print("  [OK] 未发现结构性排版问题")
