# 上线方式与部署手册

> ⚠️ **本文档描述的是「自建机器 + Docker Compose + Caddy」形态，不是线上现状。**
> 线上实际跑在 **CloudBase 云托管（serverless 容器，单实例）**，日志、回滚、健康检查、
> 备份的做法完全不同。**运维/排障请先看 [`docs/CLOUDRUN.md`](./CLOUDRUN.md)**；
> 照本文的运维章节做会走错方向（去改 Caddy、装 cron，而线上没有这些东西）。
> 本文保留的价值：为什么不用无服务器形态的取舍论证、成本对比、自建形态的完整步骤。

> 一句话结论：**一台 2 核 2G 的轻量云服务器 + Docker Compose 常驻一个 Node 进程 + Caddy 自动 HTTPS**。
> 成本约 **45 元/月（459 元/年）**，从买到能用约 **半天**。不需要改架构，不需要另做 H5 版本。

---

## 1. 先排除不成立的方案

选型不是「哪个流行」，而是「我们的程序能不能活下来」。这个项目有三条硬约束：

| 约束 | 代码事实 | 后果 |
| --- | --- | --- |
| 后台任务跑在进程内 | `lib/queue.ts` 是内存 FIFO，`POST /api/submit` 先返回 202，任务在响应之后继续跑 1–4 分钟 | **serverless 一返回响应就冻结，任务直接消失**，客户看到「已提交」但永远不出报告 |
| 数据写在本地盘 | `GEO_DATA_DIR`（默认 `./data`）：`jobs.json`、`runs/<id>/report.json`、`runs/<id>/samples.jsonl`、`leads.json`、`result-secret` | 无状态容器 + 临时盘 = 每次重建都丢客户报告和线索；无盘平台根本跑不起来 |
| 依赖「进程重启但盘还在」 | `instrumentation.ts` 的 `register()`：把 queued/running 收尾成 failed，并做保留期清扫 | 纯静态托管 / 只在请求时执行的运行时，没有这个概念 |

所以：

- ❌ **纯静态 HTML**：AI 调用、密钥、限流、队列全在服务端，静态页做不到（就算把密钥塞前端，等于公开密钥）。
- ❌ **Vercel / Netlify / Cloudflare Pages**：文件系统只读、无后台任务，三条硬约束全踩。
- ❌ **Serverless 容器（FC / Cloud Run 缩容到 0）**：即使盘能挂，缩容会把正在跑的作业掐掉。
- ✅ **常驻 Node 进程 + 持久盘**：三条约束全部满足，改动为零。

## 2. 成本对比（2026-11 口径）

| 方案 | 月成本 | 能不能跑 | 说明 |
| --- | --- | --- | --- |
| **腾讯云轻量 2C2G**（推荐） | **约 45 元/月，459 元/年** | ✅ | 40G SSD、3Mbps、200GB/月流量；活动价常见 108 元/年量级 |
| 阿里云 ECS 2C2G | 约 60–90 元/月 | ✅ | 同规格更贵，配置更繁琐 |
| Railway Hobby | $5 起（约 36 元）+ 超量 | ✅ | 按 $20/vCPU/月、$10/GB 内存/月计；盘小、冷启动不控 |
| Fly.io / Render 免费层 | 0 | ⚠️ | 会休眠 / 盘不稳定，作业丢失风险高 |
| Vercel Pro | $20（约 145 元） | ❌ | 买了也跑不了，见第 1 节 |
| 自建 k8s | 200 元+ | ✅（过度） | 单客户量级纯属给自己找活 |

**结论：轻量云最便宜且最省事。** 2C2G 对当前负载（一次诊断 16–64 次串行 AI 调用、串行队列）足够；瓶颈在网络等待，不在 CPU。

## 3. H5 要不要另做？

**不用。** 现在的页面本身就是响应式 Web（即 H5）：

- `/start` —— 客户填表用，四步向导，375px 宽度下不横向溢出；
- `/result/<id>` —— 客户看报告，第一张卡是诊断表，可打印、可导出 CSV；
- `/admin`、`/admin/login` —— 运营用的后台。

要做的事只有三件：**域名 + HTTPS + 后台口令**。真需要微信里分享，直接发链接即可；将来要做小程序，也是 webview 套同一个域名，不需要重写。

## 4. 上线步骤（照着敲）

### 4.1 买机器与域名

1. 轻量应用服务器：2 核 2G，系统选 **Ubuntu 24.04**，地域二选一
   - **香港 / 新加坡**：免备案，当天可用（推荐先跑起来）；
   - **大陆**：需 ICP 备案，7–20 天。对国内客户访问更快。
