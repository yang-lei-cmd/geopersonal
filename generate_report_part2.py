import docx
from docx.shared import Pt, RGBColor, Inches
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.enum.table import WD_TABLE_ALIGNMENT

d = docx.Document(r'E:\geo\GEO_分析报告.docx')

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

# SWOT
h = d.add_heading('二、SWOT 分析', level=1)
for r in h.runs:
    r.font.name = 'Microsoft YaHei'
    r.font.color.rgb = RGBColor(0x1F, 0x3A, 0x5F)

def swot_section(title, items):
    h2 = d.add_heading(title, level=2)
    for r in h2.runs:
        r.font.name = 'Microsoft YaHei'
    for item in items:
        p = d.add_paragraph(style='List Bullet')
        run = p.add_run(item)
        run.font.name = 'Microsoft YaHei'
        run.font.size = Pt(11)

swot_section('S —— 优势', [
    '新兴赛道，先发红利明显：AI搜索正在替代部分传统搜索场景，GEO 标准尚未统一，早期入局者可建立认知壁垒。',
    '巨头背书与市场教育：360、腾讯、阿里云、百度相继下场，带来大量免费市场教育，降低中小企业认知成本。',
    '高客单价潜力：网传百度 GEO 解决方案定价表显示，季付 5000+、半年 1 万+、年付 1.4 万+，面向中小企业，单客 ARPU 较高。',
    '服务形态多样：可走“咨询+服务”高客单价路线（如360），也可走“工具+订阅”低门槛路线（如万小智），适配不同规模玩家。',
])

swot_section('W —— 劣势', [
    '效果难量化、难承诺：AI 模型是黑箱，无法像传统 SEO 那样保证“排名第几”，容易陷入“效果不可验证”的信任危机。',
    '行业声誉受损：年初315曾曝光GEO为“投毒”，负面不断；卢松松直言GEO刚冒头就复制“快排/站群/万词霸屏”老套路，容易被贴灰产标签。',
    '依赖第三方平台算法：优化对象是豆包、DeepSeek 等大模型，平台一旦调整算法或政策，之前的优化工作可能失效。',
    '从业者参差不齐：市场上大量冒充“官方”的服务商（如网传百度 GEO 实为某上海营销公司所为），导致行业信任度低。',
])

swot_section('O —— 机会', [
    '中小企业数字化转型刚需：大量中小企业尚未意识到“在AI中被提及”的重要性，存在巨大潜在客户池。',
    '传统 SEO 从业者转型：传统发外链、做站群的 SEO 从业者流量下降，转向 GEO 是自然路径。',
    '细分场景“地头蛇”机会：卢松松建议小公司别和大厂拼产品，而做“一个行业/一个城市/一个细分产品/一个具体场景”的地头蛇，切入门槛较低。',
    '巨头不抢真实数字资产：大厂抢不走企业的型号、专利、老板技术背景、客户评价、真实数据——这些正是中小企业做 GEO 的核心护城河，差异化空间存在。',
])

swot_section('T —— 威胁', [
    '巨头平台化碾压：阿里云将 GEO/SEO 做成“一个按钮”，腾讯 AnswerBit 做监控 SaaS，360 做全链路服务，中小服务商易被平台化产品替代。',
    '监管与合规风险：315 曝光“投毒”后，监管对 AI 内容操纵可能加强，冒充官方、虚假宣传面临处罚。',
    '算法黑箱变动：大模型更新迭代极快，今天优化好的提及率，明天可能因模型升级归零。',
    '用户信任危机：若 AI 搜索结果被大量商业化内容污染，用户可能对 GEO 相关内容产生抵触，反噬整个行业。',
])

d.add_page_break()

# 核心定位
h = d.add_heading('三、核心定位：不卖排名，卖"AI 中的品牌护城河"', level=1)
for r in h.runs:
    r.font.name = 'Microsoft YaHei'
    r.font.color.rgb = RGBColor(0x1F, 0x3A, 0x5F)

p = d.add_paragraph(
    '参考浙报传播大脑的做法（“不卖排名，帮客户做护城河”，观媒 2026-10-30），以及卢松松对 GEO 的判断（“别发 100 篇文章，'
    '做一个行业/一个城市/一个细分产品/一个具体场景的地头蛇”），你们的切入点应是：'
)
p.runs[0].font.name = 'Microsoft YaHei'

