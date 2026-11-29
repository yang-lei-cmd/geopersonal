# 云托管 Runbook（geo-dx）

> **这份文件与 `docs/DEPLOY.md` 的分工**：`DEPLOY.md` 写的是「一台机器 + Docker Compose + Caddy + cron」的
> 自建形态；**线上实际跑的是 CloudBase 云托管（serverless 容器）**，两者在日志、回滚、健康检查、备份上完全不同。
> 出事时请照**本文件**做，不要照 `DEPLOY.md` 的运维章节做（那会引导你去改 Caddy、装 cron，而线上没有这些）。
>
> 最后核对时间：**2026-11-28 12:2x**（下列事实均为当时实测，不是推测）。

---

## 1. 服务清单（一张表看清有哪些东西）

| 资源 | 标识 | 关键事实 |
|---|---|---|
| 云托管服务 | `geo-dx` | 容器型，端口 **3220**，0.5 核 / 1GB，**MinNum=MaxNum=1**（单实例硬约束） |
| 云托管域名 | `https://<部署域名>` | 主入口 |
| 备用域名 | `https://<部署域名>` | 平台给的另一个入口 |
| 云函数 | `geo-persist` | Event 类型，网关路由 `/geo-persist`，是持久化中转（写 PG） |
| 网关域名 | `https://basic-cod-d4gklc8kg1f3cc079-1459328899.ap-shanghai.app.tcloudbase.com` | 云函数的 HTTP 入口（`/geo-persist`） |
| PostgreSQL | `postgres-e8d2xde6` | **SHARED 租户**：只能用 SDK / 网关访问，**不能 TCP 直连、不能 pg_dump** |
| 数据库表 | `geo_dx_jobs` / `geo_dx_leads` | 报告与留资的云端归档（DDL 基线见仓库 `db/schema.sql`） |
| 数据库函数 | `geo_dx_list_jobs` / `geo_dx_purge` | 列表 / 保留期清理 |
| 静态托管 | `<部署域名>` | 介绍页（**不是** geo-dx 应用） |
| 环境 | `basic-cod-d4gklc8kg1f3cc079`（ap-shanghai，体验版） | 到期 **2027-05-27**；QPS 配额 500 |
| 镜像库 | `ccr.ccs.tencentyun.com/tcb-100003859962-woup/ca-xuniovri_geo-dx` | tag 规则见 §3.2 |

---

## 2. 三十秒判断「现在是什么状态」

按这个顺序看，一步定位一层：

1. **服务活着吗**
   `curl -s -o /dev/null -w "%{http_code}" https://<域名>/api/health` → 期望 200
2. **业务健康吗**（关键：degraded 也返回 200）
   `node scripts/health-probe.mjs https://<域名>` → 期望 `[health-probe] OK` 且退出码 0
   它内部打的是 `?strict=1`，degraded 会返回 503 → 退出码 1
3. **哪一项坏了**
   `curl -s -H "x-admin-token: <口令>" https://<域名>/api/health | jq '.checks[] | select(.ok==false)'`
   当前共 7 项：`data` / `store` / `volume` / `instance` / `queue` / `engines` / `recent`
4. **是不是刚发过版**
   看 `storage.boots`（冷启动计数）。boots=1 表示这个容器是新起的，本地 `data/` 是空的。

---

## 3. 发布与回滚

### 3.1 发布（源码构建）

```powershell
# 1) 先把 .env.local 移出项目目录（构建包会把它带进构建存储）
Move-Item E:\geo\geo-dx\.env.local E:\geo\.geo-dx-env.local.bak

# 2) 本地门禁（必须全绿）
cd E:\geo\geo-dx
node scripts/check-egress.mjs
node .\node_modules\tsx\dist\cli.mjs --test tests/*.test.mts
node .\node_modules\next\dist\bin\next build
node .\node_modules\typescript\bin\tsc --noEmit --incremental false

#   ⚠️ 顺序：tsc 现在可以在 next build 之前跑。
#   tsconfig.include 已去掉 .next/types/**/*.ts（类型不再依赖 next build 的产物），
#   所以干净检出时先跑 tsc 也不会报 TS6053；顺序不再是强约束。
#   另外 MCP deploy 返回的 buildId 可能是上一次的：判断是否上线要看
#   getDeployRecords 里新 DeployId 的 FlowRatio 是否为 100，或直接验线上内容。

# 3) 部署（MCP：manageCloudRun action=deploy，targetPath=E:\geo\geo-dx）
#    构建约 5–7 分钟；完成后用 getDeployRecords 确认新 DeployId 的 FlowRatio=100

# 4) 还原环境文件
Move-Item E:\geo\.geo-dx-env.local.bak E:\geo\geo-dx\.env.local
```

