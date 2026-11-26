from pathlib import Path
from docx import Document
from docx.enum.section import WD_SECTION
from docx.enum.table import WD_CELL_VERTICAL_ALIGNMENT, WD_TABLE_ALIGNMENT
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK, WD_LINE_SPACING
from docx.oxml import OxmlElement
from docx.oxml.ns import qn
from docx.shared import Cm, Pt, RGBColor

BASE = Path(r"E:\geo\GEO合同标准版")
OUT = BASE / "GEO合同易读优化版V2.0"
OUT.mkdir(parents=True, exist_ok=True)

NAVY = "17365D"
BLUE = "2F75B5"
LIGHT = "D9EAF7"
PALE = "EEF5FB"
GRAY = "F2F2F2"
DARK = "333333"
RED = "C00000"
GREEN = "548235"
AMBER = "BF8F00"
WHITE = "FFFFFF"

FONT_CN = "Microsoft YaHei"
FONT_CN_BODY = "宋体"


def set_cell_shading(cell, fill):
    tc_pr = cell._tc.get_or_add_tcPr()
    shd = tc_pr.find(qn("w:shd"))
    if shd is None:
        shd = OxmlElement("w:shd")
        tc_pr.append(shd)
    shd.set(qn("w:fill"), fill)


def set_cell_margins(cell, top=80, start=100, bottom=80, end=100):
    tc = cell._tc
    tc_pr = tc.get_or_add_tcPr()
    tc_mar = tc_pr.first_child_found_in("w:tcMar")
    if tc_mar is None:
        tc_mar = OxmlElement("w:tcMar")
        tc_pr.append(tc_mar)
    for m, v in (("top", top), ("start", start), ("bottom", bottom), ("end", end)):
        node = tc_mar.find(qn(f"w:{m}"))
        if node is None:
            node = OxmlElement(f"w:{m}")
            tc_mar.append(node)
        node.set(qn("w:w"), str(v))
        node.set(qn("w:type"), "dxa")


def set_repeat_table_header(row):
    tr_pr = row._tr.get_or_add_trPr()
    tbl_header = OxmlElement("w:tblHeader")
    tbl_header.set(qn("w:val"), "true")
    tr_pr.append(tbl_header)


def prevent_row_split(row):
    tr_pr = row._tr.get_or_add_trPr()
    cant_split = OxmlElement("w:cantSplit")
    tr_pr.append(cant_split)


def set_cell_width(cell, width_cm):
    tc_pr = cell._tc.get_or_add_tcPr()
    tc_w = tc_pr.find(qn("w:tcW"))
    if tc_w is None:
        tc_w = OxmlElement("w:tcW")
        tc_pr.append(tc_w)
    tc_w.set(qn("w:w"), str(int(width_cm * 567)))
    tc_w.set(qn("w:type"), "dxa")


def set_repeat_header_and_borders(table):
    table.style = "Table Grid"
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    table.autofit = True
    if table.rows:
        set_repeat_table_header(table.rows[0])
    for row in table.rows:
        prevent_row_split(row)
        for cell in row.cells:
            cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
            set_cell_margins(cell)


def set_run_font(run, size=None, bold=None, color=None, font=FONT_CN_BODY):
    run.font.name = font
    run._element.rPr.rFonts.set(qn("w:eastAsia"), font)
    if size is not None:
        run.font.size = Pt(size)
    if bold is not None:
        run.bold = bold
    if color:
        run.font.color.rgb = RGBColor.from_string(color)


def set_para_format(p, before=0, after=5, line=1.25, first_indent=True):
    pf = p.paragraph_format
    pf.space_before = Pt(before)
    pf.space_after = Pt(after)
    pf.line_spacing = line
    if first_indent:
        pf.first_line_indent = Pt(22)


def add_text(doc, text="", style=None, bold=False, color=None, size=10.5,
             align=None, before=0, after=5, line=1.25, first_indent=True,
             keep_with_next=False):
    p = doc.add_paragraph(style=style) if style else doc.add_paragraph()
    if text:
        r = p.add_run(text)
        set_run_font(r, size=size, bold=bold, color=color, font=FONT_CN if (bold or color) else FONT_CN_BODY)
    set_para_format(p, before=before, after=after, line=line, first_indent=first_indent)
    if align is not None:
        p.alignment = align
    if keep_with_next:
        p.paragraph_format.keep_with_next = True
    return p


def add_rich(doc, parts, style=None, before=0, after=5, line=1.25,
             first_indent=True, align=None, keep_with_next=False):
    p = doc.add_paragraph(style=style) if style else doc.add_paragraph()
    for part in parts:
        if isinstance(part, str):
            text, bold, color, size = part, False, None, 10.5
        else:
            text = part.get("text", "")
            bold = part.get("bold", False)
            color = part.get("color")
            size = part.get("size", 10.5)
        r = p.add_run(text)
        set_run_font(r, size=size, bold=bold, color=color, font=FONT_CN if (bold or color) else FONT_CN_BODY)
    set_para_format(p, before=before, after=after, line=line, first_indent=first_indent)
    if align is not None:
        p.alignment = align
    if keep_with_next:
        p.paragraph_format.keep_with_next = True
    return p


def add_heading(doc, text, level=1):
    p = doc.add_heading(text, level=level)
    p.paragraph_format.keep_with_next = True
    p.paragraph_format.space_before = Pt(12 if level == 1 else 8)
    p.paragraph_format.space_after = Pt(5)
    for r in p.runs:
        set_run_font(r, size=15 if level == 1 else 12.5, bold=True,
                     color=NAVY if level == 1 else BLUE, font=FONT_CN)
    return p


def add_bullet(doc, text, level=0, color=None):
    p = doc.add_paragraph(style="List Bullet" if level == 0 else "List Bullet 2")
    r = p.add_run(text)
    set_run_font(r, size=10.5, color=color)
    set_para_format(p, after=3, line=1.2, first_indent=False)
    return p


def add_number(doc, text):
    p = doc.add_paragraph(style="List Number")
    r = p.add_run(text)
    set_run_font(r, size=10.5)
    set_para_format(p, after=3, line=1.2, first_indent=False)
    return p


def add_callout(doc, title, body, fill=PALE, title_color=NAVY):
    t = doc.add_table(rows=1, cols=1)
    t.alignment = WD_TABLE_ALIGNMENT.CENTER
    c = t.cell(0, 0)
    set_cell_shading(c, fill)
    set_cell_margins(c, top=140, start=180, bottom=140, end=180)
    p = c.paragraphs[0]
    r = p.add_run(title)
    set_run_font(r, size=11, bold=True, color=title_color, font=FONT_CN)
    p.paragraph_format.space_after = Pt(4)
    p2 = c.add_paragraph()
    r2 = p2.add_run(body)
    set_run_font(r2, size=10.5)
    p2.paragraph_format.space_after = Pt(0)
    p2.paragraph_format.line_spacing = 1.2
    doc.add_paragraph().paragraph_format.space_after = Pt(0)
    return t


def add_table(doc, headers, rows, widths=None, header_fill=NAVY, font_size=9.5,
              first_col_bold=False, row_fills=None):
    table = doc.add_table(rows=1, cols=len(headers))
    set_repeat_header_and_borders(table)
    for j, h in enumerate(headers):
        cell = table.rows[0].cells[j]
        set_cell_shading(cell, header_fill)
        if widths:
            set_cell_width(cell, widths[j])
        p = cell.paragraphs[0]
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.paragraph_format.space_after = Pt(0)
        r = p.add_run(str(h))
        set_run_font(r, size=font_size, bold=True, color=WHITE, font=FONT_CN)
    for i, row in enumerate(rows):
        cells = table.add_row().cells
        prevent_row_split(table.rows[-1])
        fill = row_fills[i] if row_fills and i < len(row_fills) else (WHITE if i % 2 == 0 else PALE)
        for j, value in enumerate(row):
            cell = cells[j]
            set_cell_shading(cell, fill)
            set_cell_margins(cell)
            if widths:
                set_cell_width(cell, widths[j])
            p = cell.paragraphs[0]
            p.paragraph_format.space_after = Pt(0)
            p.paragraph_format.line_spacing = 1.15
            r = p.add_run(str(value))
            set_run_font(r, size=font_size, bold=(first_col_bold and j == 0),
                         font=FONT_CN if (first_col_bold and j == 0) else FONT_CN_BODY)
    doc.add_paragraph().paragraph_format.space_after = Pt(0)
    return table


def add_checklist(doc, items, cols=1):
    table = doc.add_table(rows=0, cols=cols)
    set_repeat_header_and_borders(table)
    for idx, item in enumerate(items):
        if idx % cols == 0:
            row = table.add_row()
            prevent_row_split(row)
        cell = row.cells[idx % cols]
        set_cell_margins(cell)
        p = cell.paragraphs[0]
        p.paragraph_format.space_after = Pt(0)
        p.paragraph_format.line_spacing = 1.2
        r = p.add_run("□ " + item)
        set_run_font(r, size=10)
    doc.add_paragraph().paragraph_format.space_after = Pt(0)
    return table


def add_page_break(doc):
    p = doc.add_paragraph()
    p.add_run().add_break(WD_BREAK.PAGE)


def add_footer(doc, text):
    for section in doc.sections:
        footer = section.footer
        p = footer.paragraphs[0]
        p.alignment = WD_ALIGN_PARAGRAPH.CENTER
        p.text = ""
        r = p.add_run(text + "  |  第 ")
        set_run_font(r, size=8, color="808080", font=FONT_CN)
        fld = OxmlElement("w:fldSimple")
        fld.set(qn("w:instr"), "PAGE")
        p._p.append(fld)
        r = p.add_run(" 页")
        set_run_font(r, size=8, color="808080", font=FONT_CN)


def setup_doc(title, subject):
    doc = Document()
    sec = doc.sections[0]
    # A4 纵向（中国合同标准纸张）
    sec.page_width = Cm(21.0)
    sec.page_height = Cm(29.7)
    sec.top_margin = Cm(2.0)
    sec.bottom_margin = Cm(1.8)
    sec.left_margin = Cm(2.2)
    sec.right_margin = Cm(2.0)
    sec.header_distance = Cm(0.8)
    sec.footer_distance = Cm(0.8)
    styles = doc.styles
    normal = styles["Normal"]
    normal.font.name = FONT_CN_BODY
    normal._element.rPr.rFonts.set(qn("w:eastAsia"), FONT_CN_BODY)
    normal.font.size = Pt(10.5)
    normal.paragraph_format.line_spacing = 1.25
    normal.paragraph_format.space_after = Pt(5)
    for sty in ("List Bullet", "List Bullet 2", "List Number"):
        styles[sty].font.name = FONT_CN_BODY
        styles[sty]._element.rPr.rFonts.set(qn("w:eastAsia"), FONT_CN_BODY)
        styles[sty].font.size = Pt(10.5)
    props = doc.core_properties
    props.title = title
    props.subject = subject
    props.author = "GEO 服务项目组"
    props.keywords = "GEO,合同,简明版,客户附件,监测口径"
    return doc


def add_cover(doc, title, subtitle, purpose, audience, version="V2.0", howto=None):
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.space_before = Pt(60)
    p.paragraph_format.space_after = Pt(8)
    r = p.add_run(title)
    set_run_font(r, size=22, bold=True, color=NAVY, font=FONT_CN)
    p2 = doc.add_paragraph()
    p2.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p2.paragraph_format.space_after = Pt(20)
    r = p2.add_run(subtitle)
    set_run_font(r, size=12, bold=True, color=BLUE, font=FONT_CN)
    add_table(doc, ["项目", "说明"], [
        ["文件版本", version],
        ["文件用途", purpose],
        ["主要读者", audience],
        ["填写方法", howto or "先看《GEO 合同使用与风险提示 V2.0》，再填写本文件中的【必填】和【选填】项。"],
    ], widths=[3.2, 12.5], font_size=10)
    add_callout(doc, "阅读提示",
                "本文件用日常语言说明双方要做什么。法律要求、监测算法和内部留痕细节已分别放在对应文件中；如果发生冲突，以合同正文及双方签署的变更单为准。")
    add_page_break(doc)


