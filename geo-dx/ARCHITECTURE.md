# geo-dx 架构与实现说明

> 这份文档回答「系统由哪些层组成、一次诊断在代码里怎么跑、每个数字怎么算出来的」。
> 上手命令、环境准备、真机实测记录在 [README.md](README.md)；本文与 README 冲突时，以本文所述代码为准。
>
> 代码快照：2026-11-27 · Next.js 15 App Router · 零运行时依赖（除 Next/React）

---

## 0. 一句话

拿客户品牌名去问多家 AI 平台的**直连接口**，统计回答里有没有提到它、提到了谁、引用了哪些域名，
再用**同引擎 A/B 双组交叉核对**判断这批样本能不能当结论用。全流程确定性可复算，每个数字都能回到原文。

三条硬规矩贯穿全仓：

1. **只测 AI 回答层** —— 不出网到平台以外的任何域名，运行期白名单 + 静态闸门双层守着。
2. **未测就是未测** —— 无有效回答时比率是 `null` 而不是 `0`；失败、拒答、跳过各有独立计数。
3. **每个数字能回到原文** —— 判定是确定性规则（归一化 + 句级匹配），工件里存逐条问答。

---

## 1. 分层：六层，依赖只向下

```
呈现层    app/*/page.tsx · components/*.tsx          只读 DTO，不自己算数字
─────────────────────────────────────────────────────────────────────
接口层    app/api/**/route.ts                         校验 → 限流 → 调用 lib，薄
─────────────────────────────────────────────────────────────────────
编排层    lib/pipeline.ts · lib/queue.ts               作业生命周期与阶段状态机
─────────────────────────────────────────────────────────────────────
领域层    lib/stages/*.ts · lib/stats/*.ts · lib/judge.ts   采集/统计/闸口/判定，纯逻辑
─────────────────────────────────────────────────────────────────────
外部 IO   lib/engine-client.ts · lib/egress.ts         唯一 HTTP 出口 + 出网闸门
─────────────────────────────────────────────────────────────────────
契约/持久 lib/types.ts · lib/store.ts · lib/leads.ts    唯一真相 + 单文件 JSON 存储
```

关键纪律：**比率只在 `lib/stages/stats.ts` 产出**，页面、API、工件都不允许二次计算——
这是旧仓 geo-app「三个页面三套分母」事故的直接对策。

---

## 2. 目录与代码地图

### 2.1 契约与配置

| 文件 | 职责 | 关键导出 |
| --- | --- | --- |
| `lib/types.ts` | 全仓唯一类型真相（304+ 行） | `ENGINE_IDS`（7 家）、`SampleCell`、`SampleSpec`、`SampleTally`、`RateStat`、`GateVerdict`、`DiagnosisReport`、`DiagnosisJob`、`REPORT_LIMITS` |
| `lib/config.ts` | 免费模式的产品边界集中地 | `FREE_MODE`、`FREE_PROFILE`、`PER_IP`、`GLOBAL_DAILY`、`LEAD_PER_IP`、`REPORT_TTL_DAYS`、`LEAD_TTL_DAYS`、`PRIVACY_VERSION` |
| `lib/engines.ts` | 7 家平台的默认 base/model/key 环境变量名 | `ENGINES`、`resolveEngine()`、`configuredEngines()`、`engineName()` |
| `lib/industries.ts` | 内置行业表（品类词兜底建议） | `INDUSTRIES`、按 id 查询 |
| `lib/egress.ts` | 出网白名单 + 运行期闸门 | `AI_EGRESS_HOSTS`、`isAllowedEgressHost()`、`assertEgressAllowed()`、`EgressBlockedError` |

### 2.2 入口与校验

| 文件 | 职责 |
| --- | --- |
| `lib/submission.ts` | `validateSubmission()`：品牌名/官网/竞品/题面/轮次全量校验，错误一次性返回 |
| `lib/pipeline.ts` | `submitDiagnosis()` 建作业入队；`runJob()` 跑完整链路；`RUN_BUDGET_MS = 10 分钟` |
| `lib/queue.ts` | 进程内串行队列：一次只跑一个作业，`drain()` 收尾补扫修竞态 |
| `lib/store.ts` | `jobs.json` 原子写、损坏隔离、200 条上限、过期连同工件目录删除、启动/提交前的状态调谐 |
| `lib/leads.ts` | `leads.json` 留资存储，90 天 TTL，同一作业只留一次；读失败抛 `LeadsReadError`（不隔离、不写空），剥 BOM |
| `lib/ttl.ts` | 保留期清扫三入口：`sweepNow()`（提交时保证跑）、`maybeSweep()`（读路径 10 分钟节流）、`startTtlSweeper()`（启动起 6 小时定时，`unref`）；任一侧失败只标 `failed`，从不向调用方抛 |

### 2.3 诊断链（业务核心）

| 文件 | 职责 | 关键函数 |
| --- | --- | --- |
| `lib/sampling.ts` | 先定计划再执行：题面 × 轮次 × 引擎 = 计划调用数 | `buildSampleSpec()`、`describeSpec()`、`TEMPLATES` |
| `lib/stages/collect.ts` | 照计划串行采样，每次调用都落一格 | `collect()` |
| `lib/engine-client.ts` | 唯一 HTTP 出口：出网校验 → 调用 → 错误分类 | `callChat()`、`classify()`、`pickAnswer()` |
| `lib/judge.ts` | 确定性提及判定（不用 LLM 判 LLM） | `judgeBrandText()`、`normalizeText()`、`coreBrandName()` |
| `lib/stages/stats.ts` | 唯一产出比率的地方 | `computeStats()` |
| `lib/stages/gate.ts` | 同引擎 A/B 双组一致性闸口 | `evaluateGate()`、`DEFAULT_THRESHOLDS` |
| `lib/artifacts.ts` | 工件落盘：`report.json` + `evidence.md` + `samples.jsonl`（原子写） | `writeArtifacts()` |

### 2.4 纯算法（无副作用，单测重点）

| 文件 | 职责 |
| --- | --- |
| `lib/stats/wilson.ts` | `rateStat(k, n)`：点估计 + Wilson 95% 区间；`n=0 → p/ci95 均 null` |
| `lib/stats/jaccard.ts` | `jaccard(a,b)`、`shingles()`（中文 2-gram / 英文整词）、`evidenceSet()` |
| `lib/stats/citations.ts` | `extractUrls()`、`domainOf()`、`aggregateCitationDomains()`（分母 `citedAnswers`） |
| `lib/stats/mentions.ts` | `buildMentionComparison()`：主品牌与竞品同分母同规则 |
| `lib/ui-state.ts` | 首页状态机纯函数：`pollAction()`（wait/stop/redirect）、`canSubmit()`（失败后必须放行重试） |
| `lib/intake.ts` | 填写页（`/start`）的规则层：四步草稿 `IntakeDraft`、`validateStep()`（逐字段中文原因，**校验的是原值，不是归一化后的值**）、`canAdvance()`、`buildSubmitPayload()`（免费档强制 `standard` × 2 轮且不带题面）、`serializeDraft()/parseDraft()`（localStorage 草稿，带 `v:1`，坏数据返回 null）；限额常量与 `lib/submission.ts` 同值，页面不写第二套规则 |
| `lib/diagnosis-table.ts` | 诊断表翻译层：`buildDiagnosisTable(report)` 把报告翻成固定六行结论，`diagnosisCsv(table)` 导出；六行阈值常量全在本文件顶部，**组件与页面不许另算指标**（口径见 §5.7） |
| `lib/csv.ts` | CSV 单点实现：`CSV_BOM`、`csvCell()`（先防公式注入、再按需加引号）、`toCsv()`（CRLF）；历史页与诊断表共用 |
| `lib/file-name.ts` | 下载文件名清洗：`safeFileName()` 清掉 `\ / : * ? " < >`、竖线、换行与制表符并截 60 字；`artifactFileName(kind, brand, runId, ext)` → `geo-dx-<kind>-<品牌>-<runId>.<ext>` |
| `lib/health.ts` | 健康判定纯函数：`buildHealth()` 五项检查（数据目录真写一次、库可读、队列卡死、引擎就绪、最近 5 条全灭）；`describeHealth()` 压成告警正文 |
| `lib/storage-probe.ts` | 持久化探测：`.volume-marker.json` 记账——首次启动 `boots=1` 记 `durable:false`，第二次仍看到标记才 `durable:true`（结果挂 `globalThis`，跨 route 共享） |
| `lib/admin-overview.ts` | 后台总览聚合（纯只读）：`buildAdminOverview({jobs,leads,queue,dataDir,href})` → 状态计数 / 最近 20 条 / 线索 10 条 / 队列 / TTL；提及率换算成 **0–100** 的数（无报告是 `null` 不是 0），`href` 可注入便于测试；`overviewHeadline()` 出人话。

> 本章只列 `lib/` 与脚本；呈现层组件（结果页诊断表卡、下载按钮等）见 §7。

### 2.5 限流与安全

| 文件 | 职责 |
| --- | --- |
| `lib/rate-limit.ts` | 滑动窗口内存限流：`hit()` / `peek()` / `clientIp()`；`MAX_KEYS=5000` 时清理 24h 静默桶 |
| `lib/report-token.ts` | 报告访问签名：`signReportToken()` / `verifyReportToken()` / `reportHref()`；密钥三级来源（env → `data/result-secret` → 内存临时） |
| `lib/admin-gate.ts` | 运维闸门：`isAdminAuthorized()`（`x-admin-token` / `?token=` / 12 小时会话 cookie 三选一）；未配置 `GEO_ADMIN_TOKEN` 时**默认关闭，不是默认放行** |
| `lib/admin-session.ts` | 后台会话 cookie：`<签发毫秒>.<HMAC-SHA256>`、12 小时过期、HttpOnly + SameSite=Lax、`timingSafeEqual` 比对；口令为空即后台关闭 |

