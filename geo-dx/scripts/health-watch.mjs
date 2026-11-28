#!/usr/bin/env node
/**
 * 外部 uptime 探针：进程活着 ≠ 服务可用，所以这里打的是 /api/health 的业务结论。
 *
 * 用法：
 *   node scripts/health-watch.mjs --url https://geo.example.com --once
 *   node scripts/health-watch.mjs --url https://geo.example.com            # 常驻，默认 60s 一次
 *   node scripts/health-watch.mjs --url http://127.0.0.1:3220 \
 *     --webhook https://open.feishu.cn/open-apis/bot/v2/hook/xxx --kind feishu
 *
 * 告警策略（避免刷屏，也不要静默）：
 *   - 连续失败 ≥ --failures（默认 3，即最快 3 分钟）才告警；恢复时补一条「已恢复」。
 *   - 状态写进 --state（默认 .health-watch-state.json），重启不重复告警。
 *   - 退出码：当前不健康 1，健康 0，脚本自身出错 2（cron 里可直接用）。
 *     网络层失败（DNS/TLS/拒绝连接/超时）算 1——对客户而言结果就是不可用。
 *     状态文件写不进去是同一种「环境错误」：健康判断照跑、退出 2。
 *     因果是反的，别看错：计数也活在这个文件里，写不进去 → 每轮都从 0 起算 →
 *     阈值永远达不到 → **可能一条告警都不发**（`--failures 1` 时才会变成每轮一条）。
 *
 * --kind 支持 generic（默认，POST {"text": "..."}）/ feishu / dingtalk / slack。
 * 不传 --webhook 时只打日志——日志本身也是告警的一条腿（配合 journald / 云监控）。
 */

import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const args = process.argv.slice(2);
function arg(name, fallback = undefined) {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : fallback;
}
function flag(name) {
  return args.includes(`--${name}`);
}

/** 参数不合法就当场退出 2（环境/用法错误），绝不带着 NaN 去调度 */
function bail(message) {
  console.error(`[health-watch] ${message}`);
  process.exit(2);
}

/**
 * 有范围的数字参数。校验是必须的，不是洁癖：
 * --interval 传成 "abc" 会得到 NaN，setInterval(fn, NaN) 在 Node 里按 1ms 调度——
 * 一个笔误就把探针变成压测器；--timeout 0 则每轮立刻 abort，直接误报「超时」。
 */
function numberArg(name, fallback, min, max) {
  const raw = arg(name, fallback);
  const value = Number(raw);
  if (!Number.isFinite(value) || value < min || value > max) {
    bail(`--${name} 必须是 ${min}–${max} 之间的数字，收到 "${raw}"`);
  }
  return value;
}

const URL_BASE = (arg("url") || process.env.HEALTH_URL || "http://127.0.0.1:3220")
  .replace(/\/+$/, "")
  // 有人会把接口地址整条贴进来，那样下面会拼成 /api/health/api/health 恒 404，
  // 日志还只显示「连不上」，排查方向全错。
  .replace(/\/api\/health$/, "");
const INTERVAL_MS = numberArg("interval", "60", 5, 86400) * 1000;
const FAILURES = Math.max(1, Number(arg("failures", process.env.HEALTH_FAILURES || "3")) || 3);
const TIMEOUT_MS = numberArg("timeout", "8", 1, 60) * 1000;
const WEBHOOK = arg("webhook", process.env.HEALTH_WEBHOOK || "");
const KIND = (arg("kind", process.env.HEALTH_WEBHOOK_KIND || "generic")).toLowerCase();
/**
 * 状态文件路径。
 * 默认放当前目录，但当前目录未必可写——最典型的是容器里：镜像的 /app 属 root，
 * 进程以 nextjs(1001) 运行，写 .health-watch-state.json 直接 EACCES。
 * 写不进去的后果不是「多发几条」，而是失败计数每轮从 0 起算、阈值永远达不到，
 * 于是这次故障可能一条告警都不发。所以按「显式指定 → 当前目录 → GEO_DATA_DIR →
 * 系统临时目录」逐个试，选第一个真能写进去的；显式指定则只用那一个（写不了就 exit 2）。
 */
