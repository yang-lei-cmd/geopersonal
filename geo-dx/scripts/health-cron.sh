#!/bin/sh
# cron 入口：专门解决「node 绝对路径不确定」和「宿主没装 node」这两件事。
# 目的：crontab 里那一行永远不用改；探针一旦跑不起来，日志里必须有一句人能看懂的原因，
# 而不是一行 `sh: /usr/bin/node: not found`。
#
# 用法（cron 里就一行，见 docs/DEPLOY.md §4.7）：
#   * * * * * root cd /srv/geo-dx && sh scripts/health-cron.sh >> /var/log/geo-dx-health.log 2>&1
#
# 可用环境变量（都有默认值）：
#   HEALTH_URL   健康检查地址，默认 http://127.0.0.1:3220
#   HEALTH_STATE 状态文件，默认 /var/lib/geo-dx/health-state.json（宿主 node 模式）
#   HEALTH_NODE  指定 node 路径（例如 nvm 装的那种）
#   GEO_APP_DIR  项目目录，默认当前目录
#
# 退出码沿用探针语义：0 健康 / 1 不健康 / 2 环境问题（这一档必须肉眼可见）。
set -u

URL="${HEALTH_URL:-http://127.0.0.1:3220}"
STATE="${HEALTH_STATE:-/var/lib/geo-dx/health-state.json}"
APP_DIR="${GEO_APP_DIR:-$(pwd)}"

# 一律写 stderr：这个函数的调用点在 $(...) 里，写 stdout 会被当成 node 路径拼进命令
log() {
  printf '%s [health-cron] %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2
}

# 逐个来源找 node：显式指定 → PATH → 常见安装位置 → nvm
resolve_node() {
  if [ -n "${HEALTH_NODE:-}" ]; then
    if [ -x "$HEALTH_NODE" ]; then printf '%s\n' "$HEALTH_NODE"; return 0; fi
    log "HEALTH_NODE=$HEALTH_NODE 不可执行，改自动查找"
  fi
  if command -v node >/dev/null 2>&1; then
    command -v node
    return 0
  fi
  for candidate in \
    /usr/bin/node \
    /usr/local/bin/node \
    /opt/homebrew/bin/node \
    /usr/local/node/bin/node \
    "${HOME:-/root}"/.nvm/versions/node/*/bin/node
  do
    if [ -x "$candidate" ]; then printf '%s\n' "$candidate"; return 0; fi
  done
  return 1
}

cd "$APP_DIR" 2>/dev/null || { log "进不去工作目录 $APP_DIR"; exit 2; }
if [ ! -f scripts/health-watch.mjs ]; then
  log "找不到 scripts/health-watch.mjs（工作目录 $APP_DIR 不对？用 GEO_APP_DIR 指定项目根）"
  exit 2
fi

NODE_BIN="$(resolve_node || true)"
if [ -n "$NODE_BIN" ]; then
  NODE_VER="$("$NODE_BIN" --version 2>/dev/null || echo '?')"
  log "探针用 $NODE_BIN（node $NODE_VER），状态 $STATE"
  HEALTH_URL="$URL" HEALTH_STATE="$STATE" "$NODE_BIN" scripts/health-watch.mjs --once
  exit $?
fi

# 没有宿主 node：用**同一个镜像起一次性容器**跑探针。
#
# 为什么不用 `docker compose exec`：exec 需要目标容器活着，而「容器挂了」正是最该报警的场景
# ——那正是它一定会漏掉的一格。另外 `docker compose exec` 的参数是 **service 名**（本项目叫
# `app`），不是容器名 `geo-dx`，写错只会得到 `service "geo-dx" is not running`。
#
# 一次性容器不受这两条限制：容器在不在都能跑；用 `--network host` 才能打到宿主 loopback 上的
# 127.0.0.1:3220。状态文件放宿主目录（挂进去），这样去重记录不会被 --rm 带走。
IMAGE="${HEALTH_IMAGE:-geo-dx:1}"
STATE_DIR="$(dirname "$STATE")"
PROBE_URL="$URL"

# cron 的 PATH 只有 /usr/bin:/bin，snap 装的 docker 在 /snap/bin —— 只靠 command -v 会漏
resolve_docker() {
  if [ -n "${HEALTH_DOCKER:-}" ] && [ -x "$HEALTH_DOCKER" ]; then printf '%s\n' "$HEALTH_DOCKER"; return 0; fi
  if command -v docker >/dev/null 2>&1; then command -v docker; return 0; fi
  for candidate in /snap/bin/docker /usr/local/bin/docker /usr/bin/docker /opt/homebrew/bin/docker; do
    if [ -x "$candidate" ]; then printf '%s\n' "$candidate"; return 0; fi
  done
  return 1
}

DOCKER_BIN="$(resolve_docker || true)"
if [ -n "$DOCKER_BIN" ]; then
  mkdir -p "$STATE_DIR" 2>/dev/null || true
  log "宿主没有 node，改用一次性探针容器：docker=$DOCKER_BIN，image=$IMAGE，状态 $STATE"
  # MSYS_NO_PATHCONV=1：在 Git Bash / MSYS 下别把容器内的 `/state` 改写成 `C:/Program Files/Git/state`
  # （Linux 上这个变量被 sh 当普通环境变量忽略，无副作用）
  MSYS_NO_PATHCONV=1 "$DOCKER_BIN" run --rm --network host \
    -v "$STATE_DIR:/state" \
    "$IMAGE" node scripts/health-watch.mjs --once \
    --url "$PROBE_URL" --state "/state/$(basename "$STATE")"
  code=$?
  if [ "$code" -eq 125 ] || [ "$code" -eq 126 ] || [ "$code" -eq 127 ]; then
    log "探针容器起不来（退出码 $code）：多半是镜像名不对，用 HEALTH_IMAGE=<镜像> 指定；当前 $IMAGE"
  fi
  if [ "$code" -ne 0 ] && [ "$code" -ne 1 ] && [ "$code" -ne 2 ]; then
    log "探针容器退出码 $code（不是 0/1/2 说明是环境问题，不是「服务不健康」）"
  fi
  exit "$code"
fi

log "FATAL：既找不到 node，也找不到 docker，探针无法运行。"
log "      修法一：apt install -y nodejs（装完 /usr/bin/node 就存在了）"
log "      修法二：装 docker 后这台机器就能用一次性探针容器（见 docs/DEPLOY.md §4.7）"
log "      修法三：用 HEALTH_NODE=/path/to/node 指定已有 node"
exit 2