### 2.6 脚本（离线工具）
| 文件 | 用途 |
| --- | --- |
| `scripts/check-egress.mjs` | 静态出网闸门：URL 字面量白名单、`lib/` 下 fetch 必须登记并含 `assertEgressAllowed(`、登记文件必须存在 |
| `scripts/smoke.mts` | 真机冒烟：读 env 文件 → 跑完整链路 → 打印全指标（独立临时 `GEO_DATA_DIR`） |
| `scripts/probe-engine.mts` | 单引擎探针：1 次调用区分 401 / 404 / 超时，走与正式采样同一代码路径 |
| `scripts/check-deploy.mjs` | **上线自检**：13 项只读探针（配置 / 健康 / 引擎字段 / `/start` 四步 / 无签名 404 / 后台闸门 / 登录 / 响应头 / 持久化 / TLS），任一 FAIL 即 exit 1 |
| `scripts/health-watch.mjs` | **uptime 探针**：打 `/api/health`，连续 N 次失败才告警（feishu / dingtalk / slack / generic webhook），恢复补一条、状态文件去重 |
| `scripts/health-cron.sh` | **cron 入口**：自己找 node（显式 → PATH → 常见路径 → nvm），找不到就走一次性容器，解决「宿主机没 node / 路径不对」 |

### 2.7 进程启动

| 文件 | 职责 |
| --- | --- |
| `instrumentation.ts`（根） | Next 启动钩子 `register()`：只在 nodejs 运行时、非构建阶段跑一次状态调谐（见 §3.2）；**不做**工件目录对账（库异常时那会误删交付物） |

---

## 3. 端到端链路

```
浏览器表单
  │ POST /api/submit
  ▼
① 校验 validateSubmission()         不合法 → 400（不消耗额度）
② 引擎预检 configuredEngines()      一家未配 → 503 NO_ENGINE（不建作业）
③ 免费模式限流 peek→hit             超限 → 429 + Retry-After
④ 档位强制 FREE_PROFILE=standard    防止用大请求绕过「按次数」限流
⑤ submitDiagnosis()                 createJob(queued) → enqueue → 返回 202 {jobId, position}
  ▼
⑥ runJob()（队列内串行，预算 10 分钟）
   计划 buildSampleSpec()           题面/轮次/引擎固定，plannedCalls 写进报告
   collect()                        引擎 × 题面 × 轮次 串行；每次调用落一个 cell
   computeStats()                   valid / 提及率 / 按引擎 / 引用域名 / 竞品
   evaluateGate()                   同引擎 A/B 双组：Jaccard + 提及率差
   组装 DiagnosisReport + warnings + limits
   writeArtifacts()                 data/runs/<runId>/{report.json,evidence.md,samples.jsonl}
   updateJob(succeeded, report)
  ▼
⑦ 前端 2.5s 轮询 /api/status/{id}   succeeded → 跳 /result/{id}?t=…；failed → 停止轮询、解锁按钮
⑧ 结果页先验 `?t=` 签名再读 store 渲染（第一张卡 = 诊断表，`buildDiagnosisTable(report)` 现算，口径见 §5.7）；历史页把作业压成 `JobSummary[]` → 客户端过滤/导出
```

失败分支统一落 `job.error = { code, message }`，并把处于 running 的阶段标 failed——
不抛到 API 层，保证「提交成功但跑失败」在页面上看得见。

### 3.1 阶段状态机

| 阶段 | 正常路径 | 失败/跳过语义 |
| --- | --- | --- |
| `collect` | pending → running → succeeded | 无引擎 → failed(NO_ENGINE)；预算耗尽 → 剩余槽位记 `skipped` |
| `stats` | pending → running → succeeded | 无有效回答不报错：比率 `null`，note 写明「比率未测」 |
| `gate` | pending → running → succeeded | 闸口返回 `skipped` 仍是成功阶段（它是判定结果，不是执行失败） |

`markStage(status="running")` 会自增 `attempt`，起止时间戳都落盘——
客户问「为什么这次 0%」时，靠的就是这些时间戳与错误码。

**闸口语义（重要）**：`gate.status` 是 `passed/rejected/skipped` 的**判定结果**，不是执行状态——
即使 verdict 是 `rejected`，`gate` 阶段仍标 `succeeded`，作业仍然 `succeeded`、报告照常交付。
它当前是「质量标注」，不是「交付阻断」；若对外称「闸口」，必须同时说明这一点（见 §11 P1-6）。

### 3.2 重启调谐（`instrumentation.ts` → `recoverInterruptedJobs()`）

队列是纯内存的（`lib/queue.ts`），进程一重启，`queued`/`running` 的作业既不会续跑、也没人收尾。
`instrumentation.ts` 的 `register()` 在服务启动时（nodejs 运行时、非构建阶段）调一次
`recoverInterruptedJobs()`，把它们如实标成 `failed(PROCESS_RESTART)`，并把仍在 `pending`/`running`
的阶段也标 `failed`——**状态可以难看，不能撒谎**，否则用户盯着转圈的页面以为还在跑。

两道防误杀：

| 开关 | 场景 | 规则 |
| --- | --- | --- |
| `inFlight` | 提交前兜底（`submitDiagnosis()`） | 本进程队列里正在跑/排队的 id 一律跳过 |
| `staleBefore` | 同上 | 只动 `updatedAt` 早于「现在 − (RUN_BUDGET_MS + 5 分钟)」的作业，不碰刚 `createJob` 还没 `enqueue` 的毫秒级窗口 |

启动场景两者都不需要（此时不可能有在途作业）；提交前兜底是为「宿主没执行 instrumentation」准备的。

### 3.3 保留期清扫（`lib/ttl.ts`）

隐私说明对外的承诺是「报告保留 30 天、线索保留 90 天」。这个承诺必须有**时间触发**，
不能只靠「有人提交新诊断」——没人提交就永远不清，等于没兑现。所以清扫有三个入口：

| 入口 | 触发点 | 语义 |
| --- | --- | --- |
| `sweepNow()` | `POST /api/submit` | **保证**跑一次，不受节流影响；这是确定性落地点 |
| `maybeSweep()` | `GET /api/status/[id]`、`/history` 的 SSR | 带 10 分钟节流的懒清扫；有人来看，就顺手打扫 |
| `startTtlSweeper()` | `instrumentation.ts` 的 `register()` | 启动即补扫一次 + 每 6 小时一次定时；定时器 `unref()`，不拖住进程退出 |

失败语义：清扫是**附属动作**——库读不动时 `sweepNow()` 返回 `{failed:true}` 并打日志，
绝不向调用方抛。一次提交不能因为「打扫失败」变成 500，一次看报告也不能因为「打扫失败」打不开。
`maybeSweep()` 的节流时钟是模块级的，Next 的多个 route segment 各有一份模块实例，因此实际频率
可能高于 10 分钟一次——清扫是幂等的，多跑没有副作用，只多几次读盘。

> 为什么不做「cron」：本项目是单机部署，没有外部调度器。定时器 + 懒清扫 + 提交时保证，
> 三种触发点覆盖了「长驻服务」「有人访问」「有人提交」三种现实情况，比依赖一个不存在的 cron 可靠。

---

## 4. 数据模型

### 4.1 核心关系

```
DiagnosisRequest ──buildSampleSpec──▶ SampleSpec{questions[], rounds, engines[], plannedCalls}
                                            │
                                            ▼
                                        collect()
                                            │ 每个槽位一格
                                            ▼
SampleCell{engine, question, round, group(A|B), status(ok|error|skipped),
           answer, sources[], brandMentioned, judged, errorCode, durationMs}
                                            │
                                    computeStats() ──▶ SampleTally + RateStat
                                            │            + EngineRate[]
                                            │            + CitationDomainRow[]
                                            │            + CompetitorMention[]
                                            ▼
                                    evaluateGate() ──▶ GateVerdict
                                            │
                                            ▼
DiagnosisReport{runId, spec, sample, mentionRate, byEngine, citationDomains,
                competitorMentions, gate, evidence[], engineStatus[], cost{},
                warnings[], limits[]}
                                            │
                                            ▼
DiagnosisJob{id, status, request, stages{collect,stats,gate}, report, error}
```

两条类型纪律：

- **`null` ≠ `0`**：`RateStat.p === null` 表示「没有有效回答，未测」；`0` 表示「测了，确实一次没提到」。
- **计划先定后跑**：`SampleSpec.plannedCalls` 在计划阶段算好并写入报告，执行中不改分母。

### 4.2 作业状态

`queued → running → succeeded | failed`。`failed` 带 `error.code`（`NO_ENGINE`、`PIPELINE_ERROR` 等）。

---

## 5. 指标口径与算法（最容易被问倒的部分）

### 5.1 四个分母，互不许混

| 指标 | 分母 | 说明 |
| --- | --- | --- |
| 主品牌提及率 | `sample.valid`（status=ok 的格数） | 失败、跳过不入分母；**明确拒答入分母但不计提及** |
| 竞品提及率 | 同一批 `valid` 回答 | 与主品牌同分母才可比 |
| 引用域名占比 | `citationDomainMeta.citedAnswers` | 同一条回答同域名只算 1 次；`urls` 另计链接数 |
| 按引擎提及率 | 该引擎自己的 `valid` 数 | 某家全挂 → `null`（未测），不拿别家摊平 |

### 5.2 提及判定（`lib/judge.ts`）

```
归一化：NFKC（全角→半角）+ 小写 + 空白压缩 + 去常见分隔符
候选名：原文 / 去分隔符 / 去一个通用后缀的核心名（「蔚来汽车」→「蔚来」）
切句：  。！？!?；; 与换行
判定：
  品牌名从未出现在任何句子里        → 未提及（也不算拒答）
  只出现在含拒答短语的句子里        → explicit_unknown（按未提及计）
  至少出现在一个非拒答句子里        → 提及
```

- 拒答短语表 `UNKNOWN_PHRASES` 15 条（不了解 / 查不到 / 没有可靠…）。
- 核心名只去**一个**通用后缀，剩余不足 2 字（纯 ASCII 不足 3）就不猜——不做语义扩展，保证可复算。

### 5.3 Wilson 区间（`lib/stats/wilson.ts`）

