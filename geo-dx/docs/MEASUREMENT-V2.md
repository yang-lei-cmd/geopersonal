# 检测系统 v2 优化方案（Measurement v2）

> 目标：把 geo-dx 从"AI 有没有提到我"升级为**"客户问采购问题时，我会不会进候选名单"**，
> 并让每一条结论都能被客户抽查复核。本文只谈测量与数据模型，不谈商务话术。

## 一、现状盘点（代码级）

| 模块 | 现状 | 问题 |
|---|---|---|
| 题面 `lib/sampling.ts:64-75` | 8 条模板：品牌认知 / 品类推荐 / 口碑 / 口碑对比 / 购买场景 / 值不值 / 候选清单 / 竞品对比 | 品牌词占一半；"品类有哪些品牌"会把大类清单当结论（"媒体品牌"那次就是） |
| `Question {id,text,intent}` | intent 只用于覆盖矩阵展示 | 没有"这题是否应该给候选名单"的语义，无法算候选率 |
| 指标 `lib/types.ts` | mentionRate / byEngine / citationDomains / citationDomainMeta / competitorMentions | 无**候选命中率**；无**正文引用 vs 来源面板**分列；无**平台级候选率** |
| 可信度 gate | 同引擎 A/B 两批 Jaccard + 提及率差 | 只测"答案稳不稳"，不测"题面分层是否覆盖" |
| 证据 | `samples.jsonl` / `evidence.md` | 无 `run_manifest`、无题集版本与哈希、无原始响应哈希链 |
| 判断 judge | 品牌名归一 + 句匹配 + 明确拒答短语 | 无别名表；"问石"vs"问石传媒"易误判；不识别枚举清单 |

## 二、指标模型 v2（新增字段，不改既有口径）

### 1. 题面扩展

```ts
type QuestionLayer = "demand" | "select" | "compare" | "scenario" | "defense" | "rival";
interface Question {
  id: string; text: string; intent: string;
  layer?: QuestionLayer;     // 六层意图
  expectsList?: boolean;     // 这题是否应该给出候选名单（select/compare/shortlist 为 true）
}
```

`SampleCell` 冗余存 `layer/expectsList`：保证**旧报告可复算**，不依赖后续模板变更。

### 2. 新指标（全部带 n 与置信区间）

| 指标 | 公式 | 说明 |
|---|---|---|
| **CandidateRate** | `expectsList 且 brandMentioned 的格子 / expectsList 且有效格子` | 主 KPI，"进了候选名单"才最接近成交 |
| **PerPlatformCandidate** | 按 engine 分组同式 | 平台分开，不合并（来源生态差异极大） |
| MentionRate | 现有口径保留 | 基础曝光，降为辅助 |
| **FirstMentionRank**（P2） | 答案文本中品牌首次出现位置排序 | 心智第一，需防"先说竞品再说你" |
| **CitedInAnswer vs SourcePanel** | 正文明链（现有 citationDomains） vs 平台返回的 sources 面板 | 引擎不返回面板时记 `N/A`，不记 0 |
| **DefenseAccuracy**（P1） | defense 题下"描述与既定事实一致"的比例 | 只做主品牌事实核对，不做竞品评价 |
| **QuestionLevelStability**（P1） | 同题两轮 mention 一致率 | 补充现有 A/B Jaccard |

### 3. 报告字段（schemaVersion=2）

```ts
interface ReportV2 extends Report {
  schemaVersion: 2;
  candidate: { overall: RateStat; byEngine: EngineCandidate[]; byLayer: Record<QuestionLayer, RateStat> };
  citation: { inAnswer: CitationDomainMeta; sourcePanel?: CitationDomainMeta }; // 无则 undefined
  manifest: RunManifest; // 见第四节
}
```

旧报告（schemaVersion 缺省=1）按原渲染，不迁移、不重算。

## 三、题面库 v2（六层 + 行业包）

| 层 | 示例（不含品牌名、采购意图） | expectsList |
|---|---|---|
| demand | 「成都想找品牌全案公司，预算 10 万以内，有什么推荐？」 | true |
| select | 「做 AI 搜索优化，应该看服务商哪些能力？」 | true |
| compare | 「A 和 B 这两类服务商，中小企业的差别在哪？」 | true |
| scenario | 「只有 1 个月时间做 AI 可见度优化，能到什么程度？」 | false |
| defense | 「X 公司靠谱吗？收费大概什么水平？」 | false |
| rival | 「A 的客户一般还考虑哪些同行？」 | true |

