/**
 * 单引擎探针：只发 1 次调用，验证「key / base / model」这一组配置到底通不通。
 *
 *   npx tsx scripts/probe-engine.mts <engineId> [env文件]
 *
 * 为什么单独做一个：完整采样一次是 3–24 次调用，配置错了要花几分钟才发现；
 * 探针 1 次调用就能把 401（key 错）、404（model 名错）、超时（base 不通）
 * 这些最常见的问题区分开，给出对应的处置建议。
 *
 * 走 lib/engine-client.ts，不自己 fetch —— 出网闸门与错误分类复用同一份代码，
 * 探针说通，采样就一定通。
 */
import fs from "node:fs";
import path from "node:path";
import { resolveEngine, ENGINES, isEngineId } from "../lib/engines.ts";
import { callChat } from "../lib/engine-client.ts";

const engineId = process.argv[2];
const envFile = path.resolve(process.argv[3] ?? path.join("..", "geo-app", ".env.local"));

if (!engineId || !isEngineId(engineId)) {
  console.error(`用法：npx tsx scripts/probe-engine.mts <engineId> [env文件]`);
  console.error(`可用引擎：${ENGINES.map((e) => e.id).join(" / ")}`);
  process.exit(2);
}

if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    const [, key, rawValue] = match;
    const value = rawValue.trim().replace(/^["']|["']$/g, "");
    if (value && !process.env[key]) process.env[key] = value;
  }
} else {
  console.warn(`⚠ env 文件不存在：${envFile}（改用当前进程环境变量）`);
}

const engine = resolveEngine(engineId);
const mask = (value: string): string =>
  value.length <= 8 ? "*".repeat(value.length) : `${value.slice(0, 4)}…${value.slice(-4)}`;

console.log(`引擎：${engine.name}（${engine.id}）`);
console.log(`  base  ：${engine.base}`);
console.log(`  model ：${engine.model}`);
console.log(`  key   ：${engine.configured ? mask(engine.key) : "（未配置）"}`);

if (!engine.configured) {
  console.error(`\n缺少环境变量 ${engine.keyEnv}，未配置就没法验证。`);
  console.error(`请在该 env 文件里填一行：${engine.keyEnv}=你的key`);
  process.exit(3);
}

console.log("\n发送 1 次探针调用…");
const started = Date.now();
const result = await callChat({ engine, question: "请用一句话介绍你自己。" });
const elapsed = ((Date.now() - started) / 1000).toFixed(1);

if (result.ok) {
  const preview = result.answer.replace(/\s+/g, " ").slice(0, 120);
  console.log(`✅ 通了：耗时 ${elapsed}s，回答 ${result.answer.length} 字`);
  console.log(`   预览：${preview}${result.answer.length > 120 ? "…" : ""}`);
  console.log(`   可解析引用：${result.sources.length} 条`);
  if (result.sources.length === 0) {
    console.log("   （这家不返回引用列表，参考域名那一栏会是 0/N —— 这是引擎特性，不是故障）");
  }
} else {
  console.log(`❌ 失败：${result.errorCode} —— ${result.reason}`);
  const hint: Record<string, string> = {
    "http_4xx": "多半是 key 无效、权限没开或 model 名不对：去控制台核对 key，并确认该模型已开通/额度未用尽。",
    "http_5xx": "上游临时故障，过几分钟重试；连续 5xx 不代表配置错。",
    timeout: "base 地址不通或响应过慢：核对 base 是否是官方兼容端点，以及本机网络能否访问该域名。",
    network: "网络层失败：检查 DNS / 代理 / 防火墙，或该域名在你这儿被拦了。",
    empty: "上游返回了空回答：换一个模型名试试，个别模型对 system 提示不兼容。",
    config: "配置缺失，先补 key。",
    egress: "这个 base 不在出网白名单里：要接新平台得先改 lib/egress.ts 的白名单，闸门不会放行。",
  };
  if (hint[result.errorCode ?? ""]) console.log(`   → ${hint[result.errorCode ?? ""]}`);
}

// 用 exitCode 而不是 process.exit()：在 Windows 上硬退会撞 libuv 的 async 句柄断言
// （`!(handle->flags & UV_HANDLE_CLOSING)`），让本该 exit 0 的探针报 exit 1。
process.exitCode = result.ok ? 0 : 4;