小样本下 Wald 区间会给出 `[1.0, 1.0]` 式假精确，故用 Wilson：

```
p = k/n,  z = 1.959963984540054
denom  = 1 + z²/n
center = (p + z²/(2n)) / denom
spread = z·sqrt(p(1-p)/n + z²/(4n²)) / denom
ci95   = [max(0, center-spread), min(1, center+spread)]
n ≤ 0 → { p: null, n: 0, ci95: null }
```

### 5.4 证据重合度 Jaccard（`lib/stats/jaccard.ts`）

- 词元集合：中文按 **2-gram** 滑窗，英文/数字按整词；不引分词库（确定性）。
- `jaccard = |A∩B| / |A∪B|`；两边都空 = 1，一边空一边非空 = 0。
- `evidenceSet(answers)` 把一组回答的词元合并成一条链路的证据面。

### 5.5 一致性闸口（`lib/stages/gate.ts`）——现行口径

**判的是「同一家引擎重跑稳不稳」，不是「两家厂商说法像不像」。**

```
输入：cells（含 group A/B，旧工件回退按 round 奇偶）、byEngine、mentionRate

1) okCells.length < 4                 → skipped（样本太薄）
2) 按引擎分 A/B 两组
   主引擎 = min(|A|,|B|) 最大的那一家
   min(|A|,|B|) < 2                   → skipped（轮次不够，凑不出双组）
3) 主引擎 A vs B：
   J = jaccard(evidenceSet(A), evidenceSet(B))
   Δ = |rateA - rateB|（百分点）
   J < 0.15        → rejected（同引擎重跑都不稳）
   Δ > 0.35        → rejected（结论强依赖采样时刻）
   否则            → passed
4) 跨厂商 Jaccard 只写进 gate.exploratory，不参与判定
```

常量：`DEFAULT_THRESHOLDS = { minJaccard: 0.15, maxDelta: 0.35 }`、`DEFAULT_MIN_VALID = 4`、`MIN_CHAIN_ANSWERS = 2`。

副产品：**只有一家引擎也能做闸口**（自己跟自己两批比），不再因「单链路」永久 skipped。
闸口不拦报告生成，它只决定这份报告能不能当结论外推。

两条必须说清的口径：
- A/B 的比率分母是**该组全部有效回答数**，不是「配对后的相同题面数」；
- 其他引擎再不稳，只要主引擎满足阈值，整份报告的 verdict 仍是 `passed`（外推风险见 §11 P2-12）。

### 5.6 采样档位（`lib/sampling.ts`）

| 档位 | 题面数 | 轮次 | 单引擎调用 | 闸口 A/B |
| --- | --- | --- | --- | --- |
| `quick` | 3（取前 3 条能成立的题面） | 1 | 3 | 凑不出 B 组 → 必然 skipped |
| `standard` | 4 | 2 | 8 | A 4 / B 4（免费档固定用它） |
| `baseline` | 最多 8（`TEMPLATES.length`） | 3 | 24 | A 16 / B 8 |
| `custom` | 自定义 ≤12 条 | 1–5（默认 2） | 题数 × 轮次 | 取决于轮次 |

- 题面全是**中性开放题**（「X 这个品牌怎么样？」），不写「请推荐 X」——否则测的是引导词。
- **竞品对比题面只用第一个竞品**；填了 3 个竞品时，其余仍进竞品统计表，只是不被写进题面。
- 无品类词时品类类题面**直接不成立**，不拿「这个品类」凑数；报告留 warning。
- `plannedCalls = 题数 × 轮次 × 引擎数`，一次算清写进报告。

### 5.7 诊断表口径（`lib/diagnosis-table.ts`）

诊断表是结果页第一张卡：把一份 `DiagnosisReport` 压成**固定六行**结论，可打印、可导出 CSV。
它是**派生视图**，不落盘——结果页每次渲染现算（`app/result/[id]/page.tsx` 调用 `buildDiagnosisTable(report)`）；
纯函数，同一份 report 永远得到同一张表。六行顺序固定：`visibility` / `coverage` / `competition` / `stability` / `sources` / `sample`
（`buildDiagnosisTable()`，`lib/diagnosis-table.ts:556-563`）；每行 `{key,label,metric,verdict,conclusion,basis,action,unknownReason?}`，
判不出结论的维度进 `unknowns`，格式「维度：原因」（`:576-578`）。

| 行 key | 看什么 | 强 | 中 | 弱 | 什么时候说「不可判」 |
| --- | --- | --- | --- | --- | --- |
| `visibility`（AI 可见度） | `mentionRate.p`，分母 = `n` 条有效回答（含品牌直问，所以叫「提及率」不叫「主动推荐率」） | `p ≥ 0.6` 且 `n ≥ 6` 且 Wilson 95% 下界 ≥ 0.3 | `p ≥ 0.3`；强但区间下界 < 0.3 时降回中 | `p < 0.3` | `p === null` / `n = 0`；或 `n < 6`（只给方向，不给档位） |
| `coverage`（覆盖广度） | 「能看到你的引擎 / 有 ≥2 条有效回答的引擎」 | 至少 2 家且全部可见（ratio = 1） | ratio ≥ 2/3；**只剩 1 家时强制中** | ratio < 2/3（且至少 2 家） | 没有一家引擎成功返回；或每家都 < 2 条有效回答 |
| `competition`（竞争位次） | 自己提及率 vs 有效样本 ≥6 的竞品里最高者，按**整数百分点**比 | 自己 ≥0.3 且 `gapPp ≥ +10` | `gapPp > -10` 但不满足「强」（含「差够 10 点、自己却不足 30%」）；全零另判「题面失效」的中 | `gapPp ≤ -10` | 没填竞品 / 竞品都不足 6 条 / 竞品够 6 条但自己没有有效样本（分母不一致） |
| `stability`（答案稳定性） | `gate.status` + A/B 两组样本量 | `passed` 且两组各 ≥4 条 | `passed` 但任一组 < 4 条 | `rejected` | `skipped`（没有可比的第二组） |
| `sources`（信源结构） | `citedAnswers / totalAnswers`（附域名数） | ≥0.5 | ≥0.2 | <0.2 且 >0 | 有效回答为 0；或 `citedAnswers === 0`（直连不回传来源 = 测量盲区） |
| `sample`（样本可信度） | `valid / planned`（分母是计划数，不是执行数） | ≥0.8 且 `valid ≥ 6` | ≥0.5（3/3 但 valid < 6 也只给中） | <0.5：行内标「弱」，但整表一律降为不可判 | 行内只 `planned = 0` 判不可判；`valid/planned < 0.5` 时整表不可判并补一条 `unknowns` 说明 |

四条不能松的纪律：

1. **3/3 不判「强」**——有效回答不足 6 条（`DIAGNOSIS_MIN_N = 6`，`:16`）时，可见度直接「不可判」（`:118-129`），样本行最高只给「中」（`:476-479`）；「没失败」不等于「样本够」。
2. **只测 1 家引擎不判「覆盖」**——覆盖只数每家有效回答 ≥2 条（`COVERAGE_MIN_ENGINE_N = 2`，`:23`）的引擎；只剩 1 家时强制「中」（`:201-202`），单平台结果说明不了「覆盖」。
3. **0 引用是测量盲区**——`citedAnswers === 0` 判「不可判」，不许写成「AI 凭印象答」：直连通道不回传 `sources` 是测量口径问题（`:423-435`）。
4. **竞品比较用整数百分点**——`Math.round((brandRate - bestRate) * 100)` 后与 ±10（`COMPETITION_MIN_GAP`）比较（`:305-308`），避免 `0.6 - 0.7 = -0.0999…` 把「落后」判成「胶着」；竞品只取有效样本 ≥6 的（`COMPETITION_MIN_N`，`:32`、`:242-244`）。

整表判定：`overallOf()` 取「可见度 / 稳定性」里更差的那一档再抬一档；**可见度不可判 → 整表不可判**，
稳定性不可判 → 最多「中」（`:521-526`）；样本行「弱 / 不可判」直接把整表降为不可判（`:571-574`）。
阈值常量全部集中在 `lib/diagnosis-table.ts:16-43`，改阈值只改这里，并同步 `tests/diagnosis-table.test.mts`。

---

## 6. HTTP 契约