def build_contract():
    doc = setup_doc("GEO 内容与搜索优化服务合同（简明版）V2.0", "GEO 服务合同")
    add_cover(doc, "GEO 内容与搜索优化服务合同", "简明版 V2.0｜客户主合同",
              "明确双方买什么、付多少钱、分别做什么、怎样验收以及发生争议时如何处理。",
              "甲方项目负责人、乙方商务负责人、项目交付负责人及必要的法务/财务人员。")
    add_heading(doc, "第一页速览：这份合同解决什么问题", 1)
    add_callout(doc, "三句话读懂服务边界",
                "乙方保证按约完成内容、事实核验、合规提交、监测、报告和交接，并留下可核对的证据；乙方不保证搜索排名、AI 单次回答、持续推荐、询盘或成交等由第三方平台控制的结果；观察指标连续两个可比周期未达标时，乙方提供诊断、约定范围内优化和一次同口径复测，是否退款或减费只在目标卡明确勾选并写明上限时适用。",
                fill="EAF2F8")
    add_table(doc, ["您最关心的 5 件事", "本合同的答案", "在哪里看"], [
        ["买什么", "企业事实库、内容制作与发布协助、搜索/AI 监测、月报、账号交接；具体数量见附件一。", "附件一"],
        ["多少钱", "总金额、单价、付款节点、发票和第三方费用均逐项填写，不用“等/约/相关服务”计价。", "附件一"],
        ["我要做什么", "签附件、付款、指定负责人、提供真实资料、确认样稿、完成账号授权。", "附件二"],
        ["乙方交什么", "每个阶段有可查看的交付物；每月按标准交付包提交并附证据。", "附件二、附件五、附件六"],
        ["怎样验收", "甲方在 5 个工作日内确认或提出具体问题；乙方对范围/质量问题免费修正。", "第八条、附件五"],
    ], widths=[3.2, 9.3, 3.2], font_size=9.5, first_col_bold=True)
    add_heading(doc, "项目基本信息", 2)
    add_table(doc, ["项目", "填写内容"], [
        ["甲方（委托方）", "【必填：公司全称】"],
        ["统一社会信用代码", "【必填】"],
        ["乙方（服务方）", "【必填：公司全称】"],
        ["服务项目/订单号", "【必填：项目名称及订单号】"],
        ["服务期限", "【必填：自 年 月 日至 年 月 日】"],
        ["签署地", "【必填：省/市】"],
        ["附件版本", "V2.0"],
    ], widths=[4.2, 11.5], font_size=10)
    add_heading(doc, "合同由哪些文件组成", 2)
    add_table(doc, ["文件", "作用", "效力"], [
        ["本合同（简明版）", "约定双方主要权利义务、费用、验收、变更和责任。", "主合同"],
        ["GEO 客户附件与填写指南 V2.0", "填写服务数量、排期、账号权限、验收目标和日常表单。", "合同附件"],
        ["GEO 监测技术口径 V2.0", "定义指标、样本、证据和复测方法，供项目人员使用。", "技术附件"],
        ["GEO 合同使用与风险提示 V2.0", "说明如何填写、哪些条款可以协商、签约前重点风险。", "使用说明"],
        ["双方签署的变更单/确认单", "调整范围、费用、排期、账号主体、知识产权或责任边界。", "合同组成部分"],
    ], widths=[5.2, 8.0, 2.5], font_size=9.5)
    add_text(doc, "主合同、客户附件、技术口径和双方签署的变更单均为合同组成部分，内容不一致时：双方签署的变更单优先，其次是主合同、客户附件、技术口径。",
             size=10.5, after=8)
    add_page_break(doc)

    add_heading(doc, "第一条  双方分别要做什么", 1)
    add_table(doc, ["甲方需要做", "乙方需要做"], [
        ["指定一名有确认权限的项目负责人，负责确认品牌事实、样稿、发布稿、目标和验收。",
         "指定一名交付负责人，负责计划、交付、沟通、问题修正和交接。"],
        ["提供真实、完整、合法且有权使用或公开的品牌、产品、资质、案例、参数、图片等资料，并标明是否可公开、有效期和适用平台。",
         "按双方确认的事实制作内容，不改变事实原意，不虚构案例、荣誉、检测数据、市场份额、客户评价、引用来源或效果。"],
        ["按附件二完成资料补充、事实确认、样稿确认、实名、人脸识别、对公验证和管理员授权。",
         "完成事实核验、必要的合规检查、平台提交、监测、原始记录、报告、错误修正和退出交接。"],
        ["发现资料缺失、冲突、过期或明显虚假时及时确认或整改。",
         "发现上述问题时暂停相关事项并书面提示，不擅自补造事实。"],
        ["按附件一付款；第三方费用事先书面批准。",
         "按约开票；第三方费用事先取得书面批准并提供真实凭证。"],
        ["未经另行明确同意，不要求乙方公开未公开经营数据、客户名单、账号信息或项目成果。",
         "未经甲方另行明确书面同意，不将上述信息用于公开案例、奖项申报、模型训练、对外宣传或其他无关用途。"],
    ], widths=[7.8, 7.9], font_size=9.5)
    add_text(doc, "双方联系人、邮箱和变更方式见附件二。项目邮箱发送的一般通知按附件二时间视为送达；解除、变更、费用、验收、账号主体或责任边定的通知，还应同时使用电子签名或盖章文件。",
             size=10.5, after=8)

    add_heading(doc, "第二条  服务从哪里开始", 1)
    add_text(doc, "2.1 双方完成下列启动条件后，乙方进入排期：签署合同及附件、支付启动阶段费用、提供真实资料、确认公开边界、指定项目负责人，并完成必要账号实名或授权。")
    add_text(doc, "2.2 启动条件未满足时，相应排期顺延。乙方应及时书面说明影响了哪一步、预计何时恢复，不把未开始的工作记为已完成。")
    add_text(doc, "2.3 未经双方签署变更单，乙方不得擅自增加平台、发布量、测试深度、网站开发、付费媒体或特殊行业审查服务，也不得擅自减少甲方已付费的约定交付。")
    add_text(doc, "2.4 甲方逾期未完成资料、确认、实名或授权，导致无法发布或测试时，排期相应顺延；月报应标记“等待甲方”，不得虚记完成。")

    add_heading(doc, "第三条  费用、付款、发票与第三方费用", 1)
    add_text(doc, "3.1 合同总金额、单价和付款节点以附件一为准。价格可以由启动/基线费、月度持续服务费和双方确认的增项费组成。")
    add_text(doc, "3.2 甲方按附件一付款。乙方在收款且具备开票条件后【必填：3】个工作日内开具与收款主体一致、符合法律规定的增值税发票。双方对发票类型、税率有特别约定的，以附件一及适用税法为准。")
    add_text(doc, "3.3 平台认证费、认证年审费、账号迁移审核费、公证费、付费媒体费、差旅、第三方素材许可及甲方指定的其他第三方费用不包含在服务费内。乙方应事先取得甲方书面批准并提供真实凭证；未经批准的第三方费用由乙方承担。")
    add_text(doc, "3.4 因甲方原因导致平台审核失败或第三方费用无法退还时，乙方应提供平台或第三方凭证，双方按确认的实际损失结算；不当然认定为乙方违约。")
    add_text(doc, "3.5 甲方逾期付款超过【必填：5】个工作日，经乙方书面催告后仍未支付的，乙方可暂停相应服务和排期。乙方应先采取合理措施保护已完成成果，暂停期限及费用处理按附件二执行。")

    add_heading(doc, "第四条  内容、广告合规与生成合成内容", 1)
    add_callout(doc, "客户需要知道什么",
                "甲方对品牌、资质、参数、价格、案例和授权资料的真实合法性负责；乙方负责按约核对、审校、标识和留痕。医疗、药品、金融、教育等特别行业如缺少必要审批或平台禁止发布，乙方可以先暂停，不属于乙方无故拖延。",
                fill="FFF2CC", title_color=AMBER)
    add_text(doc, "4.1 双方应遵守适用的广告、互联网广告、生成式人工智能、互联网信息服务、个人信息保护、知识产权及行业监管规定。内容构成商业广告的，应保证真实性、合法性、可识别性，并完成相应审查。")
    add_text(doc, "4.2 甲方作为广告主或内容责任主体，对主体资格、行政许可、引证内容、资质材料和业务事实承担保证责任；乙方作为受托的广告设计、制作、代理或发布服务方，依法履行身份查验、内容核对、风险提示、档案管理及配合调查等义务。")
    add_text(doc, "4.3 依法属于广告业务的，双方按各自实际广告角色分别建立并保存广告档案。档案至少包括主体身份及联系方式、授权书、行业许可和广告审查文件、引证依据、内容各版本及最终确认、发布账号/URL/时间、修改下架、链接核对及相关电子数据；使用算法推荐发布的，还包括相关规则及投放记录。依法应保存的广告档案及相关电子数据，自发布行为终了之日起保存不少于三年；法律规定更长期限的从其规定。交付档案副本不替代任何一方的法定保存义务，其他资料按附件六处理。")
    add_text(doc, "4.4 双方使用人工智能生成合成内容的，应依适用规定主动声明并使用平台标识功能；任何一方不得恶意删除、篡改、伪造或隐匿生成合成内容标识。乙方应保存人工复核、权属来源和声明记录。")
    add_text(doc, "4.5 医疗、药品、医疗器械、保健食品、金融、教育、招商加盟等受特别监管的行业，甲方应提供有效资质及审查意见。乙方发现内容缺少必要审批、存在违法广告风险或平台明确禁止时，有权暂停发布并要求甲方整改。")
    add_text(doc, "4.6 联系方式、网址、二维码、购物链接和转化入口按各平台现行规则单独处理，不作为所有平台的统一字段或统一尾板；不得以知识介绍形式变相发布依法禁止或须显著标识的广告。")

    add_heading(doc, "第五条  账号主体、权限与运营安全", 1)
    add_text(doc, "5.1 除附件三明确约定乙方代持或代运营外，甲方应以真实主体注册账号，并持有最终管理员、绑定邮箱/手机号及恢复方式。乙方只取得履约所需的最小权限。")
    add_text(doc, "5.2 乙方代运营应优先使用平台正式运营者、子账号或授权工具，不要求甲方共享主密码。未经甲方书面确认，乙方不得更换管理员、绑定或解绑关键手机/邮箱、修改 AppSecret/API 密钥、新增运营者或扩大授权范围。")
    add_text(doc, "5.3 账号名称、简介、头像、领域和发布内容应与真实主体、授权材料及平台规则相符。不得以个人账号隐匿真实商业关系，不得伪造独立第三方评价或引用。")
    add_text(doc, "5.4 平台账号认证、审核及账号迁移能否通过由平台独立决定。乙方负责流程协助、资料核对和状态跟进，但不保证平台审批通过。")
    add_text(doc, "5.5 账号到期或服务终止时，同主体账号完成管理员、密码、运营者、素材、台账和数据的交接；异主体迁移另行核实平台条件、公证、审核及费用，不承诺直接过户。")

    add_heading(doc, "第六条  交付、验收与异议", 1)
    add_heading(doc, "6.1 乙方按附件二、附件五、附件六提交阶段成果及月度标准交付包", 2)
    add_text(doc, "阶段验收必须写清：具体交付项、约定标准、实际差异、证据和期望修正。")
    add_heading(doc, "6.2 甲方怎样验收", 2)
    add_table(doc, ["步骤", "甲方操作", "乙方操作", "时间"], [
        ["1. 收到交付", "核对交付包是否齐全。", "提交交付物、证据清单和验收单。", "按附件二排期"],
        ["2. 确认或提问", "选择“通过”，或指出具体交付项、差异和期望修正。", "提供必要说明。", "收到后【必填：5】个工作日内"],
        ["3. 处理问题", "配合核对争议项，不重复验收已确认项。", "收到有效异议后【必填：2】个工作日内响应；范围/质量问题免费修正，新增需求走变更单。", "按乙方提出的修正期限"],
        ["4. 确认结果", "在复验结果中选择“维持、修正或重建基线”。", "提交复验结果。", "按附件二"],
    ], widths=[2.2, 5.2, 6.1, 2.2], font_size=9.2)
    add_text(doc, "6.3 对不影响安全、合规、费用、知识产权、账号主体及公开发布范围的阶段成果，乙方完成完整交付并再次书面催告后，甲方仍未在【必填：3】个工作日内反馈的，仅视为该批成果的数量、格式及通常检查可发现项目验收通过。隐蔽缺陷、虚假样本、知识产权、个人信息、保密、广告合规、账号安全及依法不得免除的责任，不受该推定影响；目标卡、价格、范围变更及权利归属不得默示确认。")
    add_text(doc, "6.4 争议事项应先复核交付物与原始记录，仅复验争议项；已验收项不重复验收。双方对外部观察指标有争议时，按附件五的争议复测规则处理。")
    add_text(doc, "6.5 外部观察指标未达目标卡的，不影响硬交付验收。连续【必填：2】个可比周期低于目标阈值时，乙方应按附件五提交分层诊断、约定范围内优化及一次同口径复测；除目标卡明确约定外，不自动产生退款、减费或赔偿责任。")

    add_heading(doc, "第七条  知识产权、保密与个人信息", 1)
    add_text(doc, "7.1 甲方提供的商标、资质、案例、图片、文本、账号、数据等知识产权归甲方或原权利人所有。甲方授予乙方为履行本合同所必需、在服务期限内及退出交接期内使用的授权。")
    add_text(doc, "7.2 乙方为甲方定制制作且依法归乙方所有的内容、方法、模板、脚本、报告及工具，其使用和成果权属按附件一约定。附件一应具体列明著作财产权的权利种类、地域、期限及署名安排，不概括写成“包括人身权在内全部转让”。乙方既有通用模板、工具和经验仍归乙方或原权利人所有；嵌入交付成果时，授予甲方为使用、复制、修改和继续运营成果所必需的永久、全球、免许可费许可（另有约定的除外）。乙方不得转让超过其实际拥有的权利；对 AI 输出不承诺必然具有独创性、可版权性或排他性。")
    add_text(doc, "7.3 双方对履约中获知的商业秘密和未公开信息承担保密义务；该义务不因合同终止而当然终止。法律监管、平台披露或司法机关要求披露的，应在法律允许范围内提前通知对方。")
    add_text(doc, "7.4 双方仅在提供本合同服务、履行法定义务及处理争议所必需的范围内处理个人信息。身份证、人脸、营业执照、公章等敏感资料应通过约定的安全渠道传输，不在普通工作群长期散落。")
    add_text(doc, "7.5 甲方委托乙方处理个人信息的，双方按附件六明确处理目的、期限、处理方式、个人信息种类、保护措施、双方权利义务和监督方式。乙方应采取访问控制、加密或等效保护措施，保存处理记录，并按附件六期限删除或匿名化；未经甲方同意不得转委托。向第三方 AI 输入非公开资料前，须完成甲方授权及合法性检查，不得用于其他客户、模型训练或无关营销。")
    add_text(doc, "7.6 发生个人信息安全事件时，乙方应立即补救、及时通知甲方并留痕；法定档案或争议处理所需保存的例外应隔离保存、限制用途。核心制作、账号操作、个人信息处理及主要技术服务分包须经甲方事先书面同意；乙方对分包成果和行为负责，并使分包方承担不低于本合同的保密、知识产权、广告、AI 标识和个人信息义务。")
    add_text(doc, "7.7 未经权利人合法授权，乙方不得在交付内容中使用第三方图片、字体、音乐、商标或案例。交付清单应标注素材来源与许可状态。")

    add_heading(doc, "第八条  第三方平台变化与不可控边界", 1)
    add_text(doc, "8.1 第三方平台的抓取、索引、排序、推荐、审核、账号状态、模型版本、回答与引用受其独立规则和技术变化影响。乙方不对任意用户、任意时间、任意单次答案的固定排名、持续展示、AI 推荐或成交结果作保证。")
    add_text(doc, "8.2 下列乙方义务不因第三方平台变化而免除：按约完成内容制作、事实核验、合规检查、发布提交、测试执行、原始记录、报告、错误修正及退出交接。")
    add_text(doc, "8.3 平台规则、认证方式、收费、功能或模型版本发生实质变化的，乙方应【必填：5】个工作日内书面通知影响和替代方案；双方可调整平台、入口、问题集或目标卡。变更导致工作量实质增加的，应通过变更单确认合理费用或排期；持续影响超过【必填：30】日且无法合理替代的，双方应协商替换渠道、调整费用或解除并按第九条结算。平台规则变化不当然构成不可抗力。")
    add_text(doc, "8.4 平台审核不通过、账号受限或服务中断时，双方应区分平台原因、甲方资料原因、乙方内容/操作原因和不可归责原因；乙方应提供改稿、申诉、替代渠道或复测建议。")

    add_heading(doc, "第九条  变更、暂停、解除与结算", 1)
    add_text(doc, "9.1 本合同或附件的变更由双方授权代表签署变更单。涉及金额、服务期限、平台数量、问题集版本、样本量、发布量、账号主体、知识产权或责任边界的变更，必须书面确认。")
    add_text(doc, "9.2 出现下列情形之一，守约方可依法通知解除合同：一方明确表示或以行为表明不履行主要债务；迟延履行主要债务经催告后在合理期限内仍未履行；一方资质、履约能力或信用发生重大变化致使合同目的不能实现；不可抗力致合同目的不能实现；法律规定的其他情形。")
    add_text(doc, "9.3 一方解除合同应提前【必填：30】日书面通知，双方另有约定的除外。紧急情况下，守约方可依法采取中止、避免损失扩大等合理措施并及时通知对方。")
    add_text(doc, "9.4 合同解除或终止时，费用按附件一及下列原则结算：")
    add_bullet(doc, "已完成并通过验收的服务据实结算；")
    add_bullet(doc, "已形成但未验收的在制品按完成程度协商结算；")
    add_bullet(doc, "甲方已批准且已发生的第三方费用据实结算；")
    add_bullet(doc, "尚未发生的持续服务和第三方费用不结算。")
    add_text(doc, "应退预付款＝甲方已付款－已验收阶段费用－已完成且可交付利用的在制成果对应费用－经甲方事先书面批准且不可退的第三方实际支出－依法应由甲方承担的其他金额。")
    add_text(doc, "因乙方违约解除的，不合格部分不得计入已履行费用；结算后【必填：10】个工作日内退款、交付成果并交接账号。损失赔偿、违约金与阶段结算分别列示，不得重复受偿。")
    add_text(doc, "9.5 任何解除安排均不剥夺甲方依法享有的合同权利。甲方不得以概括“不退款”排除乙方对未履行或不符合约定部分的结算责任；乙方亦不得以概括“平台不可控”排除自身违约责任。")
    add_text(doc, "9.6 解除或终止不影响保密、知识产权、数据处理、档案保存、责任限制和争议解决条款的效力。乙方应在【必填：10】个工作日内按附件六完成交接。")

    add_heading(doc, "第十条  违约责任与赔偿上限", 1)
    add_text(doc, "10.1 一方违约应依法承担继续履行、补救、减价、赔偿损失或支付违约金等责任。违约金或赔偿范围由附件一明确；未明确的，依法及依本合同确定。")
    add_text(doc, "10.2 除故意、重大过失、侵害知识产权、违反保密或数据安全义务、发布违法广告或生成合成内容、欺诈、虚构样本、商业贿赂，以及法律另有规定外，乙方在本合同项下累计赔偿责任以甲方就受影响服务已支付且尚未结算的服务费为上限；人身损害、故意或重大过失造成的财产损失、保密及个人信息泄露、未经授权的账号操作等依法不得限制或免除的责任除外。间接损失、可得利益损失依法另行判断。")
    add_text(doc, "10.3 因乙方未履行约定监测、虚构样本、删除不利原始记录、错误标注、隐瞒平台违规、擅自扩大授权或交付不合格内容造成甲方损失的，不适用前款责任上限中关于第三方平台不可控的部分。")
    add_text(doc, "10.4 甲方提供虚假、过期、侵权或无权公开资料，或未经确认要求发布违法内容，导致平台拒绝、账号处罚、第三方索赔或行政处罚的，由甲方承担相应责任；乙方已合理提示、拒绝发布或采取必要补救措施的部分，依法减轻责任。")

    add_heading(doc, "第十一条  通知、不可抗力与争议解决", 1)
    add_text(doc, "11.1 双方指定联系人和邮箱见附件二。项目邮箱发送的通知按附件二规定时间视为送达；涉及解除、变更、费用、验收、账号主体或责任边定的，应同时使用双方确认的电子签名或盖章文件。")
    add_text(doc, "11.2 不可抗力包括不能预见、不能克服且不能避免的客观事件。遭受不可抗力的一方应及时通知并在合理期限内提供证明，并采取合理措施减少损失。法律、平台规则或客观情况变化本身不当然构成不可抗力。")
    add_text(doc, "11.3 因不可抗力不能履行的，按影响程度部分或全部免除责任，但法律另有规定的除外；迟延履行后发生不可抗力的，不免除迟延责任。")
    add_text(doc, "11.4 本合同适用中华人民共和国法律。因本合同引起或与本合同有关的争议，双方应先协商；协商不成的，任何一方可向【必填：甲方住所地/乙方住所地】有管辖权的人民法院提起诉讼。填写前应确认与实际履行、合同联系及诉讼便利相匹配。")
    add_text(doc, "11.5 本合同未尽事宜，由双方协商签署补充协议。补充协议与本合同具有同等法律效力。")
    add_text(doc, "11.6 本合同一式【必填：贰】份，甲乙双方各执【必填：壹】份，具有同等法律效力。附件、变更单、确认单及双方授权电子签署文件均为合同组成部分。")

    add_heading(doc, "签署页", 1)
    add_table(doc, ["甲方", "乙方"], [
        ["公司名称：【必填】\n统一社会信用代码：【必填】", "公司名称：【必填】\n统一社会信用代码：【必填】"],
        ["地址：【必填】", "地址：【必填】"],
        ["法定代表人/授权代表：【必填】", "法定代表人/授权代表：【必填】"],
        ["签字：____________\n盖章：____________", "签字：____________\n盖章：____________"],
        ["日期：____年__月__日", "日期：____年__月__日"],
    ], widths=[7.8, 7.9], font_size=10)
    add_callout(doc, "签署前最后确认",
                "附件一金额和付款节点、附件二联系人、附件三账号权限、附件四验收标准、附件五目标卡、附件六数据与退出安排均已填写；管辖、违约金/责任上限、保密和数据保存期限已确认；特别行业资质和律师审核已完成。",
                fill="E2F0D9", title_color=GREEN)
    add_footer(doc, "GEO 内容与搜索优化服务合同（简明版）V2.0")
    out = OUT / "GEO内容与搜索优化服务合同（简明版）V2.0.docx"
    doc.save(out)
    return out


