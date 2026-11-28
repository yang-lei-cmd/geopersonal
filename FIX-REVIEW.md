# E:\geo 修复报告（fix-review）

生成时间：2026-11-25
修复对象：`E:\geo\geo-app`（Next.js 14.2.5 后台）+ `E:\geo\geo-app\redfox-proxy`（红狐数据代理）

审查来源（两个只读子代理，均已完成）：
- **geo-code-review**：逐文件审查 geo-app 的 24 个源文件 + 5 个配置文件，产出 P0/P1/P2 缺陷清单。
- **geo-mcp-review**：审查红狐 API 集成，实测代理与 MCP 工具交叉验证，给出端点/错误码/权重三方面的纠正。

本报告 = 审查结论 → 已修复项 → 未修复项与原因 → 复验证据。

---

## 一、修复前的核心判断

> 「骨架好，但内核是演示数据。」

三个致命问题：
1. **指标造假**：`mentionRate` 用「提到品牌的引擎数」当分母，结果恒为 0% 或 100%（41 条历史任务里 36 条精确等于 1）。
2. **「没查」被报成「没声量」**：微博/知乎/官网三个平台端点被硬编码为 `null`，永久返回 0 并参与归一化，前端画成实心 0% 条；全平台取数失败时还会退回固定假分布（28%/25%/22%/…，总和恒 63）。
3. **可被拖死 / 可被刷**：引擎 fetch 无超时 + 队列串行 → 一次上游挂起锁死所有人的所有任务；`/api/debug/redfox` 无鉴权且每次 GET 跑一次真实付费扫描。

---

## 二、已修复（P0）

| # | 问题 | 位置 | 修复方式 |
|---|---|---|---|
| 1 | 引擎 fetch 无超时，一次挂起锁死全局队列 | `lib/geo-scanner.ts` | `ENGINE_TIMEOUT_MS=30s`、`PROXY_TIMEOUT_MS=35s`，全部走 `AbortSignal.timeout` |
| 2 | `drain()` 中同步抛错会让 `draining` 永久为 true | `lib/queue.ts` | 用 `try { task = Promise.resolve(handler(next)) } catch { task = Promise.reject(err) }`，`.catch().finally()` 保证队列继续推进 |
| 3 | 重启丢任务（历史永远停在 scanning） | `lib/queue.ts`、`lib/db.ts` | 模块加载时 `recoverInterruptedJobs()` → `db.failStaleJobs(...)`，把 queued/scanning 标为 failed 并给用户可读原因 |
| 4 | `mentionRate` 恒 0/100 | `lib/geo-scanner.ts` | 分母改为「成功返回的引擎数」；命中数/成功数，全部引擎失败时返回 `null` 而不是 0 |
| 5 | 位次 0 导致进度条 150%、「第 0 位」 | `lib/geo-scanner.ts`、`RankingTable.tsx` | 未命中记 `null`；组件把 `null` 渲染为「—」，`maxRank` 由有效位次动态推导 |
| 6 | `/api/debug/redfox` 无鉴权 + 跑付费扫描 | `app/api/debug/redfox/route.ts` | 不再跑 `runScan`；需 `GEO_DEBUG_TOKEN` 且校验通过，或「未配 token 且非生产」才放行，否则 404；只查代理 `/health` 与可选 `/sources` |
| 7 | `/api/submit` 无限流、brandName 无上界 | `app/api/submit/route.ts` | IP 维度 1 小时 5 次（`GEO_SUBMIT_RATE_MAX`）；brandName 2–50 字符并拒控制字符；官网必须 http(s) 且 ≤200；手机号 `^\d{11}$`；存储失败回 503 |
| 8 | 单文件全量重写、非原子、解析失败返回空库 → 下次写入清空历史 | `lib/db.ts` | `tmp 写入 → 复制 .bak → rename` 原子替换；解析失败先试 `.bak`，仍失败则隔离为 `.corrupt-<ts>` 并抛 `StoreCorruptError`（绝不返回空库覆盖） |
| 9 | 竞品是编的（`${brand}竞品A/B/C` + 硬编码比例） | `lib/geo-scanner.ts`、`CompetitorTable.tsx` | 真实竞品源未接，改为 `competitors: []` 并明确「本次扫描未包含竞品对比」，不显示假数据 |
| 10 | 7 平台里 3 个是假的（微博端点猜错 404、知乎无端点、官网非红狐能力域） | `redfox-proxy/server.mjs` | 换成实测可用的 8 平台：B站/抖音/小红书/公众号/快手/头条/视频号/微博；删掉知乎与官网 |

### 已修复（P1，与线上正确性直接相关）

| # | 问题 | 修复方式 |
|---|---|---|
| 11 | `DEEPSEEK_API_BASE` 解析后又被硬编码覆盖；kimi/doubao 的 base/model 解析错 | `ENGINE_DEFAULTS` 按引擎给默认，`resolveEngineCreds()` 支持 `GEO_ENGINE_CONFIG` JSON → `<ID>_API_KEY/_API_BASE/_MODEL` → 旧 `GEO_API_KEYS` |
| 12 | `JSON.parse(GEO_API_KEYS)` 无 try/catch 会让整次扫描失败 | 解析失败只记 warning，不中断 |
| 13 | 不检查 `res.ok`，把 401/429 当成「未提及」 | 401/403→鉴权失败、429→限流、其它→服务异常，**全部标 error 且不写 0** |
| 14 | 诊断串被塞进 `evidence` 伪装成 DeepSeek 回答 | 诊断全部进 `warnings`；`evidence` 只存真实回答；未参与/失败的引擎不再生成占位条目 |
| 15 | 来源分布把「平台语料库体积」当「品牌声量」 | 权重改 `log1p(total)` 归一（跨平台语料库不可比），响应回传 `weightMode`，前端标注口径 |
| 16 | 「没查」显示为 0% | 平台返回值带 `status: ok\|sampled\|empty`；`sampled`（快手/头条/微博不返回总数）只报条数、**不参与占比**；`error/quota` 直接剔除不记 0 |
| 17 | 红狐业务码不判别（3201 积分不足被静默记 0） | `classify()` 分 `ratelimit(3108)/quota(3201)/empty(3203)/error`；3108 退避重试，3201 熔断 30 分钟并告警 |
| 18 | 缓存 key 不归一化（「小米汽车 」「小米汽车」各自 miss） | `normalize("NFKC").replace(/\s+/g,"").toLowerCase()`；LRU 200 条 + 负缓存 60s + single-flight |
| 19 | 代理 7 平台共用一套请求体（各平台参数名不同） | 每平台独立 `build(keyword)`，参数名按实测分别给 |
| 20 | 代理 async handler 无 try/catch 会崩进程 | 外层 try/catch + `clientError` + `unhandledRejection`/`uncaughtException` 兜底 |
| 21 | 响应整包含 `request.phone` 明文 | `/api/result/[id]` 走白名单 DTO，手机号脱敏为 `138****0000`，`Cache-Control: no-store` |
| 22 | 前端把 failed 当 done、轮询不查 `res.ok` 会死循环 | 五态状态机 + 递归 `setTimeout` + `AbortController` + `!res.ok` 立即停止 |
| 23 | 结果页引擎状态硬编码 `status="done"` | 改吃 `result.engineStatus`（排队中/扫描中/已调用/未启用/调用失败） |
| 24 | 演示感文案与死按钮（¥999、`window.open("https://weixin.qq.com")`、400-000-0000 占位） | 全部删除；CTA 改为「用提交时手机号联系 + 脱敏号码」；卖点改「三引擎实时提问 / 提及率口径透明 / 原始回答可复核」 |

### 关键根因记录（一小时内两次误判，值得留档）

