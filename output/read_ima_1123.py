"""Read the IMA 11.23 folder Office files and write a UTF-8 text dump for review."""
from pathlib import Path

from docx import Document
from openpyxl import load_workbook

CACHE = Path(r"E:\geo\.ima-cache")
OUT = Path(r"E:\geo\output\ima_1123_dump.txt")

lines = []


def w(s=""):
    lines.append(str(s))


def dump_docx(path: Path, max_paras: int = 500):
    w("=" * 100)
    w(f"FILE: {path.name}")
    w("=" * 100)
    doc = Document(str(path))
    w(f"[paragraphs] total={len(doc.paragraphs)}  [tables] total={len(doc.tables)}")
    shown = 0
    for p in doc.paragraphs:
        t = p.text.strip().replace("\xa0", " ")
        if not t:
            continue
        style = p.style.name if p.style is not None else ""
        if style.lower().startswith("heading") or style in ("Title", "Subtitle"):
            w(f"\n### [{style}] {t}")
        else:
            w(f"- {t}")
        shown += 1
        if shown >= max_paras:
            w("... (paragraph output truncated)")
            break
    for i, tbl in enumerate(doc.tables):
        w(f"\n--- TABLE {i+1} ({len(tbl.rows)}x{len(tbl.columns)}) ---")
        for r, row in enumerate(tbl.rows):
            cells = [c.text.strip().replace("\n", " / ").replace("\xa0", " ") for c in row.cells]
            w(" | ".join(cells))
            if r > 150:
                w("... (row output truncated)")
                break
    w()


def dump_xlsx(path: Path, max_rows: int = 400):
    w("=" * 100)
    w(f"FILE: {path.name}")
    w("=" * 100)
    wb = load_workbook(str(path), data_only=True, read_only=True)
    w(f"[sheets] {wb.sheetnames}")
    for ws in wb.worksheets:
        w(f"\n--- SHEET: {ws.title}  dims={ws.max_row}x{ws.max_column} ---")
        for i, row in enumerate(ws.iter_rows(values_only=True)):
            vals = ["" if v is None else str(v).replace("\n", " / ").replace("\xa0", " ") for v in row]
            if not any(vals):
                continue
            w(" | ".join(vals))
            if i >= max_rows:
                w("... (row output truncated)")
                break
    w()


if __name__ == "__main__":
    for name in ("geo大模型企业号注册流程.docx",):
        p = CACHE / name
        if p.exists():
            dump_docx(p)
        else:
            w(f"[MISSING] {p}")
    p = CACHE / "山东斯宝乐思生物科技发展有限公司｜企业GEO标准介绍（全AI平台适配版）.docx"
    if p.exists():
        dump_docx(p)
    else:
        w(f"[MISSING] {p}")
    p = CACHE / "AI大模型资料汇总表.xlsx"
    if p.exists():
        dump_xlsx(p)
    else:
        w(f"[MISSING] {p}")
    OUT.parent.mkdir(parents=True, exist_ok=True)
    OUT.write_text("\n".join(lines), encoding="utf-8")
    print(f"OK wrote {OUT} lines={len(lines)} chars={sum(len(x) for x in lines)}")