2. 域名解析：`A` 记录指向服务器公网 IP。
3. 防火墙只开 **22 / 80 / 443**，**不要**对外开 3220。

### 4.2 装 Docker

```bash
curl -fsSL https://get.docker.com | sh
systemctl enable --now docker
```

### 4.3 放代码与配置

```bash
mkdir -p /srv/geo-dx && cd /srv/geo-dx
# 用 git 或 scp 把项目放进来（不要带 node_modules、.next、data）
```

创建 `.env.local`（**不要提交到仓库**）：

```ini
# 至少配一家 AI 平台，否则页面会显示「暂无可用引擎」
DEEPSEEK_API_KEY=sk-...
# 管理后台口令：不配 = /admin 与 /history 默认关闭（这是有意的安全默认）
GEO_ADMIN_TOKEN=用 openssl rand -hex 24 生成
# 报告签名 secret：**生产必填**（openssl rand -hex 32 生成一次，长期固定）。
# 不配时会自动生成并写进 data/result-secret —— 而容器没有持久卷，
# 重新部署就换一把新密钥，**所有已发出的报告链接会集体 404**（哪怕报告躺在云端 PG 里）。
GEO_RESULT_SECRET=用 openssl rand -hex 32 生成
# 可选：保留期与配额
# GEO_REPORT_TTL_DAYS=30
# GEO_FREE_PER_IP_MAX=2
# GEO_FREE_GLOBAL_DAILY_MAX=30
```

### 4.4 起服务

```bash
# 宿主机上先建数据目录并交给容器里的 uid 1001，否则容器写不进 jobs.json（EACCES）
mkdir -p data && sudo chown -R 1001:1001 data

docker compose up -d --build
docker compose ps          # STATE 列等到 (healthy)
curl -s localhost:3220/api/config   # 应返回 freeMode/profile/配额 JSON
```

`docker-compose.yml` 的 `build.args` 已把基础镜像与 npm 源默认指向国内镜像站，所以
`docker compose up -d --build` 在国内机器上直接能成。要换成官方源或别的镜像站，覆盖两个变量即可
（写在 `.env.local` 或命令行前）：

```bash
BASE_IMAGE=docker.io/library/node:22-alpine NPM_REGISTRY= docker compose up -d --build
```

> 两个前置条件：`.env.local` 必须先存在（`env_file` 缺失会让 compose 直接报错）；
> `data/` 的属主必须是 1001（见上）。这两条是踩过的坑，不是理论值。

### 4.5 上 HTTPS（Caddy，两行配置）

```bash
apt install -y caddy
```

`/etc/caddy/Caddyfile`：

```
geo.example.com {
    encode zstd gzip
    reverse_proxy 127.0.0.1:3220
}
```

```bash
systemctl reload caddy
```

Caddy 会自动申请并续期证书。验证：

```bash
curl -sI https://geo.example.com/api/config | head -5   # 200 + no-store
curl -s  https://geo.example.com/start | grep -c 诊断对象  # ≥1
```

### 4.6 上线后自检清单

| 检查 | 命令 / 动作 | 期望 |
| --- | --- | --- |
| **一次跑完** | `ADMIN_TOKEN=<口令> node scripts/check-deploy.mjs https://域名` | **15 个检查项全 PASS、exit 0**（登录一组在提供 `ADMIN_TOKEN` 时展开为「错口令 / 正确口令」两条断言，故具名输出共 17 条；**条数以脚本实时打印的「N 通过 / M 失败」为准**，这里的数字只指检查项数量。本机已验证；任何 FAIL 都不许上线） |
| 首页可达 | 浏览器打开 `https://域名/` | 出表单与「开始填写」 |
| 填写页 | 打开 `/start`，手机也开一次 | 四步可走，门控给原因，不横溢 |
| 提交一次 | 填品牌名提交 | 202 + 进度条推进，1–4 分钟后跳报告 |
| 报告 | `/result/<id>?t=…` | 六行诊断表 + 打印 + CSV |
| 后台关闭 | 未配口令时打开 `/admin` | 提示「后台关闭」，不是白屏 |
| 后台可用 | 配好口令后 `/admin/login` 登录 | 进入总览、队列、作业表、线索 |
| 无泄漏 | `curl -s https://域名/start \| grep -c API_KEY` | `0` |
| 数据落盘 | `ls data/` | `jobs.json`、`runs/`、`leads.json`、`result-secret` |
| **监控能报警** | 按 §4.7「两分钟验收」走三步：手动 `--once` → `docker stop geo-dx` 等 3 分钟 → `docker start geo-dx` 等 1 分钟 | 手动 exit `0`；停容器后日志出现「[告警] 服务不健康」；起容器后「服务已恢复」；且故障期间只有一条告警 |