发版后**必检三件**（缺一条就等于没验完）：

1. `node scripts/check-deploy.mjs https://<域名>` → 「N 通过 / 0 失败」
2. 手边留一条**发版前**的报告链接，发版后打开必须仍是 200
   （验证 `GEO_RESULT_SECRET` 没换、云端归档能回源）
3. `/api/health` 的 `status` 仍为 `ok`

发版后**必检三件（环境变量）**（少一条等于线上带着隐患）：

4. **`GEO_RESULT_GUARD` 未设置**（或 ≠ `0`）：只有它等于 `0` 时报告签名校验才恒真。
   调试态部署到公网 = 任何人都能凭作业号打开别人的报告。
   核对方式：`/api/health` 应为正常态；部署后手工请求一个**不带 `?t=`** 的 `/result/<id>`，必须 404。
5. **`GEO_RESULT_SECRET` 已配置**（非空、且是固定值）：它是报告链接签名的密钥。
   **每次发版换掉它 = 所有历史报告链接立刻失效**（客户已保存的链接全打不开）。
   核对方式：`/api/health` 的 `secretConfigured` 为 `true`；发版前后的旧链接都要 200。
6. **`GEO_ADMIN_TOKEN` 是长随机串**（≥32 位、随机、不是 `123456`/`admin` 这类可猜值）：
   它是后台与历史页的唯一凭据。弱口令等于把客户名单公开。
   核对方式：未登录访问 `/admin` 必须跳转登录页（check-deploy 已覆盖）。

> 补充：`GEO_OPERATOR_NAME` / `GEO_OPERATOR_ICP` / `GEO_OPERATOR_CONTACT_EMAIL` /
> `GEO_OPERATOR_CONTACT_PHONE` / `GEO_PUBLIC_BRAND_NAME` 决定对外页脚与隐私政策里的
> **运营主体、ICP 备案号与联系方式**（合规硬要求：个人信息保护法第 17 条 / 网络安全法第 21、48 条）。
> 未配置时页面会显式显示"待公示"（而不是留白），部署前应确认这几个值已给到并写入环境变量。

### 3.2 镜像 tag 规则（回滚要用）

`<服务名>-<三位序号>-<YYYYMMDDHHMMSS>`，例：
`ca-xuniovri_geo-dx:geo-dx-023-20261128121657`

序号递增、与 `DeployId` 对齐（`023` ↔ `DeployId 023`）。

**回滚**（把旧镜像重新部署，不重新构建）：

```
manageCloudRun action=deploy serverName=geo-dx
  imageUrl=ccr.ccs.tencentyun.com/tcb-100003859962-woup/ca-xuniovri_geo-dx:geo-dx-022-20261128120737
  serverConfig={Cpu:0.5,Mem:1,MinNum:1,MaxNum:1,Port:3220,OpenAccessTypes:["PUBLIC"]}
```

镜像级部署约 1–2 分钟，比源码构建快得多。回滚后同样要做 §3.1 的三项必检。

### 3.3 ⚠️ 部署锁（实测踩到过）

**2026-11-28 12:16:55 出现过一次不是主责人发起的部署（DeployId 023）**，与 12:07 的 022 只差 9 分钟。
多会话/多人同时操作同一个服务时，后发者会用**它本地的代码**覆盖先发者，且平台不报错。

发版前的硬性动作：

```powershell
# 记住你上次发的 DeployId；发版前先看最新的
# MCP: queryCloudRun action=getDeployRecords detailServerName=geo-dx
```

