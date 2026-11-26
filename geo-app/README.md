# GEO 免费诊断系统

## 本地运行
```bash
pnpm install
pnpm dev
# http://localhost:3210
```

## 环境变量（.env.local）
```
# 离线 mock 模式（默认）：不依赖任何外部 API
GEO_SCANNER_MODE=mock

# 真实扫描模式
GEO_SCANNER_MODE=live
GEO_API_KEYS={"doubao":"...","kimi":"...","deepseek":"..."}

# 数据库（可选，默认本地 JSON 文件）
# 预留 Supabase：
# SUPABASE_URL=
# SUPABASE_ANON_KEY=

# 队列（可选，默认进程内队列）
# 预留 Upstash Redis + BullMQ：
# REDIS_URL=
# REDIS_TOKEN=
```

## 架构说明
- `lib/db.ts`：默认本地 JSON 文件存储（data/jobs.json），预留 Supabase 适配层
- `lib/queue.ts`：默认进程内队列（setImmediate 调度），预留 BullMQ 适配层
- `lib/geo-scanner.ts`：默认 mock 模式生成可复现的扫描结果，live 模式调用三引擎 API
- 所有「预留」的云服务均未配置时系统完全本地可运行

## 项目结构
见 app/ components/ lib/ 目录，对应规范文档 geo-free-diagnosis-page.md