- **现象**：代理 `/sources` 对任意品牌都返回 `{"usedReal":true,"sources":[]}`，逐平台探测 8 个平台全部 `code=3107 msg=API Key无效`，但同 key 单发一条 B站请求却返回 `code=2000 total=562`。
- **真因**：`server.mjs` 同时发送了 `X-API-Key` 与 `X-API-KEY` 两个鉴权头（外加 3 并发），红狐会把这种请求判为 key 无效（3107），**与 key 真伪无关**。
- **修复**：只发 `X-API-Key`；`CONCURRENCY` 默认 3 → 2；新增串行节流闸门 `throttle()`，任意两次远端请求发起至少间隔 500ms（`REDFOX_PLATFORM_GAP_MS`）。
- **教训**：3107 不等于 key 失效；先做「单请求 / 单头 / 单关键词」的最小复现，再怀疑凭证。

---

## 三、未修复（明确留待后续，附原因）

> 本节在 2026-11-26 复核过一次：下表只保留**现在仍然没做**的项。原先列在这里、但后续章节已经做完的（竞品对比、`intentCoverage`、`semanticAlignment`、基线词中位数、凭证收口、测试、`.gitignore`）已移到「已完成」小节，避免文档自相矛盾——这正是本文件开头「文档冲突，客户抽查即穿」那条教训。

**仍然没做（真实缺口）**

| 项 | 原因 / 现状 |
|---|---|
| 快手 / 头条 / 微博 精确总量 | 三个接口都不返回 `total`，只能取当前页样本（`data.length` / `data.list.length`），已标 `sampled` 且不参与占比。属上游能力边界，不是本项目的 bug |
| 行业 → 基线词映射表的**覆盖面** | 机制已全部就位：`redfox-proxy/industries.json`（`version:2`，14 个行业 × 3 个 `baselineTerms` + `keywords` + `categoryTerm`，按 mtime 热加载），代理取中位数（§十三），app 侧 `submission.ts` 校验 industry id、`geo-scanner.ts` 透传并在 `matchedBy:"unknown"` 时告警退回 log1p。**剩下的是运营活**：行业覆盖从 14 个扩到长尾、复核词表质量——改 JSON 即生效，不需要动代码 |
| Supabase / BullMQ | 原代码有注释块，未实现；当前 JSON 存储 + 进程内队列对单机足够。多实例部署前才需要 |
| 真·ESLint | 当前 `pnpm lint` = 自研零依赖 `scripts/check-secrets.mjs` + `tsc --noEmit`，只守「凭证明文 / 3107 双鉴权头」两类回归与类型；没有 ESLint 规则集（Next 15 已移除 `next lint`，接入需新增依赖） |
| 凭证轮换 | 收口只解决了「不再散发明文」，已暴露过的那把 key 本身**建议轮换**；这一步必须人工在红狐后台做 |

**已完成（原列在此，已由后续章节闭合）**

| 项 | 闭合位置 |
|---|---|
| 竞品对比 | §九（真源，主品牌与竞品同套 `/sources` 取数） |
| `intentCoverage`（意图矩阵） | §十四（确定性抽样 + 未测格子不参与计算） |
| `semanticAlignment` | §十四（同模型二次判定，LLM-as-judge） |
| 平台基线词（density 权重） | §十三（多基线词取中位数，`medianOf`/`aggregateBaseline` 带用例） |
| 凭证散落 | §十（6 处收口到环境变量/`.env`）；2026-11-26 追加：`FIX-REVIEW.md` 与 `.spec-workflow/.../gap-before-first-deal-1123.md` 里残留的完整 key 也已改成 4 位前缀 |
| 测试 / lint | §十一（122 个用例：`pnpm test`）；2026-11-26 追加 `pnpm lint` |
| `.gitignore` | `geo-app/.gitignore` 已就位并补齐 `data/`（`jobs.json` / `runs/` 全是诊断产物，含客户品牌名）：`.env*`、`node_modules/`、`reports/`、`artifacts/`、`*.log`、`data/` 均已忽略；根仓库 `E:\geo\.gitignore:21` 也把 `geo-app/data/` 挡在提交外 |


---

## 四、复验证据（本次修复后实测）

**构建**
- `node node_modules\typescript\bin\tsc --noEmit`：无输出（通过）
- `node node_modules\next\dist\bin\next build`：`✓ Compiled successfully`，路由 `/`、`/api/debug/redfox`、`/api/result/[id]`、`/api/status/[id]`、`/api/submit`、`/result/[id]`

**服务**
- `http://127.0.0.1:3300/health` → `{"ok":true,"ready":true,"platforms":["B站","抖音","小红书","公众号","快手","头条","视频号","微博"],"weightMode":"log"}`
- `http://127.0.0.1:3210/` → 200；`/result/<id>` → 200，无运行时错误

**live 端到端（真实提问 + 真实红狐数据）**

任务 `4364c1102fe410fb`（品牌「极氪」）与 `dc5b3a1dce153fdc`（品牌「理想汽车」）：
- `mentionRate=1`，`mentionRateByEngine={deepseek:1}`，`engineStatus={doubao:"skipped",kimi:"skipped",deepseek:"ok"}` —— 未配置的引擎标 `skipped`，不再参与分母
- `rankingByEngine={doubao:null,kimi:null,deepseek:1}` —— 未命中为 `null`，不是 0
- `competitors=[]`、`intentCoverage=null`、`semanticAlignment=null` —— 拿不到的指标不再编
- `phoneMasked="138****0000"`
- `evidence` 只有 1 条（deepseek 真实回答 2126 字符），不再有「XX 本次未参与扫描」占位
- `sourceDistribution`（理想汽车）：B站 210 / 抖音 13007 / 小红书 634 / 公众号 591 / 视频号 405（五项参与占比，合计 1.0）；快手 10 / 头条 9 / 微博 12 标 `status:"sampled"`、`includedInShare:false`
- warnings：「豆包 本次未启用…」「Kimi 本次未启用…」「快手、头条、微博 为样本口径（接口不返回总数…），不参与占比」「各平台语料库规模不同，占比按 log1p 归一…」

**平台端点实测（`node E:\geo\scripts\probe-platforms.mjs <品牌>`）**
- 修掉双头后，8 个平台全部 `code=2000`：B站 `data.total`、抖音 `data.total`、小红书 `data.total`、公众号 `data.total`、视频号 `data.total`、快手 `data.list.length`、头条 `data` 为数组取 `length`、微博 `data` 为数组取 `length`

---

## 五、运维备忘

- 启动顺序：先 `cd E:\geo\geo-app\redfox-proxy && node server.mjs`（3300），再 `cd E:\geo\geo-app && node node_modules\next\dist\bin\next start -p 3210`。
- 端口探测不要用 `Get-NetTCPConnection`（实测会误报 DOWN），用 `netstat -ano | Select-String ":3210\s"` 看 PID。
- 用 pwsh `Invoke-RestMethod` 提交中文品牌名会变成 `??`（客户端编码问题，不是应用 bug）；验证脚本用 Node 发 JSON（`Content-Type: application/json; charset=utf-8`）。
- 红狐同品牌短窗口重复查询会返回 `3203`；代理有 10 分钟正缓存与 60s 负缓存，正常不会重复烧额度。
- 全平台一次查询消耗 8 次红狐额度（配了基线词则 16 次）；3201 说明额度耗尽，代理会熔断 30 分钟。

---

## 六、配套交付：红狐平台检索 Skill

本次修复中确认的端点表/业务码/双头陷阱已沉淀为独立 skill，供 agent 直接调用（与 geo-app 解耦，独立可复用）：

- `E:\geo\skills\redfox-brand-platform-search\SKILL.md`（152 行，含触发词与 8 平台接口文档）
- `E:\geo\skills\redfox-brand-platform-search\scripts\search_brand.mjs`（703 行，零依赖 CLI：串行 500ms 间隔、3108 退避、3201 熔断、log1p 占比、`--json`）
- `E:\geo\skills\redfox-brand-platform-search\references\endpoints.md`（端点/业务码/陷阱维护手册）
- `E:\geo\skills\redfox-brand-platform-search\references\core_workflow.md`
- `E:\geo\skills\redfox-brand-platform-search\README.md`