p = d.add_paragraph()
p.alignment = WD_ALIGN_PARAGRAPH.CENTER
r = p.add_run('帮传统媒体客户（及其下游品牌/企业客户）在豆包、DeepSeek、Kimi、千问等 AI 生成式引擎中，“被提及、被引用、排前面”，'
              '并把这份可见度转化为线索和品牌溢价。')
r.font.bold = True
r.font.size = Pt(12)
r.font.color.rgb = RGBColor(0xC0, 0x39, 0x2B)
r.font.name = 'Microsoft YaHei'

d.add_paragraph()
d.add_paragraph(
    '服务对象优先选：你们已有合作的传统媒体客户（报社、台网、杂志社等）及其品牌主/企业客户。这群客户天然拥有 GEO 最稀缺的资产——'
    '真实内容资产与第三方信源。'
).runs[0].font.name = 'Microsoft YaHei'

h2 = d.add_heading('为什么适合你们（优势对位）', level=2)
for r in h2.runs:
    r.font.name = 'Microsoft YaHei'

add_table(
    ['维度', '你们的优势', '对应行业机会'],
    [
        ['客户资源', '传统媒体客户信任度高，决策链短，有内容产出能力', '中小企业 GEO 认知低，需要有人牵头做信源库'],
        ['内容资产', '客户手里有新闻、专稿、档案、案例，是 AI 引擎喜欢的“可引用信源”', '卢松松强调“大厂抢不走真实数字资产”，媒体客户恰好有'],
        ['技术能力', '懂 AI 和 Agent，能做批量诊断、自动化分发、知识图谱搭建', '腾讯 AnswerBit、阿里云万小智都在做监控/诊断，但缺乏一线内容交付'],
        ['行业新手', '无包袱，可快速复制“地头蛇”模型，不跟大厂正面硬刚', 'GEO 标准未统一，先发红利明显'],
    ]
)

d.add_paragraph()
p = d.add_paragraph()
r = p.add_run('劣势与风险：')
r.font.bold = True
r.font.name = 'Microsoft YaHei'
p = d.add_paragraph(
    '刚入行，缺乏 GEO 案例和效果数据；AI 模型黑箱，效果难量化承诺；需警惕“冒充官方”灰产风险（百度 GEO 定价表事件已被卢松松实锤为服务商冒充）。'
)
p.runs[0].font.name = 'Microsoft YaHei'

d.add_page_break()

# 三阶段路径
h = d.add_heading('四、三阶段发展路径（0→1→10→100）', level=1)
for r in h.runs:
    r.font.name = 'Microsoft YaHei'
    r.font.color.rgb = RGBColor(0x1F, 0x3A, 0x5F)

h2 = d.add_heading('阶段一：0→1（第 1–3 个月）—— 跑通单客闭环，积累首个可交付案例', level=2)
for r in h2.runs:
    r.font.name = 'Microsoft YaHei'

d.add_paragraph('目标：签 1–2 家传统媒体客户或其品牌客户，交付一份可量化的“AI 可见度诊断报告”，验证客户愿不愿意付费。').runs[0].font.name = 'Microsoft YaHei'

add_table(
    ['动作', '具体做法', '负责/工具'],
    [
        ['选客户', '从现有传统媒体客户中挑 3–5 家，优先选内容产出稳定、有品牌曝光需求的', '业务方'],
        ['免费诊断', '用 Agent 写批量查询脚本，分别在豆包/DeepSeek/Kimi/千问检索客户品牌名、核心产品、行业关键词，记录：是否被提及、排第几、引用了谁、正负面', 'AI/Agent 方'],
        ['出报告', '输出《AI 可见度诊断报告》：当前提及率、缺失信源、竞品对比、优化建议（哪些内容该入库、哪些标签该加）', 'AI/Agent 方 + 内容方'],
        ['签首单', '基于诊断结果，提议“信源构建+分发”付费服务，首单定金可低至 3–5 千，降低决策门槛', '业务方'],
    ]
)

d.add_paragraph()
p = d.add_paragraph()
r = p.add_run('验收信号：')
r.font.bold = True
r.font.name = 'Microsoft YaHei'
p = d.add_paragraph('有 1 家客户支付定金，且诊断报告能清晰展示“优化前 vs 优化后”的 AI 提及变化。')
p.runs[0].font.name = 'Microsoft YaHei'