### 4.7 监控与告警（进程活着 ≠ 能接单）

Docker 的 `restart: unless-stopped` 只管「进程退出」，管不了三种「活着但废」：队列卡死、数据目录写不进、一家引擎都没配。所以健康检查分两层：

| 层 | 谁在用 | 验什么 |
| --- | --- | --- |
| `GET /api/health` | 探针、Docker HEALTHCHECK、云监控 | 五项业务检查：数据目录可写、作业库可读、队列未卡死（运行超 20 分钟没进展即判卡）、有可用 AI 平台、**最近 24 小时内、最多 5 条已完成作业里「≥2 条且全部失败」才判 degraded**（0–1 条不算失败，避免新装环境一上来就报警；超过 24 小时的旧失败不计入——否则 key 修好之后只要没人再提交，服务就永远 degraded，外部 uptime 永远 503）。`degraded` 返回 200（还能看旧报告），`down` 返回 503 |
| `scripts/health-watch.mjs` | 宿主机 cron / systemd | 打上面那个接口，按「连续 N 次失败」告警，恢复时补一条「已恢复」；状态写文件，重启不重复告警 |

**接口的两张脸**：匿名只返回 `{ok,status,checkedAt,time}`（`time` 与 `checkedAt` 同值，为探针与自检脚本保留一个短键）；带管理员凭据（`x-admin-token` / `?token=` / 后台 cookie）才返回五项明细与一句 `headline`——队列里的作业 id 不该给公网看。

**方式 A：cron（最省事，每分钟一次）**

⚠️ `/etc/cron.d` **不支持反斜杠续行**——一条作业必须写在一行里（写多行会被拆成几条非法条目，`grep CRON /var/log/syslog` 能看到 `bad minute` / `unknown user`）。cron.d 文件本身要 `644`、**属主必须是 `root:root`**、文件名不带扩展名，写完 `systemctl restart cron`。属主不对时 Ubuntu 会**静默忽略整个文件**，syslog 里只有一行 `WRONG FILE OWNER`——看起来「定时任务没跑」，其实是文件根本没被读。

**上线前先建状态目录**（只做一次）。这是实测的坑，不是理论值：目录若不存在，`docker run -v` 会自动把它建成 `root:root 755`；而镜像里的探针以 `nextjs`（uid **1001**）运行，`/state/health-state.json` 写不进去 ⇒ 去重与恢复通知全失效 ⇒ **一次故障每分钟发一条告警**。

```bash
sudo install -d -o 1001 -g 1001 /var/lib/geo-dx
sudo chmod 644 /etc/cron.d/geo-dx-health
sudo chown root:root /etc/cron.d/geo-dx-health   # 属主不是 root 时 Ubuntu 静默忽略（syslog: WRONG FILE OWNER）
```

**推荐的单行 cron**（宿主没装 node 也能跑，应用容器停着也能跑）：

```bash
# /etc/cron.d/geo-dx-health  （必须一行；mode 644，文件名不带扩展名）
* * * * * root docker run --rm --network host -v /var/lib/geo-dx:/state geo-dx:1 node scripts/health-watch.mjs --once --url http://127.0.0.1:3220 --state /state/health-state.json >> /var/log/geo-dx-health.log 2>&1
```

注意这里**没有 `cd /srv/geo-dx`**——探针脚本在镜像里，工作目录无所谓；而 `cd X && docker … >> log 2>&1` 的重定向只绑在 `docker` 上，`cd` 失败时那句 `can't cd to …` 走的是 cron 的 stderr（没 MTA 就丢了），日志文件里**一个字都没有**，日志 mtime 停在上一分钟。要保留 `cd` 就必须写成 `( cd /srv/geo-dx && docker … ) >> /var/log/geo-dx-health.log 2>&1`，让重定向覆盖它。

每一段都有理由：

