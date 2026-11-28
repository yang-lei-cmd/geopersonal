# GEO 免费诊断（Next.js 15 + API routes）
# 云托管容器：必须监听 3000 端口；密钥一律运行时注入，绝不写进镜像
FROM node:22-alpine

ENV NEXT_TELEMETRY_DISABLED=1

WORKDIR /app

# npm 走国内镜像，避免云上构建拉包超时
RUN npm config set registry https://registry.npmmirror.com \
    && npm i -g pnpm@11.7.0 --registry=https://registry.npmmirror.com \
    && pnpm config set registry https://registry.npmmirror.com

# 依赖层单独缓存
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm install --frozen-lockfile

COPY . .

ENV NODE_ENV=production

RUN pnpm build

EXPOSE 3000

# 非 root 运行：构建产物与缓存目录归 node，运行期不需要写别的地方
RUN chown -R node:node /app
USER node

# 云托管注入 PORT（默认 3000）；不使用 next start 自带的 -p 3210
CMD ["sh", "-c", "exec ./node_modules/.bin/next start -p ${PORT:-3000}"]