h2 = d.add_heading('阶段二：1→10（第 3–9 个月）—— 产品化、标准化，形成可复制的服务包', level=2)
for r in h2.runs:
    r.font.name = 'Microsoft YaHei'

d.add_paragraph('目标：把阶段一的经验打包成 2–3 个标准服务 SKU，按年或按月收费，客户数扩大到 10–20 家。').runs[0].font.name = 'Microsoft YaHei'

h3 = d.add_heading('建议服务包（定价参考：网传百度 GEO 解决方案季付 5000+/半年 1 万+/年 1.4 万+，可定得更亲民）', level=3)
for r in h3.runs:
    r.font.name = 'Microsoft YaHei'

add_table(
    ['SKU', '内容', '建议定价', '交付周期'],
    [
        ['基础诊断包', '单品牌 AI 可见度诊断（4 大 AI 平台提及率、引用来源、正负面、竞品对比）', '3,000–5,000 元/次', '3–5 个工作日'],
        ['信源构建包', '基于客户内容资产，建立结构化信源库（官网、案例、专家、第三方报道），打标签、做实体关系', '8,000–15,000 元/季', '季度交付'],
        ['持续运营包', '基于信源库，用 Agent 生成 AI 友好型稿件，分发到自有媒体渠道及合作媒体，形成“内容→信源→AI 引用”闭环', '3–5 千元/月', '持续'],
    ]
)

d.add_paragraph()
d.add_heading('关键动作', level=3)
for a in [
    '建立 Agent 工作流：抓取客户官网/新闻 → 提炼实体关系（知识图谱轻量版）→ 生成多平台适配稿件 → 自动排查 AI 引用情况。',
    '不承诺“保证排第几”（黑箱不可承诺），只承诺“信源覆盖提升 + 可见度监测”，避免陷入“快排/万词霸屏”灰产嫌疑（卢松松已点名此类老套路）。',
    '围绕一个行业/一个城市/一个细分产品做深，不要泛泛而谈（做地头蛇，不做全能平台）。',
]:
    p = d.add_paragraph(style='List Bullet')
    run = p.add_run(a)
    run.font.name = 'Microsoft YaHei'

h2 = d.add_heading('阶段三：10→100（第 9–18 个月）—— 区域/垂直地头蛇，输出系统与代理', level=2)
for r in h2.runs:
    r.font.name = 'Microsoft YaHei'

d.add_paragraph('目标：在某个细分领域（如制造业、医疗、本地生活）或某个区域成为 GEO 头部服务商，开始贴牌代理或卖系统。').runs[0].font.name = 'Microsoft YaHei'

add_table(
    ['动作', '具体做法'],
    [
        ['垂直深耕', '选 1–2 个客户最集中的行业（如传统媒体客户多的地方政府、工业园区、行业协会），做深信源库和分发网络'],
        ['系统化输出', '把 Agent 诊断+分发流程封装成轻量 SaaS 或系统，向同行或下游代理商贴牌出售（参考卢松松站内已有的 GEO 系统贴牌代理页）'],
        ['合作大厂', '对接 360/阿里云/腾讯的 GEO 产品，做一级代理或区域服务商，利用大厂工具做交付，自己负责内容与客户关系'],
    ]
)

d.add_page_break()

# 产品建议
h = d.add_heading('五、具体产品建议：先做"诊断+信源"，后做"分发+代理"', level=1)
for r in h.runs:
    r.font.name = 'Microsoft YaHei'
    r.font.color.rgb = RGBColor(0x1F, 0x3A, 0x5F)

add_table(
    ['产品', '为什么先做', '怎么交付'],
    [
        ['AI 可见度诊断', '门槛低，客户好理解，能快速制造“痛点感”和付费意愿', 'Agent 批量查询 4 大 AI 平台 + 人工复核 + 出 PDF 报告'],
        ['信源库搭建', '符合卢松松“沉淀真实数字资产”的核心建议，是 GEO 长期护城河', '梳理客户官网、案例、专家库、第三方报道，打标签、做结构化'],
        ['Agent 内容分发', '有了信源库，需要持续往 AI 引擎“喂”高质量内容，才能维持可见度', '用 Agent 生成多版本稿件，分发到自有媒体 + 合作媒体，监测被引用率'],
    ]
)

