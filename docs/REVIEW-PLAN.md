# 管理后台 · 审核遗留项排期（2026-11-28）

来源：`E:\geo\.dsh-review\审核报告_管理后台.md` 第 8 节「建议修复顺序」中的 P2/P3。
已完成的 P0 与 4 个 P1 见 commit `89f286b`，不再列入本表。

## 一、总览

| # | 事项 | 优先级 | 工作量 | 风险 | 依赖 | 建议窗口 |
|---|---|---|---|---|---|---|
| 1 | 数据生命周期（保留期 + purge + 备份） | **P1（合规）** | 2–3 天 | 中（删除不可逆） | 产品确认保留期 | 本周内出方案，下周实施 |
| 2 | 内容管理对外发布出口 | **P1（产品）** | 2 天 | 中 | 前台消费方确认 | 与 #1 并行设计 |
| 3 | `finalizeJob` 互斥 + 临时文件唯一 | P2 | 0.5 天 | 低 | 无 | 本轮（已交子代理） |
| 4 | 错误脱敏补齐（import_csv / job_list） | P2 | 0.5 天 | 低 | 无 | 本轮（已交子代理） |
| 5 | `isTimer` 判据加固 | P2 | 0.5 天 | 低 | 无 | 本轮（已交子代理） |
| 6 | public 表 RLS | P2 | 0.5 天 | 低（service_role 已 BYPASSRLS） | 无 | 本轮（迁移 `20261128160000`） |
| 7 | 静态资源哈希 + 缓存策略 | P2 | 0.5 天 | 低 | 无 | 本轮（已交子代理） |
| 8 | `geo-app` 容器接 CLS 日志 | P3 | 0.5 天 | 低 | 日志服务开通 | 随下次容器发版 |

> 顺序原则：**先做零风险代码项（3/4/5/6/7）→ 再上需要产品拍板的 1/2 → 最后是运维增强 8**。
> 3/4/5 改同一个文件 `cloudfunctions/api-admin/index.js`，必须**一次发版**，不要并发部署。

## 二、逐项说明

### 1) 数据生命周期（P1，合规）
- 保留期建议：`leads` 90 天、`geo_app_jobs` 180 天（payload 含 phone/email）、`export_chunks` 30 天、`operation_logs` 365 天。
- 机制：`purge_preview`（dry-run 计数，admin）+ `purge_apply`（confirm + 二次口令 + 先导出后删除 + 全量审计），另有每周定时兜底。
- 备份：共享租户不能 `pg_dump` ⇒ 按表分页导出 CSV 到 COS（复用 export 链路），保留 12 周。
- 详细提案见 `E:\geo\.dsh-review\PURGE-PLAN.md`。

### 2) 内容管理对外出口（P1，产品）
- 现状：`contents` 只有后台读写，前台 `geo-app` 不消费，属半截功能。
- 选项 A：`geo-app` 增加 `/insights` 列表 + 详情，读 `api-admin` 的公开投影（新增 `content_public_list/detail`，匿名只读已发布）。
- 选项 B：只把 `contents` 当素材库，导出到静态站，不做前台。
- 需产品确认后再动代码；若选 A，需新增 2 个只读 action + 前台 2 个页面 + 1 个 e2e。

### 3) finalize 互斥（P2）
- 临时文件 `export-<jobId>-<pid>-<rand>.csv`；`finalizeLocks` Map 同 jobId 互斥；`export_job_finalize/step` 容忍 `skipped`。
- 验收：并发两次 finalize，`file_key` 只写一次、CSV 行数与 `processed` 一致。

### 4) 错误脱敏（P2）
- `maskDbMessage(e)`：去 `Key (...)=(...)` 与 6 位以上数字，只留错误码 + 通用文案。
- 验收：`import_csv` 造唯一键冲突，`errors[].reason` 不含字段值与约束名。

### 5) isTimer 加固（P2）
- 只认 `event.Type === 'Timer'` 且无 `httpMethod/requestContext`，并要求 `event.timer` 存在。
- 验收：HTTP 伪造 `timer`/`TriggerName` 字段 → 403；真实定时器仍推进。

### 6) RLS（P2）
- 迁移 `20261128160000`：10 张表 `ENABLE ROW LEVEL SECURITY`，不加 FORCE、无策略。
- 验收：`anon/authenticated` 仍无权限；`service_role` 与属主查询正常；四个云函数回归全绿。

### 7) 静态资源哈希（P2）
- `web/scripts/build.mjs` 产出 `app.js?v=<sha10>`，幂等；`index.html` 仍靠发版后刷新。
- 验收：连续构建两次，哈希一致；CSP meta 未被改写。

### 8) 容器 CLS（P3）
- `geo-app` 的 `LogSetId/LogTopicId` 为空，排障只能看控制台；开通日志服务后绑定，7 天保留。

## 三、本轮执行状态

| 项 | 状态 | 证据 |
|---|---|---|
| 6 RLS | ✅ 已应用 | 迁移 `20261128160000` |
| 3 / 4 / 5 | 🔄 子代理实现中，待评审后合并发版 | `api-hardening` |
| 7 | 🔄 子代理实现中 | `web-cache` |
| 1 | 📄 方案产出中 | `data-lifecycle` → `PURGE-PLAN.md` |
| 2 / 8 | ⏳ 待产品/日志服务 | — |

## 四、发版纪律（复用审核结论）

1. 同一文件只让一个执行者改；`api-admin` 的 3 项合并成一次 `updateFunctionCode`。
2. 部署前查 `getDeployRecords` 最新 DeployId，避免与他人并发覆盖。
3. 每次发版后跑：`regression / cors / leads / jobs / hardening / session / authz` 七套（当前 80 条断言）。
4. 迁移只走 `cloudbase/migrations`，版本号严格递增；MCP 写到 `D:\trae\...` 的记得回填。
