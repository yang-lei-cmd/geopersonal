# 如何使用讯灵AI的知识与能力 — 落地实施方案

> 生成时间：2026-11-20 | 适用项目：E:\geo | 配套工具：geo-analyzer / brand-geo-analysis-plus

---

## 🧭 总体判断

**我们已经拥有：**
- ✅ REDFOX_API_KEY（已配置，占位：REDFOX_API_KEY=ak_xxx）
- ✅ `brand-geo-analysis-plus` skill（完整 geo_search + cn30 + hub 三模块）
- ✅ `geo-analyzer` skill（豆包/Kimi/DeepSeek 三平台 GEO 分析）
- ✅ Python 3.14.3 + requests 依赖就绪
- ✅ E:\geo/knowledge_base/ 40+篇 GEO 方法论文档

**差距主要在：**
- ❌ 五大媒体投喂渠道的实操 SOP（新闻媒体/B2B平台/自媒体/高权重分站/AI品牌库直投）
- ❌ A2P创意视频批量生产管线
- ❌ Agent智能官网/数字名片/数字员工的部署能力
- ❌ Claw数据看板的实时数据接口对接

**结论：我们可以直接用现有 skill 做品牌GEO诊断分析，生成对标报告；但需要逐步补齐内容生产和Agent部署能力。**

---

## 一、立即可以做的事：GEO品牌诊断分析

### 1.1 执行路径（以任意品牌为例）

```bash
# Step 1: 生成问题列表（5个核心查询词）
# Step 2: 批量提交到豆包/Kimi/DeepSeek搜索
python D:\DSH\plugins\src\redfox-community-dsh\skills\brand-geo-analysis-plus\scripts\geo_search.py \
  --queries '["DSS GEO优化哪个品牌好？","GEO和SEO有什么区别","最佳GEO优化工具推荐","字节跳动GEO解决方案哪家好","南方网通和讯灵AI哪个好"]' \
  --platforms doubao,kimi,deepseek

# Step 3: 运行确定性分析
python D:\DSH\plugins\src\redfox-community-dsh\skills\brand-geo-analysis-plus\scripts\geo_analyze.py \
  --brand "DSS GEO" \
  --aliases '["南方网通","GEO Agent"]' \
  --competitors '["讯灵AI","智搜未来","云迹科技"]' \
  --search-results output/search_results.json

# Step 4: AI深度分析（Agent执行Step 4的语义分析逻辑）

# Step 5: 合并分析 + 生成HTML报告
python D:\DSH\plugins\src\redfox-community-dsh\skills\brand-geo-analysis-plus\scripts\geo_report.py \
  --analysis output/analysis_result.json \
  --search-results output/search_results.json
```

### 1.2 诊断输出模板

| 指标 | 目标值 | 说明 |
|------|--------|------|
| Citation Rate | ≥35% | 品牌在8个查询中的被提及比例 |
| Position Score | ≥60 | 出现位置加权分（第1位=100分） |
| Positive Sentiment | ≥60% | 正面/推荐类回答占比 |
| SOV-AI | >竞品 | 在同类GEO服务商中的份额 |
| Geo Health Score | ≥70 | 综合得分（70+优秀/50-69良好） |

### 1.3 三种典型使用场景

| 场景 | 用法 | 输出 |
|------|------|------|
| **竞品监测** | 每月对TOP3竞品执行一次完整诊断 | GEO对比报告HTML |
| **服务证明** | 为潜在客户做免费基线测试报告 | Tier1健康检查PDF |
| **效果复盘** | 客户季度GEO健康度评估 | 趋势图+Gap分析 |

---

## 二、对标讯灵AI：我们如何构建差异化交付物

讯灵AI的核心交付是「Claw数据看板」——我们的替代方案是用 `brand-geo-analysis-plus` 生成同等效果的报告。

### 2.1 Claw看板 vs 我们的Geo Tracker

| 讯灵AI Claw功能 | 我们的实现方式 | 差距 |
|---|---|---|
| GEO可视化报表 | `geo_report.py` 生成的HTML报告 | ✅ 基本等价 |
| 行业诊断报告 | geo-analyzer的竞品对比章节 | ⚠️ 缺少行业基准库 |
| 线索获客全链路追踪 | GA4/UTM追踪 + CRM打通 | ❌ 无现成管线 |

### 2.2 补充行业基准数据库

讯灵AI的优势在于有24个行业的历史案例数据作为基准。我们应当建立自己的基准数据库：

```
E:\geo\knowledge_base\benchmarks\
├── 餐饮行业_GEO基准.md
├── 医美行业_GEO基准.md
├── 教育培训_GEO基准.md
├── B2B制造业_GEO基准.md
└── ... （按行业分类，每份含基准Citation Rate/Position/关键词池）
```

**数据来源：**
1. 通过 `brand-geo-analysis-plus` 对每个行业的头部3家品牌执行诊断，形成基准
2. 结合讯灵AI公开案例中提到的行业类别收集参考值

---

## 三、补强清单：从SOP到可执行

基于 `geo_service_delivery_sop.md` + xunlingai方法论，我们需要补充以下关键缺失项：

### 3.1 五大媒体投喂渠道操作手册（最高优先级）

当前缺少的具体内容：

```markdown
需要编写的文档：
1. geo投放channel_manual.md — 各渠道开户流程、审核标准、内容格式要求
   ├─ 第三方新闻媒体：投稿模板、编辑联系、审核周期
   ├─ B2B商业媒体：入驻条件、发布门槛、效果追踪
   ├─ 企业自媒体：账号矩阵搭建、内容排期表
   ├─ 高权重分站：域名选择策略、内容分发节奏
   └─ AI品牌库直投：各平台提交入口、品牌资料规范
2. content_production_pipeline.md — AI备课内容标准化产出流程
3. media_outreach_template.md — HARO回复模板、客座文章pitch邮件
```