d.add_paragraph()
p = d.add_paragraph()
r = p.add_run('千万别做的事：')
r.font.bold = True
r.font.color.rgb = RGBColor(0xC0, 0x39, 0x2B)
r.font.name = 'Microsoft YaHei'
for item in [
    '给客户承诺“保证 AI 排名第一”',
    '发 100 篇软文就能上位',
    '冒充百度/腾讯官方',
]:
    p = d.add_paragraph(style='List Bullet')
    run = p.add_run(item)
    run.font.name = 'Microsoft YaHei'
d.add_paragraph(
    '这些是行业公开的灰产套路，监管（315 已曝光“投毒”）和客户信任都会反噬。'
).runs[0].font.name = 'Microsoft YaHei'

d.add_page_break()

# 行动清单
h = d.add_heading('六、行动清单（本周内可启动）', level=1)
for r in h.runs:
    r.font.name = 'Microsoft YaHei'
    r.font.color.rgb = RGBColor(0x1F, 0x3A, 0x5F)

actions = [
    ('1. 选客户', '从传统媒体客户名单里圈出 3–5 家，优先选有官网且定期发内容的。'),
    ('2. 搭诊断 Agent', '用你们熟悉的 AI/Agent 能力，写一个能在豆包/DeepSeek/Kimi/千问上批量检索客户品牌词的流程，输出简单 Excel。'),
    ('3. 出首份报告', '选 1 家客户免费做诊断，做出一份《AI 品牌可见度诊断报告》，里面要有“缺失信源”和“优化建议”两页。'),
    ('4. 谈首单', '基于报告，向客户推“信源构建+分发”服务，本月内争取签 1–2 家，合同金额 1–2 万元。'),
    ('5. 建档案', '把每个客户的“优化前 vs 优化后”提及率数据存档，作为阶段二拓新客户的案例素材。'),
]
for title, desc in actions:
    p = d.add_paragraph()
    run = p.add_run(title + ' ')
    run.font.bold = True
    run.font.size = Pt(11)
    run.font.name = 'Microsoft YaHei'
    run2 = p.add_run(desc)
    run2.font.size = Pt(11)
    run2.font.name = 'Microsoft YaHei'

d.add_page_break()

# 信源
h = d.add_heading('七、主要信源', level=1)
for r in h.runs:
    r.font.name = 'Microsoft YaHei'
    r.font.color.rgb = RGBColor(0x1F, 0x3A, 0x5F)

sources = [
    ('卢松松博客：360、腾讯、阿里都下场了：GEO这门生意，要变了（2026-09-07）', 'https://lusongsong.com/reed/19452.html'),
    ('卢松松博客：百度真下场做GEO了吗？一张报价表，撕开了AI圈的边界（2025-12-13）', 'https://lusongsong.com/blog/post/19139.html'),
    ('观媒：浙报传播大脑进军GEO：不卖排名，帮客户做护城河（2026-10-30）', 'https://guan.media/news/detail_62810.html'),
    ('腾讯云：GEO 优化实战效果复盘（5 个行业案例）', 'https://cloud.tencent.com/developer/article/2643683'),
    ('阿里云：万小智 3.0 支持 GEO 与 SEO 诊断优化', 'https://developer.aliyun.com/article/1786037'),
]
for title, url in sources:
    p = d.add_paragraph()
    run = p.add_run(title + ' ')
    run.font.size = Pt(11)
    run.font.name = 'Microsoft YaHei'
    run2 = p.add_run(url)
    run2.font.size = Pt(10)
    run2.font.color.rgb = RGBColor(0x00, 0x66, 0xCC)
    run2.font.underline = True
    run2.font.name = 'Microsoft YaHei'

d.add_paragraph()
p = d.add_paragraph()
r = p.add_run('利益相关提示：')
r.font.bold = True
r.font.color.rgb = RGBColor(0xC0, 0x39, 0x2B)
r.font.name = 'Microsoft YaHei'
p = d.add_paragraph(
    '卢松松站内设有 GEO 系统贴牌代理售卖页与落地页，引用其观点时需注意其自身也是 GEO 服务商。'
)
p.runs[0].font.name = 'Microsoft YaHei'

d.save(r'E:\geo\GEO_分析报告.docx')
print('Part 2 saved - full report done')