| 方法 | 路径 | 输入 | 成功 | 失败 | 实现 |
| --- | --- | --- | --- | --- | --- |
| POST | `/api/submit` | `DiagnosisRequest` JSON | `202 {jobId, position, queue, free}` | 400 校验 / 429 限流 / 503 NO_ENGINE | `app/api/submit/route.ts` |
| GET | `/api/status/[id]` | — | `{id,status,stages,error,queue:{running,ahead},resultUrl}` | 404（不存在**或**签名不对）/ **503 `UPSTREAM_UNAVAILABLE`（云端取不到，带 `retryable:true` 与 `Retry-After:5`）** / **502 `UPSTREAM_BAD_PAYLOAD`（云端回了结构不完整的作业，`retryable:false`）** | `app/api/status/[id]/route.ts` |
| GET | `/api/result/[id]?t=<token>` | `t` 必需 | `DiagnosisReport` JSON | 404（不存在**或**签名不对，同一个响应）/ 409 报告未生成 / **503 `UPSTREAM_UNAVAILABLE` / 502 `UPSTREAM_BAD_PAYLOAD`**（同 status，502 不可重试） | `app/api/result/[id]/route.ts` |
| GET | `/api/jobs` | — | `{ok,count,items[]}` 摘要列表 | — | `app/api/jobs/route.ts` |
| GET | `/api/config` | — | `{freeMode,profile,perIpMax,globalDailyMax,reportTtlDays,privacyVersion,…}` | — | `app/api/config/route.ts` |
| GET | `/api/engines` | — | `{ready,total,items[]}`（**不回传 key**） | — | `app/api/engines/route.ts` |
| GET | `/api/industries` | — | `{items[]}`（静态） | — | `app/api/industries/route.ts` |
| POST | `/api/lead` | `{jobId,name,email,question?}` | `201 {ok,id}` / 重复 → `{duplicate:true}` | 400 / 404 / 429 / **502 `UPSTREAM_BAD_PAYLOAD` / 503 `UPSTREAM_UNAVAILABLE`**（回源确认作业时的分派，口径与 result 一致）/ 503 `LEADS_UNAVAILABLE`（本地留资库读不动） | `app/api/lead/route.ts` |
| GET | `/api/health` | `?strict=1` 可选 | 匿名只回 `{ok,status,checkedAt,time,storage}`；带管理员凭据再加 `checks[]` 与 `headline` | `down` → 503；`strict=1` 时 `degraded` 也 503，默认 200 | `app/api/health/route.ts` |
| POST | `/api/admin/login` | `{token}` | `200 {ok:true}` + `Set-Cookie geo_admin`（12h） | 400 坏 JSON / 401 口令错 / 429 10 次每 15 分钟 / 503 `ADMIN_DISABLED`（未配口令） | `app/api/admin/login/route.ts` |
| POST | `/api/admin/logout` | — | `200 {ok:true}` + 清 cookie | —（无需鉴权） | `app/api/admin/logout/route.ts` |
| POST | `/api/admin/sweep` | — | `200 {ok,jobs,leads,failed,message}` | 401 | `app/api/admin/sweep/route.ts` |
| POST | `/api/admin/jobs/[id]/retry` | — | `202 {ok,jobId,position,statusUrl,message}`（**新建一条**，旧记录留作证据） | 401 / 404 / 409（排队中或运行中） | `app/api/admin/jobs/[id]/retry/route.ts` |
| POST | `/api/admin/jobs/[id]/delete[?localOnly=1]` | `localOnly=1` = 显式只删本地、完全不碰云端 | 成功：`200 {ok,localDeleted,cloudDeleted,cloudRetained,localOnly,cloudDeletedCount,message}`；本地本来就没有（且 localOnly）：`200 {code:"LOCAL_NOTHING_TO_DELETE",cloudRetained:true}`——**不回 404**，否则会被读成"已经删掉了"；确认期间已消失：`200 {code:"LOCAL_ALREADY_GONE"}` | 401 / 409（排队中或运行中，`code:"JOB_ACTIVE"`）/ 404（本地与云端都没有）/ **502 `CLOUD_DELETE_FAILED`（本地一行未动，带 `canLocalOnly:true`）** / **500 `LOCAL_DELETE_FAILED`（云端已删、本地写盘失败，带 `cloudDeleted:true`）** | `app/api/admin/jobs/[id]/delete/route.ts` |

> `cloudRetained` 是唯一权威字段：它表示**云端现在是否还留着这条**。`cloudDeleted:false` 有两种含义（"没删"与"本来就没有"），只有 `cloudRetained` 能把它们分开。未配云端时恒为 `false`。

除 `/api/industries`（`force-static`）外，动态路由均显式 `export const dynamic = "force-dynamic"`；
`/api/submit` 额外 `maxDuration = 600`（与 `RUN_BUDGET_MS` 同一量级）；两个页面 `app/history/page.tsx`、`app/result/[id]/page.tsx` 也是 `force-dynamic`（每次请求读盘，不用构建期快照）。

---

## 7. 页面与组件

| 路由/组件 | 渲染 | 职责 |
| --- | --- | --- |
| `app/layout.tsx` | Server | 站点 metadata、`zh-CN`、引入 `globals.css` |
| `app/page.tsx` | **Client** | 表单 + 引擎状态 + 免费额度说明 + 计划调用数预估 + 提交 + 2.5s 轮询进度 |
| `app/history/page.tsx` | Server | `listJobs()` → 压成 `JobSummary[]`（不含回答原文、不含 report）→ 交给 `HistoryTable`；每行 `href` 已带签名 |
| `app/start/page.tsx` | Client | 给客户填写的**四步向导**：诊断对象 → 竞品 → 采样口径 → 确认提交；每一步不通过时逐条给中文原因、草稿存 localStorage、提交后就地显示进度（失败可重跑） |
| `app/result/[id]/page.tsx` | Server | **先验 `?t=` 签名**，不过即 `notFound()`；无 report 显示状态/阶段；有 report 按序渲染：**第一张卡是诊断表**，其后为主提及率、闸口、按引擎、问答对比、引用域名、证据清单、口径与边界（+ 留资）；`metadata.robots = noindex` |
| `components/DiagnosisTable.tsx` | Client | 结果页第一张卡：整表判定 pill + headline + 五列表格（维度/实测/判定/结论/建议动作）+ 「这几项给不出结论」清单 + 下载 CSV；只渲染不判定，阈值全部来自 `lib/diagnosis-table.ts` |
| `components/HistoryTable.tsx` | Client | 吃 `JobSummary[]`；品牌/行业/状态三条件过滤、导出当前过滤结果 CSV（防公式注入）、`共 N / 总 M 条`；无报告的行显示「报告未生成」 |
| `components/DownloadReportButton.tsx` | Client | 浏览器端拼 Markdown 报告并下载 `geo-dx-报告-{品牌}-{runId}.md`（`artifactFileName("报告", …)`）；元数据过 `md()` 转义、文件名过 `safeFileName()` |
| `components/ShareLinkButton.tsx` | Client | 复制**当前完整地址**（含 `?t=`），三态 `idle/copied/failed`，失败提示手动复制 |
| `components/LeadForm.tsx` | Client | 报告后自愿留资（姓名 + 工作邮箱 + 可选问题） |
| `app/admin/page.tsx` | Server | 运维后台：`force-dynamic` + `noindex`；三层门（未配口令 → 提示卡 / 无会话 → `redirect("/admin/login")` / 正常）；六格统计、队列、最近 20 条作业（重跑/删除/打开报告）、10 条线索；`<caption class="sr-only">` + 全 `th scope` |
| `app/admin/login/page.tsx` | Client | 口令登录：`POST /api/admin/login` → cookie → `router.replace("/admin")`；服务端错误原文直出；`autoComplete="current-password"` |
| `components/AdminJobActions.tsx` | Client | 行内「重跑 / 删除」：单锁（同一时刻只允许一个动作）、删除前 `confirm`、运行中禁用并说明原因、409 文案直接显示在行内 |
| `components/AdminToolbar.tsx` | Client | 顶栏操作：清扫（`POST /api/admin/sweep`，3 秒提示，`failed` 时改口「清扫未完全成功」）、退出、跳 `/start` 与 `/history` |

### 7.1 前端交互细节

- **提交**：`POST /api/submit` 成功后拿 `jobId`，每 2.5s 轮询 `/api/status/{id}`；`succeeded` 时前端**不自己拼 URL**，直接 `router.push(data.resultUrl)`——签名 token 只由服务端生成，前端无法伪造。
- **计划预估**：免费模式下前端按服务端同一口径算 `4 题 × 2 轮 × 已配引擎数`，避免「显示 24 次实际跑 16 次」。
- **填写向导（`/start`）**：四步只推进不跳步，门控原因取自 `validateStep()` 的第一条（按钮旁 `role="status"` 常驻）；每次改动 400ms 防抖写 `localStorage`（`geo-dx.intake.draft.v1`），坏了就当没有、清空就 `removeItem`，提交成功即删；提交体只由 `buildSubmitPayload()` 产出（免费档强制 `standard` × 2 轮且不带题面），与服务端 `validateSubmission()` 是同一套限额常量——页面**不允许**出现第二套校验。
- **CSV（历史页）**：`lib/csv.ts` 的 `CSV_BOM + toCsv()`（UTF-8 BOM + CRLF），Excel 双击不乱码；文件名仍是 `geo-dx-历史报告-YYYY-MM-DD.csv`（UTC 日期）。
- **CSV（诊断表）**：`diagnosisCsv()` 自带 BOM（组件不再加、也不能 trim）；文件名走 `artifactFileName("诊断表", 品牌, runId, "csv")`，品牌名里的 `\ / : * ? " < > |`、制表符与换行由 `safeFileName()` 清掉。
- **打印**：口径小字 `.diagnosis-foot` 放在 `.diagnosis-actions` 之外，打印时必须保留；`@media print` 隐藏顶栏、下载按钮、状态条与 `.btn-ghost`，`.result-head` 强制 `display:block`，表头每页重复（`thead`）、行不跨页截断（`tr`），窄屏下 `.table-scroll` 改为 `overflow:visible`（`app/globals.css` 打印段）。
- **Markdown 报告**：含主提及率/闸口/按引擎/引用域名/逐条证据/口径边界；**不含**竞品对比与 `cost`。

---

## 8. 配置、存储与生命周期

### 8.1 环境变量

| 变量 | 默认 | 作用 |
| --- | --- | --- |
| `DEEPSEEK_API_KEY` / `QWEN_API_KEY` / `DOUBAO_API_KEY` / `KIMI_API_KEY` / `ZHIPU_API_KEY` / `WENXIN_API_KEY` / `YUANBAO_API_KEY` | 空 | 各家密钥；一个都没有 → 提交直接 503 |
| `*_API_BASE` / `*_MODEL` | 见 `lib/engines.ts` | 覆盖 base / model |
| `GEO_FREE_MODE` | `1`（`0` 关闭） | 关闭后不限流、允许任意档位 |
| `GEO_FREE_PER_IP_MAX` | `2` | 每 IP 每小时诊断次数 |
| `GEO_FREE_GLOBAL_DAILY_MAX` | `30` | 全站每日诊断次数 |
| `GEO_REPORT_TTL_DAYS` | `30` | 报告保留天数 |
| `GEO_DATA_DIR` | `./data` | 数据根目录 |
| `GEO_RESULT_SECRET` | 空（**生产必填**） | 报告签名密钥。不配则首次使用时生成 64 hex 存 `data/result-secret`（0600）——容器无持久卷 ⇒ 换实例即换密钥 ⇒ **所有已发出的 `?t=` 链接 404**。生产必须固定到环境变量 |
| `GEO_RESULT_GUARD` | `1`（`0` 关闭） | 设 `0` 关闭报告签名校验——只用于本地调试，等于把所有报告公开。**注意**：关闭时 `/api/status`、`/api/result` 的 503/404 差异会变成「这个 id 存不存在」的预言机，代码已在这种情形下折回 404 |
| `GEO_ADMIN_TOKEN` | 空（= 后台关闭） | `/admin`、`/history`、`/api/jobs` 的运维口令；登录后拿 12 小时 cookie，也可带 `x-admin-token` 头或 `?token=` |
| `GEO_ADMIN_LOGIN_GLOBAL_MAX` | `60` | 后台登录的**全站**限额（/15 分钟）；与单 IP 限额并存，防止伪造 `X-Forwarded-For` 绕过 |
| `GEO_PERSIST_URL` | 空（= 关闭云端兜底） | 持久化中转云函数的地址（如 `https://…/geo-persist`）。**与下一个变量必须成对配置**，只配一个会让兜底整体失效 |
| `GEO_PERSIST_TOKEN` | 空 | 中转口令，走 `x-persist-token` 头 |
| `GEO_HEALTH_CACHE_MS` | `30000` | `/api/health` 可写性探测的缓存毫秒数；`0` 表示每次都真写临时文件 |

