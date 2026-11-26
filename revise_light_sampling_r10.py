from pathlib import Path
import shutil
from docx import Document

BASE = Path(r"E:\geo\GEO合同标准版")
TARGET_LABEL = "启动/季度每题每平台有效答案 R"
FILES = [
    (
        BASE / "GEO合同配套附件与执行模板（标准版）.docx",
        BASE / "GEO合同配套附件与执行模板（标准版）R10修订版.docx",
        BASE / "GEO合同配套附件与执行模板（标准版）R5原件备份.docx",
    ),
    (
        BASE / "GEO合同易读优化版V2.0" / "GEO监测技术口径V2.0.docx",
        BASE / "GEO合同易读优化版V2.0" / "GEO监测技术口径V2.0-R10修订版.docx",
        BASE / "GEO合同易读优化版V2.0" / "GEO监测技术口径V2.0-R5原件备份.docx",
    ),
]


def iter_paragraphs(document):
    yield from document.paragraphs
    for table in document.tables:
        for row in table.rows:
            for cell in row.cells:
                yield from cell.paragraphs


def replace_in_paragraph(paragraph, old, new):
    if old not in paragraph.text:
        return False
    for run in paragraph.runs:
        if old in run.text:
            run.text = run.text.replace(old, new)
            return True
    raise RuntimeError(f"目标文本跨 run，需保留格式单独处理：{paragraph.text}")


def revise(source, revised, backup):
    if not backup.exists():
        shutil.copy2(source, backup)
    document = Document(source)
    matches = []
    for table_index, table in enumerate(document.tables):
        for row_index, row in enumerate(table.rows):
            cells = row.cells
            if cells and cells[0].text.strip() == TARGET_LABEL:
                matches.append((table_index, row_index, cells))
    assert len(matches) == 1, (source, len(matches))
    table_index, row_index, cells = matches[0]
    assert [cell.text.strip() for cell in cells[1:4]] == ["5", "10", "10"], [
        cell.text for cell in cells
    ]
    paragraph = cells[1].paragraphs[0]
    assert replace_in_paragraph(paragraph, "5", "10"), paragraph.text
    document.save(revised)
    print(f"REVISED: {revised}")
    print(f"  target=table[{table_index}].row[{row_index}].light R 5 -> 10")
    print(f"  backup={backup}")


for source, revised, backup in FILES:
    revise(source, revised, backup)
