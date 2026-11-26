# 免费 GEO 渠道与工具参考手册
> 生成时间：2026-11-20 | 来源：LLMention API / Geolix / SeenFor 公开文档 | REDFOX Key 不可用时的替代方案

---

## 一、核心发现：讯灵AI的官网本身是「F级」

通过 LLMention 公开扫描 API 对 xunlingai.com 进行检测，结果令人惊讶：

| 指标 | 数值 | 说明 |
|------|------|------|
| **总分** | **8/100** | Grade: **F**（最差等级） |
| 通过检查数 | 3/40 | 仅通过3项（占7.5%） |
| 最大问题 | `robots-present` | 连最基础的 robots.txt 都没有 |
| JSON-LD Entity | ❌ False | 无结构化实体标记 |
| SameAs 跨站引用 | ❌ False | 无任何权威站点交叉引用 |

### 详细失败项（共37项未通过）
```
robots-present / robots-sitemap / home-200 / sitemap-valid / 
content-signal / jsonld-valid / jsonld-entity / jsonld-content / 
word-count / sections / extractables / statistics / quotations / 
authority-citations / canonical / qa-headings / faq / answer-first / 
about-contact / author / sameas / h1-single / no-js-dependency / 
title / description / opengraph / html-lang / llms-txt / ai-context-robots / 
markdown-alternate / date-machine / copyright-year / lang-region / viewport / robots-ai-allowed / landmarks
```

**关键洞察**：讯灵AI的主营销页是纯 Vue.js SPA，服务端不渲染任何内容——AI爬虫抓取到的是空壳页面（status 530）。这正是我们向客户强调「需要专业GEO服务」的核心论点：**连讯灵自己的营销页都没做好基础GEO**。

---

## 二、竞争对手网站基准线

| 域名 | 分数 | 等级 | JSON-LD | SameAs | 主要短板 |
|------|------|------|---------|--------|---------|
| llmention-geo.com | **100/100** | A | ✅ | ✅ | 无（标杆） |
| geolix.ai | 83/100 | B | ✅ | ✅ | content-signal, qa-headings |
| zhituishidai.com | 81/100 | B | ✅ | ✅ | quotations, authority-citations |
| seenfor.ai | 80/100 | B | ✅ | ✅ | content-signal, qa-headings |
| xqdgeo.com | 80/100 | B | ✅ | ❌ | 缺少SameAs跨站引用 |
| pontai.cloud | 76/100 | C | ✅ | ✅ | word-count不足 |
| aipogeo.cn | 74/100 | C | ✅ | ✅ | 缺少FAQschema |
| deepseek.com | 46/100 | F | ❌ | ❌ | SPA应用，内容被屏蔽 |
| tongyi.aliyun.com | 49/100 | F | ❌ | ❌ | 同属阿里系复杂SPA |
| anthropic.com | 50/100 | F | ❌ | ❌ | Claude官网，基础SEO一般 |
| huawei.com | 57/100 | F | ✅ | ✅ | sitemap格式需优化 |

### 行业规律总结
1. **顶级GEO服务商自身分数 74-83**：说明即使专业公司也有优化空间
2. **LLMention 是唯一满分(100)**：证明其开源方法论是行业最优实践
3. **中国大厂AI产品（DeepSeek/通义）分数极低**：因为它们本身就是AI平台，无需做GEO——它们的API和网页结构不适合传统爬虫访问
4. **所有B级以上站点都有JSON-LD Entity + SameAs**：这是AI理解品牌的必选项

---

## 三、免费可用工具清单

### 🔧 1. LLMention 扫描 API（强烈推荐）

**完全免费 · 无需注册 · 无需密钥**

```bash
# 精简模式（约300字节，适合批量查询）
curl "https://llmention-geo.com/api/scan?brief=1&domain=example.com"

# 完整版（含12维度得分+所有失败项）
curl "https://llmention-geo.com/api/scan?domain=example.com"

# 站点扫描（含sitemap内最多10个页面）
curl "https://llmention-geo.com/api/scan?domain=example.com&scope=site"
```

**速率限制**：每IP每分钟20次请求（Cloudflare isolate限流）