用法：`node scripts/search_brand.mjs "极氪" [--platforms B站,抖音] [--json]`
实测（品牌「极氪」）：ok 5（B站 443 / 抖音 36137 / 小红书 1457 / 公众号 842 / 视频号 6199）· sampled 3（快手 10 / 头条 8 / 微博 12）· share 合计 1.000。

与预期不符、已如实记录的 6 点：成功码实际是 `2000`；头条分页大小由平台决定（8~9 条，无 size 参数）；微博默认页 12 条；头条偶发 13.8s 延迟（3108 退避后成功）；未注入 `source: "<skill>-GitHub"`（微博的 `source` 另有语义，必须空串）；README 与生成器「不产生多余文件」规则冲突但按需求保留。

---

## 七、来源占比口径：行业基线词可配置

**问题**：`share = total_p / Σtotal` 测的是平台语料库体积，不是品牌声量——抖音总量本就比公众号大 19 倍，于是几乎每个品牌都显示「抖音 ~85%」，这个数字没有诊断价值。

**做法**：换成平台内密度 `density_p = 品牌内容量_p ÷ 行业基线词在同平台的内容量_p × 1e4`。基线的选择不能写死在代码里，因此做成可配置映射表。

### 7.1 单一事实来源：`E:\geo\geo-app\redfox-proxy\industries.json`
- 15 条：`auto`（自动识别）+ 汽车/护肤/手机/AI工具/零食/运动鞋/家电/理财/旅游/手游/体检/培训机构/工业设备/楼盘
- 每条：`id`、`name`、`baselineTerm`（真正拿去做基线查询的词）、`keywords[]`（用于按品牌名自动识别）、`description`
- **改这一个文件即可，代理按 mtime 热加载**（解析失败沿用上一版，不会把服务搞挂），无需重启
- `GET /industries` 可自检当前生效内容

### 7.2 解析优先级
1. `REDFOX_BASELINE_TERM` 环境变量（全局强制，`matchedBy:"env"`）
2. 请求参数 `industry=<id>`（前端下拉，`matchedBy:"explicit"`）
3. `industry=auto` 或省略 → 用 `keywords` 按最长匹配从品牌名推断（`matchedBy:"keyword"`）
4. 都匹配不上 → `weightMode:"log"`，退 `log1p(total)` 归一（`matchedBy:"none"`），响应里如实回传，前端下拉框旁与报告页都会写明口径

### 7.3 成本控制
- 基线量 **24h 缓存**（`REDFOX_BASELINE_TTL_MS`，默认 86400000）：一个基线词 = 8 次红狐额度，同行业品牌共享
- 代理缓存键 = `normalize(brand)|normalize(industry)`——换行业就是换基线，不能复用同一份占比
- 实测「极氪」首查 `baselineCached:false`，「比亚迪」再查已 `baselineCached:true`（复用「汽车」基线）

### 7.4 落地清单
- 代理：`industries.json`、`loadIndustries()`（mtime 热加载）、`resolveIndustry()`、`getBaselineCounts()`、`realSources(brand, industry)`（每行回传 `baselineTotal`）、`GET /industries`、`/sources?industry=`
- 应用：`lib/types.ts` 新增 `SourceMeta`；`lib/geo-scanner.ts` 的 `fetchSourceDistribution(brand, industry, warnings)` 透传行业并回传 `sourceMeta`；`app/api/submit` 校验 `industry`（`^[a-z0-9][a-z0-9-]{0,39}$`，`auto` 归一为 undefined）；`app/api/industries`（5 分钟缓存 + 15 条兜底列表）；`components/ui/Select.tsx`；`app/page.tsx` 行业下拉；`app/result/[id]/page.tsx` 显示「对比口径：行业 · 基线词 · 权重模式 · 基线覆盖平台数」

### 7.5 实测（density 生效前后）
同一品牌「极氪」，raw/log 口径 → density 口径：

| 平台 | log1p 占比 | density 占比 | 基线量 |
| --- | --- | --- | --- |
| 抖音 | 高（语料库最大） | 0.107 | 2,238,674 |
| 小红书 | 低 | **0.338** | 28,649 |
| 视频号 | 中 | **0.332** | 123,963 |
| 公众号 | 低 | 0.137 | 40,821 |
| B站 | 低 | 0.086 | 34,140 |

含义彻底变了：极氪在抖音的绝对量虽大，但相对「汽车」这片语料库反而**密度最低**——这才是它在 AI 检索里该补的短板。

「比亚迪」（`industry=auto` → 自动识别为汽车，`baselineCached:true`）：公众号 0.325 / B站 0.265 / 小红书 0.184 / 抖音 0.139 / 视频号 0.087；快手/头条/微博 仍 `sampled` 不参与占比。

**构建**：`tsc --noEmit` 通过；`next build` 通过（新增 `/api/industries` 路由）。

---

## 八、后续可做（已完成，见九～十四）

- ~~竞品对比：需要真实竞品检索源~~ → 见「九、竞品来源对比（真源）」
- ~~语义对齐度 / 意图覆盖矩阵：live 未做多轮提问测量，字段为 `null`~~ → 见「十四、深度诊断」
- ~~基线词本身的质量：理想态是按行业给 2~3 个词取中位数~~ → 见「十三、多基线词中位数」（已实现；缺的只是产品侧的行业映射表）
- ~~凭证卫生：真实 key 仍散落若干脚本~~ → 见「十、凭证收口」
- ~~自动化测试：目前只有手工 live 复验，无 unit/e2e~~ → 见「十一、自动化测试」（122 用例）+ `pnpm lint`


---

## 九、竞品来源对比（真源）

**能力**：提交诊断时可带 1~3 个竞品名，主品牌与竞品各自走同一套红狐 `/sources` 取数，结果在报告里以「竞品来源占比对比（主品牌 vs 竞品）」表格并排展示。

**契约**

- `lib/types.ts`：`DiagnosisRequest.competitors?: string[]`；`CompetitorData { name, rows, totalMentions, status: "ok"|"error", error? }`
- `lib/submission.ts`：竞品 1~3 个、每个 2~50 字符、去重、可选；非法直接 400
- `lib/geo-scanner.ts`：`fetchCompetitorSource()`（单个竞品，失败只降级为 `status:"error"` 并记 warning，绝不中断主品牌）；竞品**串行**查询，每个独立超时 `min(GEO_PROXY_TIMEOUT_MS, 30s)`
- `app/result/[id]/page.tsx`：`CompetitorComparisonTable`，仅展示主品牌与竞品涉及的平台；`sampled`、`error/quota/ratelimit/config` 一律显示「—」而不是 0%，并附口径脚注

**口径一致性**：竞品占比按各自「成功取数的 ok 平台」归一，与主品牌同一规则；sampled 平台在两侧都不进分母。

**实测**（job `ae2e742c437204d3`，比亚迪 + 吉利汽车，60.4s，冷启动含基线）

| 平台 | 主品牌 | 吉利汽车 |
| --- | --- | --- |
| B站 | 27%（4578 / 基线 34140） | 14%（119） |
| 抖音 | 14%（157454 / 2246002） | 32%（41049） |
| 小红书 | 18%（2665 / 28649） | 16%（219） |
| 公众号 | 33%（6716 / 40821） | 18%（416） |
| 视频号 | 9%（5448 / 123549） | 19%（611） |
| 快手 / 头条 / 微博 | —（样本口径） | —（样本口径） |

主品牌 5 行 share 合计 1.000；竞品 5 行合计 0.999（逐行四舍五入）。

---