- `docker run --rm … geo-dx:1 node scripts/health-watch.mjs`：探针已经 `COPY` 进运行镜像（`Dockerfile` 第 63 行），且只用 node 内置模块——所以宿主不需要 node，也不依赖项目目录里有 `node_modules`。
- `--network host`：容器默认在 bridge 网络里，看不到宿主 loopback，打 `127.0.0.1:3220` 会 `fetch failed`；只有 host 网络才打得到 compose 映射在 `127.0.0.1:3220` 上的服务。**这一条在 Linux 生产机上成立**；macOS / 旧版 Docker Desktop 的 host 网络语义不同，不要照抄。反过来说：**只让探针用 host 网络**，应用容器继续 bridge + `-p 127.0.0.1:3220:3220`；应用若改成 host 网络，`-p` 会被静默丢弃、`next start` 按 `0.0.0.0` 监听，3220 就成了全网卡暴露。
- `-v /var/lib/geo-dx:/state`：去重状态必须落在宿主目录才活得过 `--rm`；不挂就是每轮「首次运行」：失败计数从 0 起算 → 阈值永远达不到 → 这次故障可能**一条告警都不发**（恢复通知自然也没有）。
- `--state /state/health-state.json`：**显式指定后只认这一个路径**——写不进去就以退出码 `2` 收场，不再兜底。不显式指定时才按「当前目录 → `GEO_DATA_DIR` → 临时目录」自动挑一个可写位置；所以属主错了会当场暴露，而不是悄悄换到临时文件、重启就丢去重。
- `geo-dx:1` 必须跟 `docker-compose.yml` 的 `image:` **一致**；换过 tag 就同步改这里（`scripts/health-cron.sh` 支持 `HEALTH_IMAGE` 覆盖，直接写 cron 时就是改这个字符串）。**镜像比仓库旧是常态**：改了 `scripts/health-watch.mjs` 之后必须 `docker build` 重建，否则 cron 跑的还是镜像里那份旧脚本。
- `>> /var/log/geo-dx-health.log 2>&1`：`--once` 的健康行、`[告警]` 与报错都进这个文件，排查先看它。

**光写日志不等于有告警**：cron 不读退出码，`>> log` 之后连本地邮件都不发（重定向把 stdout/stderr 都接走了）。所以要么接日志采集端配告警规则，要么把 webhook 配上——否则 `[告警]` 只是日志里的一行字，没人看等于没告警。

webhook URL 本身就是凭据（拿到就能往你群里发消息），而 `/etc/cron.d/*` 是 `644` 全局可读——**别把 URL 直接写进 cron 行**。用 0700 的包装脚本：

```bash
# /usr/local/bin/geo-dx-health.sh   （root:root 700）
#!/bin/sh
export HEALTH_WEBHOOK='https://open.feishu.cn/open-apis/bot/v2/hook/xxx'
export HEALTH_WEBHOOK_KIND=feishu
exec docker run --rm --network host -v /var/lib/geo-dx:/state geo-dx:1 \
  node scripts/health-watch.mjs --once --url http://127.0.0.1:3220 --state /state/health-state.json
```

```bash
# /etc/cron.d/geo-dx-health  （644，但里面没有秘密）
* * * * * root /usr/local/bin/geo-dx-health.sh >> /var/log/geo-dx-health.log 2>&1
```

```bash
sudo install -m 0700 -o root -g root /dev/null /usr/local/bin/geo-dx-health.sh   # 再写入内容
```

真要把 webhook 写进 cron 行，也不是不行，但记住两件事：① 那行现在等于公开了凭据；② URL 里若出现 `%`，crontab 会把它当换行（`%` 之后的内容作为 stdin），必须写成 `\%`。

**绝对不要用 `docker compose exec`**。两条都是实测的，不是猜的：

1. 它的第一个参数是 **service 名**，本项目的 service 叫 `app`（`geo-dx` 只是 `container_name`）。写 `exec -T geo-dx` 只会得到一行 `service "geo-dx" is not running`，探针根本没跑。
2. 更致命：exec 要求目标容器**活着**。容器停掉时 exec 直接失败——于是「容器挂了」这个最该报警的场景，**探针根本没跑、webhook 一条不发**，cron 日志里只剩一行字。实测同一时刻：

```
不健康（第 1 次）：连不上：fetch failed          # 一次性容器方案，exit 1
service "app" is not running                     # docker compose exec 方案，探针没跑
```

一次性容器不受这两条限制：容器在不在都能跑；`--network host` 让它打得到宿主 loopback；状态目录挂宿主，`--rm` 也带不走去重记录。

**退出码的含义**（cron 每分钟落一条，输出在 `/var/log/geo-dx-health.log`）——注意**没有任何程序在读这个退出码**：cron 不会因为它报警，`>> log 2>&1` 之后连本地邮件都不发。它只给人看、给日志采集看。