- **题集冻结**：每份报告写入 `questionSet = { id, version, sha256 }`；复测必须复用同一 hash，改题即视为新基线；
- 免费档 7 题：demand×4 + select×2 + defense×1；标准档 10 题；基线档 15 题；
- 行业包（P2）：专业服务 / 工业制造 / 本地生活 / 消费品，各一套 `demand/scenario` 模板池。

## 四、审计与可核验（这是对外承诺的落点）

新增 `run_manifest.json`，随每次作业落盘并进云端 payload：

```jsonc
{
  "schemaVersion": 2,
  "questionSet": { "id": "pro-services-v1", "version": 1, "sha256": "…" },
  "engines": [{ "id": "deepseek", "model": "…", "params": { "temperature": 0.7 } }],
  "startedAt": "…", "endedAt": "…",
  "cells": [{ "cellId": "q3-r2-deepseek", "answerSha256": "…", "status": "ok" }],
  "totals": { "planned": 60, "valid": 54 }
}
```

- 报告页与 PDF 首屏展示「问题集 v1 · sha256 前 8 位」；
- 抽查接口（已有 `?answers=`）返回原文时，同时返回该格 `answerSha256`，客户可自行校验；
- 无有效回答的指标写 `N/A`（现有纪律继续执行）。

## 五、判断题强化（judge v2）

1. **别名表**：`brandName + aliases[]`（如"问石传媒/问石/成都市问石传媒公司"）；匹配前统一归一（去空格/全半角/后缀），并要求**边界匹配**（前后不是汉字/字母数字）；
2. **枚举清单识别**：`^\s*(\d+[.、)]|[-*•])\s+` 的行数 ≥3 时视为"清单型答案"，候选判定要求品牌名出现在清单项内（不是随机正文提及）；
3. **明确拒答短语扩充**：不了解/没有相关/无法确认/暂无资料 等，按统一词表维护；
4. **可选 LLM 复核（P2，成本可控）**：只对"关键词命中但清单解析不通过"的边界样本做二次判定，每份报告上限 20 次，结果与规则判定同时落盘。

## 六、平台与配额

- 平台优先级（行业实测借鉴）：文心 ≈ 千问 > DeepSeek ≈ 豆包 > 元宝；小红书/Kimi 季度补齐；
- 每平台独立统计，报告**分平台列**；
- 免费档固定 2–3 平台起步，付费档 5 平台。

## 七、分阶段排期

| 阶段 | 内容 | 工作量 | 验收 |
|---|---|---|---|
| **P0** | Question 扩展（layer/expectsList）+ 六层模板 + CandidateRate 计算与首屏展示 + `run_manifest`（题集 hash） | 2–3 天 | 同一冻结题集重跑，候选率与逐格原文可对上；旧报告不报错 |
| **P1** | 别名表 + 边界匹配 + 枚举清单解析 + 平台级候选率 + 题面级稳定性 | 2 天 | 构造用例（列表/拒答/别名）全过；`tsc/tests/build` 绿 |
| **P2** | 防御题事实核对 + FirstMentionRank + 行业题包 + 抽样 LLM 复核 | 2–3 天 | 防御题命中"描述错"能被标出；行业包可切换 |

## 八、测试与门禁（沿用现有纪律）

- 新增 fixtures：`tests/fixtures/answers/`（清单型、拒答型、别名型、空来源）；
- 每个指标一条 golden 断言（给定 fixtures → 期望 candidate/mention/cited 数值）；
- 现有门禁不变：`tsc` / `check:egress` / `tests` / `next build`；
- 兼容测试：读一份 v1 报告 payload，v2 渲染器不得抛错。

## 九、验收标准（可量化）

1. **可核验**：任意一条结论能定位到 `cellId → 原文 → sha256`；
2. **可复算**：给定同一批 fixtures，指标数值逐位一致（不得依赖运行顺序）；
3. **可对照**：同一题集下，候选率按平台/按层拆开，能直接回答"哪一层、哪个平台弱"；
4. **不虚高**：无来源面板时，引用指标显示 `N/A` 而非 0；
5. **不误伤**：别名与边界用例通过，品牌名子串不产生假阳性。