## 十、凭证收口

真实 key 已从源码与文档中清除，改为「环境变量 / 本地 `.env`（已 gitignore）」单一来源：

| 文件 | 处理 |
| --- | --- |
| `geo-app/redfox-proxy/.env` | key 置空，仅保留注释说明从环境变量注入 |
| `run_search.py:16`、`verify_toolchain.ps1:14`、`verify_toolchain.bat:11` | 改为读环境变量，缺失即报错退出 |
| `output/_dbcheck.py:6`、`output/geo_wenshi_r10.py:31`、`output/geo_parity_wenshi.py:45`、`output/_test_geo_search.py:8` | 同上 |
| `knowledge_base/references/how_to_use_xunlingai_capabilities.md` | 示例 key 全部替换为 `$REDFOX_API_KEY` 占位 |
| `geo-app/.env.example` | 说明 key 来源与必填项，不含真实值 |

校验：`grep -r "ak_9777"` 与 `grep -r "sk-5779"`（key 只留 4 位前缀做定位）在源码/脚本/知识库内命中数均为 **0**；仅本文件与本条记录保留前缀，不再出现完整明文。

**运维含义（重要）**：代理进程需要 `REDFOX_API_KEY` 在其进程环境里（Windows 用户级环境变量即可）。`.env` 只是备选，不再是必需。DSH 的 pwsh 子进程不继承用户级变量，重启代理时用：

```powershell
$env:REDFOX_API_KEY = [Environment]::GetEnvironmentVariable("REDFOX_API_KEY","User")
Start-Process node -ArgumentList "server.mjs" -WorkingDirectory "E:\geo\geo-app\redfox-proxy" -WindowStyle Hidden
```

`/health` 返回 `ready:false` 即代表 key 没进到进程环境。

---

## 十一、自动化测试

`package.json` 脚本：`tsx --test tests/*.test.ts tests/*.test.mts redfox-proxy/*.test.mjs`

| 文件 | 覆盖 |
| --- | --- |
| `tests/geo-scanner.test.mts` | 明确「无法确认」不算提及、真实品牌文本=单轮观察、progress 保留 skipped、URL 密钥剥离、坏 sources 降级、真实零保留 + sampled 不入占比、非法 mode、生产禁 mock |
| `tests/submission.test.mts` | 非字符串字段拒绝、官网脱敏为 origin、限流值 NaN/负数兜底 |
| `tests/db-queue.test.mts` | 空库从 .bak 恢复、非法根节点不伪装空库、活跃租约不被清理/过期租约失败、**40 个真实子进程并发写不丢任务且无残留锁** |
| `tests/competitor.test.mts` | 竞品条目构造与 share 归一、HTTP 失败降级、代理不可达降级、多竞品互不影响、无竞品时为空 |
| `tests/api-submit.integration.test.mts` | 合法提交 200/16 位 hex、缺字段 400、手机号 400、官网 400、content-type 415、超 16KB 413、限流 429、非法 JSON 400 |
| `tests/api-industries.integration.test.mts` | 代理正常、不可达回退、空列表回退、4xx/5xx 回退 |
| `tests/redfox-proxy-auth.integration.test.mts` | `x-proxy-token` 正确可访问 / 缺失或错误 401 / query 里的 token 不外发 |
| `redfox-proxy/metrics.test.mjs` | sampled 永不合成 100%、sampled 基线不进密度分母（该行排除）、无可用基线退 log、真实零/样本/失败三态区分、缺 list 视为协议错误、**medianOf 中位数语义（空=null 不造 0）**、**aggregateBaseline 跨词中位数与失败词跳过** |
| `redfox-proxy/server.test.mjs` | 鉴权 401、客户端断开后上游请求被取消、非法 CONCURRENCY/BASE_URL 启动即失败 |

| `tests/deep-analysis.test.mts` | 35 条冻结问题集结构、抽样确定性与 5 行覆盖、无品类词拒绝渲染、judge 解析拒绝不可证明输入、命中填 1 且未抽样格留 null、未提及记 0、judge 乱码不入分母、引擎失败全 null、跳过原因、预算截断 |

**当前结果**：`pnpm test` → **122 项全通过**（0 fail / 0 skip）；`pnpm typecheck`（`tsc --noEmit`）与 `next build` 均通过。

### `pnpm lint`（2026-11-26 新增，零依赖）

Next 15 已移除 `next lint`，项目也不打算为一条规则集引入 ESLint 依赖，因此 `lint` = 自研静态检查 + 类型检查：

- `scripts/check-secrets.mjs`（`pnpm check:secrets` 单独可跑）守两类「单测抓不到、上线才炸」的回归：
  1. **凭证明文回归**——除 `.env*`（凭据唯一合法存放处，且已被 `.gitignore` 忽略）与构建产物外，任何 `.ts/.js/.mjs/.py/.ps1/.bat/.md/...` 里出现 ≥16 位的 `ak_…` / `sk-…` 即报错；`ak_xxx` 这类占位符因长度不足不触发。
  2. **3107 双鉴权头回归**——同一文件若同时出现 `X-API-Key` 与 `X-API-KEY` 字面量即报错，把「关键根因记录」那条教训变成可执行闸门。
- 已验证检测有效：拿一个临时文件同时写两种 header 写法和一个 35 位 `sk-` key，脚本报 2 处问题并退 1；删除后恢复 `OK`。


---

## 十二、live 取数故障根因（本轮修复）

首次带竞品的 live 复验失败（`sourceMeta:null`、竞品 `status:"error"`），但直接 curl 代理却正常。根因有三层：

1. **代理超时后不响应**：`/sources` 预算耗尽时 `if (controller.signal.aborted) return;` 直接返回而不写响应，客户端连接悬空直到自己超时。**修复**：预算耗尽也回 200（带 `budgetExceeded:true`）；上游异常回 504 并写明原因。
2. **冷启动耗时 > 应用侧超时**：一次冷启动要跑 8 次主品牌 + 8 次基线（共 16 次平台查询，串行间隔 500ms），常超 35s；应用侧 35s 先超时。**修复**：代理把预算切分为「主品牌 70% / 基线 30%」，基线预算不足就跳过并退回 log1p（`baselineSkipped:true`）；预算默认 40s→45s；应用侧 `GEO_PROXY_TIMEOUT_MS` 默认 35s→**70s**。
3. **竞品只分到 3.5s**：`min(12s, n*3.5s)` 对 1 个竞品等于 3.5 秒，必然超时。**修复**：竞品改为串行、每个独立 `min(70s, 30s)`。

**顺带的口径改进**：原先「任一平台缺基线」会让整张表退回 log1p；现在改为**只把缺基线的行排除**（`includedInShare:false` + `baselineExcluded` 名单 + warning），其余平台继续用 density，避免一个慢平台拖垮整张表。

**复验证据**：`tsc`/`next build` 通过；38 项测试通过；headless Chrome 渲染 `/result/ae2e742c437204d3` 确认「对比口径：汽车 / 新能源车 · 行业基线词「汽车」· 平台内密度（品牌量 ÷ 基线量）· 基线覆盖 5 个平台」与竞品对比表（含「—」口径脚注）均正确渲染。



---

## 十三、多基线词取中位数（成本 ×3，可承受）

单一基线词容易被个别平台的语料偏置带偏（例如「汽车」在抖音以整车评测为主，在公众号以经销商软文为主）。改为**每个行业配 2–3 个基线词，逐平台取中位数**：

