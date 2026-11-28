/**
 * 真机冒烟：用真实 key 跑一次最小诊断，把结果打到终端。
 *
 *   npx tsx scripts/smoke.mts [env文件] [品牌名] [档位]
 *
 * env 文件默认读 `../geo-app/.env.local`（沿用旧项目那份，不复制、不落盘），
 * 只把文件里出现的 KEY 注入 process.env，不覆盖已存在的环境变量。
 * 用途：确认「采样 → 统计 → 闸口 → 报告」在真实 AI 平台上跑得通，
 * 以及真实回答的提及率/引用域名/竞品对比长什么样。
 */
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { submitDiagnosis } from "../lib/pipeline.ts";
import { getJob } from "../lib/store.ts";
import { configuredEngines } from "../lib/engines.ts";
import type { DiagnosisReport } from "../lib/types.ts";

const envFile = path.resolve(process.argv[2] ?? path.join("..", "geo-app", ".env.local"));
const brandName = process.argv[3] ?? "蔚来汽车";
const profile = (process.argv[4] ?? "quick") as "quick" | "standard" | "baseline";
const categoryTerm = process.argv[5] ?? "新能源汽车";
const competitor = process.argv[6] ?? "理想汽车";
const roundsArg = process.argv[7] ? Number(process.argv[7]) : undefined;

if (fs.existsSync(envFile)) {
  for (const line of fs.readFileSync(envFile, "utf8").split(/\r?\n/)) {
    const match = /^\s*([A-Z0-9_]+)\s*=\s*(.*)$/.exec(line);
    if (!match) continue;
    const [, key, rawValue] = match;
    const value = rawValue.trim().replace(/^["']|["']$/g, "");
    if (value && !process.env[key]) process.env[key] = value;
  }
}

// 每次冒烟用独立的临时数据目录，避免污染 data/jobs.json
process.env.GEO_DATA_DIR ??= fs.mkdtempSync(path.join(os.tmpdir(), "geo-dx-smoke-"));

const ready = configuredEngines();
console.log(`数据目录：${process.env.GEO_DATA_DIR}`);
console.log(`已配置引擎：${ready.map((e) => `${e.name}(${e.model})`).join("、") || "（无）"}`);
if (ready.length === 0) {
  console.error("没有可用的 API key，无法真机冒烟。请设置 DEEPSEEK_API_KEY 等环境变量后重试。");
  process.exit(2);
}

const { jobId } = submitDiagnosis({
  brandName,
  categoryTerm,
  competitors: competitor ? [competitor] : [],
  sampling: { profile, rounds: roundsArg },
});
console.log(
  `\n已提交作业 ${jobId}，品牌「${brandName}」，品类「${categoryTerm}」，竞品「${competitor || "无"}」，档位 ${profile}，轮次 ${roundsArg ?? "该档默认"}…`,
);

const startedAt = Date.now();
let job = getJob(jobId);
while (job && (job.status === "queued" || job.status === "running")) {
  await new Promise((resolve) => setTimeout(resolve, 700));
  if (Date.now() - startedAt > 5 * 60_000) {
    console.error("超时未完成");
    process.exit(3);
  }
  job = getJob(jobId);
}

if (!job) {
  console.error("作业丢失");
  process.exit(3);
}
console.log(`状态：${job.status}，耗时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s`);

for (const [stage, state] of Object.entries(job.stages)) {
  console.log(`  ${stage.padEnd(7)} ${state.status.padEnd(9)} ${state.note ?? ""}`);
}

const report = job.report as DiagnosisReport | null;
if (!report) {
  console.error(`未产出报告：${job.error?.code} ${job.error?.message ?? ""}`);
  process.exit(4);
}

const pct = (value: number | null) => (value === null ? "未测" : `${(value * 100).toFixed(1)}%`);
console.log(`\n样本：计划 ${report.sample.planned}，执行 ${report.sample.executed}，有效 ${report.sample.valid}，失败 ${report.sample.failed}`);
console.log(`提及率：${pct(report.mentionRate.p)}（n=${report.mentionRate.n}）`);
for (const engine of report.byEngine) {
  console.log(`  ${engine.name.padEnd(10)} ${engine.status.padEnd(12)} ${pct(engine.rate.p)}（n=${engine.rate.n}）${engine.errorCode ?? ""}`);
}
console.log(`引用域名：分母 ${report.citationDomainMeta.citedAnswers}/${report.citationDomainMeta.totalAnswers} 条回答带引用，共 ${report.citationDomainMeta.distinctDomains} 个域名`);
for (const row of report.citationDomains.slice(0, 8)) {
  console.log(`  ${row.domain.padEnd(34)} ${String(row.answers).padStart(3)} 条  ${pct(row.share)}`);
}
if (report.competitorMentions.length > 1) {
  console.log("竞品对比（AI 回答提及）：");
  for (const row of report.competitorMentions) {
    console.log(`  ${row.name.padEnd(12)} ${row.role === "brand" ? "[主品牌]" : "        "} ${pct(row.rate.p)}（${row.hits}/${row.answers}）`);
  }
}
console.log(`闸口：${report.gate.status} —— ${report.gate.reason}`);
console.log(`成本估算：${report.cost.aiCalls} 次调用，${report.cost.chains} 条链路`);
for (const warning of report.warnings) console.log(`⚠ ${warning}`);
console.log(`\n报告文件：${path.join(process.env.GEO_DATA_DIR!, "runs", report.runId, "report.json")}`);