| 退出码 | 含义 | 看到它先查什么 |
| --- | --- | --- |
| `0` | 健康：HTTP 200 且 `{ok:true,status:"ok"}` | 不用管 |
| `1` | **不健康**：连不上 / 超时 / `down` / `degraded`——探针只认 `{ok:true,status:"ok"}`，`degraded` 虽返回 200 也算失败 | `docker compose ps`、`docker logs geo-dx --tail 50`、`curl -s 127.0.0.1:3220/api/health` |
| `2` | **环境问题，不是服务不健康**：状态文件写不进去（脚本自己判的）、参数写错、宿主既没 node 也没 docker | `ls -ld /var/lib/geo-dx`（属主必须是 1001）、`docker images \| grep geo-dx`（镜像名/tag 对不对）、`ls /var/log/geo-dx-health.log`（找 `退出码 2：` 或 `探针自身出错` 那行） |

退出码 2 最容易被误读：它跟「客户打不开」没关系，说明**探针自己没跑起来**。看到 2 就按上面三行挨个查，别去翻应用日志。

镜像名写错、镜像里没带脚本，报错形式不一定是 2：可能是 docker 自己的 `125/126/127`，也可能是 node 的 `Cannot find module`。都算「探针自己没跑起来」，同样按环境问题查——先看 `docker images | grep geo-dx`，再看一眼日志末尾那行。

**日志要轮转**。稳定态每次约 147 B，`147 B/分钟 ≈ 212 KB/天 ≈ 75 MB/年`（故障期约翻倍）——2C2G 的小盘别裸放。每次运行都是「开-写-关」，不需要 `copytruncate`：

```bash
# /etc/logrotate.d/geo-dx-health
/var/log/geo-dx-health.log {
  weekly
  rotate 8
  compress
  missingok
  notifempty
  create 0644 root root
}
```

`/var/log` 写满时 shell 打不开重定向，命令根本不执行、日志也不再增长——发现「日志停在某一分钟」先 `df -h /var/log`。

**两分钟验收（上线当天做一遍）**

```bash
# 1. 手动跑一次：容器在跑、服务健康时，应 exit 0
sudo docker run --rm --network host -v /var/lib/geo-dx:/state geo-dx:1 node scripts/health-watch.mjs --once --url http://127.0.0.1:3220 --state /state/health-state.json; echo "exit=$?"

# 2. 停容器，等 3 分钟（每分钟一次 × 连续 3 次），日志里应出现告警
sudo docker stop geo-dx
sleep 180 && sudo tail -n 5 /var/log/geo-dx-health.log
# 期望：不健康（第 1/2/3 次）… 以及一条 [告警] 服务不健康

# 3. 起容器，等 1 分钟，日志里应出现恢复
sudo docker start geo-dx
sleep 70 && sudo tail -n 5 /var/log/geo-dx-health.log
# 期望：恢复正常（此前连续失败 N 次）… 以及 [告警] 服务已恢复
```

⚠️ **第 1 步就 exit 1 时，先分清是哪一种，别急着改配置**（实测：新装机器上是下面第一种）：

| 日志 | 含义 | 该怎么办 |
| --- | --- | --- |
| `HTTP 200 / degraded` | 容器在跑，但**一家 AI 平台都没配**（`.env.local` 里没有 `*_API_KEY`）——客户能打开页面，提交必失败 | 这是预期状态：配好至少一家 key 再重跑；没配就别指望这一步 exit 0 |
| `连不上：fetch failed` | 容器没起、端口没映射、或 `--url` 写错（容器里用 `--network host` 才打得到 `127.0.0.1:3220`） | `docker compose ps` + `curl -i http://127.0.0.1:3220/api/health` |

⚠️ **第 3 步的 `sleep` 不能省**：`docker start` 是异步的，刚 start 时 Next 还没开始监听，立刻探会是 `连不上`（实测过），看起来像「恢复没发生」。等 `sleep 70`（或 `docker compose ps` 里出现 `(healthy)`）再 tail。

等待时长取决于两件事，改过就同步改 sleep：`= 每分钟次数 × --failures + 余量`。

| cron 频率 | `--failures` | 第 2 步该等 | 第 3 步该等 |
| --- | --- | --- | --- |
| 每分钟（推荐） | 3（默认） | 180s | 70s |
| 每分钟 | 1 | 60s | 70s |
| 每 5 分钟 | 3 | 900s | 310s |

`--failures 1` 只适合「宁可误报也不要漏报」，代价是一次瞬时抖动就发告警。

第 2 步还要确认一件事：**故障期间不该每分钟重复一条「[告警] 服务不健康」**，只该有一条。如果每分钟一条，就是状态文件没写进去——回去看 `/var/lib/geo-dx` 的属主是不是 1001。