- `redfox-proxy/industries.json` 升到 `version:2`：每条行业新增 `baselineTerms`（2–3 个词）与 `categoryTerm`（深度诊断用的品类词），旧 `baselineTerm` 保留兼容。映射示例：汽车 → `["汽车","新能源汽车","轿车"]` / 品类词「新能源汽车」。
- `metrics.mjs` 新增 `medianOf(values)`（过滤非有限值后取中位数，**空输入返回 null 而不是 0**——0 会把密度放大到无穷）与 `aggregateBaseline(termResults)`（只收 `status==="ok"` 且为正安全整数的词值，逐平台取中位数，回 `{counts, coverage, termsOk, termsTotal}`）。
- `server.mjs`：`baselineTermsOf()` 取词表；`getBaselineAggregate()` 按剩余预算逐词取（每个词至少留 `MIN_BASELINE_TERM_MS=8s`，不够就停，已取到的词仍参与中位数）；响应新增 `baselineTerms`、`baselineTermsUsed`；缓存键带整条词表，换词即换缓存。
- **预算必须先给基线留位**：原先「主品牌 70% / 基线 30%」的切法，实测 3 个基线词只跑完 1 个（`baselineTermsUsed:["汽车"]`），中位数名存实亡。改为**按词数整块预留**（`terms.length × 8s`），主品牌在剩余预算内跑；`REDFOX_SOURCE_BUDGET_MS` 默认 45s→**60s**。
- **限流上限必须容纳一次冷扫描**：冷扫描 = 8 主品牌 + 3×8 基线 = **32 次**查询，原 `REDFOX_REQUEST_RATE_MAX=30` 会把自己限流成 429，默认提到 **120**。
- **实测（冷缓存，44s）**：`baselineTermsUsed:["汽车","新能源汽车","轿车"]`、`weightMode:density`；中位基线 抖音 164,681 / 视频号 13,187 / B站 5,681 / 公众号 5,414 / 小红书 3,730，比亚迪占比 抖音 23% / 公众号 30% / B站 20% / 小红书 17% / 视频号 10%（合计 1.000）。作为对照，只用单基线「汽车」时抖音基线是 2,246,132，占比被压到 14%——**单基线会系统性低估大平台**。
- 应用侧「对比口径」改为「行业基线词「汽车」「新能源汽车」「轿车」取中位数」。

**成本**：一个行业 = 3 词 × 8 平台 = 24 次查询（原 8 次）。24h 缓存摊薄后，同一行业下每多一个品牌只多 8 次主品牌查询。

---

## 十四、深度诊断：意图覆盖矩阵 + 语义对齐度

单轮品牌提问只能回答「这条回答里有没有品牌名」，回答不了「换 35 种问法还都能被提到吗」。深度诊断（默认关，提交页勾选）补上这一层：

- **冻结问题集**：`lib/deep-analysis.ts` 的 `DEEP_QUESTIONS` 是 5 意图 × 7 场景 = 35 条模板，全部只含 `{cat}` 品类占位、**不含品牌名**（品牌名进问题就等于自问自答）。行序对齐 `INTENT_DIMS`（了解品牌/对比选择/购买决策/使用场景/售后信任），列序对齐 `SCENE_DIMS`（泛搜索/功能问答/口碑评价/价格咨询/替代品/使用教程/官方信息）。
- **确定性抽样**：`selectDeepCells(n)` 先把 n 格摊到 5 个意图行（每行至少 1 格），行内按列等距取、**列起点随行号轮转**（`offset=(row*2)%7`）；同参数两次调用结果完全一致；默认 `GEO_DEEP_SAMPLE_MAX=10`（上限 35）。**未抽到的格子保持 `null`，前端渲染「未测」——不补估算**。
  - 最初的实现是「35 格等距取 n 个中点」，n=10 时单元格全落在**同样两列**（功能问答、使用教程），矩阵只剩两根竖条纹，看起来像「只测了两种问法」。改为按行摊开后 n=10 能扫到**全部 7 个场景列**，测试里也加了「10 格必须覆盖 7 列 + 同行不重复列」的断言。
- **判定**：每题跑一次真实引擎回答，用同一套口径（排除「无法确认/没有找到/资料不足」等拒答与否定语境）判 1/0；再用第二次调用做 **LLM-as-judge**（system 含「口径审核员」，只允许输出 `{"aligned":0|1,"reason":"≤20字"}`）判「回答是否切题」。解析不出 JSON 或 `aligned` 不在 0/1 → 记 `null`，**不计入分母**，绝不猜。
- **预算与降级**：`GEO_DEEP_BUDGET_MS=180000`，超出即 `truncated:true` 停止；引擎失败、无品类词、无可用凭证都只写 `skippedReason` 与 warning，矩阵留空，不伪造数据。
- **产出**：`intentCoverage`（`(0|1|null)[][]`）、`semanticAlignment`（`aligned/judged`，`judged=0` 时为 null）、`deepMeta`（计划/实际题数、引擎、耗时、是否截断）、`deepProbes`（逐题记录：意图、场景、问题、品牌文本、切题、回答摘要与字数）。结果页新增矩阵热区、语义对齐卡、逐题表，并明确写「未测 ≠ 没有出现」「文本出现 ≠ 推荐位次」。

**成本**：每题 2 次模型调用（答题 + 判定），默认 10 题 = 20 次调用、约 2 分钟；35 题全量 = 70 次调用。

**测试**：`tests/deep-analysis.test.mts` 10 条（问题集结构、抽样确定性与覆盖、无品类词拒绝渲染、judge 解析拒绝不可证明输入、命中填 1 其余 null、未提及记 0、judge 乱码不入分母、引擎失败全 null、跳过原因、预算截断）；`redfox-proxy/metrics.test.mjs` 增 4 条中位数与聚合用例。**当前合计 52 项全通过**。

**live 复验（job `1bdc27df78deb917`，比亚迪 + 竞品吉利汽车 + 深度诊断）**：`baselineTermsUsed` 3 词、`weightMode:"density"`、`shareAvailable:true`、`queriedCoverage:{ok:7,total:8}`（头条当次上游失败，如实记 error 不参与占比）；深度诊断 `asked:10 / planned:10 / judged:10 / aligned:10 → semanticAlignment:1`，耗时 53s，矩阵填入 10 格（其余 25 格 `null`），`deepProbes` 记录每题意图/场景/是否出现品牌/是否切题/回答字数。headless Chrome 渲染确认页面出现「对比口径：汽车 / 新能源车 · 行业基线词「汽车」「新能源汽车」「轿车」取中位数 · 平台内密度（品牌量 ÷ 基线量） · 基线覆盖 5 个平台」「语义对齐度（回答是否切题）100% · 切题 10 / 有效判定 10」与「深度诊断逐题记录」表。

---

## 十五、SOP v1.3 第 2–5 步落地：重复采样 / 统计 / 一致性闸口 / 工件落盘

单轮一问（`single`）只能回答「这条回答里有没有品牌名」，不能回答「换 10 次问法还稳定被提到吗」，也没有任何可核对的误差范围。这一轮把 SOP 的第 2–5 步真正接进扫描主线：

### 15.1 档位与题面冻结（`lib/sampling.ts`）

| 档位 | 题面 | R | 调用数 | 进闸口 | 说明 |
|---|---|---|---|---|---|
| `single`（默认） | 1 条带品牌名的历史提问 | 1 | 引擎数 × 1 | 否 | 历史行为，只出观察 |
| `baseline` | 5 条品类意图模板 | 10（可覆盖 1–10） | 5 × 2 链路 × 10 = 100 | 是 | 与基线报告「各 100 条」对齐 |
| `coverage` | 1 条 | 1 | 引擎数 × 1 | 否 | 单轮 + 可选深度抽样 |
| `custom` | 提交方题面 ≤5 条 | 可指定 1–10 | 题数 × 链路 × R | 是（链路≥2 且 R≥2） | 题面**不得含品牌名** |

