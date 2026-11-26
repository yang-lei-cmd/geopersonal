from pathlib import Path
import re
import sys
from docx import Document

try:
    sys.stdout.reconfigure(encoding="utf-8")
except Exception:
    pass

ROOT = Path(r"E:\geo")
RESEARCH = ROOT / ".spec-workflow" / "geo-business-consultant" / "research"
TARGET = "启动/季度每题每平台有效答案 R"
DOCS = [
    ROOT / "GEO合同标准版" / "GEO合同配套附件与执行模板（标准版）R10修订版.docx",
    ROOT / "GEO合同标准版" / "GEO合同易读优化版V2.0" / "GEO监测技术口径V2.0-R10修订版.docx",
]

for path in DOCS:
    doc = Document(path)
    matches = []
    for ti, table in enumerate(doc.tables):
        for ri, row in enumerate(table.rows):
            if row.cells and row.cells[0].text.strip() == TARGET:
                matches.append((ti, ri, [c.text.strip() for c in row.cells]))
    assert len(matches) == 1, (path, matches)
    ti, ri, values = matches[0]
    assert values[1:4] == ["10", "10", "10"], values
    print(f"DOCX PASS: {path.name} | table={ti} row={ri} | {values[:4]}")

scenarios = [
    ("轻量启动", 30, 1, 10, 300, 600),
    ("标准启动", 30, 2, 10, 600, 1200),
    ("增强启动", 30, 3, 10, 900, 1800),
    ("轻量月度", 10, 1, 3, 30, 60),
    ("标准月度", 10, 2, 3, 60, 120),
    ("增强月度", 15, 3, 3, 135, 270),
    ("争议复测", 3, 1, 30, 90, 180),
]
for name, q, p, r, expected_n, expected_tries in scenarios:
    n = q * p * r
    tries = 2 * n
    assert (n, tries) == (expected_n, expected_tries), (name, n, tries)
    print(f"FORMULA PASS: {name} | {q}×{p}×{r}=N{n} | 2N={tries}")

broken = []
link_count = 0
for md in RESEARCH.glob("*.md"):
    text = md.read_text(encoding="utf-8")
    for match in re.finditer(r"(?<!!)\[[^\]]+\]\(([^)]+)\)", text):
        target = match.group(1).split("#", 1)[0]
        if not target or re.match(r"^[a-zA-Z][a-zA-Z0-9+.-]*:", target):
            continue
        link_count += 1
        resolved = (md.parent / target).resolve()
        if not resolved.exists():
            broken.append((md.name, target, str(resolved)))
assert not broken, broken
print(f"LINK PASS: {link_count} local Markdown links | 0 broken")

for md in RESEARCH.glob("*.md"):
    text = md.read_text(encoding="utf-8")
    stale = re.findall(r"R=5|R＝5|待澄清|签前阻断|签前冲突|低值报价|轻量若统一", text)
    assert not stale, (md, stale)
print("RESEARCH PASS: no stale R=5 / pending-conflict wording")

print("ALL R10 CHECKS PASS")