### 8.2 数据文件

| 路径 | 内容 | 上限/清理 |
| --- | --- | --- |
| `data/jobs.json` | 全部作业（含完整 report） | 最近 200 条；损坏自动隔离为 `jobs.corrupt-<ts>.json` |
| `data/runs/<runId>/report.json` | 单次报告副本 | 随作业 TTL 一起删除 |
| `data/runs/<runId>/evidence.md` | 逐条问答 + 失败记录 + 能力边界 | 同上 |
| `data/runs/<runId>/samples.jsonl` | 每行一个原始 `SampleCell`（含 `error`/`skipped` 原因、`sources`、`errorCode`、`durationMs`） | 同上；**所有「可复核」指标的事实底稿** |
| `data/leads.json` | 留资 | 2000 条上限；90 天 TTL |
| `data/result-secret` | 报告签名密钥（64 hex，权限 0600） | 删掉即让所有已发出的报告链接失效 |
| `data/.volume-marker.json` | 启动次数记账（`firstSeenAt` / `boots` / `lastBootAt`） | 由 `lib/storage-probe.ts` 维护；它决定 `/api/health` 的 `storage.durable` |

写入策略：**先写 `.tmp` 再 `rename`**（原子写），三份工件都走 `writeAtomic()`，中途断电不会留下半个 JSON。
清理时机（见 §3.3，三个触发点合起来才等于「按时间删除」）：

| 触发点 | 调用 | 保证强度 |
| --- | --- | --- |
| 服务启动 | `startTtlSweeper()` 立即扫一次 | 重启即补上欠下的清扫 |
| 每 6 小时 | `startTtlSweeper()` 的定时器 | 长驻服务的时间保证（无 cron 依赖） |
| 每次 `POST /api/submit` | `sweepNow()` | 确定性：提交就一定扫 |
| `GET /api/status/[id]`、`/history` | `maybeSweep()`（10 分钟节流） | 有人访问就打扫，节流防止每次 GET 都写盘 |

作业过期删除时**连带删工件目录**（`removeRunDir()` 带 `RUN_ID_RE` 路径守卫），不留孤儿。

孤儿目录已补两道闸：`writeAll()` 截断时同步 `removeRunDir()`；`createJob()` 首次调用触发
`reconcileRunDirs()`，把 `data/runs` 里 `jobs.json` 已无记录的 `dx_…` 目录删掉（**不认识的目录一律不碰**）。
**空库保护**：`jobs.json` 一条记录都没有时对账直接跳过——「库空 + 有一堆工件目录」更可能是库刚被隔离，
此时删目录等于毁交付物，宁可留垃圾。

读取错误边界（§11 P1-5 已修）：只有「读到了但解析失败」才隔离成 `jobs.corrupt-<ts>.json`；
读不动（占用/权限/磁盘/路径是目录）抛 `StoreReadError` 让本次请求失败，**不隔离也不写空**；
Windows 编辑器带的 BOM 会被剥掉，不算损坏。

---

## 9. 出网与安全边界

### 9.1 三层出网守护

1. **运行期**：`assertEgressAllowed(url, purpose)` 在每次 `fetch` 前跑；不在白名单抛 `EgressBlockedError`
   （`code: "EGRESS_BLOCKED"`），该次调用记 `errorCode: "egress"`，**不会**变成 0% 提及率。
2. **静态**：`scripts/check-egress.mjs` 作为 `pnpm lint` 第一道——URL 字面量必须白名单或写 `// egress-allow: 理由`；
   `lib/` 下出现裸 `fetch(` 的文件必须登记进 `EGRESS_SITES` 且含 `assertEgressAllowed(`；登记文件被删直接报错。
3. **不手抄**：静态闸门从 `lib/egress.ts` 正则解析 `AI_EGRESS_HOSTS`，运行期与静态检查不会漂移。

当前白名单 7 个主机：`api.deepseek.com`、`dashscope.aliyuncs.com`、`ark.cn-beijing.volces.com`、
`api.moonshot.cn`、`open.bigmodel.cn`、`qianfan.baidubce.com`、`hunyuan.tencentcloudapi.com`；
外加本机回环与保留域（`*.test` / `example.com` 等，仅供测试）。

**校验范围**：只看初始 URL 的 `hostname` 与协议（`http:`/`https:`），既不解析 DNS 结果，也不复核重定向终点——
`fetch` 未设 `redirect`，默认会跟随（见 §11 P2-7）。

### 9.2 对外免费模式的四道闸

| 闸 | 位置 | 行为 |
| --- | --- | --- |
| 参数校验 | `validateSubmission()` | 不合法 400，**不消耗额度** |
| 引擎预检 | `configuredEngines().length === 0` | 503 NO_ENGINE，不建作业（避免白等两分钟） |
| 限流 | `peek → hit`（滑动窗口） | 每 IP 2 次/小时、全站 30 次/天，429 + `Retry-After` |
| 档位锁定 | `sampling = { profile: FREE_PROFILE }` | 服务端强制 standard，忽略请求里的 custom/rounds |

`clientIp()` 取 `X-Forwarded-For` 第一段 → `x-real-ip` → `"unknown"`：取不到就共用桶，宁可误伤也不放开。

### 9.3 报告访问控制（签名链接）

`lib/report-token.ts` 给每个报告发一枚**无状态签名**：`token = HMAC-SHA256(secret, runId).base64url.slice(0, 22)`。

| 项 | 行为 |
| --- | --- |
| 生成 | `reportHref(id)` → `/result/<id>?t=<token>`；`/api/status` 的 `resultUrl` 与历史页每行 `href` 都用它 |
| 校验 | 页面与 `/api/result/[id]` 都先 `verifyReportToken()`；长度不等即 false，等长走 `crypto.timingSafeEqual` |
| 失败响应 | 一律 404「作业不存在」——**不区分**「没这个作业」与「签名不对」，避免把 404 变成探测信号 |
| 密钥 | `GEO_RESULT_SECRET` → `data/result-secret`（0600）→ 进程内临时；换密钥即让所有旧链接失效 |
| 索引 | 结果页 `metadata.robots = noindex/follow:false/nocache`，`poweredByHeader:false` |

边界要说清：这是**持有链接即可读**（capability URL），不是账号体系。链接一旦被转发就等于公开；
作业 id 本身不再是凭据，但如果 token 泄漏，签名本身没有过期时间——要吊销只能换 secret（会连带作废全部链接）。
`noindex` 防的是搜索引擎收录，不防有心人。

---

### 9.4 管理后台鉴权（`/admin`、`/api/admin/*`）

后台只有一个运维口令，没有账号体系——这是刻意的：单人运维的产品不需要用户表。

| 项 | 实现 | 理由 |
| --- | --- | --- |
| 口令来源 | `GEO_ADMIN_TOKEN`（trim 后为空 = 后台关闭） | 不配等于关闭，即「默认不放行」，而不是「默认放行」 |
| 会话 | `geo_admin` cookie = `<签发毫秒>.<HMAC-SHA256(口令, "admin.v1."+毫秒)>`，12 小时 | 无服务端会话表；改口令即让所有旧会话失效 |
| 传输属性 | HttpOnly + SameSite=Lax + Path=/；仅 https 时加 `Secure` | 防 XSS 读取；`Lax` 承担 CSRF 的第一道 |
| 比对 | `crypto.timingSafeEqual`（长度不等先拒） | 避免口令比对的时间侧信道 |
| 登录限流 | 每 IP 15 分钟 10 次（内存滑动窗口） | 暴力猜口令的收益必须低到不值得 |
| API 三种凭据 | `x-admin-token` 头 / `?token=` / 会话 cookie | 脚本用头、浏览器用 cookie、临时抽查用 query |
| 页面侧 | `/history` 未过闸门只渲染说明卡；`/api/jobs` 未授权直接 401 `ADMIN_REQUIRED` | 列表里有品牌名与提及率，等同客户名单 |

未配置口令时：`/admin` 显示「后台未启用」提示卡（不是 404、不是空白），`/api/jobs` 与 `/history` 一律拒绝。

---

## 10. 验证矩阵