**备选：交给 `scripts/health-cron.sh`**。它自己找 node（显式指定 → PATH → 常见安装位置 → nvm），找不到宿主 node 就自动改走一次性容器，实在都不行就打印修法并以退出码 2 收场——不会出现「`sh: /usr/bin/node: not found` 然后什么都不发生」。用**绝对路径**调它，别写 `cd /srv/geo-dx && …`（`cd` 失败不会进日志）：

```bash
# /etc/cron.d/geo-dx-health   （webhook 建议放 0700 包装脚本，见上）
* * * * * root GEO_APP_DIR=/srv/geo-dx HEALTH_URL=http://127.0.0.1:3220 sh /srv/geo-dx/scripts/health-cron.sh >> /var/log/geo-dx-health.log 2>&1
```

它每次会在日志里交代用的是哪个 node 或哪个镜像（`[health-cron] 探针用 /usr/local/bin/node（node v22.23.5）…`），所以「到底跑没跑」看一眼日志就知道。可选变量：`HEALTH_NODE=/path/to/node`（nvm 那种）、`GEO_APP_DIR=/srv/geo-dx`（脚本不在项目根执行时用它定位项目）、`HEALTH_STATE=…`、`HEALTH_IMAGE=…`、`HEALTH_DOCKER=/snap/bin/docker`。

**snap 装的 docker / node**：cron 的 PATH 只有 `/usr/bin:/bin`，`docker` 若来自 snap（实际在 `/snap/bin/docker`）就找不到，日志里只留一行 `not found`。一行里补上 PATH 即可（写绝对路径 `/snap/bin/docker` 等价）：

```bash
* * * * * root PATH=/snap/bin:/usr/bin:/bin docker run --rm --network host -v /var/lib/geo-dx:/state geo-dx:1 node scripts/health-watch.mjs --once --url http://127.0.0.1:3220 --state /state/health-state.json >> /var/log/geo-dx-health.log 2>&1
```

wrapper 也只按 PATH 找 docker，走 wrapper 时同样要补 PATH：

```bash
* * * * * root PATH=/snap/bin:/usr/bin:/bin GEO_APP_DIR=/srv/geo-dx sh /srv/geo-dx/scripts/health-cron.sh >> /var/log/geo-dx-health.log 2>&1
```

**用 snap 版 docker 还有第二个坑**：它的 `-v` bind mount 可能落到 snap 自己的影子路径，而不是宿主 `/var/lib/geo-dx`。表现极阴险——**日志一切正常、exit 0**，但 `/var/lib/geo-dx` 里始终没有 `health-state.json`，于是去重永远失效。上线前必须确认：

```bash
sudo ls -l /var/lib/geo-dx/health-state.json   # 应该有，且属主 1001
```

没有就换成 apt 版 docker（`/usr/bin/docker`）；本项目其余部分对两者无差别，只是 snap 的沙箱语义会骗人。

连续失败次数由 `--failures` 控制（默认 3）。cron 每分钟一次时，等于「最快 3 分钟告警、恢复 1 分钟内通知」。

**方式 B：systemd（用 timer 跑同一个 wrapper）**

```ini
# /etc/systemd/system/geo-dx-health.service
[Unit]
Description=geo-dx health watch
After=network.target docker.service

[Service]
Type=oneshot
WorkingDirectory=/srv/geo-dx
Environment=HEALTH_URL=http://127.0.0.1:3220
Environment=HEALTH_WEBHOOK=https://open.feishu.cn/open-apis/bot/v2/hook/xxx
Environment=HEALTH_WEBHOOK_KIND=feishu
Environment=HEALTH_STATE=/var/lib/geo-dx/health-state.json
# 关键：让 systemd 创建 /var/lib/geo-dx 并授权，否则状态文件写不进去 → 失败计数无法累加 → 告警可能一条都发不出去
StateDirectory=geo-dx
StateDirectoryMode=0750
ExecStart=/bin/sh /srv/geo-dx/scripts/health-cron.sh
```

```ini
# /etc/systemd/system/geo-dx-health.timer
[Unit]
Description=geo-dx health watch every minute

[Timer]
OnBootSec=2min
OnUnitActiveSec=1min

[Install]
WantedBy=timers.target
```

```bash
systemctl daemon-reload && systemctl enable --now geo-dx-health.timer
systemctl list-timers geo-dx-health.timer
journalctl -u geo-dx-health -n 20 --no-pager
```

`ExecStart` 故意不写 `/usr/bin/node`：nvm / snap / 自编译装的 node 不在那儿，systemd 会以 `status=203/EXEC` 每 10 秒重启一次，日志里只有一句 Exec 失败。上面这行交给 wrapper，由它按 `HEALTH_NODE` → PATH → 常见路径 → nvm 找 node，找不到就起一次性探针容器（逻辑与方式 A 同一套）。