- 若最新 DeployId **大于**你上次记录的 → 有人刚发过，**先确认对方改了什么**再决定是否发。
- 跨会话协作用 `E:\geo\.handoff\geo-dx-live.md` 记录「谁在什么时候发了哪个 DeployId」。

---

## 4. 日志与告警

### 4.1 现状：日志服务**已开通**（2026-11-28 12:2x）

```
queryLogs action=checkLogService → {"enabled": true}
```

实测可用（开通后打两次探针再查，拿到 10 条记录）：

```
queryFunctions action=listFunctionLogs functionName=geo-persist
→ START / Event / Response / END / Report 五类行
  statusCode=200  durationMs=3–4  MemUsage=23.9MB  requestSource=TCB_GW
```

**注意：开通前的历史日志不会补录**，只从现在开始积累。

### 4.1.1 ⚠️ 日志与隐私的冲突（开通后才看到的）

`Response` 日志会把**完整响应体**记进 CLS。而 `/geo-persist?runId=…` 的响应体是整包 `job`，
里面含客户品牌与全部回答原文（`evidence[].answer`）。

也就是说：**开通日志后，CLS 里会存一份客户报告副本**，而这份副本：
- 不在 `geo_dx_purge` 的 30 天清理范围内（那是清 PG）；
- 由 CLS 的保留期决定活多久，有日志权限的人就能读到。

这不是代码 bug，是 SCF 平台的默认日志行为。缓解手段按有效性排序：

| 手段 | 效果 | 代价 | 状态 |
|---|---|---|---|
| **把 CLS 保留期设到最短（7 天）** | 缩小暴露窗口 | 排障窗口也变短 | ✅ **已做（2026-11-28）**，见下 |
| **读接口默认只下发骨架 + 原文按页拉** | 整包原文不再进日志；页面 HTML 从 94KB 降到 36KB（-62%） | 页面多一次请求；导出前要先补原文 | ✅ **已做（2026-11-28）**，见 §4.1.2 |
| 收紧 CLS 权限（只给运维账号） | 减少可读人群 | 需要 IAM 配置 | ❌ 未做 |
| 关掉 `Response` 日志（若平台支持） | 根治 | 排障时看不到返回内容，最不推荐 | 未评估 |

**保留期改动记录**（`callCloudApi service=cls`，region `ap-shanghai`）：

```
LogsetId: 482e559c-2c17-495f-ba7a-06476abf06b2   tcb-logset-basic-cod-d4gklc8kg1f3cc079
TopicId : f4f16378-ae12-42dd-87f6-0252a9ccff6a   tcb-topic-basic-cod-d4gklc8kg1f3cc079

ModifyLogset {LogsetId, Period: 7}   → 成功
复验：logset Period=7，topic Period=7（两层都必须 ≤7 才真生效）
```

> 注意：改的是**日志集**的 `Period`，主题会跟着收敛到同一上限。若以后重开日志服务，
> 记得同样把两层都改成 7 ——CLS 默认是 30 天。

### 4.1.2 读接口协议（原文不再随默认响应下发）

`geo-persist` 的读接口改成两种形态：

| 请求 | 返回 | 用途 |
|---|---|---|
| `GET ?runId=X` | `{ ok, runId, job, answersOmitted:true, evidenceCount }`，其中 `job.report.evidence[].answer` **一律为空串** | 页面渲染（只需要命中/引擎/题面，不需要原文） |
| `GET ?runId=X&answers=from,size` | `{ ok, total, from, size, answers:[{index,answer}] }`，**size 上限 5（云端强制）** | 页面点开某条证据；导出时循环补全 |

配合的代码：

- `lib/persist.ts` 新增 `fetchEvidenceAnswers()`（走基础设施出网白名单）
- `app/api/answer/[id]/route.ts`：`?index=N` 单条 / `?from&size` 一段；**鉴权与报告页同一套 `?t=` 签名**，验不过一律 404（否则它会变成「这个 id 有没有第 N 条证据」的探测口）
- `components/EvidenceList.tsx`：`<details>` 展开时才拉那一条；失败时显示原因，不显示空框
- `components/DownloadReportButton.tsx`：导出前按 5 条/页循环补全原文；**补不回来会在文件顶部写明「有 N 条原文未能取回」**，不静默导出空原文