| 命令 | 覆盖 | 当前证据 |
| --- | --- | --- |
| `pnpm lint` | 出网静态闸门 + `tsc --noEmit` | 扫描 66 文件 / 17 处 URL 字面量 / 7 主机 / 1 登记点；tsc exit 0。**当前 egress 为红**：`lib/persist.ts`（并行会话新增的云函数中转）未登记出网点，属产品口径冲突，未擅自放行（见 §11.2 最后一条） |
| `pnpm build` | 生产构建与路由生成 | 通过；6 个页面（`○ /`、`○ /start`、`○ /admin/login`、`ƒ /history`、`ƒ /result/[id]`、`ƒ /admin`）+ 13 个 API 路由 + `/_not-found` |
| `pnpm test` | 29 个测试文件、243 条用例 | 243/243 通过，0 失败 |
| 手工 HTTP 冒烟 | 签名链接端到端 | 无 `t` → 404；`t=WRONG` → 404；正确 `t` → 200；`/api/status` 的 `resultUrl` 带 `?t=`；历史页只出现带 `?t=` 的链接 |
| 手工重启冒烟 | 启动调谐 | 临时库预置一条 `queued` + 一条 `succeeded` → 起服务后：前者 `failed/PROCESS_RESTART` 且 `collect` 阶段 `failed`，后者一字未改；`/api/status` 同步反映 |
| 真实报告冒烟（诊断表） | 结果页 + CSV | 作业 `dx_20261126143235_d1zvgr`（蔚来汽车，valid 16/16）：`/result/<id>?t=` 200、HTML 68,792 字节、六行标题齐全；CSV 六行判定为 可见度强 / 覆盖强 / 竞争强 / 稳定弱 / 信源不可判 / 样本强，整表「中」，`unknowns` 首条为「信源结构：16 条有效回答里一条来源都没回传，属于测量盲区」 |
| `tsx scripts/smoke.mts` | 真机全链路（需 key） | 手工执行，不进 CI |
| `tsx scripts/probe-engine.mts` | 单引擎连通性 | 手工执行 |

测试文件与关注点：

| 文件 | 关注点 |
| --- | --- |
| `tests/egress.test.mts` | 白名单放行/拒绝、子域拼接绕过、非 http(s)、错误码 |
| `tests/judge.test.mts` | 归一化、核心名、拒答句、matched 截断、空输入 |
| `tests/stats.test.mts` | Wilson 边界、引用域名分母、Jaccard、竞品同分母 |
| `tests/sampling.test.mts` | 档位口径钉死（standard 4×2）、题面自含主语、去重、轮次夹取、`estimateQuestionCount` 与 `buildSampleSpec` 实际题数逐一对拍（前端计划数不许漂） |
| `tests/pipeline.test.mts` | 端到端成功/出网拒绝/无引擎 NO_ENGINE |
| `tests/gate.test.mts` | 同引擎双组 passed/rejected/skipped、旧口径回读 |
| `tests/submission.test.mts` | 字段边界、竞品同名、多错并返、`custom` 无题面与未知档位在提交期即报错 |
| `tests/rate-limit.test.mts` | 滑动窗口、peek 不记账、retryAfter、IP 解析 |
| `tests/leads.test.mts` | 留资校验、按 jobId 查询、TTL 清理 |
| `tests/engine-client.test.mts` | 上游 3xx 不跟随（`redirect:"manual"` + `errorCode=egress`）、多模态 content 不产出 `[object Object]`、citations 合并去重、非 http(s) 丢弃 |
| `tests/collect.test.mts` | 全 skipped 的引擎判 `skipped` 而非 `error`、切换引擎时中止的混合状态、全失败带错误码、`calls=0` 判 `unconfigured`、计数守恒 |
| `tests/intake.test.mts` | 四步草稿的逐步校验（必填/长度/同名/重复/轮次/题面上限）、免费档跳过轮次题面并按 `standard`×2 打包、`canAdvance` 与 `validateStep` 同源、题面→`custom`、草稿往返与坏数据（坏 JSON / 版本不符 / 字段缺失）一律 null、**校验必须打原值**（先归一化再校验会把错误擦掉） |
| `tests/compute-stats.test.mts` | `byEngine` 三态口径：全跳过 → `skipped`、真失败 → `error` 带码、无格子 → `unconfigured` |
| `tests/diagnosis-table.test.mts` | 24 条：六行阈值（n<6、3/3、单引擎、0 引用、竞品整数百分点）、不可判语义与 `unknowns` 补齐、CSV 公式注入转义与 BOM、品牌名含逗号/引号时按列还原 |
| `tests/health.test.mts` | 11 条：目录不可写 / 库读不出 → `down`；队列卡死带 id 与分钟数；队列刚更新算正常；队列持有但库里没有 → 重启残留；引擎 0 家 → `degraded`；最近全灭才 `degraded`；无已完成作业不算失败；`summary` 只含三键 |
| `tests/health-route.test.mts` | 4 条：匿名只回四键（不含 `checks`，防泄漏队列与作业 id）、无引擎 → `degraded` 但默认 200、`strict=1` 时 `degraded` 必须 503、全绿仍 200 |
| `tests/storage-probe.test.mts` | 9 条：首次启动 `durable:false` 且写标记、同盘再启 `boots` 递增且 `firstSeenAt` 不被覆盖、坏标记当首次、临时盘让健康检查 `degraded`、持久盘 6 项、`readVolumeState()` 只读不加计数 |
| `tests/admin-gate.test.mts` | 4 条：未配置时默认关闭（不是默认放行）、`?token=` 与 `x-admin-token` 均过、错/缺/长短一位全拒、`trim` 生效但大小写敏感 |
| `tests/admin-session.test.mts` | 8 条：签发/校验、12 小时边界、换口令即失效、篡改/截断/空值全拒、未来 60s 容差、cookie 解析与 `Set-Cookie` 属性、口令空白 = 关闭 |
| `tests/admin-overview.test.mts` | 6 条：状态计数、最近 20 条倒序且提及率 ×100、无报告 `href` 为空、队列拷贝、线索 10 条、TTL 可注入、headline 两态 |
| `tests/engines-route.test.mts` | 2 条：字段集合只能是 `{id,name,configured}`（不许回传 model / keyEnv）、零配置时 `ready=0` 仍 200 |
| `tests/headers.test.mts` | 响应头契约：`Referrer-Policy: no-referrer`、`X-Content-Type-Options: nosniff`、带凭据路由 `no-store` |
| `tests/health-watch.test.mts` | 探针判定：连续失败达阈值才告警、恢复补发、状态文件去重与跨进程累加、退出码 0/1/2 |
| `tests/persist.test.mts` | 写穿透/读回源（并行会话新增的云函数持久化）：best-effort、`redirect:"manual"`、失败不阻断主链路 |
| `tests/ui-state.test.mts` | 轮询决策（wait/stop/redirect，成功但缺链接继续等）、提交按钮在失败后放行、忙碌/空品牌/无引擎禁用 |
| `tests/report-token.test.mts` | 签名稳定可验、无 t/截断/篡改/换 id 全拒、secret 落盘 0600、换密钥即失效、guard 开关 |
| `tests/store.test.mts` | 对账只删「jobs.json 无记录」的 `dx_…` 目录、不像 id 的不碰；空库时对账不删；截断 200 条时老作业工件目录同步删除；重启调谐（queued/running → failed、在队与新鲜的都不误杀）；坏 JSON 才隔离；读失败不清库；BOM 不算损坏 |
| `tests/artifacts.test.mts` | 三件套落盘、`samples.jsonl` 保留 error/skipped 原因与每格 `sources`、无 `.tmp` 残留 |
| `tests/ttl.test.mts` | `sweepNow()` 按保留期删作业与线索并给出计数、读不动的库只报 `failed` 不抛不碰现场、`maybeSweep()` 窗口内跳过、`startTtlSweeper()` 周期执行/可停/重复启动不叠加 |
| `tests/leads.test.mts` | 输入校验与首尾空格、按 jobId 去重、90 天 TTL、**带 BOM 的文件不算坏文件**、读不动抛错且不隔离不写空、内容真坏才隔离留证 |

---

## 11. 已知风险与限制

按「影响 × 可发现性」分级。本节结论来自**主代理逐行读码 + 一轮静态只读审读**（前端交互链、诊断核心链），
未执行任何写操作、未读环境变量真实值、未联网，因此「上游真实响应长什么样」「实际部署了几个实例」不在结论范围内。

**修复进度（截至 2026-11-27 23:45）**：台账共 28 条——P1 9 条全部已修/已决策（P1-6 是产品决策「标警示、不阻断」）；P2 14 条已修 9 条、未修 5 条；P3 5 条已修 3 条、未验证 2 条。
每条修复都配了单测（见 §10），不是「改完就算」。

### 11.1 P1（会误导使用者或丢数据，建议优先处理）