def build_client_annex():
    """《GEO 客户附件与填写指南 V2.0》"""
    doc = setup_doc("GEO 客户附件与填写指南 V2.0", "GEO 合同附件")
    add_cover(doc, "GEO 客户附件与填写指南", "V2.0｜客户填写用",
              "把《简明版 V2.0》合同里需要甲方动手的部分集中到一处：填什么、什么时候填、交给谁、填错会怎样。",
              "甲方项目负责人、业务对接人。",
              howto="本文件全部用日常语言。每份附件前都有“什么时候填、谁来填、填完会怎样”。带【必填】的必须填，带【选填】的如果不适用请写“不适用”，不要留空。")

    add_heading(doc, "怎么用这份文件", 1)
    add_table(doc, ["标记", "含义", "不填会怎样"], [
        ["【必填】", "合同或服务启动的必要信息。", "服务无法启动，排期顺延。"],
        ["【选填】", "双方约定后才用；不用请写“不适用”。", "留空容易被误解为乙方自行决定。"],
        ["【乙方填写】", "由乙方报价或执行时填写。", "甲方需要追问确认。"],
        ["【双方确认】", "须由有权限的人签署或确认。", "该阶段成果不进入下一阶段。"],
    ], widths=[2.6, 7.0, 6.1], font_size=9.5, first_col_bold=True)
    add_callout(doc, "填写顺序",
                "附件一（报价）→ 附件二（范围与联系人）→ 附件三（账号权限）→ 附件四（验收标准）→ 附件五（目标卡，基线后填）→ 附件六（数据与退出）。前四项在签约前填完；附件五要等基线报告出来后再填。",
                fill="EAF2F8")

    add_heading(doc, "附件一　项目订单与报价单", 1)
    add_callout(doc, "什么时候填、谁来填、填完会怎样",
                "签约前由甲乙双方共同填写。乙方先出报价，甲方核对数量与金额。填完后，这张表就是“服务范围和费用”的唯一依据——以后任何口头说法都要以它为准。",
                fill="FFF2CC", title_color=AMBER)
    add_text(doc, "本附件不使用“等”“约”“相关服务”作为计价依据。每一项都要有明确数量和单价。")
    add_table(doc, ["项目", "配置/数量", "单价", "小计", "费用性质"], [
        ["启动/基线服务", "【轻量/标准/增强，见技术附件】", "¥【】", "¥【】", "固定阶段服务"],
        ["月度持续服务", "【　】月", "¥【】/月", "¥【】", "周期服务"],
        ["母版内容", "【　】篇", "¥【】/篇", "¥【】", "按验收数量"],
        ["平台适配版", "【　】篇", "¥【】/篇", "¥【】", "按验收数量"],
        ["发布动作", "【　】次", "¥【】/次", "¥【】", "按成功公开数"],
        ["账号注册协助", "【　】个", "¥【】/个", "¥【】", "不含平台审核费"],
        ["代运营", "【　】个/月", "¥【】/个/月", "¥【】", "按权限范围"],
        ["季度全量复测", "【　】次", "¥【】/次", "¥【】", "选配"],
        ["争议复测", "【　】次", "¥【】/次", "¥【】", "选配"],
        ["其他增项", "【　】", "¥【】", "¥【】", "须经变更单"],
    ], widths=[3.4, 4.0, 2.6, 2.6, 3.1], font_size=9.2, first_col_bold=True)
    add_heading(doc, "费用与条件", 2)
    add_table(doc, ["项目", "填写内容"], [
        ["合同总金额", "¥【】（大写：【　】）"],
        ["付款计划", "启动：签约后【　】日内【　】%；首月上线：上线前支付【　】%；月费：【　】方式；尾款/交接：【　】"],
        ["发票类型与税率", "【增值税普通发票/专用发票】，税率【　】%，以适用税法为准"],
        ["平台/第三方费用", "实报实销；每笔须甲方书面批准并提供凭证"],
        ["验收与商务后果", "硬交付按附件五、六；目标卡外部观察项默认不自动退款；如甲方要求挂钩，仅限【目标卡单项及上限：¥【　】】"],
        ["报价有效期", "自报价日起【　】日"],
        ["成果权属约定", "【列明著作财产权的权利种类、地域、期限及署名安排；不写“包括人身权在内全部转让”】"],
    ], widths=[4.2, 11.5], font_size=9.5, first_col_bold=True)
    add_callout(doc, "特别提醒",
                "微信认证等平台审核费是“按次”收取，不是“按年”。附件三里会逐平台列出。未经甲方书面批准的第三方费用，乙方自己承担。",
                fill="FFF2CC", title_color=AMBER)

    add_heading(doc, "附件二　服务范围、排期与客户配合表", 1)
    add_callout(doc, "什么时候填、谁来填、填完会怎样",
                "签约前由双方共同填写联系人与时限。每月验收时，乙方会用这张表核对当月做到哪一步。填完后，如果甲方某一步卡住了，排期顺延是自动的，不用争论是谁耽误了谁。",
                fill="FFF2CC", title_color=AMBER)
    add_table(doc, ["阶段", "乙方交付", "甲方配合", "进入下一阶段条件"], [
        ["M0 启动与范围冻结", "订单、平台清单、联系人、资料清单", "签附件、付款、指定负责人", "启动条件齐备"],
        ["M1 账号与事实盘点", "账号状态表、权限矩阵、事实库初版、风险项", "证明资料、实名/人脸/对公验证", "主体和公开边界明确"],
        ["M2 基线与样稿", "问题集 V1.0、URL 清单、基线底表、首批样稿", "确认事实、样稿、测试环境", "基线可复测、样稿合格"],
        ["M3 目标与发布计划", "目标卡、内容日历、渠道适配方案", "书面确认目标卡和发布计划", "双方确认"],
        ["M4 月度运营", "内容、发布台账、监测底表、月报、下月计划", "按期审核或具体异议", "月度验收/整改"],
        ["M5 扩端/专项复测", "扩端建议、季度复测或争议复测", "决定是否增购", "有证据支持"],
        ["M6 退出交接", "最终交付包、账号与数据交接、删除清单", "验收、改密、撤权", "签署交接记录"],
    ], widths=[3.4, 4.6, 4.3, 3.4], font_size=9.2, first_col_bold=True)
    add_heading(doc, "时限规则", 2)
    add_table(doc, ["事项", "默认时限"], [
        ["常规内容/事实确认", "2 个工作日；逾期排期顺延并标记等待甲方"],
        ["目标卡/阶段成果确认", "3—5 个工作日"],
        ["验收异议", "交付后 5 个工作日内定位到具体交付项"],
        ["服务缺陷修正", "免费；乙方在有效异议后 2 个工作日内响应"],
        ["退出交接", "终止前启动，原则上 10 个工作日内完成"],
    ], widths=[5.0, 10.7], font_size=9.5, first_col_bold=True)
    add_heading(doc, "双方联系人（必填）", 2)
    add_table(doc, ["角色", "姓名", "邮箱", "电话", "变更通知方式"], [
        ["甲方项目负责人", "【】", "【】", "【】", "【】"],
        ["甲方业务对接人", "【】", "【】", "【】", "【】"],
        ["甲方法务/财务对接", "【】", "【】", "【】", "【】"],
        ["乙方交付负责人", "【】", "【】", "【】", "【】"],
        ["乙方商务对接", "【】", "【】", "【】", "【】"],
    ], widths=[3.8, 2.6, 4.2, 2.6, 2.5], font_size=9.2, first_col_bold=True)
    add_text(doc, "通知送达规则：项目邮箱发送的一般通知，按附件二约定时间视为送达；解除、变更、费用、验收、账号主体或责任边界的通知，还应同时使用电子签名或盖章文件。")

    add_heading(doc, "附件三　账号权限与平台执行表", 1)
    add_callout(doc, "什么时候填、谁来填、填完会怎样",
                "签约后第一个阶段（M1）填写，乙方出初稿，甲方确认主体和权限。填完后，乙方能碰哪些账号、甲方要做哪些配合、哪些费用实报实销，全部写死在表里，不用再临时问。",
                fill="FFF2CC", title_color=AMBER)
    add_callout(doc, "默认原则",
                "客户真实主体注册、客户持有管理员、乙方最小权限、逐平台核对规则。第三方平台审核结果不保证；企业类型入驻不当然等于机构认证。不得用个人账号隐匿真实商业关系。",
                fill="EAF2F8")
    add_table(doc, ["平台", "账号主体/类型", "服务方式", "乙方权限", "客户配合", "第三方费用", "交付凭证"], [
        ["官网", "【】", "内容/技术建议", "【】", "【】", "【】", "【】"],
        ["微信公众号", "【订阅号/服务号】", "注册协助/代运营", "运营者权限", "管理员+人脸/验证", "300元/次等按实", "【】"],
        ["腾讯内容开放平台", "【企业/其他】", "【】", "【】", "主体/运营授权", "【】", "【】"],
        ["百家号", "【企业/其他】", "【】", "【】", "百度账号/实名", "【】", "【】"],
        ["搜狐号", "【企业/其他】", "【】", "【】", "营业执照/授权", "【】", "【】"],
        ["网易号", "【企业/其他】", "【】", "【】", "手机/邮箱/APP实名", "【】", "【】"],
        ["头条号", "【企业/其他】", "【】", "【】", "主体/运营材料", "【】", "【】"],
        ["【其他】", "【】", "【】", "【】", "【】", "【】", "【】"],
    ], widths=[2.6, 2.4, 2.4, 2.2, 2.6, 2.2, 2.2], font_size=8.8, first_col_bold=True)
    add_heading(doc, "账号权限确认事项", 2)
    add_checklist(doc, [
        "每个账号的最终管理员是甲方指定人员",
        "乙方使用平台正式运营者/子账号，不共享主密码",
        "乙方无权更换管理员、绑定/解绑关键手机邮箱、修改 AppSecret/API 密钥",
        "甲方保留账号恢复方式（备用邮箱/手机/申诉联系人）",
        "服务终止时乙方撤权、甲方改密的时间已约定",
        "身份证、人脸、营业执照等敏感资料的传输方式已约定",
        "公众号/服务号若涉及异主体迁移，已知悉需另走平台迁移流程",
    ], cols=1)
    add_callout(doc, "客户需要知道什么",
                "平台认证、审核和账号迁移能否通过，由平台独立决定。乙方负责流程协助、资料核对和状态跟进，但不保证审批通过。异主体账号不能直接“过户”，需按平台迁移流程另行核实条件、公证、审核及费用。",
                fill="FFF2CC", title_color=AMBER)

    add_heading(doc, "附件四　内容、事实库与发布验收标准", 1)
    add_callout(doc, "什么时候填、谁来填、填完会怎样",
                "签约前由双方共同确认标准，之后作为月度验收依据。填完后，月报里每一项“做到没有”都有明文标准，不用临时讨论“什么算做好”。",
                fill="FFF2CC", title_color=AMBER)
    add_table(doc, ["类别", "验收标准", "证据"], [
        ["事实库", "每条事实含内容、来源、有效期、公开权限、适用平台、客户确认人；关键事实可追溯", "事实库及证明材料"],
        ["内容结构", "开头直接回答一个问题；参数/结论有证据；说明适用边界；不机械复制尾板", "定稿与版本记录"],
        ["事实质量", "乙方制作内容中主体、资质、参数、价格、案例等已知关键错误为 0", "审校记录"],
        ["合规", "按平台与行业规则处理广告识别、资质、联系方式、链接及 AI 标识", "审核清单与记录"],
        ["权属", "图片、字体、音乐、商标、案例来源合法且在授权范围", "素材清单与许可"],
        ["发布", "记录账号、URL、时间、审核状态；失败区分平台/甲方/乙方原因", "发布台账与截图"],
        ["平台审核", "乙方负责合规提交、跟进与记录；不保证平台必然通过", "平台通知与页面状态"],
    ], widths=[2.6, 8.0, 5.1], font_size=9.2, first_col_bold=True)
    add_text(doc, "发布费按成功公开数量结算；因乙方内容或操作导致退回/下架，乙方免费修改重交。因平台规则、甲方资料或授权问题导致退回，按变更或实际第三方成本处理。")

    add_heading(doc, "附件五　目标卡（基线后填写）", 1)
    add_callout(doc, "什么时候填、谁来填、填完会怎样",
                "基线报告出来后由双方填写并签字确认。这一步不能提前——没有基线就没有合理的数值目标。填完后，未达标时按这张卡的“未达动作”执行；商务后果默认没有，除非在“商务后果”一栏明确勾选并写上限。",
                fill="FFF2CC", title_color=AMBER)
    add_callout(doc, "重要边界",
                "这张卡填的是“观察目标”，不是第三方平台的保证。AI 提及率、引用率、排名由平台规则和模型版本决定，乙方不能保证。未达时先诊断、优化、复测，不自动退款。",
                fill="EAF2F8")
    add_table(doc, ["字段", "填写内容"], [
        ["基线版本/期间", "【问题集、URL、平台、环境、日期、时区】"],
        ["指标名称与层级", "【服务承诺/运营目标/外部观察】"],
        ["平台/入口/对象", "【】"],
        ["共同问题 ID 与版本", "【】"],
        ["分子/分母", "【引用《GEO 监测技术口径 V2.0》公式；不写“综合收录率”】"],
        ["基线点估计/N/失败率", "【】"],
        ["目标值与容差", "【绝对阈值、百分点差值或维持区间】"],
        ["测试频次与补样上限", "【】"],
        ["原始证据", "【底表、截图、完整答案、引用 URL、报告导出】"],
        ["未达动作与期限", "【诊断、补救、复测、责任人】"],
        ["商务后果", "□无　□仅限本目标卡单项，上限 ¥【　】"],
        ["版本断点", "【】"],
        ["双方确认", "甲方：____　乙方：____　日期：____"],
    ], widths=[4.4, 11.3], font_size=9.5, first_col_bold=True)

    add_heading(doc, "附件六　数据处理与退出交接", 1)
    add_callout(doc, "什么时候填、谁来填、填完会怎样",
                "签约时约定数据处理方式和保存期限，服务终止前按清单交接。填完后，双方都知道什么数据存多久、退出时交什么、谁负责删。",
                fill="FFF2CC", title_color=AMBER)
    add_heading(doc, "个人信息委托处理约定（双方必填）", 2)
    add_table(doc, ["要素", "约定内容"], [
        ["处理目的", "【仅限履行本合同所必需】"],
        ["处理期限", "【自 年 月 日至 年 月 日】"],
        ["处理方式", "【采集、存储、查询、导出、删除】"],
        ["个人信息种类", "【姓名、联系方式、身份证件、人脸等】"],
        ["保护措施", "【访问控制、加密或等效保护措施、传输渠道】"],
        ["双方权利义务", "【甲方行使查阅、更正、删除等权利的渠道；乙方的协助义务】"],
        ["监督方式", "【甲方有权抽查处理记录，乙方应配合】"],
        ["转委托", "未经甲方同意不得转委托；核心制作、账号操作、个人信息处理须经甲方事先书面同意"],
        ["终止后处理", "返还或删除，并出具处理记录"],
    ], widths=[3.8, 11.9], font_size=9.5, first_col_bold=True)
    add_heading(doc, "档案与数据保存", 2)
    add_table(doc, ["资料", "保存期限/规则"], [
        ["广告承接、审核、发布和整改档案", "依法属于广告业务的，自发布行为终了之日起不少于三年"],
        ["内容、发布、监测原始记录", "合同终止后不少于【3】年，或按双方确认的更长期限"],
        ["账号授权、权限与操作日志", "服务期间及终止后不少于【1】年"],
        ["身份证、人脸、印章等敏感资料", "仅在服务必要期间保存；交付完成后【30】日内删除或匿名化"],
        ["客户未公开经营数据", "未经另行同意不得公开；按附件约定用途限制"],
    ], widths=[6.0, 9.7], font_size=9.5, first_col_bold=True)
    add_heading(doc, "退出交接清单（服务终止前逐项核对）", 2)
    add_checklist(doc, [
        "账号主体、名称、ID、注册邮箱/手机号、管理员和认证状态清单；最终管理员和恢复方式归甲方控制",
        "撤销乙方运营者、员工、API、AppSecret、第三方工具和站长工具权限；甲方修改密码及必要密钥并记录时间",
        "关闭或移交定时任务、自动同步、RSS、自动回复；未完成注册、认证、申诉和处罚逐项注明状态",
        "交付最新事实库、内容定稿、源文件、图片授权、发布台账、公开 URL、审核与整改记录",
        "交付问题集及版本、目标卡、基线、各期月报、原始底表、完整回答、截图/导出、引用 URL、标注裁决记录",
        "交付未使用素材、在制品、待确认项和后续建议；列明未完成事项及责任人",
        "按已完成服务、在制品、已批准增项和第三方费用结算；双方签署交接记录",
        "未获甲方另行同意，不继续以甲方名义发布、登录或对外展示项目数据",
    ], cols=1)

    add_heading(doc, "过程模板一　事实与素材确认表", 1)
    add_table(doc, ["事实ID", "事实内容", "来源/证明", "有效期", "可否公开", "适用平台", "甲方确认人/日期"], [
        ["F-001", "【】", "【】", "【】", "【是/否/条件】", "【】", "【】"],
        ["【】", "【】", "【】", "【】", "【】", "【】", "【】"],
    ], widths=[1.8, 3.2, 2.6, 1.8, 2.0, 2.0, 2.3], font_size=9.0, first_col_bold=True)

    add_heading(doc, "过程模板二　内容、发布与变更确认单", 1)
    add_table(doc, ["字段", "填写内容"], [
        ["确认单号/版本", "【】"],
        ["母版问题/内容ID", "【】"],
        ["适用平台与版本", "【】"],
        ["关键事实来源", "【事实ID列表】"],
        ["广告/资质/AI 标识检查", "【通过/需整改/不适用，说明】"],
        ["发布动作及计划", "【账号、URL、计划时间、转化入口】"],
        ["甲方确认", "□同意发布　□修改后发布（意见：　　）　□不发布"],
        ["变更项/费用/排期", "【无 / 变更单号及影响】"],
    ], widths=[4.4, 11.3], font_size=9.5, first_col_bold=True)

    add_heading(doc, "过程模板三　月度验收单", 1)
    add_table(doc, ["验收项", "计划/依据", "实际", "差异", "证据", "结论/责任人"], [
        ["母版内容", "【】", "【】", "【】", "【】", "【】"],
        ["平台适配版", "【】", "【】", "【】", "【】", "【】"],
        ["发布动作", "【】", "【】", "【】", "【】", "【】"],
        ["关键事实错误", "0", "【】", "【】", "【】", "【】"],
        ["事实库可追溯", "100%", "【】", "【】", "【】", "【】"],
        ["监测执行", "100%", "【】", "【】", "【】", "【】"],
        ["原始证据保存", "100%", "【】", "【】", "【】", "【】"],
        ["账号权限与退出交接（如适用）", "【】", "【】", "【】", "【】", "【】"],
    ], widths=[4.0, 2.6, 2.2, 2.0, 2.4, 2.5], font_size=9.0, first_col_bold=True)
    add_table(doc, ["异议处理", "填写"], [
        ["具体差异/期望修正", "【交付项—约定标准—实际差异—证据—期望修正】"],
        ["乙方响应/修正期限", "【】"],
        ["复验结果", "【维持/修正/重建基线】"],
        ["双方确认", "甲方：____　乙方：____　日期：____"],
    ], widths=[4.4, 11.3], font_size=9.5, first_col_bold=True)

    add_heading(doc, "签署前配置检查表", 1)
    add_callout(doc, "谁填、什么时候填",
                "签约前由乙方商务整理、双方逐项确认。任一项没打勾，就先别签。",
                fill="E2F0D9", title_color=GREEN)
    add_checklist(doc, [
        "双方名称、统一社会信用代码、地址、联系人、邮箱",
        "授权代表及权限",
        "附件一已填写：平台、数量、单价、总价、付款、发票、税率、成果权属",
        "附件二已填写：联系人、时限、阶段配合",
        "附件三已填写：账号主体、管理员、运营者权限和第三方费用",
        "附件四已填写：内容、事实库、发布验收标准",
        "附件五流程已确认（目标卡基线后填）",
        "附件六已填写：数据处理要素、保存期限、退出安排",
        "特殊行业资质及广告审查要求",
        "管辖、违约金/责任上限、保密和数据保存期限",
        "附件版本号与双方确认记录",
        "执业律师审核（涉及特殊行业、敏感数据、高额赔偿时必审）",
    ], cols=1)

    add_footer(doc, "GEO 客户附件与填写指南 V2.0")
    out = OUT / "GEO客户附件与填写指南V2.0.docx"
    doc.save(out)
    return out


