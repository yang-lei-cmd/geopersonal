# 云函数（cloudfunctions/）

| 函数 | 类型 | 入口 | 作用 |
|---|---|---|---|
| api-login | Event | 网关 `/api-login` | 登录发 token（HMAC-SHA256，12h） |
| api-admin | Event | 网关 `/api-admin` | 后台全部 action（用户/内容/线索/诊断/导出/日志） |
| api-lead | Event | 网关 `/api-lead` | geo-app 线索落库（`x-ingest-secret`） |
| api-job | Event | 网关 `/api-job` | geo-app 任务落库 + 认领/回读/限流（`x-ingest-secret`） |
| geo-persist | Event | 无网关 | geo-dx 报告持久化中转（历史遗留，DDL 见 cloudbase/migrations） |

## 环境变量

| 变量 | 用于 | 说明 |
|---|---|---|
| `TOKEN_SECRET` | api-login / api-admin | HMAC 密钥；未配置时 fail-closed（500） |
| `LEAD_INGEST_SECRET` | api-lead | geo-app → 线索 |
| `JOB_INGEST_SECRET` | api-job | geo-app → 任务/认领/回读/限流 |
| `ADMIN_ALLOWED_ORIGINS` | 四函数 | CORS 白名单（逗号分隔）；api-lead/api-job 默认不发 ACAO |
| `COS_BUCKET` / `COS_REGION` | api-admin | 导出落对象存储 |

## 鉴权与角色

token payload：`{uid, role, uname, pv, ep, exp}`。
- `pv` = sha256(password_hash)[0:16]：改密即时失效。
- `ep` = users.token_epoch：`revoke_sessions` 递增即吊销该用户全部旧 token。
- 每次请求回库查 `users`（角色改动即时生效），`actor.password_hash` 取出后**立即 delete**，不进 handler。

角色 → action 表写在 `index.js` 顶部：`ADMIN_ONLY / READ_ACTIONS / WRITE_ACTIONS / SELF_ACTIONS`。
**默认拒绝**：`HANDLERS` 是无原型对象 + `hasOwnProperty` 判定；新增 handler 必须登记角色，否则 403。

## 部署

```powershell
# 代码（自动装依赖）
manageFunctions updateFunctionCode functionName=api-admin functionRootPath=E:\geo\cloudfunctions
# 配置（合并 env，不会清掉未传的键）
manageFunctions updateFunctionConfig functionName=api-admin envVariables=@{...}
```

依赖已锁精确版本（`@cloudbase/node-sdk 4.2.1` / `bcryptjs 3.0.2` / `cos-nodejs-sdk-v5 2.14.6`），不要改回 `^`。

## 迁移纪律

- 唯一账本：`cloudbase/migrations/*.sql`，版本号 14 位、严格递增。
- **不要**把 DELETE/清理语句混进结构迁移（历史上有 5 条，已记录为待清理项）。
- 新表/新函数必须显式 `REVOKE ... FROM anon, authenticated`，并把 EXECUTE 只授给 `service_role`
  （`ALTER DEFAULT PRIVILEGES` 已在 `20261128150000` 收口，但显式更稳）。
- MCP 写本地迁移文件可能落到 `D:\trae\temp_...\cloudbase\migrations`，提交前记得回填到仓库。

## 测试

```powershell
cd E:\geo
# 首次：把账号口令与 ingest secret 写进 test/.env.test（该文件已 gitignore）
node test\authz-test.mjs      # 原型键 / viewer 读写 / 打码 oracle
node test\hardening-test.mjs  # 分页/日期/CSV 公式/错误脱敏
node test\cors-test.mjs       # CORS 白名单 + list_pending + CSP
node test\regression.mjs      # 端到端 15 条
```