- 5 条基线模板只含 `{cat}` 品类占位（怎么选 / 哪个口碑好 / 有什么坑 / 多少钱 / 售后怎么算），渲染时把 `{cat}` 换成品类词，没有品类词就退「这类产品」，**绝不用品牌名凑题面**——带品牌名的提问会把「提示里出现过」污染成「回答里提到过」，这是 GEO 测量最常见的自欺方式。
- 链路选择固定优先级 `deepseek > doubao > kimi`，最多 2 条（历史基线都在 DeepSeek 上，换引擎会让新旧数据不可比）。
- 无可用引擎时 `plannedCalls=0` 但仍返回 spec，由调用侧记 skipped——「没配 key」是可解释的跳过，不是任务失败。

### 15.2 采样（`lib/stages/collect.ts`）

采样单元 =（问题 × 引擎 × 第几次），一行一个 cell。三条硬规矩：

1. **失败必须产出一个 `valid:false` 的 cell 并带 `errorCode`**（`timeout/network/http_401/http_403/http_429/http_5xx/http_other/parse/empty`）。静默丢弃会让分母悄悄变小、提及率凭空变好看。
2. **同引擎内部串行、引擎之间有限并发**（`GEO_COLLECT_CONCURRENCY`，默认 2）。同一把 key 并发打满会触发限流，而限流错误会被计成「未提及」，比慢更糟。
3. **预算耗尽就停**（`GEO_RUN_BUDGET_MS`，默认 180s），返回 `truncated:true` 并在交付件里明说，不补、不估。
- 回答落盘截断到 8000 字符（`MAX_ANSWER_CHARS`）：够回溯判定，又不至于把存储撑爆。

### 15.3 统计（`lib/stages/stats.ts` + `lib/stats/*`）

- 分母**只含 `valid:true`**；全失败时 `p=null`、`ci95=null`（不是 0）。二项区间用 Wilson（`lib/stats/wilson.ts`，z=1.959963985，四舍五入到 4 位）。
- 跨链路相似度用**引用域名集合的 Jaccard**（`lib/stats/jaccard.ts`）：URL → host 归一化（小写、去端口、去 `www.`、去结尾点），`|A∩B|/|A∪B|`；**空并集返回 null（没测到），不是 0（有引用但完全不同）**。
- 基准自检：`rateStat(5,10) → p=0.5 ci95=[0.2366,0.7634]`、`rateStat(0,10) → [0,0.2775]`、`rateStat(100,100) → p=1 ci95=[0.963,1]`。设计文档 §6.2 曾把后者写成 0.9637，实算为 0.9630065，已按实算改文档、**没有为了凑文档改公式**。

### 15.4 闸口（`lib/stages/gate.ts`）

判据：`jaccard >= 0.6` 且 `|p_A - p_B| <= 0.15`（`GEO_GATE_MIN_JACCARD` / `GEO_GATE_MAX_DELTA` 可覆盖）；补采轮次 `GEO_GATE_MAX_ATTEMPTS`（默认 2，0–5）。

三种结论，**skipped ≠ passed**：
- `passed`：两条链路一致
- `rejected`：跑了但没过（分「需退回补采」与「已用尽 N 轮仍不一致，交付件按未通过标注」两种文案）
- `skipped`：根本不具备核对条件（单链路 / jaccard=null / 某链路无有效回答）

没做核对就写「通过」，等于把「没测」卖成「测了没问题」——这是本轮要防的第一件事。

### 15.5 口径修正：`judge` 的三态语义

原实现把**所有未提及**都记成 `explicit_unknown`，等于把「回答里没出现你」和「AI 明确说不了解你」混成一类，QC 时无法区分「AI 认识别人不认识你」与「资料不足」。改为：

- `observed`：已判定（含判定为「未出现」）
- `explicit_unknown`：回答明确表示无法确认/查不到/资料不足
- `unjudged`：只在「没有可用回答」（采集失败/空串）时出现，不由 judge 产生

拒答仍然**不算提及**（`brandMentioned=false`），方向不变。

### 15.6 提交校验（`lib/submission.ts`）

`sampling` 白名单校验，非法即 400：`profile` ∈ `single/coverage/baseline/custom`；`r` 必须是 1–10 的整数（不做静默钳制）；`questions` ≤5 条、每条 2–120 字符、无控制字符、**不得包含品牌名**（大小写不敏感），且仅在 `custom` 档可用。

### 15.7 工件落盘（`lib/artifacts.ts` + `runId`）

`job.id`（16 位小写 hex）直接当 `runId`，落 `data/runs/<runId>/`：

| 文件 | 内容 | 写入时机 |
|---|---|---|
| `scope.json` | 品牌/行业/竞品 + 冻结的 sampling spec | 采样前 |
| `samples.jsonl` | 一行一个 cell（含失败行与 errorCode） | 采样中**每 20 格批量追加**，中断也有残卷 |
| `stats.json` | mentionRate / byEngine / jaccard / jaccardInput / sourceDomains / chains | 统计后 |
| `gate.json` | 闸口三态结论 + 阈值 + delta + 理由 | 闸口后 |

写入失败只 push warning，不阻断扫描。`/api/status/[id]` 现在回传 `stages`、`gate`、`stats`（精简体）、`sample`，前端据此显示「采集→统计→闸口」与未通过原因。

### 15.8 回归修复：重写后单轮路径漏查竞品

把 `liveScan` 拆成多轮/单轮两条路径时，竞品来源分布只留在了多轮分支里——`single`（默认档）提交竞品会静默拿到空数组。**是 `tests/competitor.test.mts` 的 4 条用例先红**，随后把竞品查询提取成两条路径共用的 `loadCompetitors()` 修复。竞品数据与采样档位无关，不该随档位消失。

### 15.9 测试与构建

- 新增 4 组单测共 **36 条**：`tests/sampling.test.mts`（11 条：档位默认值/题面渲染/自定义题面钳制/链路优先级/闸口资格）、`tests/stages.collect.test.mts`（7 条：本地假上游跑通成功/401/空回答/拒答/预算截断/缺凭证/答案截断上限）、`tests/stages.stats.test.mts`（9 条：分母口径、null vs 0、jaccard 交并集、域名归一化）、`tests/stages.gate.test.mts`（9 条：三态 + 阈值覆盖 + 轮次用尽 + 非法 env 回落）。
- 全套：`npm test` → **118 项全通过**（本轮新增 37，其余为既有 wilson/jaccard/artifacts/扫描/竞品/提交等用例）；`npx tsc --noEmit` 无输出；`npx next build` 编译通过（8 条路由，首屏 102 kB）。

### 15.10 live 复验（job `c3387a319a7921bf`）

提交 `sampling={profile:"custom", r:2, questions:["咖啡机怎么选？主流有哪些品牌？"]}`，本机仅 DeepSeek 有凭证（链路=1）：

- `stages`：collect running→succeeded、stats running→succeeded、gate running→**skipped**，`attempt=1`
- `gate`：`status:"skipped"`、`reason:"单轮或单链路采样不具备一致性核对条件（不是通过）"`、`thresholds:{minJaccard:0.6,maxDelta:0.15}`
- `stats`：`mentionRate:{p:0,n:2,ci95:[0,0.6576]}`、`chains:["deepseek"]`、`jaccard:null`
- `sample`：`{planned:2,enabled:2,valid:2,mentioned:0,skipped:0,failed:0,unit:"call"}`
- 落盘：`data/runs/c3387a319a7921bf/` 下 `scope.json`/`samples.jsonl`（2 行，`judgement:"observed"`、`valid:true`、答案 1676/1627 字）/`stats.json`/`gate.json` 齐全

### 15.11 呈现层：把「测了什么、没测什么」摆在报告上

- 结果页新增「采样口径与一致性核对」卡（`single` 档不渲染）：命中率 + Wilson 95% 区间 + 有效回答数 + 参与链路 + 引用域名 Jaccard + 闸口徽标（通过/未通过/未做）与理由。**「未做」与「通过」在视觉上必须可区分**，否则闸口等于没做。
- 顶部口径句与仪表盘说明按 `sample.unit` 切换：`call` 口径写「重复采样下的品牌文本命中率（分母只含有效回答）」；`engine` 口径保留原「单轮观察」表述。
- `DiagnosisResult.sample` 统一为 `Sample`（带 `unit`），避免两套口径各自演化。

