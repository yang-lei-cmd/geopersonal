# -*- coding: utf-8 -*-
"""把 GEO 三维提升方案 MD 转成印刷级 HTML / PDF。
本机无 markdown 模块，手写一个够用的转换器（标题/表格/列表/引用/粗体/行内代码）。
"""
import re
import sys
from pathlib import Path

BASE = Path(r"E:\geo\output\geo_upgrade_2026-11")
MD = BASE / "GEO项目三维提升方案_v1.md"
HTML = BASE / "GEO项目三维提升方案_v1.html"
PDF = BASE / "GEO项目三维提升方案_v1.pdf"


def inline(text: str) -> str:
    """行内元素：先 code 后 bold，避免 ** 与 ` 互相破坏。"""
    parts = re.split(r"(`[^`]+`)", text)
    out = []
    for part in parts:
        if part.startswith("`") and part.endswith("`") and len(part) > 2:
            out.append("<code>" + esc(part[1:-1]) + "</code>")
        else:
            s = esc(part)
            s = re.sub(r"\*\*([^*]+)\*\*", r"<strong>\1</strong>", s)
            s = re.sub(r"(?<!\*)\*([^*]+)\*(?!\*)", r"<em>\1</em>", s)
            out.append(s)
    return "".join(out)


def esc(text: str) -> str:
    return (
        text.replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
    )


def split_row(line: str):
    line = line.strip()
    if line.startswith("|"):
        line = line[1:]
    if line.endswith("|"):
        line = line[:-1]
    return [c.strip() for c in line.split("|")]


def is_sep(line: str) -> bool:
    return bool(re.match(r"^\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?$", line.strip()))


def convert(md: str) -> str:
    lines = md.split("\n")
    html = []
    i = 0
    n = len(lines)
    para = []

    def flush_para():
        if para:
            html.append("<p>" + inline(" ".join(para)) + "</p>")
            para.clear()

    while i < n:
        line = lines[i]
        stripped = line.strip()

        # 空行
        if not stripped:
            flush_para()
            i += 1
            continue

        # 分隔线
        if re.match(r"^-{3,}$", stripped):
            flush_para()
            html.append('<hr class="rule">')
            i += 1
            continue

        # 标题
        m = re.match(r"^(#{1,4})\s+(.*)$", stripped)
        if m:
            flush_para()
            level = len(m.group(1))
            text = inline(m.group(2))
            cls = f"h{level}"
            html.append(f'<h{level} class="{cls}">{text}</h{level}>')
            i += 1
            continue

        # 表格
        if stripped.startswith("|") and i + 1 < n and is_sep(lines[i + 1]):
            flush_para()
            header = split_row(lines[i])
            i += 2
            rows = []
            while i < n and lines[i].strip().startswith("|"):
                rows.append(split_row(lines[i]))
                i += 1
            t = ['<table class="grid">', "<thead><tr>"]
            for cell in header:
                t.append("<th>" + inline(cell) + "</th>")
            t.append("</tr></thead><tbody>")
            for row in rows:
                t.append("<tr>")
                for cell in row:
                    t.append("<td>" + inline(cell) + "</td>")
                t.append("</tr>")
            t.append("</tbody></table>")
            html.append("".join(t))
            continue

        # 引用块
        if stripped.startswith(">"):
            flush_para()
            buf = []
            while i < n and lines[i].strip().startswith(">"):
                buf.append(lines[i].strip().lstrip(">").strip())
                i += 1
            cls = "note warn" if "⚠" in " ".join(buf) else "note"
            html.append(
                f'<div class="{cls}">' + inline(" ".join(x for x in buf if x)) + "</div>"
            )
            continue

        # 无序列表
        if re.match(r"^[-*]\s+", stripped):
            flush_para()
            items = []
            while i < n and re.match(r"^[-*]\s+", lines[i].strip()):
                items.append(re.sub(r"^[-*]\s+", "", lines[i].strip()))
                i += 1
            html.append("<ul>" + "".join("<li>" + inline(x) + "</li>" for x in items) + "</ul>")
            continue

        # 有序列表
        if re.match(r"^\d+\.\s+", stripped):
            flush_para()
            items = []
            while i < n and re.match(r"^\d+\.\s+", lines[i].strip()):
                items.append(re.sub(r"^\d+\.\s+", "", lines[i].strip()))
                i += 1
            html.append("<ol>" + "".join("<li>" + inline(x) + "</li>" for x in items) + "</ol>")
            continue

        # 普通段落
        para.append(stripped)
        i += 1

    flush_para()
    return "\n".join(html)