wrapper 只做「一次一跑」（内部固定 `--once`），所以这里用 **timer** 而不是常驻 service。要常驻，前提是宿主机自己有 node，且 `ExecStart` 的 node 路径必须是 `command -v node` 的真实输出：

```ini
# 把 /usr/local/bin/node 换成你自己 `command -v node` 的结果
ExecStart=/usr/local/bin/node /srv/geo-dx/scripts/health-watch.mjs --interval 60 --failures 3
```

`StateDirectory=` 是这里最容易被忽略的一行：少了它，systemd 不会建目录，探针写状态失败（日志里是「状态文件写不了……告警可能一条都发不出去」），于是一次故障可能一条告警都没有，直到有人翻日志才发现。

宿主机没装 node 时，**不要**把 `ExecStart` 换成 `docker compose exec`：exec 在容器停掉时直接失败，那正是最该报警的时刻，却一声不响；而且 `exec` 的参数是 **service 名**（本项目 service 叫 `app`，`geo-dx` 只是 `container_name`），写 `exec -T geo-dx` 只会得到 `service "geo-dx" is not running`（原因见方式 A）。上面的 timer + wrapper 组合已经覆盖了这种机器：wrapper 找不到 node 就自己起一次性容器。

两种方式共用 `/var/lib/geo-dx`，属主要留意：`StateDirectory=` 建出来的是 `root:root`（systemd 里探针以 root 跑，写得进去）；若之后改成 cron 的一次性容器（容器内是 uid **1001**），先按方式 A 的 `install -d -o 1001 -g 1001` 改属主，否则状态写不进去、告警可能一条都不发。

**方式 C：外部 uptime 服务**（UptimeRobot / BetterStack / 阿里云云监控）——监控 `https://域名/api/health?strict=1`：

- `?strict=1` 时**只要不是 `ok` 就返回 503**（`degraded` 也算失败），所以「判据 = HTTP 200」就够了，不依赖关键字监控（很多平台的免费档没有关键字断言）。
- 不加 `strict` 时 `degraded` 是 200，那类平台会把「引擎全挂」判成正常——所以这里务必带上 `?strict=1`。
- 该接口匿名可见，只回 `{ok,status,checkedAt,time}`，不含作业 id 与引擎明细；想给运维看明细就带管理员凭据。

**webhook 三种格式**（`--kind`）：`generic`（POST `{"text":"…"}`）、`feishu`（`{"msg_type":"text","content":{…}}`）、`dingtalk`（`{"msgtype":"text","text":{…}}`）。不传 webhook 就只写日志——配合 journald / 云监控日志告警同样成立。

**告警正文长这样**（实测）：

```
[geo-dx] 服务不健康（连续 3 次）
地址：https://geo.example.com
状态：unreachable
详情：连不上：fetch failed
建议：docker compose ps / docker logs geo-dx --tail 50 / 看 /admin 队列与失败原因
```

恢复后自动补一条「服务已恢复，上次异常持续约 N 分钟」；同一次故障只发一条，不会每分钟刷屏。

**Docker HEALTHCHECK 已改打 `/api/health`**（`docker-compose.yml`），注意它**不带** `?strict=1`：`docker compose ps` 里的 `(healthy)` 只代表「没挂」（数据目录可写、作业库可读、队列没卡死）；**引擎是否可用要看 `/api/health` 的 `status`**——0 家引擎时它是 `degraded`，容器照样显示 `(healthy)`。

### 4.8 持久化：能写 ≠ 留得住（临时盘会清库）

**问题是什么。** 托管容器的磁盘是临时的：重新部署时整块盘被换掉，`data/jobs.json`、`data/runs/<id>/`、`data/leads.json`、`data/result-secret` 全没。服务不会报错——它只是**安静地**把历史报告丢了，客户手里的链接集体 404，`result-secret` 换了还会让旧签名链接一起失效。

**怎么被发现（不用你记）。** 启动时 `lib/storage-probe.ts` 会读 `data/.volume-marker.json`：文件在 = 上次启动写的东西活到了现在 = 盘是持久的；文件不在 = 冷启动 = 很可能是临时盘。结果写进两处：

| 位置 | 形态 |
| --- | --- |
| `/api/health` | `"storage": {"durable": false, "boots": 1}`；不持久时状态直接是 `degraded` |
| `node scripts/check-deploy.mjs <url>` | 单列一行 `FAIL 持久化 —— 数据目录是容器临时盘…`（不再 PASS） |
| 启动日志 | `[boot] 存储警告：本次启动没看到上次的标记（第 1 次冷启动）…` |