### 15.12 本轮另外两处回归（都是 live 截图里看出来的）

1. **多轮路径没回填引擎状态**：页面上「有效回答 2 次」旁边三条链路一律显示「未启用」，自相矛盾。原实现只在单轮分支写 `engineStatus`；现按采样结果回填（有有效回答→`ok`，全部失败→`error` 并记 warning，不在 spec 内→`skipped`），并补了回归用例 `多轮采样路径：引擎状态按采样结果回填`。
2. **多轮路径不产出证据**：报告底部写「本次没有可展示的原始回答」，而实际已经读过 2–100 次回答。现按「优先提及、其余按采集顺序」回填最多 6 条原件，超出部分在 warnings 里说明全量在 `samples.jsonl`——**原件与统计口径必须对得上**，否则报告自证不可回溯。**本轮限制（写明，不靠猜）**：本机只有 DeepSeek 一把 key，`baseline` 的「2 链路 × R=10」与闸口 `passed/rejected` 尚未在 live 上跑出过真值（单测覆盖了这两条分支）；补全豆包/Kimi key 后再做一次 baseline 全量复验，是下一步的验收项。



---

## 十六、第二条 AI 链路：红狐 AI 搜索（零新增 key）

### 16.1 为什么不是「再买一把 key」

闸口要求 ≥2 条链路，同一家模型不算独立样本。红狐（RedFoxHub）本身提供 AI 搜索接口（deepseek/doubao/kimi/qianwen/yuanbao/baidu），走红狐代理即可复用已有 `REDFOX_API_KEY`，不新增成本。

**但两条通道的口径不同，必须分 id**：直连是「纯生成」，红狐 ai_search 是「先联网检索再回答」，引用域名来自检索结果而非模型自发引用。因此新建链路 id `deepseek_web`（显示名「DeepSeek·联网搜索」），与 `deepseek`（直连）分开，报告口径里同时写两条 warning：
- 「DeepSeek·联网搜索 本次走红狐联网搜索问答（不是直连模型纯生成），引用域名来自检索结果」
- 「两条链路同源于 DeepSeek（一条直连纯生成、一条红狐联网检索），本次一致性核对测的是通道与检索差异，不是跨模型一致性」

### 16.2 实测：红狐侧各引擎可用性（2026-11-26，本机 key）

| 引擎 | 结果 | 证据 |
| --- | --- | --- |
| deepseek | **端到端成功** | costTime 13497ms / 12016ms（两次），返回 content+references |
| doubao | **接口升级中** | `code 3203「接口执行异常，积分未扣除: 当前接口升级中，预计12月10日前开放」`，两次间隔 10 分钟结果一致 |
| kimi / qianwen / yuanbao / baidu | 提交成功、轮询长期 pending | submit 返回 taskId；result 在 60s–40min 内始终 `{completed:false,status:"pending"}` |

**措辞纪律**：`doubao` 的报错文案写明「积分未扣除」，说明不是余额问题，是接口维护窗口；`kimi` 等四家的 pending **原因未知**（付费墙 / 排队 / 任务卡死都可能），没有证据区分，不得写成「服务已下线」或「全部不可用」。准确表述是：**实测只有 deepseek 端到端跑通**。

### 16.3 接线点（五处，都围绕「链路 id ≠ 上游引擎名」）

1. `redfox-proxy/server.mjs`：新增 `AI_ENGINES` 端点表、`POST /ai/search`、`POST /ai/result`。**关键 bug**：红狐把业务负载包在 `data` 里（`{code:2000,data:{status,result}}`），代理原来只读顶层 → 上游早已完成，我们永远读到 `pending`。现统一 `const d = out.body?.data ?? out.body`。
2. `lib/redfox-ai-client.ts`：submit → 轮询 result → 归一成 `ChatResult`，`references[].url` 进 `sources`（正文只有 `[citation:n]`，抽不出 URL）。
3. `lib/stages/collect.ts`：`EngineCredsLike` 增 `transport?: "direct" | "redfox"` 与 `engine?: EngineId`（**上游引擎名**）。**踩过的坑**：这里原先把「链路 id」当上游引擎名发给代理，代理判 `unsupported engine` 秒回 400，采样 4 格里 2 格 `http_other` 失败——live 才暴露，已补用例断言「发给红狐的是上游名、落盘的是链路 id」。
4. `lib/stages/stats.ts`：`domainsOf` 优先用 `cell.sources`，为空才退回正文抽 URL（否则红狐链路 Jaccard 恒 null）。
5. `lib/geo-scanner.ts`：`REDFOX_AI_ENGINES` 支持 `链路id:红狐引擎名` 语法（`deepseek_web:deepseek`），**空值 = 关闭**（不配置就悄悄多打外部调用，会把「未启用」变成「在报错」）。

### 16.4 Jaccard 口径修正：一侧没给引用 ≠ 两条链路不一致

live 首轮跑出 `jaccard=0 → gate=rejected → 退回补采`，这不是不稳定，而是**口径错配**：直连纯生成一条链接都不给（aCount=0），检索链路一次给 15 个域名（bCount=15），交集必然 0，重跑多少次都一样 rejected。

修正：`jaccard()` 改为**任一侧为空即返回 null**（0 只保留给「两侧都给了引用、但完全不重合」）；闸口在 jaccard 为 null 时不再断言「不一致」，而是给出可测的那一项：

> 引用重合度不可比（一侧链路没有给出引用），提及率差 0.0pp（上限 15pp），未做一致性核对（不是通过）

**结论（写进验收项）**：用「同源联网检索版」当第二链路能验证管道（4/4 有效、工件齐全、口径提示到位），但**不能替代真正的跨模型链路**——直连与检索的引用结构天然不同，闸口只会长期 `skipped`。真要出 `passed/rejected`，仍需豆包（12/10 后）或 Kimi 等独立 key。

### 16.5 本轮验证

- `npm test` **130/130**；`npx tsc --noEmit` 通过；`npx next build` 通过。
- live job `7b73542d0d24f6e1`（custom r=2，单题，双链路）：`sample={planned:4,enabled:4,valid:4,failed:0,unit:"call"}`、`chains=[deepseek,deepseek_web]`、`engineStatus` 两条 `ok`、`jaccard=null`、`gate=skipped`（理由如上）、工件 `scope/samples(4 行)/stats/gate` 齐全。
- 截图：`E:\geo\output\geo_wenshi\_ui_result_dualchain_skipped.png`。

### 16.6 另一起事故：误覆盖已存在文件

`lib/redfox-client.ts`（原有 `redfoxFetch`）被整体覆盖写坏，且该文件在 git 里是未跟踪状态（`??`），无法 checkout 恢复。**恢复方式**：从 `.next/server/app/api/submit/route.js` 的 webpack 模块里按源码还原（`REDFOX_PROXY_URL ?? "http://127.0.0.1:3300"`、可选 `REDFOX_PROXY_TOKEN` → `x-proxy-token`、`cache:"no-store"`），并用 tsc + 全量测试验证引用完整。教训：**写新模块前先确认目标路径不存在**，新增一律落在独立文件。

---

## 十七、只用直接 API、只用 AI 平台数据（口径收口）

### 17.1 口径（客户定调，原文照录）

> 「我们只用直接api，只用AI平台数据，用户也只要这些」

这句话把产品边界一次性划定：**报告里的每一个数字，都必须来自 AI 平台对客户问题的真实回答**。内容平台语料、联网检索、第三方扫描服务，一律不算数——不是因为它们不准，而是因为它们不是同一件事，混在一张报告里就是口径造假。