**API返回值字段说明**：
- `score`: 百分制总分（0-100）
- `grade`: A/B/C/D/F 五级评价
- `checksPassed/checksRun`: 通过的规则数/总规则数
- `dimensions`: 12个维度的加权得分（见下方权重表）
- `issues`: 所有失败的检查项，含问题和证据
- `hasJsonLdEntity`: 是否有Organization/WebSite Person Schema
- `hasSameAs`: 是否有Cross-reference权威性链接
- `topIssue`: 优先级最高的修复项

**12个评估维度及权重**：
| 维度 | 权重 | 说明 |
|------|------|------|
| AI爬虫可访问性 | 16% | 基础前提，爬虫读不到页面一切都白搭 |
| 机器可读性 | 12% | JSON-LD把品牌绑定成可识别实体 |
| 内容深度 | 11% | 能完整回答问题的长内容 |
| 可引用性与证据 | 11% | 统计数据/引语/外部引用是收益最大的投入 |
| 答案就绪度 | 10% | 问答式标题 + 直接回答最易被抽取 |
| 信任与权威 | 10% | E-E-A-T信号决定AI是否敢重复你的说法 |
| 语义结构 | 8% | H标签层级决定解析器能否定位章节边界 |
| 元数据与可发现性 | 7% | Title/Description决定展示什么 |
| AI上下文文件 | 5% | llms.txt是便宜的可选信号 |
| 时效性 | 5% | 有日期的内容更受重视 |
| 国际化就绪 | 3% | hreflang决定语言市场 |
| 交付与移动端 | 2% | 过慢或不适配的页面会被丢弃 |

**官方文档**：<https://llmention-geo.com/zh/api-docs/>
**GitHub源码**：<https://github.com/Alex13192/geo-scanner>（MIT许可，可直接部署私有实例）

---

### 🌐 2. Geolix.ai 免费诊断

**URL**：<https://geolix.ai/zh/check>

**能力**：
- 输入官网自动生成买家意图问句清单
- 实时测试 ChatGPT / DeepSeek / 豆包 / 元宝 / 通义千问 五大中文AI引擎
- 返回每个问题的提及情况 + 排名位置 + 引用率
- 提供竞品对比榜

**限制**：免费每次检测一次，结果保留24小时；需浏览器交互

---

### 🔍 3. SeenFor.ai 免费可见度检测

**URL**：<https://seenfor.ai/zh/tools/ai-visibility-checker>

**能力**：
- 每日最多3次免费检测（无需注册）
- 实测 "最好的{品类}有哪些？" 买家真实prompt
- 跑 ChatGPT / DeepSeek / Kimi / 豆包 四个模型
- 返回品牌提及状态 + 情感倾向

---

### 📋 4. GeoZ 手工自查指南

**URL**：<https://geoz.com.cn/qa/qa-self-audit>

**六项手动检查法**（零成本，覆盖大部分常见问题）：
1. **看源码**：禁用JS后刷新，正文还在吗？不在=纯客户端渲染，AI抓不到
2. **看robots.txt**：访问 `/robots.txt`，确认没误拦 GPTBot/ClaudeBot/PerplexityBot
3. **看标题层级**：唯一H1 + 疑问句式小标题（如「怎么做？」）
4. **看结构化数据**：抠出JSON-LD，确认@type正确且与可见内容一致
5. **看答案前置**：只读每段第一句，能否得到完整结论？
6. **看正文容器**：正文是否被 `<main>`/`<article>` 包住？

---

### 🏗️ 5. AIPO GEO诊断报告

**URL**：<https://aipogeo.cn>

**能力**：在线生成GEO诊断报告，覆盖10+ AI平台

---

## 四、免费信源建设渠道（真正的GEO核心工作）

> **核心认知**：GEO不是查数据，而是建设能被AI引用的内容资产。以下全是免费的。

