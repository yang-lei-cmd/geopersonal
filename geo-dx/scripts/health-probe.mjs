#!/usr/bin/env node
// ============================================================
// 健康探针（给任何「只会看退出码」的调度器用）
//
// 为什么需要这个文件：`/api/health?strict=1` 是设计好的信号（degraded → 503），
// 但在此之前**仓库里没有任何消费者**——degraded 状态没人看，等于没接线。
// 云托管不消费 Dockerfile 的 HEALTHCHECK，所以只能靠外部探针。
//
// 用法（三种都行）：
//   node scripts/health-probe.mjs https://<域名>
//   GEO_BASE=https://<域名> node scripts/health-probe.mjs
//   crontab: */5 * * * * GEO_BASE=https://<域名> node /app/scripts/health-probe.mjs
//
// 退出码约定（给 cron / CI / 平台拨测判断）：
//   0 = 健康（HTTP 200 且 ok:true）
//   1 = 不健康（HTTP 503 / ok:false / 响应异常）——**这一条才该触发告警**
//   2 = 连不上（网络/DNS/超时）——与「服务在但不健康」区分开，排查方向不同
//
// 注意：默认用 `?strict=1`。不带 strict 时 degraded 也返回 200，
// 只看状态码的探针会把「引擎全挂、客户点了必失败」判成健康。
//
// 实现注意：用 `process.exitCode` + return，不用 `process.exit()`。
// 后者在 fetch 的 socket 未完全释放时会与 libuv 的句柄关闭竞态
// （Windows 上实测崩成 0xC0000409，退出码不可信）。
// ============================================================

const TIMEOUT_MS = 15_000;

async function main() {
  const rawBase = process.argv[2] ?? process.env.GEO_BASE ?? "";
  if (!rawBase) {
    console.error("用法：node scripts/health-probe.mjs https://<域名>  或设 GEO_BASE");
    return 2;
  }

  const url = `${rawBase.replace(/\/+$/, "")}/api/health?strict=1`;

  let res;
  try {
    res = await fetch(url, {
      signal: AbortSignal.timeout(TIMEOUT_MS),
      headers: { "cache-control": "no-cache" },
    });
  } catch (error) {
    console.error(`[health-probe] 连不上 ${url}：${(error && error.message) || error}`);
    return 2;
  }

  const text = await res.text();
  let body = null;
  try {
    body = JSON.parse(text);
  } catch {
    // 非 JSON 也要如实报出来——网关错误页是 200 text/html 的经典形态
  }

  const summary = body
    ? `status=${body.status} ok=${body.ok} persist=${body.persist?.enabled ?? "?"} secret=${body.secretConfigured ?? "?"} survivesRestart=${body.dataSurvivesRestart ?? "?"}`
    : `非 JSON 响应（前 120 字符）：${text.slice(0, 120)}`;

  if (res.status === 200 && body?.ok === true) {
    console.log(`[health-probe] OK  ${summary}`);
    return 0;
  }

  console.error(`[health-probe] FAIL  HTTP ${res.status}  ${summary}`);
  if (body?.status && body.status !== "ok") {
    console.error(
      "[health-probe] 状态不是 ok —— degraded 表示「能看旧报告、接新单会坏」（引擎缺失/队列卡死等）；" +
        "管理员面 ?token= 可看到逐项 checks",
    );
  }
  return 1;
}

process.exitCode = await main();