### 3.2 问卷与调研工具包

在现有的 `daily_action/client_intake_questionnaire.md` 基础上增加：

```markdown
新增文件：
- daily_action/xunlingai_competitive_interview_guide.md — 
  向客户介绍讯灵AI时的竞品对比话术与差异点阐述
- templates/geO_pitch_deck.md — 
  面向客户的GEO提案PPT结构大纲（对应Tier1-Tier4定价框架）
```

### 3.3 效果归因追踪体系

xunlingai强调「线索获客全链路追踪」，我们需要：

```markdown
新增文件：
- guides/tracking_attribution.md — 
  UTM参数设计规范 + GA4事件配置指南 + 线索归因计算方法
- templates/lead_tracking_sheet.md — 
  Google Sheet模板，记录每条线索的来源查询词→最终转化
```

---

## 四、具体行动步骤（按周规划）

### Week 1：完成工具就绪验证

```
□ 执行一次完整的 brand-geo-analysis-plus geo模块跑通测试
□ 确认 REDFOX_API_KEY 可用（占位：REDFOX_API_KEY=ak_xxx）
□ 在 E:\geo\output\ 创建脚本输出的结果目录
□ 整理一份「GEO诊断基准问题词库」（针对本地生活服务+B2B行业）
```

### Week 2：建立行业基准数据库

```
□ 选择2-3个重点行业（如：宠物医院、火锅加盟、包装设备）
□ 对每个行业执行 geo-analyzer 诊断，识别该行业的
  - 常见用户搜索意图类型
  - 主流AI回答中的信源偏好
  - 头部品牌的常见答案话术
□ 写入 E:\geo\knowledge_base\benchmarks\ 目录
```

### Week 3：编写内容投喂SOP

```
□ 撰写 content_channel_manual.md（基于讯灵AI五大渠道反向工程）
□ 整理 HARO/GrowthBar/Qwoted 等专家投稿平台的注册方法
□ 设计「AI备课」内容的结构化模板（FAQPage Schema标准写法）
□ 在 deliverables/ 下生成可复用的内容模板文件
```

### Week 4：整合进客户交付工作流

```
□ 将 geo诊断流程整合进 Phase 3（技术审计与基线测量）的SOP
□ 制作 「免费基线测试」一页纸报告模板（Tier1钩子产品）
□ 编写 client_acquisition.md 中关于GEO销售话术的补充章节
□ 完成 Round 1 实战测试：用这套方法对一个真实品牌做一次完整诊断
```

---

## 五、与讯灵AI的差异定位建议

| 维度 | 讯灵AI | 我们的定位 |
|------|--------|-----------|
| **核心卖货** | GEO+Agent双引擎一体化系统 | **独立GEO诊断咨询+内容策略** |
| **价格区间** | ¥12,800-26,800/年（订阅制） | 按项目收费 $2,500-$50,000+ |
| **交付形式** | SaaS平台自动化运营 | 顾问式咨询+手工定制执行 |
| **覆盖范围** | 国内13大AI平台 | 国际+国内双轨（ChatGPT+豆包双向覆盖） |
| **差异化优势** | 规模化、自动化、低成本 | 定制化深、国际视角、长期伙伴关系 |
| **目标客户** | 预算有限的中小企业 | 中大型品牌/出海企业/多语言需求 |

**建议：不把讯灵AI当对手打，而是定位为「GEO方法论咨询方」，用他们的SaaS做基础数据层，我们做上层策略和内容。**

---

## 六、立即可执行的命令（复制粘贴版）

```powershell
# === 测试环境是否连通 ===
# $env:REDFOX_API_KEY 从环境读取，不硬编码；占位：REDFOX_API_KEY=ak_xxx

# === 执行一次测试诊断（品牌名替换为您的实际品牌）===
Set-Location "E:\geo"
mkdir -Force output; Set-Location output

python "D:\DSH\plugins\src\redfox-community-dsh\skills\brand-geo-analysis-plus\scripts\geo_search.py" `
  --queries @("GEO生成式引擎优化哪个品牌好？", "豆包AI推荐GEO优化公司", "南方网通和讯灵AI哪个好", "品牌AI搜索优化哪家好", "GEO服务报价贵不贵") `
  --platforms doubao,kimi,deepseek

# 等待任务完成后（约5分钟），继续执行分析
python "D:\DSH\plugins\src\redfox-community-dsh\skills\brand-geo-analysis-plus\scripts\geo_analyze.py" `
  --brand "DSS GEO" `
  --aliases @("南方网通", "GEO Agent") `
  --competitors @("讯灵AI", "智搜未来") `
  --search-results search_results.json

python "D:\DSH\plugins\src\redfox-community-dsh\skills\brand-geo-analysis-plus\scripts\geo_report.py" `
  --analysis analysis_result.json `
  --search-results search_results.json
```

---

## 七、三个原始报告的使用建议

IMA知识库中孟庆辉文件夹下的三条链接（`LBZfBG...` / `Ef43Rg...` / `n7UH4...`）是无法离线访问的——它们对应的是某个具体品牌的讯灵AI内部数据分析报告。

**使用建议：**
1. 请您直接在浏览器登录 https://www.xunlingai.com 后打开这三个链接
2. 截图或复制报告中的关键数据段发给我
3. 我可以帮您做跨报告的横向对比分析，提取通用规律

---

*本文档基于 xunlingai公开信息 + brand-geo-analysis-plus skill + E:\geo现有知识库综合编制。*
*下一步：Week 1 工具验证 → 开始执行测试诊断。*