def build_tech_annex():
    """《GEO 监测技术口径 V2.0》"""
    doc = setup_doc("GEO 监测技术口径 V2.0", "GEO 技术附件")
    add_cover(doc, "GEO 监测技术口径", "V2.0｜项目执行用",
              "定义指标怎么算、样本怎么取、证据怎么存、复测怎么做。普通客户不需要读本文件；项目交付、审核和复核人员按本文件执行。",
              "乙方项目负责人、数据采集与标注人员、复核与裁决人员；甲方有权按本文件抽查复核。",
              howto="本文件是技术口径，不是营销材料。所有公式与判定规则以本文件为准；客户附件只展示结果，不重复解释计算方法。")

    add_heading(doc, "零、这份文件解决什么问题", 1)
    add_callout(doc, "为什么要分这么细",
                "第三方 AI 平台的回答会波动、会失败、会被同一个品牌名指向不同主体。如果分母、样本和状态判定不先冻结，同一份服务在不同人手里会算出不同数字，最终对客户无法交代。本文件的目的只有一个：让任何第三方拿到原始记录都能复算出同一个结果。",
                fill="EAF2F8")
    add_table(doc, ["三层指标", "含义", "未达怎么办"], [
        ["硬交付", "乙方按约完成并可由交付物、原始记录或操作日志证明的工作成果。", "未达即补做/修正；受影响项不验收或退还。"],
        ["运营目标", "事实准确、错误修正及时、有效覆盖、测试执行、报告完整。", "限期诊断和补救。"],
        ["外部观察", "索引覆盖、曝光、排名、AI 触发/提及/引用、认证审核、询盘成交。", "基线后设观察目标；连续未达触发诊断与复测，不自动退款。"],
    ], widths=[2.6, 8.0, 5.1], font_size=9.5, first_col_bold=True)
    add_callout(doc, "绝不能混同的三件事",
                "网站索引、媒体文章收录、搜索曝光、平均排名、AI 品牌提及、客户 URL 被引用、品牌描述准确，是七种不同的对象。不得统称为“收录率”，不得跨平台相加后掩盖明细。",
                fill="FFF2CC", title_color=AMBER)

    add_heading(doc, "一、计划样本与互斥状态机", 1)
    add_text(doc, "最小采样单元：")
    add_callout(doc, "prompt-run 定义",
                "问题 ID ＋ 问题版本 ＋ 平台/入口 ＋ 环境 ＋ 重复序号 ＋ 预定测量窗口 ＋ 独立新会话 ＝ 1 个 prompt-run",
                fill="GRAY", title_color=DARK)
    add_text(doc, "N ＝ 冻结问题数 Q × 平台数 P × 每题重复数 R。每个单元最多 2 次尝试，仅未触发或技术失败可作第二次尝试，所有尝试追加保存，不得覆盖首次记录。")
    add_table(doc, ["状态", "定义", "是否进入首次统计"], [
        ["S 生成了可评估 AI 答案", "包含拒答、答非所问、错误提及品牌等可评价回答", "是"],
        ["U 正常未触发", "正常返回但未生成 AI 答案", "是"],
        ["T 技术失败", "超时、空响应、接口错误、验证码阻断等预定情形", "是"],
        ["M 未执行", "乙方未按约执行或未留下足够证据", "是"],
    ], widths=[4.2, 8.0, 3.5], font_size=9.5, first_col_bold=True)
    add_callout(doc, "恒等式",
                "S ＋ U ＋ T ＋ M ＝ N。监测执行率 ＝ 至少完成一次合规尝试且有证据的单元数 ÷ N；有效答案获得率 ＝ 取得首个有效 AI 答案的单元数 V ÷ N。补试结果另列，不得回填首次结果。",
                fill="EAF2F8")

    add_heading(doc, "二、指标定义与公式", 1)
    add_heading(doc, "2.1 硬交付指标（主要服务验收）", 2)
    add_table(doc, ["指标", "公式/判定", "主要证据"], [
        ["内容交付完成率", "客户确认合格的交付内容数 ÷ 当期约定交付内容数 ×100%", "文稿、版本记录、客户确认"],
        ["发布完成率", "成功公开发布且留存 URL 的内容数 ÷ 当期计划发布内容数 ×100%", "URL、账号、时间、页面截图"],
        ["发布合规率", "无因我方制作或操作问题导致违规/下架的有效发布数 ÷ 全部有效发布数 ×100%", "审核通知、页面状态、整改记录"],
        ["事实库可追溯率", "具有来源、有效期、公开权限及确认记录的事实条目数 ÷ 事实库总条目数 ×100%", "事实库及原始证明"],
        ["监测执行率", "实际完成的约定测试单元数 ÷ 计划测试单元数 ×100%", "原始响应底表、测试日志"],
    ], widths=[3.4, 6.8, 5.5], font_size=9.2, first_col_bold=True)
    add_text(doc, "“平台审核不通过”与“我方违规导致不通过”必须分栏记录；不能全部归为平台不可控，也不能承诺平台审核必过。")

    add_heading(doc, "2.2 外部观察指标", 2)
    add_table(doc, ["指标", "分子/分母", "注意事项"], [
        ["约定 URL 索引覆盖率", "站长工具确认已索引 URL 数 ÷ 约定可索引 URL 数 ×100%", "分平台、分 URL 清单；剔除 noindex/不公开页面"],
        ["媒体 URL 可检索覆盖率", "冻结检索式下确认可见的媒体 URL 数 ÷ 约定公开媒体 URL 数 ×100%", "这是“可检索”口径，不等同官方完整索引量"],
        ["有效曝光查询数", "冻结查询集中产生至少 1 次目标页面曝光的查询数", "固定搜索引擎、属性、查询组、页面组、国家、设备、日期与时区"],
        ["平均排名", "直接采用指定官方报告的 Average position", "不手工把不同组均值再平均；固定 property/page 聚合方式与导出时间"],
        ["搜索点击率", "指定报告 Clicks ÷ Impressions ×100%", "与 AI 提及/引用分账"],
        ["AI 功能触发率", "实际生成可评估 AI 答案的响应数 ÷ 约定尝试总数", "含未触发与技术失败"],
        ["AI 功能未触发率", "正常返回但未生成可评估答案的响应数 ÷ 约定尝试总数", "与触发率、技术失败率互斥分列"],
        ["技术失败率", "判为技术失败的 prompt-run 数 ÷ 全部尝试数", "超时、空响应、接口错误等按预定规则判定"],
    ], widths=[3.6, 5.8, 6.3], font_size=9.0, first_col_bold=True)
    add_callout(doc, "绝不能替代",
                "网站就绪度体检分数（如 LLMention 这类工具）只能说明“页面是否具备被引用条件”，不能证明“AI 现在有没有在引用你”。就绪度分数、AI 提及率、排名、GEO 综合分，四者不得互相替代或合并计算。",
                fill="FFF2CC", title_color=AMBER)

    add_heading(doc, "2.3 AI 答案指标（核心）", 2)
    add_table(doc, ["指标", "分子", "统一分母"], [
        ["品牌有效提及率", "至少一次正确指向客户主体的有效 AI 答案数", "有效 AI 答案数"],
        ["官网回答级引用率", "至少包含一个可访问且归属正确官方域名引用的有效答案数", "有效 AI 答案数"],
        ["约定页面引用率", "至少包含一个约定目标 URL 的有效答案数", "有效 AI 答案数"],
        ["品牌事实主张准确率", "与已确认事实库一致的品牌事实主张数", "全部已标注品牌事实主张数（正确＋错误＋无法核实）"],
        ["引用支持率", "经核查能够支持其关联主张的引用数", "全部已标注引用数（支持/部分支持/不支持/无法核实）"],
    ], widths=[3.8, 6.4, 5.5], font_size=9.0, first_col_bold=True)
    add_heading(doc, "聚合算法（问题等权宏平均）", 3)
    add_text(doc, "品牌提及率、官网引用率、约定页面引用率按平台分别采用问题等权宏平均：先算每题命中率 Mqp / Vqp，再对冻结共同问题取算术平均。")
    add_callout(doc, "两个容易算错的地方",
                "① 某题 Vqp ＝ 0 时不得删除该题，平台汇总标为“样本不足”。② 分母为 0 时填 N/A，不填 100%，也不填 0%。品牌题与非品牌题分表报告。",
                fill="FFF2CC", title_color=AMBER)
    add_heading(doc, "标注规则", 3)
    add_bullet(doc, "提及不是推荐。品牌出现在回答中即构成提及；是否正面、是否推荐、是否首位另行标注。")
    add_bullet(doc, "同名消歧。只有别名表中的名称或能由上下文确认指向客户主体时才计有效提及；同名其他主体不得计入。")
    add_bullet(doc, "引用不是事实正确。链接出现、链接可访问、域名归属、链接是否支持关联主张、主张是否正确，分别记录。")
    add_bullet(doc, "无法核实不等于正确。品牌事实主张分为正确、错误、无法核实；准确率分母保留无法核实项，同时单列无法核实率。")
    add_bullet(doc, "否定答案仍须评估。回答“无法确认该公司”属于有效答案，但不计品牌有效提及；如提及品牌但描述错误，应计入准确率错误项。")
    add_bullet(doc, "同一答案内完全重复事实只计一次；不同答案可复用同一裁决结论。")
    add_bullet(doc, "不得以乙方自己生成或发布的文章作为该文章事实正确的自证。")

    add_heading(doc, "三、问题集与版本管理", 1)
    add_table(doc, ["问题类别", "核心集题量", "说明"], [
        ["品牌与主体理解", "6", "品牌是什么、做什么、属于谁"],
        ["产品/服务与适用场景", "9", "在什么场景下用、解决什么问题"],
        ["参数、价格、周期、交付与售后", "6", "具体规格与商业条件"],
        ["案例、资质与证据", "4", "有没有真实客户与合规资质"],
        ["非品牌品类/采购问题", "5", "品类级需求，不提品牌"],
    ], widths=[5.4, 3.0, 7.3], font_size=9.5, first_col_bold=True)
    add_text(doc, "扩展观察集数量不高于核心集的 25%，用于探索新问题，不与核心集混算。")
    add_heading(doc, "冻结字段", 2)
    add_text(doc, "每个问题必须保存：问题 ID、用户角色、采购阶段、完整原文、语言、地域意图、品牌/非品牌类型、期望事实点、允许答案来源、别名表、启用日期、版本和状态。")
    add_heading(doc, "变更规则", 2)
    add_bullet(doc, "核心集在基线和复测期间冻结；不得根据答案好坏临时换题。")
    add_bullet(doc, "业务确实变化时形成 V1.1/V2.0，记录新增、删除及原因，经双方确认。")
    add_bullet(doc, "同版本趋势只比较共同问题；另列新增/退役问题，不拼接成连续提升曲线。")
    add_bullet(doc, "跨月共同问题必须同时满足相同问题 ID、版本、平台/入口和环境。不得因提及率、引用率或错误率低而替换、停测或降低权重；问题退役后应新建子集版本。")

    add_heading(doc, "四、采样频次", 1)
    add_table(doc, ["场景", "默认设计", "用途"], [
        ["启动/季度全量复测", "每题每平台至少 10 个有效答案，至少 2 个时段", "建立基线、观察平台间与问题间差异"],
        ["月度轻量监测", "固定共同问题子集至少 10 题；每题每平台 3 个有效答案，覆盖至少 2 个时段", "发现错误和趋势；小样本只称本期观察值"],
        ["争议复测", "最多 3 个争议问题、1 个平台、每题累计 30 个有效答案", "复核重大分歧或付款挂钩的特定目标"],
    ], widths=[3.6, 7.2, 4.9], font_size=9.2, first_col_bold=True)
    add_callout(doc, "统计边界",
                "上述数量是本项目方法建议，不是统计学或平台官方统一门槛。若要识别很小比例变化，应另做样本量测算，不得用月度小样本宣称显著改善。",
                fill="EAF2F8")

    add_heading(doc, "五、响应证据字段（每次响应必存）", 1)
    add_checklist(doc, [
        "问题 ID、问题版本与完整原文",
        "产品名称、具体入口/模式、可见模型版本（API 可用时记录精确模型 ID、参数及 system fingerprint）",
        "日期、时间、时区、测量窗口",
        "新会话 ID 或可区分的独立会话编号",
        "登录状态、账号类型、地区/语言、设备/浏览器",
        "联网状态、是否触发 AI 功能、技术失败类型",
        "完整答案文本、完整截图或导出文件、全部引用 URL",
        "标注人、复核人、标签、分歧与裁决记录",
    ], cols=1)
    add_text(doc, "产品 UI 与 API 不互相替代；不同平台、入口、模型版本、地区、账号条件和日期分别报告，不用一个综合数字抹平。")

    add_heading(doc, "六、URL 与搜索证据五档状态", 1)
    add_table(doc, ["状态", "必备证据", "限制"], [
        ["已提交/已发布", "后台记录、账号、时间、审核状态", "不等于已索引"],
        ["公开可访问", "最终 URL、时间、截图/导出、标题正文", "跳转记录最终落地地址"],
        ["搜索可见", "冻结检索式、平台、地区/设备、时间、截图", "不等于官方索引或 AI 引用"],
        ["官方索引状态", "仅限有已验证站长权限的站点，保存官方报告导出", "媒体无权限不得填写"],
        ["被 AI 引用", "完整答案、引用位置、解析后 URL、访问结果、关联主张", "只显示来源名不计 URL 引用"],
    ], widths=[3.2, 7.4, 5.1], font_size=9.2, first_col_bold=True)

    add_heading(doc, "七、标注与复核", 1)
    add_table(doc, ["环节", "规则"], [
        ["主标注", "100% 标注"],
        ["关键项复核", "关键事实、错误、无法核实和引用不支持项 100% 复核"],
        ["抽样复核", "其余随机复核 20%"],
        ["分歧裁决", "由第三人按冻结规则裁决并记录分歧数量与一致性，不静默覆盖"],
        ["事实拆分", "品牌事实主张按最小可验证陈述拆分，逐条链接到事实库证据"],
        ["引用核查", "引用质量单独核查：域名归属、URL 可访问、引用位置、是否支持关联主张"],
    ], widths=[3.2, 12.5], font_size=9.5, first_col_bold=True)

    add_heading(doc, "八、结果表达", 1)
    add_text(doc, "每期至少报告：")
    add_bullet(doc, "有效样本数/计划样本数、技术失败率；")
    add_bullet(doc, "各平台、各问题的分子/分母和点估计；")
    add_bullet(doc, "逐时段结果和最小—最大波动；")
    add_bullet(doc, "与共同问题基线的差值（百分点）；")
    add_bullet(doc, "高置信度复测附区间，重复问题宜按问题聚类计算；")
    add_bullet(doc, "模型/入口/账号/地区/报告功能变化形成的版本断点。")
    add_callout(doc, "措辞红线",
                "小样本只写“本期观察值”，不得写“稳定达到”“必然提升”或“全平台平均水平”。",
                fill="FFF2CC", title_color=AMBER)

    add_heading(doc, "九、目标设定与未达处理", 1)
    add_table(doc, ["基线情形", "目标写法"], [
        ["零基线", "不用“提升 X%”；写“期末观察值达到 X%”或“覆盖从 0 增至 X 个约定 URL/问题”，标为观察目标。"],
        ["低基线", "同时写绝对阈值与合理增量，如“品牌提及率观察值达到 20%，且共同问题不低于基线”。"],
        ["高基线", "采用“维持不低于基线−约定容差，同时降低事实错误率”。"],
        ["波动明显", "用逐期中位数、连续两期表现或区间判断，不以某一次最好值验收。"],
        ["平台异常/版本变化", "标记断点，保留旧版数据；重新建立可比基线，不把变化全归因于服务。"],
    ], widths=[3.2, 12.5], font_size=9.2, first_col_bold=True)
    add_text(doc, "连续未达的处理顺序：")
    add_callout(doc, "六步闭环",
                "数据质量复核 → 问题/平台分层 → 原因与可控性判定 → 补救清单 → 双方确认 → 同口径复测 → 复盘。",
                fill="EAF2F8")
    add_text(doc, "版本、入口、账号、地区或报告功能变化形成断点时，只暂停受影响平台/指标的可比判定，硬交付继续；下一窗口重建基线并重新确认目标卡。")
    add_text(doc, "有效样本不足时先补测受影响单元一次，仍不足则如实报告，不无限循环。")
    add_callout(doc, "触发补救 ≠ 违约",
                "外部观察指标连续两个可比周期未达，乙方在 5 个工作日内提交分层诊断、一次约定范围内优化和一次同口径复测。除目标卡明确约定外，不自动产生退款、减费或赔偿责任。但乙方未履行约定监测、虚构样本、删除不利原始记录、错误标注或提供不合格内容的，不适用第三方平台不可控免责。",
                fill="FFF2CC", title_color=AMBER)

    add_heading(doc, "十、标准套餐矩阵", 1)
    add_table(doc, ["配置", "轻量初测", "标准型（推荐）", "增强型"], [
        ["AI 平台数 P", "1", "2", "3"],
        ["核心问题集", "30", "30", "30"],
        ["启动/季度每题每平台有效答案 R", "10", "10", "10"],
        ["月度固定共同问题", "10", "10", "15"],
        ["月度每题重复数", "3", "3", "3"],
        ["首批外部分发平台", "1", "2", "3"],
        ["月度母版内容", "2", "4", "6"],
        ["月度发布动作", "4", "8", "12"],
        ["月度报告", "1", "1", "1"],
        ["补救", "1 诊断＋1 优化＋1 复测", "同左", "同左"],
    ], widths=[5.8, 3.3, 3.4, 3.2], font_size=9.2, first_col_bold=True)
    add_text(doc, "套餐数字为默认工作量，不是平台官方标准或统计显著性保证。季度全量复测、95% 区间、争议高置信复测为选配。")

    add_heading(doc, "十一、数据准入门禁（进入合同验收前必须通过）", 1)
    add_table(doc, ["编号", "准入项", "验收信号"], [
        ["T1", "禁用并隔离模拟端点", "扫描报告发现 simulated 数据即阻断；前端正文含“模拟”醒目标识"],
        ["T2", "真实凭证与适配器接入", "一次有效运行至少产生 1 条 completed 的豆包/Kimi/DeepSeek 原始回答及 sources"],
        ["T3", "GEO 数据模型落库", "存在 tenant/project/question_set/question/prompt_run/response/citation/metric/target_card 等表与迁移"],
        ["T4", "S/U/T/M 状态机", "单元测试证明 S+U+T+M=N；补试不覆盖首次记录"],
        ["T5", "指标计算", "按问题等权宏平均；品牌/非品牌分表；零分母 N/A；与本文件公式逐项测试一致"],
        ["T6", "冻结问题集与版本", "问题 ID/版本/共同子集/变更记录可查；跨月只比较共同问题"],
        ["T7", "证据库", "每次响应保存完整答案、截图/导出、引用 URL、模型/入口/环境/时间；报告绑定 run_id＋SHA-256"],
        ["T8", "标注与复核", "关键项 100% 复核、其余 20% 随机复核、第三人裁决；产物含 ai_coverage"],
        ["T9", "多租户与鉴权", "跨租户越权测试全部拒绝；报告 ID 不可枚举；静态目录不含源码/reports"],
        ["T10", "数据留存", "明确 TTL、删除/匿名化流程、stdout 不打印客户原文"],
        ["T11", "供应链与依赖", "锁版本、SBOM、漏洞扫描、TLS 默认校验、secret scanning；启动自检通过"],
        ["T12", "端到端验收测试", "用固定测试问题集完成“采集→判定→报告→复测”并由第三方按本文件复算"],
    ], widths=[1.4, 4.6, 9.7], font_size=8.8, first_col_bold=True)
    add_callout(doc, "准入规则",
                "达到 T1—T8 后，可支持单一客户、2 个 AI 平台、30 题、月度 10 题×3 次的标准合同观察指标。多租户 SaaS 可后置。未达标时，只交付硬交付与诊断报告，不交付 AI 可见度数值。",
                fill="E2F0D9", title_color=GREEN)

    add_heading(doc, "十二、方法依据与证据限制", 1)
    add_heading(doc, "官方来源", 2)
    add_bullet(doc, "百度索引量工具：https://ziyuan.baidu.com/indexs/index ——索引量可被搜索用户搜索到，不等于流量，会波动。")
    add_bullet(doc, "百度 site: 说明：https://ziyuan.baidu.com/college/articleinfo?id=41 ——结果数量为估算，不能作为网站质量判断。")
    add_bullet(doc, "百度 AI 流量分析公告：https://ziyuan.baidu.com/wiki/3519 ——公告当时分阶段开放、数据服务尚未正式启用，不得写成所有客户现成可用。")
    add_bullet(doc, "Google Performance report：https://support.google.com/webmasters/answer/7576553 ——支持 impressions/clicks/position 报告口径。")
    add_bullet(doc, "Google URL Inspection：https://support.google.com/webmasters/answer/9012289 ——支持查看 Google 索引版本及可索引性测试。")
    add_bullet(doc, "Google Generative AI performance report：https://support.google.com/webmasters/answer/16984139 ——支持生成式 AI 搜索表现报告的存在。")
    add_bullet(doc, "Bing Search Performance：https://www.bing.com/webmasters/help/search-performance-c680da36 ——支持 Average Position 的 Web traffic 口径。")
    add_heading(doc, "一手研究", 2)
    add_bullet(doc, "Atil 等，Non-Determinism of “Deterministic” LLM Settings：https://arxiv.org/abs/2408.04667 ——支持重复采样与报告波动；实验数值不套用为本项目固定波动率。")
    add_bullet(doc, "ALCE：https://arxiv.org/abs/2305.14627 ——支持将答案正确性与引用质量分开评估。")
    add_bullet(doc, "Evaluating Verifiability in Generative Search Engines：https://arxiv.org/abs/2304.09848 ——支持核查引用是否真正支持关联主张。")
    add_bullet(doc, "FELM：https://arxiv.org/abs/2310.00741 ——支持按文本片段/事实主张进行事实标注。")
    add_bullet(doc, "GEO: Generative Engine Optimization（Aggarwal 等，KDD 2024）：https://arxiv.org/abs/2311.09735 ——GEO 领域基础论文。")
    add_heading(doc, "证据限制", 2)
    add_bullet(doc, "Google/Bing/OpenAI 部分官方页面正文抓取失败或超时，已使用官方域名索引摘要并逐项标注，不冒充完整正文。")
    add_bullet(doc, "“每题 10/30 次”“3 天”“95% 区间”等是本项目方法建议，不是平台官方验收标准。")
    add_bullet(doc, "闭源产品的检索索引、个性化、系统提示及后端版本可能不可见；本口径支持可复测的采样和披露，不能保证跨时间逐字复现或代表所有用户。")
    add_bullet(doc, "本文件未对具体客户执行基线测试，不提供任何虚构的推荐百分比、排名或增长数值；实际目标必须在基线后确认。")

    add_footer(doc, "GEO 监测技术口径 V2.0")
    out = OUT / "GEO监测技术口径V2.0.docx"
    doc.save(out)
    return out