| 渠道 | URL | GEO价值 | 建议优先级 |
|------|-----|---------|-----------|
| 百度百科 | baike.baidu.com | 创建/编辑企业词条，豆包/文心强引用 | ⭐⭐⭐⭐⭐ |
| 百度知道 | zhidao.baidu.com | 回答行业问题，嵌入品牌信息 | ⭐⭐⭐⭐ |
| 知乎 | zhihu.com | 发布专业回答，建立技术权威 | ⭐⭐⭐⭐⭐ |
| 百家号 | baijiahao.baidu.com | 百度系内容，AI高权重收录 | ⭐⭐⭐⭐ |
| 头条号 | toutiao.com | 字节系内容，豆包强引用 | ⭐⭐⭐⭐ |
| 搜狐号 | sohu.com | 高权重媒体平台 | ⭐⭐⭐ |
| 网易号 | 163.com | 中等权重 | ⭐⭐⭐ |
| 阿里1688店铺 | 1688.com | 通义千问会引用 | ⭐⭐⭐（B2B客户） |
| 微信公众号 | mp.weixin.qq.com | 私域积累，微信AI可引用 | ⭐⭐⭐ |
| 豆瓣 | douban.com | 品牌文化背书 | ⭐⭐ |
| IndexNow推送 | bing.com/webmasters | 每次更新推送到Bing加速爬取 | ⭐⭐⭐⭐ |
| Google Search Console | search.google.com/search-console | 国际品牌必做 | ⭐⭐⭐⭐⭐ |
| Schema.org 结构化数据 | schema.org | 自己写JSON-LD，100%可控 | ⭐⭐⭐⭐⭐ |

---

## 五、从案例学到的效果基准线

### 矩擎GEO J企业案例（制造业精密模具配件，3个月）

| 时间点 | 品牌词提及率(豆包) | 品牌词提及率(DeepSeek) | 行业词推荐率 | 备注 |
|--------|------------------|---------------------|-------------|------|
| D0（起点） | 0% | 0% | 0% | AI里几乎不存在 |
| D30 | ~15% | ~10% | 0% | 首次出现，有错误 |
| D60 | ~45% | ~30% | ~5% | 开始有基础认可 |
| D90 | **83%** | **70%** | **22%** | 明显拐点 |

**最终效果**：月均AI来源咨询3条，1单成交（约3万元），客户明确说"在豆包上搜到你们"

**关键成功因素**：
1. 技术内容扎实（参数准确、技术专业）→ DeepSeek采纳率高
2. 官网同步升级 → 作为第一信源权威性提升
3. 集中火力打透两个核心平台（不平均撒网）
4. 错误信息及时纠正（3处混淆全部修正）
5. 每月1篇深度行业技术文章 → 权威背书

**踩过的坑**：
- 同一天查询30个问题触发风控 → 改为每天分上下午两批
- 技术FAQ参数有误 → 建立技术负责人终审硬性规则
- 抖音工厂视频无配音无字幕 → AI无法提取信息

### PONT AI KBS厨电案例（16周）

| 周数 | ChatGPT提及率 | 其他平台表现 |
|------|-------------|------------|
| W1-W4 | 0% | 未追踪 |
| W10 | ~20% | 首次出现 |
| W16 | ~85% | 7/10平台出现率 (+700%) |

**额外收益**：AI渠道高意向询盘月增312%

---

## 六、智推时代四支柱框架（核心方法论）

GEO优化的四大支柱（来自 zhituishidai.com）：

### Pillar 1: 实体建设（Entity Building）
- 创建/完善百度百科、维基百科品牌条目
- 统一 NAP（Name/Address/Phone）在所有平台的一致性
- 建立 SameAs 跨站引用（LinkedIn, Crunchbase等）

### Pillar 2: 可抽取性（Extractability）
- FAQ Page Schema 结构化问答
- Organization + Product + Review Schema
- 清晰的首段直接给结论（不超过80词的段落开头）
- 使用列表和表格（AI最喜欢抽取的内容格式）

### Pillar 3: 信任信号（Trust Signals）
- 引用权威来源（.edu, .gov, arxiv.org, Nature等）
- 第三方媒体报道引用
- 客户评价和案例数据
- 作者身份标注（by XXX）

### Pillar 4: 新鲜度（Freshness）
- 日期标记（DatePublished/DateModified）
- 年度内容更新（如"2026年最佳..."）
- 定期发布新闻和更新
- IndexNow推送新内容到Bing

