"""Dump the converted GEO contract docx to a UTF-8 text file."""
from pathlib import Path

from docx import Document

SRC = Path(r"C:\Users\linqi\.dsh\office-kit\outputs\session-3013058e09bcd9fde0108b64\537d69bd-e8c3-44a0-ba73-5b43a7945f3c\GEO优化站群委托合同通版.docx")
OUT = Path(r"E:\geo\output\ima_1123_contract_dump.txt")

lines = []
doc = Document(str(SRC))
lines.append(f"FILE: {SRC.name}")
lines.append(f"[paragraphs] total={len(doc.paragraphs)}  [tables] total={len(doc.tables)}")
for p in doc.paragraphs:
    t = p.text.strip().replace("\xa0", " ")
    if not t:
        continue
    style = p.style.name if p.style is not None else ""
    if style.lower().startswith("heading") or style in ("Title", "Subtitle"):
        lines.append(f"\n### [{style}] {t}")
    else:
        lines.append(f"- {t}")
for i, tbl in enumerate(doc.tables):
    lines.append(f"\n--- TABLE {i+1} ({len(tbl.rows)}x{len(tbl.columns)}) ---")
    for r, row in enumerate(tbl.rows):
        cells = [c.text.strip().replace("\n", " / ").replace("\xa0", " ") for c in row.cells]
        lines.append(" | ".join(cells))
        if r > 150:
            lines.append("... (row output truncated)")
            break
OUT.write_text("\n".join(lines), encoding="utf-8")
print(f"OK wrote {OUT} lines={len(lines)} chars={sum(len(x) for x in lines)}")