function pickStateFile() {
  const explicit = arg("state", process.env.HEALTH_STATE || "");
  const candidates = explicit
    ? [path.resolve(explicit)]
    : [
        path.resolve(".health-watch-state.json"),
        process.env.GEO_DATA_DIR ? path.join(process.env.GEO_DATA_DIR, "health-state.json") : null,
        path.join(os.tmpdir(), "geo-dx-health-state.json"),
      ].filter(Boolean);

  for (const file of candidates) {
    try {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const probe = `${file}.probe`;
      fs.writeFileSync(probe, "1");
      fs.rmSync(probe, { force: true });
      return file;
    } catch {
      /* 试下一个 */
    }
  }
  return candidates[candidates.length - 1] ?? path.resolve(".health-watch-state.json");
}

const STATE_FILE = pickStateFile();
const ONCE = flag("once");
const QUIET_OK = flag("quiet");

function log(line) {
  const stamp = new Date().toISOString().replace("T", " ").slice(0, 19);
  console.log(`[${stamp}Z] ${line}`);
}

function emptyState() {
  return { failures: 0, alerted: false, lastStatus: null, since: null, lastCheckAt: null };
}

/** 读不到 / 读出来不是对象（含 not json）时一律当首轮，不抛。 */
function loadState() {
  try {
    const raw = fs.readFileSync(STATE_FILE, "utf8");
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object") return emptyState();
    return {
      // 负数（手工编辑或损坏）会让 failures 永远涨不到阈值 —— 夹到 0 起算
      failures: Math.max(0, Number(parsed.failures) || 0),
      alerted: Boolean(parsed.alerted),
      lastStatus: typeof parsed.lastStatus === "string" ? parsed.lastStatus : null,
      since:
        typeof parsed.since === "string" && Number.isFinite(Date.parse(parsed.since)) ? parsed.since : null,
      lastCheckAt:
        typeof parsed.lastCheckAt === "string" && Number.isFinite(Date.parse(parsed.lastCheckAt))
          ? parsed.lastCheckAt
          : null,
    };
  } catch {
    return emptyState();
  }
}

/**
 * 状态文件写失败 = 计数与去重全部失效。
 * 注意因果：failures 也存在这个文件里，写不进去 → 每轮从 0 起算 → 阈值永远达不到
 * → **这次故障可能一条告警都不发**（`--failures 1` 时才会变成每轮一条）。
 * 这不是一行日志的事，而是探针自身的环境错误（退出码 2）——cron 只看退出码，
 * 否则运维在日志里看到的是「一切正常」。标记一旦置上就不清：本次运行里
 * 只要有一段窗口没落盘，那段时间的判断就不可信。
 */
let stateWriteError = null;

function saveState(state) {
  try {
    fs.writeFileSync(STATE_FILE, JSON.stringify(state, null, 2));
    return true;
  } catch (error) {
    const reason = error?.message ?? String(error);
    stateWriteError = reason;
    const dir = path.dirname(STATE_FILE);
    log(
      `状态文件写不了（${reason}）：健康判断仍然有效，但失败计数无法累加、告警可能一条都发不出去。` +
        `请检查 --state 目录是否可写 / 属主是否 1001：` +
        `install -d -o 1001 -g 1001 ${dir}`,
    );
    return false;
  }
}

/** 最终退出码：状态不可持久化优先于健康与否（0 健康 / 1 不健康 / 2 脚本或环境问题）。 */
function finalExitCode(healthy) {
  if (stateWriteError) return 2;
  return healthy ? 0 : 1;
}

/** 打一次健康检查；返回 { healthy, status, detail } */
async function probe() {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(`${URL_BASE}/api/health`, { signal: controller.signal, cache: "no-store" });
    let body = null;
    try {
      body = await res.json();
    } catch {
      /* 非 JSON：下面按 HTTP 状态判 */
    }
    const status = body?.status ?? (res.ok ? "invalid" : "down");
    const healthy = res.status === 200 && body?.ok === true && status === "ok";
    const detail = body?.status
      ? status === "ok"
        ? `HTTP ${res.status} / ok`
        : `HTTP ${res.status} / ${status}${body?.headline ? ` — ${body.headline}` : ""}`
      : res.ok
        ? `HTTP ${res.status} 但不是 JSON：多半是反向代理的门户页/认证页，或域名指错了`
        : `HTTP ${res.status}，响应也不是 JSON`;
    return { healthy, status, detail };
  } catch (error) {
    const reason = error?.name === "AbortError" ? `超时 ${TIMEOUT_MS / 1000}s 没响应` : (error?.message ?? String(error));
    return { healthy: false, status: "unreachable", detail: `连不上：${reason}` };
  } finally {
    clearTimeout(timer);
  }
}

function webhookBody(text) {
  if (KIND === "feishu") return { msg_type: "text", content: { text } };
  if (KIND === "dingtalk") return { msgtype: "text", text: { content: text } };
  return { text };
}

