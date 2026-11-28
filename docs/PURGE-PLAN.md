# 管理后台数据生命周期方案（保留期 / 清理 / 备份）

> 提案，未改任何代码、未执行任何 SQL。事实来源：`cloudbase/migrations/*.sql`、`cloudfunctions/api-admin/index.js`、`cloudfunctions/api-job/index.js`、`审核报告_管理后台.md` P2-2。

## 0. 三条结论

1. **先备份再谈删除**：当前零备份，任何 purge 都必须「备份文件可 HEAD 校验通过」才允许进入删除分支，否则只输出预览。
2. **按表分别定钟**：`leads` 用 `created_at`（服务器默认值，可信）；`geo_app_jobs` **不能用** `created_at/updated_at`（来自客户端 payload，可为空、可伪造），只能用 `saved_at`（服务器时间）。
3. **两级处置优于直接删**：先「降敏（清 PII 列/大字段）」，再「整行删除」。保留统计价值，也才符合最小必要原则。

## 1. 事实核对（读代码得到，含对任务假设的纠正）

| 事实 | 证据 | 对方案的影响 |
|---|---|---|
| `leads.created_at DEFAULT now()`，`api-lead` 写入不回填 → 可信；但 `leads_table.sql:39` 回填 geo-dx 时用了 `payload->>'createdAt'`（外部输入） | `20261128083000_leads_table.sql:15,39` | 早期 geo-dx 回填行有少量不可信时间；配额极小，可接受 |
| `geo_app_jobs.saved_at` = **每次推送**都置 `now()`，且 `claim_pending_jobs` 把它当租约推 | `api-job/index.js:314,337`、`20261128103000_claim_pending_jobs.sql` | `saved_at` 是「最后活跃时间」而非创建时间 → 适合按终态行清理；**不可**用它给未终态任务判死 |
| `geo_app_jobs.created_at/updated_at` 直接取 `job.createdAt/updatedAt`，可 null、可乱填 | `api-job/index.js:312-313` | 保留期一律不采信这两列（否则伪造未来时间 = 永不清） |
| `export_jobs/export_chunks` 只导 **contents**（`applyContentFilters`/`jobFilters`），不含线索 PII | `api-admin/index.js:550,574-590,601` | **纠正任务假设**：`export_chunks` 今日无明文 PII；清它是容量卫生，不是合规硬需求。但若将来把 leads 大导出接进同管道，此处立刻变成 PII 池 |
| 分块落地后对象在 COS：`exports/<jobId>/<fileName>`，`file_key` 记 `cos://bucket/key`；删行**不会**删对象 | `api-admin/index.js:684-688`、`export_chunks.job_id ... ON DELETE CASCADE` | purge 必须「先删 COS 对象、再删行」，否则留下孤儿 PII 文件 |
| `operation_logs.detail` 存 `ip`、`brand_name`；`login_failed` 仅被 **10 分钟**窗口读取 | `api-login/index.js:126-156,180-190` | 清理 180 天以上日志**不影响**登录锁定；`ip` 属弱 PII，需随日志一并老化 |
| 已有先例 `geo_dx_purge(job_days=30, lead_days=90)` | `20261128081500_geo_dx_helpers.sql:25-45` | 口径应与之对齐，避免两套承诺 |
| `api-admin` 已有 timer `auto-advance-export`（每分钟） | 审核报告 §五；`index.js:1134-1141` | purge **不要**挂这个每分钟触发器；另开每日触发器 |
| 分发器默认拒绝：新 action 必须显式登记角色表 | `index.js:1084-1104,1191-1195` | 新增 purge action 必须同时改 `ADMIN_ONLY`/`HANDLERS`，漏登记 = 403（安全的失败） |

## 2. 保留期矩阵（建议值）

| 表 | 敏感内容 | 建议保留期 | 处置动作 | 依据 | 谁定 |
|---|---|---|---|---|---|
| `leads` | `phone`/`email`/`contact_name`/`detail` = 直接 PII | **90 天**降敏 → **365 天**删行 | 90d: `phone,email,contact_name := NULL`，`detail := detail - PII key`；365d: `DELETE` | 现有对外承诺「留资 90 天」；PIPL 存储期限最小必要 | 90d = **产品已承诺**；365d 硬删 = 产品确认（是否留作历史线索池） |
| `geo_app_jobs` | `payload.request.phone/email` + 各引擎长答（几十~百 KB/条） | **30 天**瘦身 → **90 天**删行 | 30d: `payload := payload - 'report' - 'evidence'`（保留 run_id/brand/status/mentionRate 供报表）；90d: `DELETE` | 现有承诺「报告 30 天」；与 `geo_dx_purge` 对齐 | 30d 瘦身 = 技术决定（可回退性↓需产品知情）；90d = **产品确认** |
| `export_jobs`+`export_chunks` | contents 正文；COS 内有明文 CSV | **7 天** | 先删 COS 对象，再 `DELETE export_jobs`（chunks 级联） | 一次性交付物，用户下载后即弃 | 技术决定 |
| `operation_logs` | `ip`、`brand_name`、`actor_id` | **180 天**（`login_failed` 可 **90 天**） | `DELETE` | 审计留痕 vs 存储最小化的折中 | **产品/合规确认**（若对客户承诺过审计年限，需按承诺调高） |
| `users` | `email`/`phone` | 不清理 | 离职 → `status='disabled'` + PII 置空（走 `user_update`） | 账号需留痕以便审计关联 | 技术决定 |
| CLS 日志 | 完整响应体（`lead_export` 明文 CSV 会进 SCF 日志） | **7 天** | 改 logset + topic 两层 | 已有先例（geo-dx 已压 7 天） | 需**核实 api-admin 是否同样配置** |