| # | 问题 | 证据 | 影响 | 建议 |
| --- | --- | --- | --- | --- |
| 1 | **进程重启丢队列**：等待队列只在内存，重启后 `queued/running` 作业不续跑，也不被标失败 | `lib/queue.ts` 内存 FIFO；`runJob` 只由队列触发 | 作业永久停在 queued/running；`/api/status` 的内存队列里也查不到它 | ✅ **已修**：`instrumentation.ts` 启动时 `recoverInterruptedJobs()` 标 `failed(PROCESS_RESTART)`；`submitDiagnosis()` 另有兜底（只清「不在队 + 超过一个预算周期没动静」的）。**仍未做「续跑」**——重启后作业要重新提交 |
| 2 | **报告无鉴权**：知道 `dx_…` id 即可读 | `/result/[id]` 与 `/api/result/[id]` 均直接 `getJob(id)` | id 进链接/日志/CSV 即等于公开，内容含客户品牌与全部回答原文；id 带时间戳可枚举 | ✅ **已修**：`lib/report-token.ts` HMAC 签名 + 页面 `noindex`，无 `t` 一律 404（见 §9.3） |
| 3 | **历史页把完整 report 序列化给浏览器** | `app/history/page.tsx` 传整个 `DiagnosisJob[]`，表格只用 6 个字段 | RSC payload 膨胀；没渲染的回答原文也进了浏览器 | ✅ **已修**：改传 `JobSummary[]`（id/品牌/行业/品类/状态/提及率/有效数/时间/href），回答原文不再进 RSC |
| 4 | **200 条截断会留下无法回收的工件；TTL 不是时间保证** | `writeAll()` 用 `jobs.slice(-MAX_JOBS)` 直接丢最老记录，**不调** `removeRunDir`；TTL 清理只挂在 `POST /api/submit` | `data/runs/<被丢的 id>/` 永久 orphaned，之后连 TTL 都定位不到它 → 「30 天后真删除」不成立 | ✅ **已修**：① 截断时同步 `removeRunDir()`；② `reconcileRunDirs()` 启动对账（空库时跳过）；③ 新增 `lib/ttl.ts` 三个触发点——启动补扫 + 每 6 小时定时（`unref`）+ `POST /api/submit` 保证跑 + 读路径 10 分钟节流，见 §3.3。冒烟：`GEO_REPORT_TTL_DAYS=1` 预置 3 天前作业 → 起服务即删，`/api/status` 回 404、`jobs.json` 为 `[]` |
| 5 | **存储读错误可能被放大成「活动库清空」** | `readAll()` 的 `try` 同时包住读文件、`JSON.parse` 和数组检查；隔离改名失败时直接 `writeFileSync(JOBS_FILE, "[]")` | 一次临时读失败（占用/权限/磁盘）就会把正常数据库改名隔离，并发中的写入甚至覆盖主文件 | ✅ **已修**：读失败抛 `StoreReadError`（不隔离、不写空）；只有「读到了但解析失败」才隔离，改名失败也抛；顺带剥 BOM（Windows 编辑器不再误触发隔离） |
| 6 | **闸口 `rejected` 不阻断交付**（语义缺口，若对外称「闸口」必须说明） | `pipeline.ts` 闸口后无条件组装报告、写工件、`updateJob(succeeded)`；`/api/result/[id]` 不检查 `gate.status` | 用户可能拿着 `rejected` 报告当结论外推；当前实现实质是「质量标注」 | ✅ **已决策（2026-11-27，产品）**：保持「标警示 + 仍交付」，不做真阻断——一次诊断的调用已花掉，把结果锁死只会让客户白付钱。落地方式：结果页有独立「闸口：这份结论能信吗」卡片（状态 pill + reason + 阈值对照），主指标卡右上角同步显示闸口状态，Markdown 导出逐项列出 status/reason/jaccard/mentionDelta。**因此对外文案不许把它叫「准入门槛」**，它是「一致性标注」 |
| 7 | **`leads.ts` 没跟上 `store.ts` 的 P1-5 修复**：`readAll()` 仍把「读不动」和「内容坏」塞进同一个 catch，隔离改名失败时 `writeFileSync(LEADS_FILE,"[]")` 覆盖主文件；且不剥 BOM | `lib/leads.ts` 旧 `readAll()`（76–94 行） | 一次瞬时读失败（占用/权限/路径被目录占位）就会改名隔离；改名失败直接清空全部留资。TTL 清扫现在挂在读路径上，触发面比修复前更大。**BOM 场景是实测命中的**：PowerShell 5 写出的合法 `leads.json` 被当成坏文件隔离 | ✅ **已修**：照 `store.ts` 的口径重写——读失败抛 `LeadsReadError`（不隔离、不写空），只有解析失败才隔离、改名失败也抛，剥 BOM；`POST /api/lead` 把读失败转成 503 `LEADS_UNAVAILABLE`（「本次未提交成功」），不让客户白点。`tests/leads.test.mts` 加了 BOM / 读不动 / 内容坏三条用例 |
| 8 | **报告签名的「发券口」没堵**：任何拿到 id 的地方都会换到一张有效签名 | 旧版 `/api/status/[id]` 只 `getJob(id)` 就把 `resultUrl`（含 `?t=`）发出去；`/api/jobs` 无鉴权倒出全部 id；历史页对所有行（含 failed）无条件 `reportHref()` | id 泄漏一次即等于报告公开，P1-2 的威胁模型没闭合 | ✅ **已修**：`?t=` 必须在 `/api/status` 校验；签名只在 submit 响应与已过闸门的历史页发放；`/api/jobs` 要 `GEO_ADMIN_TOKEN`；响应加 `no-store` 与 `Referrer-Policy: no-referrer` |
| 9 | **孤儿对账的空库保护可绕过** | `reconcileRunDirs()` 只在 `known.length === 0` 时跳过；库被隔离后只要再提交 1 条作业，下次重启就会把隔离前的工件目录当孤儿删光 | 记录能从 `jobs.corrupt-*.json` 捞回，`evidence.md` / `samples.jsonl` 捞不回 | ✅ **已修**：近期（7 天）存在隔离文件时整轮不动；库内记录 < 3 条且有候选孤儿时不动；`ensureReconciled()` 成功后才置位 |

### 11.2 P2（正确性与可复核性瑕疵）

| # | 问题 | 证据 | 影响 |
| --- | --- | --- | --- |
| 1 | **出网只校验初始 URL**：`fetch` 未设 `redirect: "error"/"manual"`，重定向目标不再复核 | `lib/engine-client.ts` fetch 调用处 | 上游若返回可跟随重定向，最终地址不在闸门控制内；另外白名单允许 `http:`，配置成明文即失去 TLS | ✅ **已修跟随**：fetch 改 `redirect:"manual"`，3xx 在 `res.ok` 之前显式拦下、不读 body、记 `errorCode:"egress"`，`Authorization` 不会跟着跳到外域。**`http:` 白名单未收紧**（部署自担） |
| 2 | **原始 `SampleCell` 没有落盘**：工件只有 `report.json` + `evidence.md` | 原 `lib/artifacts.ts` 只写这两份；报告 `evidence` 只含 `status=ok` 的格子 | error/skipped 的逐格原因、每格 `sources`、耗时与错误码全部丢失 → 引用域名统计无法从工件完整重算 | ✅ **已修**：`writeArtifacts(report, cells)` 增写 `samples.jsonl`（一行一格，含 error/skipped 原因与 `sources`），三份工件都原子写 |
| 3 | **响应解析：`citations` 字段被声明但没读；`content` 为数组时 `join("")`** | `pickAnswer()` 只取 `message.content` 与 `references[].url` | 返回 `citations` 的上游被记成「无结构化引用」；对象数组会拼出 `"[object Object]"` 被当成有效回答而不是 `empty` | ✅ **已修**：`pickAnswer()` 合并 `references[].url` 与 `citations[]`（字符串或 `{url}`）并按首次出现去重、只留 `http(s)`；content 只接受字符串或「string / `{text}` / `{content}` / `{type:"text",text}`」元素，其余跳过，残留 `[object Object]` 直接置空 |
| 4 | **`CitationDomainRow.urls` 会重复计数** | `tallyFor()` 把 `sources` 与正文 URL 直接拼接后逐项计数，同域名同回答不去重 | `urls` 大于真实链接数；`answers/share` 不受影响（分母用 `perDomain.size`） | ✅ **已修**：合并后按 URL 去重再计域名——同域名不同 URL 仍计 2（那是两次真实引用），只抹掉「同一 URL 在 sources 与正文各出现一次」的重复 |
| 5 | **校验与计划两处口径不一致** | `validateSubmission()` 放过「`profile=custom` 但没有题面」，也不报错非法 `profile`（静默回退） | 前者在计划阶段才失败，变成运行期 `PIPELINE_ERROR` 而不是 400；后者让调用方以为档位生效 | ✅ **已修**：提交期即报「自定义档位（custom）至少需要 1 条题面」「未知的采样档位：<值>」；空串仍视同未提供（免费模式不受影响） |
| 6 | **全部 skip 的引擎被标成 `error` 且无错误码** | `collect.ts` 状态判定：`calls>0 && ok===0 → "error"`，`errorCode` 可能为 `null` | 预算中止导致的 skip 在报告里显示成「引擎故障」，与「未测」混在一起 | ✅ **已修（两处同源）**：`collect.ts` 的 `engineStatus` 与 `lib/stages/stats.ts` 的 `byEngine` 都改为 `calls=0 → unconfigured / ok>0 → ok / 有真失败 → error / 否则 skipped`——只修采集层的话，报告表格仍会显示「error 无错误码」 |
| 7 | **`cost.aiCalls` 不等于付费调用数** | 取 `tally.executed = ok + error`；egress 拒绝发生在 fetch 前也计 error | 该字段是「进入终态的非 skipped 格子数」，不能当账单量 |
| 8 | 前端：`failed` 作业无限轮询、按钮永久禁用（`jobId!==null`） | `app/page.tsx` | 失败后无重试路径，只能刷新页面 — ✅ **已修**：抽 `lib/ui-state.ts` 的 `pollAction()` / `canSubmit()`，`failed` 停止轮询并解锁按钮（按钮文案变「重新诊断」），并提示「重跑会占一次新配额（配额在提交时计）」 |
| 9 | 前端：历史页对 `queued/running/failed` 都显示「查看报告」 | `components/HistoryTable.tsx` | 点进去是「报告还没生成」— ✅ **已修**：无 report 的行显示「报告未生成」，不出链接 |
| 10 | 前端：结果页无 report 时不自动刷新 | `app/result/[id]/page.tsx`（`force-dynamic`，靠手动刷新） | 从链接进入未完成作业看不到进展 |
| 11 | CSV 未防公式注入 / Markdown 零转义 / 文件名未清洗 | `HistoryTable.tsx`、`DownloadReportButton.tsx` | `= + - @` 开头单元格被 Excel 当公式；品牌名含 `#`/`|`/换行破坏 Markdown 结构 — ✅ **已修**：`lib/csv.ts` 的 `csvCell()` 前置单引号（历史页与诊断表共用），`md()` / `safeFileName()` 处理元数据（回答原文故意不转义，它是证据） |
|  | 分享按钮失败静默；时间显示依赖运行 TZ、CSV 文件名用 UTC | `ShareLinkButton.tsx`、各 `toLocaleString`/`toISOString` | 无 clipboard 或无权限时点按无反馈；跨时区可能差一天 — 分享**已修**（三态 + 失败提示），TZ/UTC 仍未统一 |
| 13 | 限流只在单进程内存里 | `lib/rate-limit.ts` | 多实例额度 = 实例数 × max；重启清零 |
| 14 | **并行会话新增的 `lib/persist.ts` 未登记出网点**：它把作业写穿透到云函数（`GEO_PERSIST_URL`），但 `lib/egress.ts` 只放行 7 家 AI 直连 + 回环 | `pnpm lint` 报「`lib/persist.ts` 出现 `fetch(` 调用但未在 EGRESS_SITES 登记」；运行期 `assertEgressAllowed()` 也会拦住该域名 | 该能力实际不生效（每次写穿透都记 error），且静态闸门红 | **未修**：是否允许「非 AI 平台的中转出口」是产品口径决策，不在本会话单方面改白名单 |

