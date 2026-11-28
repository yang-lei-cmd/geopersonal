# ============================================================
# 生产镜像：两段构建，运行镜像只装生产依赖（不含源码与 devDependencies）
#
# 为什么是「常驻 Node 进程」而不是 serverless：
#   - 一次诊断是几十次串行 AI 调用，1–4 分钟；提交后任务跑在进程内的串行队列里，
#     serverless 一旦返回响应就冻结，后台任务直接消失；
#   - 作业与工件写在 data/（jobs.json、runs/<id>/evidence.md …），需要一块**持久盘**；
#   - 启动钩子 instrumentation.ts 要做重启收尾与保留期清扫，这需要「进程会重启但盘还在」。
#
# 为什么不用 output:"standalone"：
#   pnpm 的 node_modules 是符号链接，Windows 上 `next build` 复制 standalone 会 EPERM，
#   本地构建直接失败。改成运行镜像里 `pnpm install --prod`，两条路径（本机 / 容器）都成立。
#
# 构建：docker build -t geo-dx:1 .
# 运行：见 docker-compose.yml（data 卷挂到 /app/data）
# ============================================================
ARG BASE_IMAGE=docker.io/library/node:22-alpine
# npm 源：国内构建可传 --build-arg NPM_REGISTRY=https://registry.npmmirror.com 加速；不传则走官方源
ARG NPM_REGISTRY=
FROM ${BASE_IMAGE} AS deps
WORKDIR /app
RUN corepack enable
# pnpm 12 默认 strictDepBuilds=true：依赖里只要有被忽略的构建脚本（本项目是 tsx 间接带的 esbuild，仅开发期用）
# 就直接让安装失败。构建与运行都不需要 esbuild 的 postinstall，所以把这条严格检查关掉。
ENV PNPM_CONFIG_STRICT_DEP_BUILDS=false
ARG NPM_REGISTRY
COPY package.json pnpm-lock.yaml ./
RUN if [ -n "$NPM_REGISTRY" ]; then pnpm config set registry "$NPM_REGISTRY"; fi
# --frozen-lockfile：锁文件与 package.json 不一致时直接失败，避免「本地能跑、镜像里漂版本」
RUN pnpm install --frozen-lockfile

FROM ${BASE_IMAGE} AS builder
WORKDIR /app
RUN corepack enable
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN pnpm build
# 构建缓存不进运行镜像：本机实测 .next 共 108.7MB，其中 cache 占 106MB，
# 运行期一个字节都用不到。必须在**构建阶段**删掉——放到 runner 阶段删是无效的：
# COPY --from=builder 已经把 cache 复制进新层，后删只加一层、不减体积。
RUN rm -rf .next/cache

FROM ${BASE_IMAGE} AS runner
WORKDIR /app
RUN corepack enable
ARG NPM_REGISTRY
RUN if [ -n "$NPM_REGISTRY" ]; then pnpm config set registry "$NPM_REGISTRY"; fi
# pnpm 12 默认 strictDepBuilds=true：依赖里只要有被忽略的构建脚本（本项目是 tsx 间接带的 esbuild，仅开发期用）
# 就直接让安装失败。构建与运行都不需要 esbuild 的 postinstall，所以把这条严格检查关掉。
ENV PNPM_CONFIG_STRICT_DEP_BUILDS=false
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3220 \
    HOSTNAME=0.0.0.0
# 运行期只装生产依赖：next / react / react-dom，没有 typescript、tsx、types
COPY package.json pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --prod && pnpm store prune

# 非 root 运行：容器被拿下时，攻击者连改自己目录的权限都没有
RUN addgroup -g 1001 -S nodejs && adduser -S nextjs -u 1001
COPY --from=builder --chown=nextjs:nodejs /app/.next ./.next
COPY --from=builder --chown=nextjs:nodejs /app/next.config.mjs ./next.config.mjs
# 运维脚本进镜像：宿主机没装 node（或不想在宿主装）时，用同一个镜像起一次性容器：
#   docker run --rm --network host -v /var/lib/geo-dx:/state geo-dx:1 \
#     node scripts/health-watch.mjs --once --url http://127.0.0.1:3220 --state /state/health-state.json
# 不要用 `docker compose exec`：它需要目标容器活着，而「容器挂了」正是最该报警的场景。
COPY --from=builder --chown=nextjs:nodejs /app/scripts/health-watch.mjs ./scripts/health-watch.mjs

# data 由 compose 挂卷；这里先建目录并给权限，避免首次启动 EACCES
RUN mkdir -p /app/data && chown -R nextjs:nodejs /app/data

USER nextjs
EXPOSE 3220

# 健康检查打业务健康接口（不再只是「端口通」）：/api/health 在 down 时返回 503，
# degraded（还能看旧报告、但提交会失败）仍是 200，所以容器不会被反复重启打转。
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3220)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# 直接用 next 的入口，不依赖 pnpm 在运行镜像里可用
CMD ["node", "node_modules/next/dist/bin/next", "start", "-p", "3220"]