/**
 * 发一条告警；返回「是否真的送到了」。
 *
 * 返回值决定要不要把 alerted 记成 true。早先的版本无条件记 true，于是 webhook
 * 地址写错一个字符（或机器人被删）时，只有一行 `[告警发送失败 HTTP 404]` 留在
 * 服务器日志里，而状态已经认为「这条故障通知过了」——只要不恢复，后面每一轮都
 * 直接跳过，整次故障全程静默。没配 webhook 时日志就是通道，算送达。
 */
async function notify(text) {
  if (!WEBHOOK) {
    log(`[告警] ${text}`);
    return true;
  }
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    const res = await fetch(WEBHOOK, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(webhookBody(text)),
      signal: controller.signal,
    });
    if (res.ok) {
      log(`[告警已发出] ${text}`);
      return true;
    }
    log(`[告警发送失败 HTTP ${res.status}] ${text} —— 本轮不记账，下一轮重试`);
    return false;
  } catch (error) {
    log(`[告警发送异常 ${error?.message ?? error}] ${text} —— 本轮不记账，下一轮重试`);
    return false;
  } finally {
    clearTimeout(timer);
  }
}

async function tick() {
  const state = loadState();
  const result = await probe();
  const nowIso = new Date().toISOString();
  const previousStatus = state.lastStatus;

  if (result.healthy) {
    if (state.failures > 0 && !QUIET_OK) log(`恢复正常（此前连续失败 ${state.failures} 次）`);
    else if (!QUIET_OK && previousStatus !== "ok") log(`健康：${result.detail}`);
    if (state.alerted) {
      const delivered = await notify(
        `[geo-dx] 服务已恢复\n地址：${URL_BASE}\n时间：${nowIso}\n上次异常持续约 ${state.since ? `${Math.max(1, Math.round((Date.now() - Date.parse(state.since)) / 60000))} 分钟` : "未知"}`,
      );
      if (!delivered) {
        // 恢复通知没送出去：保留 since 与 alerted，下一轮健康检查时重试，
        // 而不是把这次故障的恢复消息永远丢掉。
        log("恢复通知没送达，下一轮重试");
        saveState({ failures: 0, alerted: true, lastStatus: "ok", since: state.since, lastCheckAt: nowIso });
        return true;
      }
    }
    saveState({ failures: 0, alerted: false, lastStatus: "ok", since: null, lastCheckAt: nowIso });
    return true;
  }

  const failures = state.failures + 1;
  const since = state.since ?? nowIso;
  log(`不健康（第 ${failures} 次）：${result.detail}`);

  let alerted = state.alerted;
  if (failures >= FAILURES && !state.alerted) {
    // 只有真送达才记账；失败就保持 false，让下一轮继续尝试。
    alerted = await notify(
      `[geo-dx] 服务不健康（连续 ${failures} 次）\n地址：${URL_BASE}\n状态：${result.status}\n详情：${result.detail}\n建议：docker compose ps / docker logs geo-dx --tail 50 / 看 /admin 队列与失败原因`,
    );
  }
  saveState({ failures, alerted, lastStatus: result.status, since, lastCheckAt: nowIso });
  return false;
}

async function main() {
  log(`探针启动：${URL_BASE}/api/health，间隔 ${INTERVAL_MS / 1000}s，连续 ${FAILURES} 次失败告警${WEBHOOK ? `，webhook(${KIND})` : "（仅日志）"}，状态 ${STATE_FILE}`);
  if (ONCE) {
    // 用 exitCode 而不是 process.exit()：Windows 上在 socket 关闭途中强退会触发
    // libuv 断言（UV_HANDLE_CLOSING）并打印一段吓人的崩溃栈，退出码还变成 0xC0000409。
    const healthy = await tick();
    if (stateWriteError) log(`退出码 2：状态文件不可持久化（本次健康判断：${healthy ? "健康" : "不健康"}）`);
    process.exitCode = finalExitCode(healthy);
    return;
  }
  let healthy = await tick();
  const timer = setInterval(async () => {
    healthy = await tick();
  }, INTERVAL_MS);
  const stop = () => {
    clearInterval(timer);
    if (stateWriteError) log("退出码 2：运行期间状态文件写不进去，去重与恢复通知已失效");
    process.exitCode = finalExitCode(healthy);
  };
  process.on("SIGTERM", stop);
  process.on("SIGINT", stop);
}

main().catch((error) => {
  console.error("探针自身出错：", error);
  process.exit(2);
});