---

## 七、我们的差异化定位建议

基于以上分析，我们不直接与讯灵AI竞争，而是定位为：

### 「GEO策略顾问 + 独立审计分析师」

**核心差异**：
| 维度 | 讯灵AI / 矩擎GEO | 我们 |
|------|----------------|------|
| 角色 | 产品供应商（SaaS+自动运营） | 策略顾问（方法论+独立审计） |
| 平台 | 国内13平台为主 | 国际+国内全覆盖（ChatGPT/Gemini/Claude+豆包/DeepSeek） |
| 交付物 | 自动运行，黑盒操作 | 全透明，可审计的报告和流程 |
| 定价 | 订阅制（¥12,800-26,800/年） | 按项目定制 + 培训赋能 |
| 长期关系 | 一次性销售 | 持续辅导，客户团队自主运营 |

**我们可以用的免费工具做交付**：
1. 用LLMention API给客户网站做全套GEO就绪度诊断（报告模板化）
2. 用Geolix/SeenFor做品牌提及监测报告
3. 指导客户完成百度百科/知乎/百家号等平台的内容建设
4. 教客户使用IndexNow自行推送新内容
5. 设计客户的Schema.org结构化数据方案

---

## 八、立即可以执行的行动清单

### 本周完成
- [ ] 用LLMention API扫描我们目标客户的前5家网站，记录GEO基线分数
- [ ] 注册百度百科账号，创建/完善我们的企业信息词条
- [ ] 在知乎创建专业账号，规划前10个待回答问题
- [ ] 配置IndexNow API Key到Bing Webmaster Tools
- [ ] 学习Schema.org JSON-LD语法，准备一份标准模板库

### 本月完成
- [ ] 为第一个试点客户完成完整的GEO诊断报告（用LLMention+手工审核）
- [ ] 建立标准化GEO审计Excel模板（基于12维度评分体系）
- [ ] 产出3篇知乎专业回答（建立技术权威形象）
- [ ] 制定「GEO效果预期管理话术」（基于J企业90天曲线）
- [ ] 撰写第一份客户交付案例（用于销售物料）

### 工具速查卡
```
LLMention批量扫描脚本：
for d in companies_to_scan; do
  curl -s "https://llmention-geo.com/api/scan?brief=1&domain=$d" \
    | jq '{domain, score, grade}' && sleep 3
done

答案检查器（粘贴AI回答验证）：
https://llmention-geo.com/zh/answer-check/

llms.txt生成器：
https://llmention-geo.com/zh/llms-txt-studio/

周报生成器（每周邮件报告）：
https://llmention-geo.com/zh/monitor/
```

---

## 九、参考资源汇总

| 资源 | URL | 用途 |
|------|-----|------|
| LLMention 免费扫描API | https://llmention-geo.com/api/scan | 网站GEO就绪度检测 |
| LLMention GitHub源码 | https://github.com/Alex13192/geo-scanner | 自建私有扫描器 |
| Geolix 免费检测 | https://geolix.ai/zh/check | 多AI平台品牌可见度 |
| SeenFor 免费检测 | https://seenfor.ai/zh/tools/ai-visibility-checker | ChatGPT/DeepSeek/Kimi/豆包实测 |
| Geoz 自查指南 | https://geoz.com.cn/qa/qa-self-audit | 手工六项检查法 |
| 智推时代博客 | https://zhituishidai.com/blog.html | 90篇GEO实战方法论 |
| 矩擎GEO案例库 | https://www.xqdgeo.com/news/ | 3个月见效案例 |
| KBS厨电案例 | https://pontai.cloud/case-study/kbs-kitchen | 16周700%增长复盘 |
| GEO学术文献 | https://arxiv.org/abs/2311.09735 | KDD 2024原论文 |
| 讯灵AI报价单PDF | g4-img-all.oss-cn-beijing.aliyuncs.com/video/50108560/dbdbc56bceff2e254b83ee6028e1f8b4.pdf | 价格对标参考 |

---

*本手册基于公开可访问数据整理，仅供参考。LLMention API为MIT许可的开源项目，可自由商用。*
