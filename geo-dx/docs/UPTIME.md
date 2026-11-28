# 健康探针接线（degraded → 告警）

> 这个问题曾经存在：`/api/health?strict=1` 是设计好的信号（degraded 时返回 503），
> 但**仓库里没有任何消费者**——引擎 key 全挂、队列卡死、最近作业全灭，
> 这些状态下容器一切正常、也没有人收到通知，只能等客户投诉。
> 云托管**不消费** `Dockerfile` 的 `HEALTHCHECK`（它按自己的端口探测判实例可用），
> 所以必须有一个**平台外**的探针。

## 为什么用 `?strict=1`

| 判据 | degraded 时 | 适合谁 |
|---|---|---|
| `GET /api/health`（默认） | **200** | 容器/平台自己的存活探测（不能因业务降级重启容器） |
| `GET /api/health?strict=1` | **503** | 外部 uptime / 拨测 / CI —— **只会看状态码的调度器用这个** |

degraded 的含义是「还能看旧报告，但**接新单会坏**」（引擎全缺 / 队列卡死 / 最近作业连续失败）。
对客户来说这和挂了没区别，所以外部探针必须按失败处理。

## 三种接线方式（任选其一）

### 1) 仓库自带脚本（推荐：逻辑与判据都在代码里，可 review）

```bash
# 手动
node scripts/health-probe.mjs https://<你的域名>

# 或走环境变量
GEO_BASE=https://<你的域名> node scripts/health-probe.mjs
```

退出码：`0` 健康 / `1` 不健康（**这一条才告警**）/ `2` 连不上（排查方向不同：网络/DNS/域名）。
**注意**：脚本用 `process.exitCode` 而不是 `process.exit()`——后者在 fetch socket 未完全释放时会与 libuv 竞争，Windows 上实测会崩成 `0xC0000409`，退出码不可信。

crontab（宿主机跑，或镜像里的一次性容器）：

```cron
*/5 * * * * GEO_BASE=https://<域名> /usr/bin/node /path/to/scripts/health-probe.mjs || <你的告警命令>
```

### 2) 平台拨测 / UptimeRobot / 云拨测

- URL：`https://<域名>/api/health?strict=1`
- 判据：**HTTP 200 即健康，503 或超时即告警**
- 间隔：5 分钟足够（degraded 不是秒级故障）
- 不要配「响应体包含某段文字」这类判据：degraded 时 body 仍可能含 `ok:false`，状态码才是契约

### 3) CI / 发布流水线

```bash
node scripts/check-deploy.mjs https://<域名>
```

`check-deploy.mjs` 已经包含 strict 健康检查、持久化判据（`durable || persist.enabled`）、
签名密钥是否固定（`secretConfigured`）等项，全绿才放行。

## 出问题时看哪里

1. **`/api/health?strict=1`** —— 只看状态码；`checks` 明细需要管理员凭据（`?token=` 或 `x-admin-token`）
2. **`/admin`** —— `failed` 行点开看 `stages` 的 `note`/`error`，区分是引擎还是配置
3. **`data/runs/<runId>/samples.jsonl`** —— 逐格原始样本（**注意：临时盘，发版即清**）

## 已知边界

- 本探针只判断「服务端自报状态」。若整个域名挂了（DNS/CDN/证书），拿到的是连接错误
  （退出码 2）而不是 503——告警文案要能区分这两种。
- degraded 的具体原因不会出现在匿名响应里（避免泄漏内部拓扑），排查需要管理员凭据。
