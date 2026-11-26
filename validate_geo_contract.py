from pathlib import Path
from docx import Document

files = [
    Path(r"E:\geo\GEO合同标准版\GEO内容与搜索优化服务合同（标准版）.docx"),
    Path(r"E:\geo\GEO合同标准版\GEO合同配套附件与执行模板（标准版）.docx"),
]
required_main = [
    "GEO 内容与搜索优化服务合同",
    "第一条",
    "第五条",
    "第七条",
    "第九条",
    "第十条",
    "第十一条",
    "第十三条",
    "签署页",
    "不自动产生退款",
    "不免除",
    "不少于三年",
    "生成合成内容",
    "平台不可控",
]
required_pack = [
    "附件一",
    "附件二",
    "附件三",
    "附件四",
    "附件五",
    "附件六",
    "过程模板一",
    "过程模板二",
    "过程模板三",
    "过程模板四",
    "签署前配置检查表",
    "S＋U＋T＋M＝N",
    "问题等权宏平均",
    "品牌题与非品牌题分表",
    "轻量初测",
    "标准型（推荐）",
]
for path in files:
    assert path.exists(), path
    assert path.stat().st_size > 20000, (path, path.stat().st_size)
    doc = Document(path)
    text = "\n".join(p.text for p in doc.paragraphs)
    table_text = "\n".join(
        " || ".join(cell.text for cell in row.cells)
        for table in doc.tables
        for row in table.rows
    )
    all_text = text + "\n" + table_text
    required = required_pack if "配套附件" in path.name else required_main
    missing = [item for item in required if item not in all_text]
    empty_tables = []
    for ti, table in enumerate(doc.tables):
        for ri, row in enumerate(table.rows):
            if not any(cell.text.strip() for cell in row.cells):
                empty_tables.append((ti, ri))
    print(f"FILE: {path.name}")
    print(f"  bytes={path.stat().st_size} paragraphs={len(doc.paragraphs)} tables={len(doc.tables)} sections={len(doc.sections)}")
    print(f"  missing={missing}")
    print(f"  empty_table_rows={empty_tables[:10]} total={len(empty_tables)}")
    print(f"  placeholders={all_text.count('【')}")
    assert not missing, (path, missing)
    assert not empty_tables, (path, empty_tables[:10])
    print("  STATUS: PASS")
print("ALL PASS")