**实测（2026-11-28）**：默认响应 5,471 B（`answersOmitted:true`、`evidenceCount:16`、无任何非空 answer）；
分页返回原文正确；`size=50` 被夹到 5；报告页 HTTP 200、**35,618 B**（改前 94,240 B）、
HTML 中已不含任何回答原文；无签名访问 `/api/answer/...` 返回 404。

**仍未根治**：用户点开证据、或导出时的分页响应里仍有原文片段，这些会被 CLS 记录
（量小、有明确特征）。要彻底 0 暴露只能关 `Response` 日志或收紧日志权限。

### 4.2 开通日志（已完成，留作新环境参考）

```
manageLogs action=createLogService confirm=true
# 异步，用 queryLogs action=checkLogService 轮询到 enabled:true（约 1 分钟）
```

开通后 `queryLogs action=searchLogs` 与 `queryFunctions action=listFunctionLogs` 均可用。

**现状**：本仓库**没有结构化日志**（全是 `console.error("中文模板")`），检索只能按关键词与时间窗。
好消息：SCF 的 `requestId` 会自带，可按单次调用聚合（`getFunctionLogDetail action=requestId`）。

### 4.3 告警接线

`/api/health?strict=1` 是唯一被设计出来、且已经接上消费者的健康信号：

- `scripts/health-probe.mjs` —— 退出码 `0` 健康 / `1` 不健康（**该告警**）/ `2` 连不上
- `scripts/check-deploy.mjs` —— 发布门禁，含 strict 项
- 详细接线方式见 `docs/UPTIME.md`

**现状**：平台内没有告警规则；`?strict=1` 的告警需要**平台外**的拨测（云拨测 / UptimeRobot / cron）。

---

## 5. 数据与备份

### 5.1 三层存储，只有一层持久

| 层 | 位置 | 持久性 | 说明 |
|---|---|---|---|
| 容器本地 | `/app/data`（`jobs.json`、`runs/`、`leads.json`、`result-secret`） | **临时盘**，发版即清 | `storage.durable` 恒 `false`（容器无卷） |
| 云端 PG | `geo_dx_jobs` / `geo_dx_leads` | 持久 | 报告与留资的**唯一可靠副本**（经 `geo-persist` 写穿透） |
| 报告签名密钥 | `GEO_RESULT_SECRET`（环境变量） | 持久 | **没固定它的话**，密钥落临时盘，换实例即换 → 所有旧链接 404 |

`/api/health` 的 `dataSurvivesRestart` 为 `true` 就表示「本地不持久，但云端能回源」。

### 5.2 ⚠️ 备份现状：**没有自动化备份**

- PG 是 **SHARED 租户**（只能用 SDK/网关），**不能 TCP 直连、跑不了 `pg_dump`**；
- 体验版环境未见控制台备份入口；
- 仓库里有 `db/schema.sql`（表 + 两个函数），**能重建结构，但重建不了数据**。

也就是说：**PG 一旦被误删/损坏，报告与留资不可恢复。**

建议（按成本从低到高，均未实施）：

1. **加一个导出端点**：给 `geo-persist` 加 `kind=export`（分页返回 `payload`），由本地脚本每周拉一次存到对象存储 / 本地磁盘；
2. **升级套餐**用控制台的数据库备份能力（若该套餐提供）；
3. 明确接受风险：报告本身有 30 天 TTL，只承诺「30 天内可回源」；客户已下载的 PDF/CSV 是他们自己的副本。

### 5.3 恢复演练（结构层面，随时可做）

```sql
-- 在空环境按顺序执行 db/schema.sql 即可重建表与函数
-- 然后配好云函数环境变量：PERSIST_TOKEN / PERSIST_PREFIX
-- 再部署 geo-persist，最后用 ?ping=1 与一次真实写入验证
```

数据层面没有恢复手段（见 §5.2），所以演练只能验证「结构可重建 + 写链路可用」。

---

## 6. 配置清单

环境变量（云托管服务 `geo-dx`）：

