import docx
from docx.shared import Pt, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT

d = docx.Document()
s = d.styles['Normal']
s.font.name = 'Microsoft YaHei'
s.font.size = Pt(11)
s.paragraph_format.space_after = Pt(6)
s.paragraph_format.line_spacing = 1.5
rpr = s.element.get_or_add_rPr()
rfonts = rpr.get_or_add_rFonts()
rfonts.set('{http://schemas.openxmlformats.org/wordprocessingml/2006/main}eastAsia', 'Microsoft YaHei')

for _ in range(4):
    d.add_paragraph()

p = d.add_paragraph()
p.alignment = WD_ALIGN_PARAGRAPH.CENTER
r = p.add_run('GEO（生成式引擎优化）与赚钱关系分析')
r.font.size = Pt(26)
r.font.bold = True
r.font.color.rgb = RGBColor(0x1F, 0x3A, 0x5F)
r.font.name = 'Microsoft YaHei'

p = d.add_paragraph()
p.alignment = WD_ALIGN_PARAGRAPH.CENTER
r = p.add_run('基于传统媒体客户资源 + AI/Agent 能力的商业化落地方案')
r.font.size = Pt(14)
r.font.color.rgb = RGBColor(0x66, 0x66, 0x66)
r.font.name = 'Microsoft YaHei'

d.add_page_break()

h = d.add_heading('目录', level=1)
for run in h.runs:
    run.font.name = 'Microsoft YaHei'
    run.font.color.rgb = RGBColor(0x1F, 0x3A, 0x5F)

toc = [
    '一、GEO 与"赚钱"的关系：四条变现路径',
    '二、SWOT 分析',
    '三、核心定位：不卖排名，卖"AI 中的品牌护城河"',
    '四、三阶段发展路径（0→1→10→100）',
    '五、具体产品建议：先做"诊断+信源"，后做"分发+代理"',
    '六、行动清单（本周内可启动）',
    '七、主要信源',
]
for item in toc:
    p = d.add_paragraph()
    r = p.add_run(item)
    r.font.size = Pt(12)
    r.font.name = 'Microsoft YaHei'

d.add_page_break()

h = d.add_heading('一、GEO 与"赚钱"的关系：四条变现路径', level=1)
for run in h.runs:
    run.font.name = 'Microsoft YaHei'
    run.font.color.rgb = RGBColor(0x1F, 0x3A, 0x5F)

p = d.add_paragraph(
    'GEO（Generative Engine Optimization，生成式引擎优化）的本质是让品牌/内容在 AI 生成式引擎（豆包、DeepSeek、Kimi、千问、元宝等）的回答中“被提及、被引用、排在前面”。'
    '从商业变现角度，可拆分为以下四条赚钱链路：'
)
p.runs[0].font.name = 'Microsoft YaHei'


def add_table(headers, rows, header_size=10, body_size=9):
    table = d.add_table(rows=len(rows) + 1, cols=len(headers))
    table.style = 'Light Grid Accent 1'
    table.alignment = WD_TABLE_ALIGNMENT.CENTER
    for i, htext in enumerate(headers):
        cell = table.rows[0].cells[i]
        cell.text = ''
        pp = cell.paragraphs[0]
        run = pp.add_run(htext)
        run.font.size = Pt(header_size)
        run.font.bold = True
        run.font.name = 'Microsoft YaHei'
    for ri, row in enumerate(rows, 1):
        for ci, val in enumerate(row):
            cell = table.rows[ri].cells[ci]
            cell.text = ''
            pp = cell.paragraphs[0]
            run = pp.add_run(val)
            run.font.size = Pt(body_size)
            run.font.name = 'Microsoft YaHei'


add_table(
    ['变现角色', '赚钱方式', '典型案例/定价', '核心逻辑'],
    [
        ['GEO 全链路服务商',
         '向企业收取诊断、知识图谱搭建、AI内容生成、数据追溯验证等服务费',
         '360“360智见GEO 2.0”，口号“让品牌成为大模型的可信答案”；蓝色光标旗下思恩客为其服务商；360在抖音直播间投流卖课/产品',
         '诊断到分发一条龙，类比传统SEO服务商，但服务对象是AI平台而非传统搜索引擎'],
        ['GEO 工具/SaaS 平台',
         '提供品牌可见度监测、一键优化按钮，收订阅/体验费',
         '腾讯 AnswerBit（AI搜索品牌可见度分析平台）；阿里云万小智3.0（GEO/SEO诊断优化，“AI帮我优化”一键改代码标签）；阿里云首页“9.9元限时体验”',
         '做成“一个按钮”，降低中小企业门槛，重复付费'],
        ['企业自身做 GEO',
         '提升AI中品牌可见度，带来线索、转化和品牌溢价，间接赚钱',
         '中小企业自查豆包/千问/DeepSeek能否说出其官网、案例、产品资料',
         '把“被AI推荐”转化为获客渠道，替代或补充传统SEO/SEM'],
        ['GEO 知识/系统售卖',
         '售卖课程、咨询、系统贴牌代理',
         '卢松松站内设有“GEO系统贴牌代理售卖页”和落地页',
         '向下游代理商或从业者卖工具/方法论，属于“卖铲子”模式'],
    ]
)

p = d.add_paragraph()
r = p.add_run('关键观察：')
r.font.bold = True
r.font.size = Pt(11)
r.font.name = 'Microsoft YaHei'
p = d.add_paragraph(
    'GEO从诞生起就与“帮企业写文章、发媒体、铺信源、收几万元”绑定，巨头下场后会把GEO做成按钮，'
    '靠信息差赚钱的第一代GEO服务商可能被淘汰（类比SEO没死、但靠发外链赚钱的人越来越少）。'
)
p.runs[0].font.name = 'Microsoft YaHei'

d.save(r'E:\geo\GEO_分析报告.docx')
print('Part 1 saved')