落地时确认了两个选择：

| 决策点 | 选择 | 理由 |
| --- | --- | --- |
| 红狐（内容平台代理） | **停用但保留代码** | 物理删除会连带丢掉竞品/来源两条链路的实现，日后要恢复得重写；开关停用的回滚成本是 0，而「默认关」与「删掉」对客户的可见效果相同 |
| 竞品对比 / 来源分布两个板块 | **换成 AI 口径** | 直接删掉会少两个卖点；换成 AI 口径反而更贴 GEO 本义——客户问的是「AI 提到我了吗」，不是「抖音上有多少条我的视频」 |

### 17.2 三层守住（缺任何一层都能被绕开）

口径写在文档里不算守住，必须让「不照做」在三个环节都过不去：

1. **静态闸门** `geo-app/scripts/check-egress.mjs`（并入 `pnpm lint`，零依赖）
   - 规则 A：源码里的 `https?://` 字面量，主机必须是 5 个 AI 直连 base、本机回环、或 RFC 6761/2606 保留域（`.test`/`.invalid`/`.example`/`.localhost`/`example.com`），否则报错；确需例外必须在该行或上一行写 `// egress-allow: <理由>`。注释行不参与判定（说明文字里的示例 URL 不是出网）。
   - 规则 B：`lib/` 下出现裸 `fetch(` 的文件必须登记在 `EGRESS_SITES`，且**同一文件里必须出现 `assertEgressAllowed(` 或 `redfoxEnabled(`** ——「新写一条出网链路」这件事必须留下痕迹。
   - 规则 C：登记表里的文件必须仍然存在（防止改名后登记表悄悄失效）。
   - 白名单**不手抄**：脚本正则解析 `lib/egress.ts` 的 `AI_EGRESS_HOSTS`，避免「改一处、漏一处」。
   - **不扫 `tests/` 与 `redfox-proxy/`**，理由写在文件头：测试里的 URL 是被处理的字符串语料（`hostOf("https://a.com/x")` 的输入），不是出网目标，扫它只会出 50+ 假阳性把真问题淹掉；`redfox-proxy` 是停用保留的独立服务，上游本来就是 `redfox.hk`。
2. **运行期白名单** `geo-app/lib/egress.ts`
   - `assertEgressAllowed(url, purpose)` 在**发请求前**校验实际地址，拦的是静态检查看不见的那条路：`GEO_ENGINE_CONFIG` 可以填任意 OpenAI 兼容 base，把第三方接进来。不放行就抛 `EgressBlockedError`（`code="EGRESS_BLOCKED"`），调用方按「未测」记账——**宁可这次调用失败，也不偷偷把客户问题发给第三方**。
   - 接入点：`lib/engine-client.ts`（所有引擎直连的唯一出口）、`lib/deep-analysis.ts`（深度诊断走同一个 `callChat`）。
3. **默认停用** `geo-app/lib/redfox-client.ts`
   - `redfoxEnabled()` = `GEO_ENABLE_REDFOX === "1"`，缺省关；`redfoxFetch` 在关态直接 `RedfoxDisabledError`（`code="REDFOX_DISABLED"`），**一个请求都不发**。
   - 连带的默认行为：`sourcesMode()` 直接返 `"off"`（不再问 `/sources`）；`/api/industries` 在关态直接返回内置表（`source:"builtin"`），行业下拉不再依赖代理存活。
   - 回滚方式就一行：`GEO_ENABLE_REDFOX=1`。

### 17.3 两个板块换成 AI 口径（分母必须写在脸上）

| 板块 | 原来（已停用） | 现在 | 分母 / 判据 |
| --- | --- | --- | --- |
| 来源分布 | 各内容平台品牌内容量（`/sources`） | **AI 回答引用的域名分布** `lib/stats/citations.ts` | 分母 = **给出引用域名的回答数**（不是总回答数）；同一回答同一域名只算 1 次命中，链接数另记 `urls`；一条都没给 → `share=null`（未测），不是 0% |
| 竞品对比 | 主品牌 vs 竞品的内容量占比 | **同批问题里 AI 回答提到了谁** `lib/stats/mentions.ts` | 分母 = 同一批有效回答（主品牌与竞品**同分母**才可横向比）；判据复用 `lib/judge.ts` 的唯一实现 `judgeBrandText`，明确拒答不计；`rate` 走 Wilson 95% 区间 |

两处都写在页面脚注里，避免下游二次解释：

- 引用域名分布：「同一回答可引用多个域名，各行占比之和可能大于 100%」；「本图不是平台内容量，也不是信源权威度排序」。
- 竞品对比：「文本出现 ≠ 被推荐，更 ≠ 位次」——**不给位次、不给情感、不做主体消歧**，这三件写进注释是防止后来的人往里加。

### 17.4 停用但保留（明确写下「还在、但不可达」）

`fetchSourceDistribution`、`fetchCompetitorSource`、`loadCompetitors`、`mockResult` 与整条红狐 AI 搜索链路全部原样留在代码里；结果页对应的两张旧卡片改为「内容平台口径 · 已停用」并且**只有真的存在该口径数据时才渲染**。这样客户看到的报告里不会出现「一个空的旧板块」，回滚时也不用改页面。

### 17.5 本轮验证（都是命令输出，不是推断）

| 项 | 结果 |
| --- | --- |
| `pnpm lint` | exit 0 —— `[check-secrets] OK`、`[egress] OK —— 扫描 48 个文件、10 处 URL 字面量；白名单 5 个 AI 直连主机；出网登记点 3 个`、`tsc --noEmit` 无输出 |
| `pnpm test` | **128 项全通过 / 0 失败**（新增 `tests/ai-only.test.mts` 6 项）。注：§16.5 记的「130/130」与当前实测不一致，以本行命令输出为准 |
| `pnpm build` | `✓ Compiled successfully`，8 条路由，`/result/[id]` 9.64 kB / 首屏 112 kB |
| 闸门有效性（探针实测） | 临时 `lib/__egress_probe.ts` 写 `https://search.thirdparty.cn/api` → `出网到非 AI 平台主机「search.thirdparty.cn」` exit 1；改成裸 `fetch(u)` → `出现 1 处 fetch( 调用未登记` exit 1；探针已删 |
| free-audit 支线 | `python -m pytest tests -q` → **19 passed** |

新增单测覆盖的正是「最容易事后被改回去」的四件事：白名单边界（含 `api.deepseek.com.evil.cn` 这种后缀伪装必须拒）、`EGRESS_BLOCKED` 错误码、停用态下 `fetch` 调用数为 0、以及两个 AI 口径的分母与去重规则。

### 17.6 仍然没做 / 能力边界（不粉饰）

1. **free-audit 支线（`website/free-audit/`）还剩一个第三方依赖**：官网体检维度由第三方 LLMention 提供，是全仓唯一不符合本节口径的地方。已做两件事——`fetch_citations` 默认改为 `False`（原来默认开启，会按 AI 回答里出现的**任意** URL 发真实 GET，等于「跟着 AI 的回答去爬全网」）；新增 `FREE_AUDIT_ALLOW_THIRD_PARTY`，设 `0` 时官网体检明确报 `THIRD_PARTY_DISABLED` 而不是静默降级或返回模拟数据（「没查」必须显示成「没查」）。**要不要连这一维度一起切掉是产品决策**：切了免费体检就少一块，所以默认仍为 `1`，等确认。
2. **保留域的放行是刻意的**：`.test`/`.invalid`/`.localhost`/`example.com` 标准上不可解析，全量单测的桩全靠它们；放行它们不放行任何真实第三方。
3. **停用不等于删除**：红狐相关代码仍在，只是默认不可达；`GEO_ENABLE_REDFOX=1` 可随时恢复。这条要在交接时说明，否则下一个人会以为代码是死代码而删掉。