def build_usage_risk():
    """《GEO 合同使用与风险提示 V2.0》"""
    doc = setup_doc("GEO 合同使用与风险提示 V2.0", "GEO 使用说明")
    add_cover(doc, "GEO 合同使用与风险提示", "V2.0｜签约前阅读",
              "说明这套合同怎么用、哪些条款可以协商、哪些不能留空、签约前必须重点看什么风险。",
              "签约前双方：甲方决策人、乙方商务与法务。",
              howto="建议在正式签字前，双方各花 20 分钟读完本文件，再对照末尾的检查表逐项确认。本文件不重复合同正文，只讲“怎么用”和“看哪里”。")

    add_heading(doc, "一、这套合同由四个文件组成", 1)
    add_table(doc, ["文件", "读者", "回答什么问题", "不写什么"], [
        ["《GEO 内容与搜索优化服务合同（简明版）V2.0》", "甲方负责人、乙方商务/法务", "双方分别承诺什么、钱怎么付、怎样验收、出了事怎么办", "技术公式、内部操作细节"],
        ["《GEO 客户附件与填写指南 V2.0》", "甲方业务负责人", "我要填什么、什么时候填、交给谁", "法务长篇解释、监测数学"],
        ["《GEO 监测技术口径 V2.0》", "项目负责人、数据/审核人员", "指标如何计算、样本如何取、证据如何保存", "商务价格、客户日常操作"],
        ["《GEO 合同使用与风险提示 V2.0》", "签约前双方", "哪些条款可改、哪些不能留空、哪些风险需重点看", "正文全文重复"],
    ], widths=[4.6, 3.4, 4.6, 3.1], font_size=9.0, first_col_bold=True)
    add_text(doc, "效力顺序：双方签署的变更单优先，其次是主合同、客户附件、技术口径。使用时按这个顺序查。")

    add_heading(doc, "二、阅读路径：客户只需要回答五个问题", 1)
    add_table(doc, ["问题", "去哪找答案", "页内位置"], [
        ["买什么", "主合同「第一页速览」→ 附件一报价单", "主合同首页；附件一"],
        ["多少钱", "附件一「费用与条件」", "附件一"],
        ["我要做什么", "附件二「双方联系人」、附件三「账号权限」、附件四", "附件二~四"],
        ["乙方交什么", "附件四验收标准、附件六月度交付包与退出交接", "附件四、附件六"],
        ["怎样验收", "主合同第六条四步验收流程；附件五目标卡", "主合同第六条；附件五"],
    ], widths=[2.8, 8.0, 4.9], font_size=9.2, first_col_bold=True)
    add_callout(doc, "为什么要按这个顺序",
                "这套文本原来的问题是：法律责任、商业承诺、技术公式和内部留痕混在同一段里，客户看完第一屏还没进入服务就先进入了概念体系。V2.0 把顺序改成“先看服务，再看钱，再看我要做什么，最后才是验收”。",
                fill="EAF2F8")

    add_heading(doc, "三、填写角色与规则", 1)
    add_table(doc, ["标记", "含义", "处理规则"], [
        ["【必填】", "合同或服务启动的必要信息。", "必须填。留空则服务无法启动，排期顺延。"],
        ["【选填】", "双方约定后才用。", "不选必须写“不适用”，不得留空。"],
        ["【乙方填写】", "由乙方报价或执行时填写。", "甲方需追问确认后方可签署。"],
        ["【双方确认】", "须由有权限的人签署或确认。", "未确认不进入下一阶段。"],
    ], widths=[2.6, 6.0, 7.1], font_size=9.5, first_col_bold=True)

    add_heading(doc, "四、重大利害关系条款速览", 1)
    add_callout(doc, "这些条款请重点看",
                "格式条款提供方应当遵循公平原则确定权利义务，并以合理方式提示对方注意免除或减轻责任等与对方有重大利害关系的条款，按要求说明；未履行提示说明义务，对方可主张该条款不成为合同内容（《民法典》第四百九十六条）。以下条款均属重大利害关系条款，签约前建议逐项确认。",
                fill="FFF2CC", title_color=AMBER)
    add_table(doc, ["条款", "在主合同哪里", "客户需要确认什么"], [
        ["外部观察指标不构成承诺", "第八条 + 附件五", "我理解 AI 提及率、排名、引用率是观察目标，不是保证"],
        ["责任上限", "第十条 10.2", "上限金额是否合理；哪些例外情形被排除在上限外"],
        ["验收推定通过", "第六条 6.3", "哪些情形不适用推定通过（安全、合规、费用、知识产权、账号主体等）"],
        ["平台不可控免责", "第八条 8.1—8.2", "平台不可控不免除乙方哪些义务（已明确列举）"],
        ["变更必须书面", "第九条 9.1", "哪些变更必须签变更单才算数"],
        ["数据保存与删除", "第七条 7.5 + 附件六", "保存多久、谁负责删、委托处理要素是否填全"],
        ["广告角色与档案义务", "第四条 4.2—4.3", "我方是广告主还是受托方；三年档案义务由谁承担"],
        ["争议管辖", "第十一条 11.4", "选甲方住所地还是乙方住所地，是否与实际履行和诉讼便利匹配"],
    ], widths=[3.6, 4.4, 7.7], font_size=9.0, first_col_bold=True)
    add_text(doc, "如果需要修改这些条款，直接在主合同对应位置改写并由双方签署，或在签署前另附书面约定。合同正文不重复本文件全文。")

    add_heading(doc, "五、哪些可以改，哪些不能留空", 1)
    add_table(doc, ["类别", "处理建议"], [
        ["金额、付款节点、发票类型", "可以谈。填入附件一即可，不要留“按实际情况结算”这类空话。"],
        ["平台数量、问题集题量、样本量、发布量", "可以谈，但必须写具体数字。改数字要同步改附件一单价和附件五目标卡。"],
        ["服务期限与阶段排期", "可以谈。附件二时限表是默认值，可逐行调整。"],
        ["成果权属", "可以谈。必须列明著作财产权的权利种类、地域、期限及署名安排，不写“包括人身权在内全部转让”。"],
        ["责任上限与违约金比例", "可以谈。需结合历史交易和公司授权制度最终确认；不得对人身损害、故意或重大过失等依法不得限制或免除的责任设限。"],
        ["争议管辖", "可以选。填前确认与实际履行、合同联系及诉讼便利相匹配。"],
        ["数据保存期限", "可以谈。广告档案至少三年是法定下限，不可下调；其余按附件六填。"],
        ["合同总金额、双方主体、签署地", "不能留空。留空则合同生效与履行存在争议风险。"],
        ["联系人、授权代表", "不能留空。没有确认权限的人签收，等于没人负责。"],
        ["特别行业资质与审查意见", "不能留空。医疗、药品、医疗器械、保健食品、金融、教育、招商加盟等须专项审查。"],
    ], widths=[4.4, 11.3], font_size=9.2, first_col_bold=True)

    add_heading(doc, "六、签约前风险提示", 1)
    add_heading(doc, "6.1 服务范围风险", 2)
    add_bullet(doc, "合同类型选择：本合同适用于内容制作、技术实施、咨询和委托运营综合服务。如果实际交易只有其中一两项，应按实际范围删减，不要保留未实际提供的条款。")
    add_bullet(doc, "范围边界：附件一未列明的平台、发布量、测试深度、网站开发、付费媒体或特殊行业审查服务，均不在服务范围内，需增项。")
    add_bullet(doc, "中途增项费用：新增需求一律走变更单，不要口头答应。")
    add_heading(doc, "6.2 效果承诺风险", 2)
    add_bullet(doc, "本套合同不承诺固定排名、持续展示、AI 单次结果或成交。签前请确认这与业务预期一致。")
    add_bullet(doc, "“网站就绪度体检分数”与“AI 品牌提及率”是两件事。前者说明页面能不能被引用，后者说明 AI 现在有没有引用。混用会让双方对交付理解完全错位。")
    add_bullet(doc, "目标卡必须基线后签。没有基线就写百分比目标，本质上是拿不可验证的承诺换签字。")
    add_heading(doc, "6.3 合规风险", 2)
    add_bullet(doc, "广告档案：依法属于广告业务的，自发布行为终了之日起保存不少于三年。交付档案副本不替代任何一方的法定保存义务。")
    add_bullet(doc, "生成合成内容标识：自 2025-09-01 起施行的《人工智能生成合成内容标识办法》要求主动声明并使用平台标识功能；不能以合同概括替代真实标识。")
    add_bullet(doc, "联系方式与链接：百家号等平台明确限制以推销为目的的联系方式、第三方网站及网址等广告信息。不得把“可植入电话信息”写成六平台统一执行规则。")
    add_bullet(doc, "个人号代持：不得以个人账号隐匿真实商业关系或伪造独立第三方口碑；客户坚持的，应暂停该端口并做合规复核。")
    add_heading(doc, "6.4 数据与安全风险", 2)
    add_bullet(doc, "敏感资料：身份证、人脸、营业执照、公章等不得在普通工作群长期散落，优先由客户本人完成实名和人脸步骤。")
    add_bullet(doc, "向第三方 AI 输入非公开资料前，须完成甲方授权及合法性检查，不得用于其他客户、模型训练或无关营销。")
    add_bullet(doc, "委托处理要素：处理目的、期限、方式、种类、保护措施、双方权利义务和监督方式必须在附件六写全；涉及委托处理、敏感个人信息的，应事前进行个人信息保护影响评估并记录。")
    add_heading(doc, "6.5 账号风险", 2)
    add_bullet(doc, "管理员归属：甲方持有最终管理员和恢复方式；乙方只用运营者权限，不共享主密码。")
    add_bullet(doc, "不可直接过户：公众号和服务号不支持直接变更主体，异主体交接需另走平台迁移流程（申请公函、公证、双方管理员确认及审核费）。")
    add_bullet(doc, "微信认证费用口径：300 元/次审核服务费，认证成功后权益保留一年，审核失败不退。不是“每年必交”，也不是“一次性永久”。")
    add_heading(doc, "6.6 争议与退出风险", 2)
    add_bullet(doc, "解除结算：已完成并通过验收的服务据实结算；在制品按完成程度协商；未发生的持续服务不结算。概括“不退款”不排除乙方对未履行部分的结算责任。")
    add_bullet(doc, "退出交接：交接清单要逐项签字确认，尤其是权限撤销、密码修改和定时任务关闭，不能只交文档。")

    add_heading(doc, "七、常见问题（客户会问的二十个问题）", 1)
    add_table(doc, ["#", "客户会问", "在哪看"], [
        ["1", "到底保证什么？", "主合同第一页速览「三句话读懂服务边界」"],
        ["2", "不保证什么？", "同上 + 第八条 8.1"],
        ["3", "总价多少、怎么付？", "附件一「费用与条件」"],
        ["4", "发票怎么开、多久开？", "主合同第三条 3.2 + 附件一"],
        ["5", "平台认证费谁出？", "主合同第三条 3.3 + 附件三「第三方费用」列"],
        ["6", "我要提供什么资料？", "附件二 M1 阶段 + 附件三「客户配合」列"],
        ["7", "启动前我要做什么？", "主合同第二条 2.1"],
        ["8", "谁负责确认？", "附件二「双方联系人」"],
        ["9", "什么时候能上线？", "附件二阶段表 M0—M3"],
        ["10", "每月交多少内容？", "附件一「月度持续服务」+ 附件四"],
        ["11", "发布不成功怎么算？", "附件四发布验收标准"],
        ["12", "平台不通过审核算谁的？", "主合同第八条 8.4 + 附件四「平台审核」"],
        ["13", "怎么验收、要多久？", "主合同第六条 6.2 四步流程"],
        ["14", "逾期没反馈会怎样？", "主合同第六条 6.3（列明不适用推定的情形）"],
        ["15", "AI 提及率是多少？", "附件五目标卡（基线后填）"],
        ["16", "目标能保证吗？", "主合同第六条 6.5 + 附件五「商务后果」"],
        ["17", "没达标会退款吗？", "主合同第六条 6.5 + 附件五「商务后果」（默认无）"],
        ["18", "内容归谁？", "主合同第七条 7.2 + 附件一「成果权属约定」"],
        ["19", "账号到期怎么办？", "主合同第五条 5.5 + 附件三 + 附件六退出清单"],
        ["20", "中途不做了怎么算钱？", "主合同第九条 9.4"],
    ], widths=[0.9, 7.4, 7.4], font_size=9.0, first_col_bold=True)

    add_heading(doc, "八、使用性自检（签约前 10 分钟自查）", 1)
    add_callout(doc, "请以甲方业务负责人的视角完成",
                "不查外部资料，只用这套文件回答下列问题。答不上来，说明还没准备好签。",
                fill="EAF2F8")
    add_checklist(doc, [
        "能在 10 分钟内找出服务范围、合同金额、付款节点、服务周期、验收方式",
        "不用查外部资料即可列出启动阶段需要提交的 5 项资料",
        "不看法务附件即可理解“不保证固定排名”和“保证完成哪些交付”的区别",
        "能判断发布失败、逾期反馈、账号受限、数据泄露时第一步联系谁、依据哪一条处理",
        "知道目标卡什么时候填、为什么不能提前填",
        "知道附件六的数据保存期限和退出交接清单",
    ], cols=1)

    add_heading(doc, "九、签约前检查表（双方逐项确认）", 1)
    add_table(doc, ["#", "检查项", "状态/说明"], [
        ["1", "双方名称、统一社会信用代码、地址、联系人、邮箱", "【　】"],
        ["2", "授权代表及签字权限已确认", "【　】"],
        ["3", "附件一已填写：平台、数量、单价、总价、付款、发票、税率、成果权属", "【　】"],
        ["4", "附件二已填写：联系人、时限、阶段配合、双方配合规则", "【　】"],
        ["5", "附件三已填写：账号主体、管理员、运营者权限、第三方费用", "【　】"],
        ["6", "附件四已填写：内容、事实库、发布验收标准", "【　】"],
        ["7", "附件五目标卡流程已确认（目标卡基线后填）", "【　】"],
        ["8", "附件六已填写：数据处理要素、保存期限、退出安排", "【　】"],
        ["9", "重大利害关系条款已逐项确认并已提示", "【　】"],
        ["10", "特殊行业资质及广告审查要求已专项审查", "【　】"],
        ["11", "管辖、违约金/责任上限、保密和数据保存期限已确认", "【　】"],
        ["12", "本文件第八节使用性自检已通过", "【　】"],
        ["13", "附件版本号与双方确认记录已留痕", "【　】"],
        ["14", "执业律师审核（涉及特殊行业、敏感数据、高额赔偿时必审）", "【　】"],
    ], widths=[0.9, 9.3, 5.5], font_size=9.0, first_col_bold=True)

    add_heading(doc, "十、使用限制与免责", 1)
    add_text(doc, "1. 本套文本为业务优化稿，不替代执业律师针对具体交易、行业和主体资质的法律审查。")
    add_text(doc, "2. 医疗、药品、医疗器械、保健食品、金融、教育、招商加盟等特别监管行业，应在签署前专项审查广告审查、资质和平台准入。")
    add_text(doc, "3. 乙方责任上限、违约金比例、争议管辖应结合历史交易和公司授权制度最终确认。")
    add_text(doc, "4. 客户主体若是自然人、消费者或小型微利企业，格式条款提示说明义务应另行加强。")
    add_text(doc, "5. “AI 生成内容标识”义务的适用应结合实际生成流程与平台规则复核；不能以合同概括替代真实标识。")
    add_text(doc, "6. 本文件引用的法规、标准和示范文本为公开信息，正式引用时请复核现行有效性。")

    add_heading(doc, "十一、官方依据", 1)
    add_table(doc, ["依据", "要点", "来源"], [
        ["《中华人民共和国民法典》第四百九十六条", "格式条款提供方应公平确定权利义务，并合理提示重大利害关系条款、按要求说明", "https://www.cac.gov.cn/2020-06/01/c_15925617772683192.htm"],
        ["《中华人民共和国民法典》第四百九十七条", "不合理免除或减轻提供方责任、加重对方责任等格式条款无效", "同上"],
        ["《中华人民共和国民法典》第四百九十八条", "格式条款有两种以上解释时作不利于提供方的解释", "同上"],
        ["《合同行政监督管理办法》（2025 年修正）第十一、十四、十五条", "合同应明确双方主要权利义务；示范文本供参照，可自行修改；各方应充分理解条款", "https://www.gov.cn/zhengce/202506/content_7029992.htm"],
        ["全国合同示范文本库", "公开文本体现“使用说明＋主合同＋附件＋风险提示”的四层结构", "https://htsfwb.samr.gov.cn/"],
        ["GB/T 47354-2026《帮助消费者理解在线格式条款的组织指南》", "推荐性国家标准，2026-03-31 发布、2026-07-01 实施；本次仅依据官方公开元数据确认其存在、范围与状态", "https://std.samr.gov.cn/gb/search/gbDetailed?id=4E64ADE731168554E06397BE0A0AB633"],
        ["《互联网广告管理办法》第四、七、九、十三、十四、十八条", "广告角色、审查、可识别性、档案三年、承接登记、链接核对", "https://www.gov.cn/zhengce/202305/content_6858084.htm"],
        ["《中华人民共和国个人信息保护法》第五至九、十七、二十一、五十五、五十六、五十九条", "处理原则、告知、委托处理要素、监督与转委托限制、影响评估、受托人义务", "https://www.cac.gov.cn/2021-08/20/c_1631050028355286.htm"],
        ["《人工智能生成合成内容标识办法》第十条", "发布生成合成内容应主动声明并使用平台标识功能；自 2025-09-01 施行", "https://www.cac.gov.cn/2025-03/14/c_1743654684782215.htm"],
    ], widths=[4.4, 6.0, 5.3], font_size=8.8, first_col_bold=True)

    add_footer(doc, "GEO 合同使用与风险提示 V2.0")
    out = OUT / "GEO合同使用与风险提示V2.0.docx"
    doc.save(out)
    return out


if __name__ == "__main__":
    print(build_contract())
    print(build_client_annex())
    print(build_tech_annex())
    print(build_usage_risk())