### 11.3 P3（工程性/文案）

| # | 问题 | 位置 |
| --- | --- | --- |
| 1 | 每次状态变更同步读全量 `jobs.json` 再整体格式化写回（200 份含完整证据） | `lib/store.ts`：单机可用，报告变多会阻塞事件循环 |
| 2 | 工件 `report.json` / `evidence.md` 是两次普通 `writeFileSync`，非原子写 | `lib/artifacts.ts`：中断可留半个文件、两份版本不一致 — ✅ **已修**：三份工件统一走 `writeAtomic()`（tmp + rename） |
| 3 | 首页档位文案曾写「基线 6 题 × 3 轮」 | 实际最多 8 题；`app/page.tsx` `PROFILE_LABEL` — ✅ **已修** |
| 4 | README 曾写「5 个域名」「64 项单测」「跨链 Jaccard 判定」 | `README.md` — ✅ **已修**：域名 7 个、单测数、同引擎闸口） |
| 5 | **打印样式未做浏览器实测**：`@media print` 规则齐了，但只用 HTTP 冒烟看了 HTML，没在浏览器打印预览里核对分页 | `app/globals.css` 打印段（`.table-scroll` / `thead` / `tr` / `.diagnosis-foot` 一整套）· **未修（验证缺口）**：对外称「可打印」或交付纸质版前，需在 Chrome/Safari 打印预览核对四件事——表头每页重复、行不被腰斩、口径脚注保留、下载按钮被隐藏 |

### 11.4 设计上不做的事（不是 bug）

- 不抓官网、不判事实准确性（官网地址只展示与留档，不 GET）。
- 不做主体消歧（「苹果」公司 vs 水果需人工复核）。
- 不给时间序列（单次快照，模型版本/温度都会漂移）。
- 不计量 token 成本（`cost.aiCalls` 只给调用次数与链路数）。
- 没有多租户/鉴权/水平扩展。

---

## 12. 扩展指南

### 12.1 接一家新平台（三处必须同时改）

1. `lib/types.ts` 的 `ENGINE_IDS` —— 决定「会不会被采样」（`pipeline`/`configuredEngines` 都按它遍历）。
2. `lib/engines.ts` 的 `ENGINES` —— 补 `defaultBase` / `defaultModel` / `keyEnv` / `baseEnv` / `modelEnv`。
3. `lib/egress.ts` 的 `AI_EGRESS_HOSTS` —— 补主机名，否则运行期被闸门拦下，静态闸门也会报错。

只改 1、2 不改 3 的症状：提交后每次调用都记 `errorCode: "egress"`，报告写「未测」而不是「没声量」。

### 12.2 加一个指标

1. 纯算法落 `lib/stats/*.ts`（输入原始 cells/answers，输出可复算的数字，`null` 表未测）。
2. 在 `lib/stages/stats.ts` 的 `computeStats()` 里调用并返回。
3. 类型加进 `lib/types.ts`（`DiagnosisReport` 字段）。
4. 页面与 Markdown 导出只**读取**，不重算。
5. 单测加到 `tests/stats.test.mts`，边界（n=0、全空、超界）必须覆盖。

⚠️ 前置条件（已满足）：`data/runs/<runId>/samples.jsonl` 现在会落每一格原始 `SampleCell`（含 error/skipped 原因与 `sources`），
所以「从工件重算指标」有底稿了；但 `report.json` 里的派生数字仍以 `lib/stages/stats.ts` 当时算出的为准，重算属于核对，不是覆盖。

### 12.3 改闸口阈值

`lib/stages/gate.ts` 的 `DEFAULT_THRESHOLDS` + `tests/gate.test.mts` 的断言一起改。
⚠️ `tests/sampling.test.mts` 里有「测试期口径钉死」的断言，改档位会立刻失败——这是故意的。

---

> 本文档在 2026-11-27 22:55 曾被一次错误的批量替换（PowerShell 5 按 GBK 解码 UTF-8 再写回）整份写坏；
> 现版本由本会话日志里的 `write` / `edit` 调用按序重放还原，并补齐了之后新增的小节（§9.4、§14）。
> 教训：改中文文件不要用 `Get-Content -Raw | Set-Content -Encoding UTF8`，用 node 的 `fs.readFileSync(p,"utf8")` / `writeFileSync(p,t,"utf8")`。

## 13. 本文与 README 的分工

| 文档 | 回答什么 |
| --- | --- |
| `README.md` | 怎么跑起来、怎么配 key、真机实测读数、与旧仓差异、产品边界 |
| `ARCHITECTURE.md`（本文） | 系统由什么组成、一次诊断怎么走、每个数字怎么算、风险在哪、怎么扩展 |

---

## 14. 部署形态（上线方式已定）

### 14.1 为什么必须是常驻进程，而不是 serverless

三条硬约束，任意一条不满足就不成立：

1. **队列在进程内存**（`lib/queue.ts`）：`submitDiagnosis()` 立刻返回 202，真正的采集在响应之后的进程里跑 1–4 分钟。
   serverless 的响应一结束实例就冻结，作业会凭空消失。
2. **数据落本地盘**：`data/jobs.json`、`data/runs/<id>/`、`data/leads.json`、`data/result-secret`（`GEO_DATA_DIR` 可改目录）。
   Vercel / Netlify / Cloudflare 的运行时文件系统只读，必须换外部存储才谈得上跑。
3. **启动钩子要做收尾**（`instrumentation.ts`）：进程起来先补跑「重启调谐」（queued/running → failed/`PROCESS_RESTART`）
   与保留期清扫。这需要一个「会重启、但盘还在」的运行形态。

结论：**一台常驻机器 + Docker Compose 单副本**。成本量级（2026-11 官网价）：腾讯云轻量 2 核 2G 45 元/月、459 元/年；
Railway Hobby `$5/月` 起。细节见 `docs/DEPLOY.md`。

### 14.2 部署产物

| 文件 | 作用 |
| --- | --- |
| `Dockerfile` | 三段构建（deps / builder / runner）；运行镜像只带 `.next` 与 `next.config.mjs`，`USER nextjs`(1001)，`HEALTHCHECK` 打 `/api/health` |
| `docker-compose.yml` | 单副本、`restart: unless-stopped`、`env_file: .env.local`、`./data:/app/data`、只绑 `127.0.0.1:3220`（TLS 交给反代） |
| `.dockerignore` | 不把 `node_modules` / `.next` / `data` / `.env*` 打进构建上下文 |
| `docs/DEPLOY.md` | 选型对比、上线步骤、Caddy 反代、备份升级回滚、监控告警（§4.7）、持久化（§4.8） |
| `scripts/check-deploy.mjs` | 上线自检 13 项：配置 / 健康 / 引擎字段 / `/start` 四步 / 无签名 404 / 后台闸门 / 登录 / 响应头 / 持久化 / TLS |

本机实测：`docker build` 产出镜像 971 MB，容器起来即 `healthy`；容器内跑通登录 → 后台 → 清扫 → 删除作业全链路。

### 14.3 为什么不用 `output: "standalone"`

试过，在 **Windows 上直接构建失败**：pnpm 的符号链接无法复制，报
`EPERM: operation not permitted, symlink 'node_modules\.pnpm\react@18.3.1\node_modules\react' -> '.next\standalone\node_modules\react'`。
改成「镜像里 `pnpm install --prod` + `next start`」——镜像大一些，但本地构建与容器构建两条路都成立。

### 14.4 H5 形态判断

**不需要另做一套 H5。** 现有页面本身就是响应式移动端页面：`/start`（填写）、`/result/<id>?t=`（看结论）、`/admin`（运维）。
真要做原生 App 或小程序才需要另立前端，那是新需求，不是这个系统的上线前提。

### 14.5 单实例是硬约束，不是保守

- 队列是进程内的：两个实例会出现「A 收单、轮询打到 B」→ 一律 404。
- TTL 节流与启动调谐都以「单进程独占这份数据」为前提（多开会互相误杀运行中的作业，见 §11.2）。
- 更隐蔽的是**静默数据丢失**：`writeAll` 是「全量读 → 改 → 写」，两实例并发时后写者用陈旧快照覆盖，
  先写者的作业记录直接消失（工件还在，随后被 reconcile 当孤儿删掉）；限流额度翻倍（全站 30/天 → 60/天）；
  各写一把 `data/result-secret` → A 签的 `?t=` 在 B 上校验失败，表现为随机 404。

**这一条现在有代码保障**（`lib/instance-guard.ts`）：每个进程在 data 目录写 `.instance-<id>.json` 心跳
（25s 刷新、90s 判死），启动时与每次心跳都扫一遍同目录。发现第二个**存活**实例时：

1. `instrumentation.ts` 打一条 `[boot] 严重` 日志（含对方 `id:pid`）；
2. `/api/health` 的 `instance` 检查项失败 → `status: degraded`（非 fatal：当下还能接单，但数据在丢），
   `?strict=1` 会因此返回 503，配合 `scripts/health-probe.mjs` + `docs/UPTIME.md` 即可告警。

死实例的残留租约（心跳过期）会被顺手清掉，不会误报；目录不可读时按「没有他人」处理（宁可漏报，不制造假告警）。
边界：它只能发现**同一个 data 目录**上的第二实例——两实例各挂各的卷时彼此看不见，那种形态本来就共享不了任何状态。

要水平扩展，先换掉 `lib/queue.ts`（外部队列）和存储（共享卷或数据库），再谈副本数。

### 14.6 尚未验证

真云主机 + 真实证书、压力测试、375px 真机截图（含打印预览）、外部 uptime 服务的真实告警通道。
这些都写在 `docs/DEPLOY.md` 的「未验证」清单里，不假装已经跑过。