| 变量 | 生产必填 | 缺失后果 |
|---|---|---|
| `GEO_RESULT_SECRET` | **是** | 密钥落临时盘 → **每次发版所有旧报告链接 404**（`/api/health` 的 `secretConfigured:false` 会如实报出来） |
| `GEO_ADMIN_TOKEN` | 建议 | 后台/历史页/`/api/jobs`/`/api/admin/*` 整体关闭（fail-safe，不是放行） |
| `GEO_PERSIST_URL` + `GEO_PERSIST_TOKEN` | 建议 | 云端兜底整体失效 → 发版后报告与留资无法回源。**必须成对配置**，只配一个会全静默（boot 会打一条 `[boot] 配置错误`） |
| `DEEPSEEK_API_KEY` / `ZHIPU_API_KEY` 等 | 至少一个 | 免费模式下提交直接 503 `NO_ENGINE`；`/api/health` 判 degraded |
| `GEO_FREE_MODE` / `GEO_FREE_PER_IP_MAX` / `GEO_FREE_GLOBAL_DAILY_MAX` | 可选 | 默认「免费模式、每 IP 2 次/小时、全站 30 次/天」。**注意变量名带 `FREE_`**，写成 `GEO_PER_IP_MAX` 会静默不生效 |

云函数 `geo-persist` 的环境变量：`PERSIST_TOKEN`（与服务的 `GEO_PERSIST_TOKEN` 必须一致）、`PERSIST_PREFIX`。

---

## 7. 首小时排障顺序

```
1. 服务是否活着        → curl /api/health（200?）
2. 业务是否健康        → node scripts/health-probe.mjs（exit 0?）
3. 哪项坏了            → 管理员面 checks 里 ok:false 的项
      volume/instance  → 见 §8 的硬约束
      engines          → key 是不是失效/欠费
      queue/recent     → 最近批量失败，看 /admin 的 stages.note
4. 是不是刚发版          → storage.boots=1 且本地 data 空 → 报告仍应从云端回源（试一条旧链接）
5. 单个作业为什么失败    → /admin 里点开该作业 → stages.note / stages.error
6. 逐格原因            → data/runs/<runId>/samples.jsonl（临时盘，先拷再查）
7. 云函数出错          → 日志服务未开通时查不到；先用 ?ping=1 与一次真实写入判断是"通/不通"
```

---

## 8. 硬约束（改了就会静默坏）

| 约束 | 为什么 | 有没有代码保障 |
|---|---|---|
| **副本数必须恒为 1** | 内存队列、内存限流、`data/result-secret`、`writeAll`（全量读改写）都假设单进程。两实例会静默丢作业、额度翻倍、旧链接随机 404 | ✅ `lib/instance-guard.ts`：同 data 目录出现第二实例 → `[boot] 严重` + health 的 `instance` 项失败 → degraded |
| **容器无持久卷** | 数据靠云端 PG 兜底 | ✅ health 的 `volume` 项会说明「临时盘 + 云端回源」 |
| **必须是 HTTPS** | 凭据在 URL 上（`?t=`） | ✅ HSTS 已下发 |
| **不要改端口 3220** | 平台健康探测与容器端口绑定 | — |

**边缘**：`instance` 保障只能发现**共享同一 data 目录**的第二实例；两实例各挂各的卷时彼此看不见。

---

## 9. 已知未验证 / 待办

| 项 | 状态 |
|---|---|
| CLS 日志服务 | ✅ **已开通**（2026-11-28）；保留期 **7 天**（logset + topic 两层）；原文已改为按页下发（§4.1.2），默认响应与页面 HTML 都不再含原文；⚠️ 点开/导出时的分页响应仍会被记录 |
| 平台外 uptime 告警 | ❌ 未配置（脚本已就绪，见 `docs/UPTIME.md`） |
| PG 自动化备份 | ❌ 没有（§5.2，且 SHARED 租户不能 pg_dump） |
| 结构化日志（含 runId） | ❌ 未做，检索只能靠关键词 + 时间窗 |
| 回滚演练 | ⚠️ 未做过真回滚（只验证过镜像部署路径可用） |
| CloudBase 网关对 `X-Forwarded-For` 是追加还是覆盖 | ⚠️ 未最终确认（限流已用「全站桶」兜底，见交接文档） |