**在 CloudBase 上开持久化（CFS 网络文件系统）：**

1. 控制台 → 云开发 CloudBase → 当前环境 → **云托管 → 服务 `geo-dx` → 存储配置 / 挂载**。
2. 新增挂载：存储类型选 **CFS 文件存储**，挂载路径填 **`/app/data`**（必须和 `GEO_DATA_DIR` 一致）。
3. 首次挂载后容器内目录属主可能不是 `1001`，用一次性容器修一次：

   ```bash
   docker run --rm -v <CFS 在本机的挂载点>:/data alpine chown -R 1001:1001 /data
   ```

   （如果控制台不给宿主机路径，就用「部署一个临时命令覆盖为 `chown -R 1001:1001 /app/data`」的方式跑一次。）
4. **重新部署一次**（挂载变更要重发版才生效），然后验证：

   ```bash
   curl -s https://<域名>/api/health | grep -o '"storage":{[^}]*}'
   # 期望：{"durable":true,"boots":2}   ← boots 从 1 变 2，说明它看到了上次的标记
   node scripts/check-deploy.mjs https://<域名>
   # 期望：PASS 持久化 —— 第 N 次启动仍看到卷标记
   ```

**判定口径（别自欺）：**

- `boots: 1` 且 `durable:false` → 首次部署或临时盘，**不能**当作持久化已开。
- `durable:true` 才算开好；之后再部署一次 `boots` 应该继续涨，`data/runs/` 里的旧目录还在。
- 回滚到没挂卷的版本，这个检查会立刻变红——这正是它存在的意义。


## 5. 备份、升级、回滚

**备份**（`data/` 就是全部资产）：

```bash
# /etc/cron.daily/geo-dx-backup
tar czf /var/backups/geo-dx-$(date +%F).tgz -C /srv/geo-dx data
find /var/backups -name 'geo-dx-*.tgz' -mtime +14 -delete
```

恢复：停容器 → 解包覆盖 `data/` → 起容器。`data/result-secret` 一起备份，否则旧报告链接全部失效。

**升级**：

```bash
cd /srv/geo-dx && git pull
docker compose up -d --build     # 滚动重建，停机几秒
docker compose logs -f app       # 看启动调谐与清扫日志
```

**回滚**：镜像按版本打 tag（`docker build -t geo-dx:20261127 .`），回滚就是 `image:` 改回旧 tag 再 `up -d`。数据不随镜像回滚，SQL 无关，安全。

## 6. 容量与瓶颈（别假装能水平扩展）

- 队列是**进程内**的，一次只跑一个作业 → 单副本。**不能起两个 app 容器**：启动调谐只看自己进程的队列，会把对方正在跑的作业标成失败（见 ARCHITECTURE §11 P2-24）。
- 吞吐估算：一次诊断 16–64 次调用，每次 5–30 秒，约 1–4 分钟。串行意味着**同一时刻一个客户在跑**，其余排队。日活十几单够用；再往上要改三件事：外部队列（Redis）、对象存储（报告工件）、多副本 + 共享存储。
- 限流是内存的（每 IP 2 次/小时、全站 30 次/天），重启归零；单副本下够用。
- 磁盘：每次诊断的工件 KB 级，`data/` 一年也到不了 1G；保留期清扫四个触发点自动删（30 天报告 / 90 天线索）。

## 7. 安全清单

- `GEO_ADMIN_TOKEN` 用 32 字节随机；不配就等于后台关闭（**默认关闭，不是默认放行**）。
- `/result` 与 `/api/status` 都需要签名 `?t=`，作业 id 本身打不开；响应带 `no-referrer` 与 `no-store`。
- 全站 `Referrer-Policy: no-referrer`、`X-Content-Type-Options: nosniff`；后台与管理页 `noindex`。
- 容器以非 root（uid 1001）运行；`data/` 只挂这一处。
- AI 密钥只在服务端 `.env.local`，页面与接口都不回显（前端只显示「已配置 / 未配置」）。
- 出网白名单：只允许 7 家 AI 主机，`scripts/check-egress.mjs` 在 CI 里守着。

## 8. 还没验证的事

- 镜像在本机构建/启动已跑通，但没有在真实云主机 + 真域名 + 真实证书下走过一遍（Caddy 部分按官方行为写，属标准用法）。
- 未做压测：2C2G 能扛多少并发提交没实测，只按「串行队列 + 一次 1–4 分钟」估算。
- 未做 375px 真机截图（结构上已保证不横溢）。