> 标注为「产品确认」的三项（leads 365d、jobs 90d、logs 180d）在评审时需产品签字，不能由技术单方面定；其余为技术决定，可直接改。

## 3. 清理机制：手动触发 + 定时兜底

**选型理由**：只做定时 = 出事时无法立即响应（如客户要求删号）、且定时器静默失败无人发现；只做手动 = 一定会忘。结论是**同一份 `purge` 逻辑，两个入口**：管理员按需触发（主路径，带预览与二次确认），每日定时器只负责「按默认保留期跑兜底」（复用同一函数，`actor=system`，`confirm` 由服务端注入）。

### action 签名

```jsonc
// 1) 只读预览：不写库、不删文件，可随便调（建议前端每次进入页面先调）
{ "action": "purge_preview",
  "scope": ["leads", "geo_app_jobs", "export_jobs", "operation_logs"],
  "asOf": "2026-11-28T00:00:00+08:00",     // 固定基准时刻；同一 asOf 结果可复现
  "overrides": { "leads": 90, "geo_app_jobs": 30 } }
// → { ok, data: { asOf,
//     items: [{ table, rule:"anonymize|delete", cutoff, rows, bytesEst,
//               oldest, newest, cosObjects, backupRequired }],
//     totalRows, warnings: ["export_jobs 需先删 3 个 COS 对象"] } }
// 权限：ADMIN_ONLY（只读但含 PII 命中计数，不给 editor）

// 2) 受控执行：五道闸，任一不过直接 400 不删任何行
{ "action": "purge_apply",
  "scope": ["leads"],
  "asOf": "2026-11-28T00:00:00+08:00",
  "confirm": "PURGE",                       // 字面量，必须完全一致
  "passphrase": "<ADMIN_PURGE_PASSPHRASE>", // 环境变量另存，与登录口令不同源
  "expectRows": { "leads": 42 },            // 必须与最近一次 preview 完全一致
  "maxRows": 5000,                          // 硬上限，超出则拒绝并提示缩小 scope
  "backupKey": "cos://<bucket>/backup/2026-11-28/leads.csv",  // 必须真实存在
  "dryRun": true }                          // 默认 true；显式 false 才真删
// → { ok, data: { executed, asOf, results: [{ table, rule, deleted, anonymized, cosDeleted }],
//                 backupKey, logId } }
```

**防误删的五道闸**（实现顺序即代码顺序）：

1. `dryRun` 缺省为 `true`，只有显式 `false` 才进入写分支；
2. `asOf` 必须是过去时刻且距 `now()` 不早于 1 小时、不晚于 1 分钟（防「时间窗口漂移」导致多删）；
3. `expectRows` 必须与「以同一 `asOf` 重跑的计数」逐表相等 —— 不相等说明期间有新数据，直接拒绝；
4. `backupKey` 用 `headObject` 校验存在且 `Content-Length > 0`；`export_jobs` 场景逐对象校验后再删；
5. 删除按 `limit 500` 分批（`select('id').lt(cutoff).limit(500)` 循环，沿用 `safeRange` 风格），累计超 `maxRows` 立即停并回滚标记；整轮结果写一条 `operation_logs(action='purge_apply', detail={scope,asOf,rules,rows,backupKey,passphraseVersion})`。

**定时兜底**：新增独立触发器 `daily-purge`，cron `0 30 3 * * * *`（每日 03:30），复用 `handleEvent` 的 `isTimer` 分支但用 `event.TriggerName` 区分，**不要**挂在每分钟的 `auto-advance-export` 上（会和导出推进抢 20s 超时配额）。定时路径强制 `dryRun=false` 但保留 `backupKey` 校验：备份失败 → 本轮不删，只写 warn 日志。

## 4. 备份现状与可落地替代

**现状**：PG 为 CloudBase 共享租户，仅 SDK/网关可访问，**不能 `pg_dump`、无自助快照、无 PITR**。因此备份只能是「逻辑导出 + 落到自己的桶」。