CSS = """
@page { size: A4; margin: 15mm 13mm 15mm 13mm; }
* { box-sizing: border-box; }
body {
  font-family: "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif;
  font-size: 10.2pt; line-height: 1.72; color: #1f2937; margin: 0;
  -webkit-font-smoothing: antialiased;
}
.wrap { max-width: 100%; }
h1.h1 {
  font-size: 19pt; color: #0f2a4d; margin: 26px 0 10px; padding-bottom: 8px;
  border-bottom: 3px solid #1a3f6f; letter-spacing: .5px; page-break-after: avoid;
}
h1.h1:first-child { margin-top: 0; }
h2.h2 {
  font-size: 14.5pt; color: #10233d; margin: 24px 0 8px; padding-left: 10px;
  border-left: 5px solid #2563eb; page-break-after: avoid;
}
h3.h3 {
  font-size: 11.8pt; color: #1a3f6f; margin: 17px 0 6px; page-break-after: avoid;
}
h4.h4 { font-size: 10.6pt; color: #334155; margin: 12px 0 4px; page-break-after: avoid; }
p { margin: 6px 0; text-align: justify; }
strong { color: #0f2a4d; font-weight: 700; }
em { color: #475569; font-style: normal; }
code {
  font-family: "Cascadia Mono", Consolas, monospace; font-size: 8.9pt;
  background: #eef2f7; color: #1e3a5f; padding: 1px 5px; border-radius: 3px;
  word-break: break-all;
}
ul, ol { margin: 6px 0 6px 0; padding-left: 22px; }
li { margin: 3px 0; }
hr.rule { border: 0; border-top: 1px solid #dbe3ee; margin: 20px 0; }
table.grid {
  width: 100%; border-collapse: collapse; margin: 10px 0 14px;
  font-size: 8.9pt; page-break-inside: avoid;
}
table.grid th {
  background: #1a3f6f; color: #fff; font-weight: 600; text-align: left;
  padding: 7px 8px; border: 1px solid #1a3f6f; vertical-align: top;
}
table.grid td {
  padding: 6px 8px; border: 1px solid #d7e0ec; vertical-align: top; line-height: 1.6;
}
table.grid tbody tr:nth-child(even) { background: #f6f9fd; }
table.grid code { font-size: 8.2pt; background: #e8eef6; }
.note {
  background: #f4f8fd; border-left: 4px solid #2563eb; padding: 9px 13px;
  margin: 11px 0; font-size: 9.6pt; color: #22334a; border-radius: 0 4px 4px 0;
  page-break-inside: avoid;
}
.note.warn { background: #fff7ed; border-left-color: #ea580c; color: #7c2d12; }
.footer {
  margin-top: 28px; padding-top: 10px; border-top: 1px solid #dbe3ee;
  font-size: 8.4pt; color: #94a3b8; text-align: center;
}
"""

HTML_TPL = """<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="utf-8">
<title>GEO 项目三维提升方案</title>
<style>{css}</style></head>
<body><div class="wrap">{body}
<div class="footer">GEO 项目三维提升方案 v1.0 ｜ 2026-11-27 ｜ 成都问石 · 内部编制</div>
</div></body></html>"""


def main():
    md = MD.read_text(encoding="utf-8")
    body = convert(md)
    html = HTML_TPL.format(css=CSS, body=body)
    HTML.write_text(html, encoding="utf-8")
    print("HTML ->", HTML, f"{HTML.stat().st_size:,} B")

    from playwright.sync_api import sync_playwright

    def launch(p):
        """本机 ms-playwright 的 headless_shell 可能缺失，逐级回退到系统 Chrome/Edge。"""
        errors = []
        for kwargs in ({}, {"channel": "chrome"}, {"channel": "msedge"}):
            try:
                return p.chromium.launch(**kwargs)
            except Exception as exc:  # noqa: BLE001
                errors.append(f"{kwargs or 'default'}: {type(exc).__name__}")
        raise RuntimeError("无可用浏览器：" + "; ".join(errors))

    with sync_playwright() as p:
        browser = launch(p)
        page = browser.new_page(viewport={"width": 1240, "height": 1754})
        page.goto(HTML.as_uri(), wait_until="load")
        page.emulate_media(media="print")
        page.pdf(
            path=str(PDF),
            format="A4",
            print_background=True,
            margin={"top": "15mm", "bottom": "15mm", "left": "13mm", "right": "13mm"},
            display_header_footer=True,
            header_template="<div></div>",
            footer_template=(
                '<div style="width:100%;font-size:8px;color:#9aa8bb;'
                'font-family:sans-serif;padding:0 13mm;display:flex;'
                'justify-content:space-between;align-items:center;">'
                "<span>GEO 项目三维提升方案 v1.0</span>"
                '<span>第 <span class="pageNumber"></span> / <span class="totalPages"></span> 页</span></div>'
            ),
        )
        browser.close()
    print("PDF  ->", PDF, f"{PDF.stat().st_size:,} B")

    import pymupdf
    doc = pymupdf.open(str(PDF))
    print(f"PDF 页数: {doc.page_count}")
    r = doc[0].rect
    print(f"页面尺寸: {r.width:.0f} x {r.height:.0f} pt = {r.width/72*25.4:.0f} x {r.height/72*25.4:.0f} mm")


if __name__ == "__main__":
    main()