| 方案 | 做法 | 可行性 | 局限 |
|---|---|---|---|
| **A（推荐）** `backup_export` 新 action | 复用 `pager/safeRange` 按 500 行翻页读 → 流式写 CSV → `cosPut('backup/YYYY-MM-DD/<table>/pNN.csv')` → 写 `manifest.json`（行数/`sha256`/`max(created_at)`/列名单） | 高，全部走已有 SDK 与 COS 封装（`api-admin:31,646`） | 非事务一致快照：导出期间新增/更新可能跨页不一致；不含 DDL/索引/视图/函数/迁移账本 |
| **B（零代码，今天就能做）** `lead_export` / `export_job_*` | 管理员在「线索管理」点导出（`reveal=true` 需 admin，已写审计）→ 本地保存 CSV；contents 走 `export_job_create`→COS | 立即可用 | `lead_export` 有 `limit 5000` 截断（`:984`）；纯手工，无 manifest、无校验 |
| **C** `api-job` `op=get` 逐 `runId` 回读 `payload` | 适合抢救少量关键任务 | 中 | 慢、需 `JOB_INGEST_SECRET`、非批量，不能当主备份 |
| **D** 平台侧能力 | 向平台/工单确认共享 PG 是否可申请逻辑备份或跨实例复制 | 未知 | 体验版大概率不支持；不应作为方案前提 |

**恢复流程**（A/B 通用，按代价从小到大）：

1. 从 COS 拉回 CSV → 本地留档（先保全，再动库）；
2. contents：`import_csv` 可反向恢复（幂等靠 `id` 主键）；
3. `leads`/`geo_app_jobs`：现有 action **不能**恢复，需新增 `restore_from_backup`（按主键 upsert，逐批 500，写审计）；
4. 恢复后校验：`count(*)` 与 manifest 一致、抽查 10 行的 `phone` 指纹（`sha256(phone)[:8]`）一致。

**局限必须写进 runbook**：无时间点恢复（只能恢复到「上次导出时刻」）；跨表无一致性；`users`/`contents` 之外的表结构不在备份内；删除类操作一旦执行，`operation_logs` 里只有「删了什么规模的什么表」，无法还原具体行 —— 所以**备份是删除的前置条件，不是事后补救**。

## 5. 风险与执行顺序（每步含验收与回滚）

| 阶段 | 内容 | 验收标准 | 回滚 |
|---|---|---|---|
| **0（今天，零代码）** | 冻结基线：admin 导出 `leads` 全量 CSV（含明文）→ 本地 + 上传 COS `backup/2026-11-28/`；`export_job_create` 导出 contents；手工记一条 `operation_logs`（`action='manual_backup'`） | 本地 CSV 行数 = `select count(*) from leads`；COS 对象可下载打开 | 无需回滚（只增不减） |
| **1（需改代码，先做）** | `backup_export` + manifest + 每日备份（03:00） | manifest 行数 = 表 `count(*)`；连续 3 天备份成功；恢复演练把 100 行 upsert 到临时表通过 | 删 action、停触发器即可，无数据影响 |
| **2** | `purge_preview`（只读）+ 后台只读展示 | 预览计数与手工 SQL 逐表一致；同一 `asOf` 两次结果相同 | 只读，天然可回滚 |
| **3** | `purge_apply`（受控删除），先只开 `export_jobs`（无 PII 风险最低） | 在 1 条造的数据上跑通：删行 + 删 COS 对象 + 审计有据；`dryRun=true` 时零变更 | 用备份 CSV + `restore_from_backup` 复原；COS 对象在生命周期内可恢复 |
| **4** | leads 降敏 → geo_app_jobs 瘦身 → 日志清理 → 开门给定时器兜底 | 每开一张表都独立验收，`purge_preview` 的 cutoff 与承诺天数一致 | 同上；降敏不可逆，故阶段 4 **必须**有阶段 1 的备份在手 |

**不可逆风险的三条硬约束**：① 未通过 `backupKey` 校验不得删除；② 任何一批删除成功后立即写审计（不能像现有 `writeLog` 那样 best-effort 静默）；③ 首月 `maxRows` 设 5000，观察后再放开。

## 6. 两个「第一步」

- **不改代码的第一步（今天就能做）**：管理员在「线索管理」用 `lead_export`（`reveal=true`，会写 `lead_reveal` 审计）导一份全量 `leads` CSV，落到本地 + 上传 COS `backup/2026-11-28/leads.csv`；再用「导入导出」页 `export_job_create` 把 contents 导一份到 COS。这一步就把「零备份」从 ❌ 变成「有一份可用的全量基线」，且完全不动代码、不碰库。
- **需要改代码的第一步**：在 `api-admin/index.js` 加 `backup_export`（分页 CSV → COS + `manifest.json`），同时登记进 `ADMIN_ONLY` 与 `HANDLERS`（`index.js:1084,1105`）；配每日 03:00 触发器。**先备份、后清理**，`purge_*` 一律排在它之后。

---

**需产品/合规签字的三项**：`leads` 硬删 365 天、`geo_app_jobs` 整行删 90 天、`operation_logs` 保留 180 天。其余为技术决定。**需运维核实的两项**：`api-admin` 的 CLS logset/topic 保留期是否已压到 7 天；共享 PG 是否可申请平台侧备份（方案 D）。
