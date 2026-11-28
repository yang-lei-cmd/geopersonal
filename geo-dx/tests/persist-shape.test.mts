// isUsableJob 的形状契约。
//
// 这个函数是「云端坏数据不许进页面」的唯一闸门，两个方向都要钉住：
//   · 太松 → 半包 report 会让 /result 抛 TypeError（500），/api/result 返回半包 200；
//   · 太严 → 真实报告被拒成 404，客户以为报告没了（这是更可怕的回归）。
//
// 真实字段清单来自线上作业实测（12 个字段全在），不是照文档猜的。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { isUsableJob } from "../lib/persist.ts";

const RUN = "dx_20261128143000_aaaaaa";

const stage = {
  status: "succeeded",
  startedAt: null,
  finishedAt: null,
  attempt: 1,
  error: null,
  note: null,
};

/** 与线上真实 report 的有效字段一致（值可空，但类型必须对） */
function fullReport() {
  return {
    runId: RUN,
    brandName: "完整报告",
    createdAt: "2026-11-28T14:30:00.000Z",
    citationDomains: [],
    citationDomainMeta: { citedAnswers: 0, totalAnswers: 0, distinctDomains: 0 },
    byEngine: [],
    competitorMentions: [],
    evidence: [],
    limits: [],
    warnings: [],
    mentionRate: { p: 0.5, n: 16, ci95: [0.3, 0.7] },
    gate: { status: "passed", thresholds: { minJaccard: 0.2, maxDelta: 0.2 }, chains: [], jaccard: null, mentionDelta: null },
    sample: { valid: 16, planned: 18 },
    spec: { questions: ["q1"], engines: ["deepseek"] },
    cost: { note: "" },
  };
}

function jobWith(report: unknown) {
  return {
    id: RUN,
    createdAt: "2026-11-28T14:30:00.000Z",
    updatedAt: "2026-11-28T14:31:00.000Z",
    status: "succeeded",
    request: { brandName: "完整报告" },
    stages: { collect: stage, stats: stage, gate: stage },
    report,
    error: null,
  };
}

test("真实形状的完整报告必须放行（防止把太严写成回归）", () => {
  assert.equal(isUsableJob(jobWith(fullReport()), RUN), true);
});

test("report 为 null 也放行：那是「报告还没生成」的合法状态", () => {
  assert.equal(isUsableJob(jobWith(null), RUN), true);
});

test("页面会无条件读的 report 字段，缺任何一个都必须拒绝", () => {
  const required = [
    "citationDomains",
    "citationDomainMeta",
    "byEngine",
    "competitorMentions",
    "evidence",
    "limits",
    "warnings",
    "mentionRate",
    "gate",
    "sample",
    "spec",
    "cost",
    "brandName",
    "createdAt",
  ] as const;

  for (const key of required) {
    const report = fullReport() as Record<string, unknown>;
    delete report[key];
    assert.equal(isUsableJob(jobWith(report), RUN), false, `缺 ${key} 应被拒绝`);
  }
});

test("第二层嵌套字段缺失也要拒绝（页面是直接下钻，不是可选访问）", () => {
  const cases: Array<[string, (report: Record<string, unknown>) => void]> = [
    ["gate.thresholds", (r) => delete (r.gate as Record<string, unknown>).thresholds],
    ["gate.chains", (r) => delete (r.gate as Record<string, unknown>).chains],
    ["spec.questions", (r) => delete (r.spec as Record<string, unknown>).questions],
    ["spec.engines", (r) => delete (r.spec as Record<string, unknown>).engines],
    ["sample.valid", (r) => delete (r.sample as Record<string, unknown>).valid],
  ];

  for (const [name, mutate] of cases) {
    const report = fullReport() as Record<string, unknown>;
    mutate(report);
    assert.equal(isUsableJob(jobWith(report), RUN), false, `缺 ${name} 应被拒绝`);
  }
});

test("数组字段类型错（对象/null）同样拒绝", () => {
  for (const key of ["citationDomains", "byEngine", "evidence"] as const) {
    const report = { ...fullReport(), [key]: {} };
    assert.equal(isUsableJob(jobWith(report), RUN), false, `${key} 非数组应被拒绝`);
  }
});

test("id 不符 / status 非法 / stages 缺段 都要拒绝", () => {
  const base = jobWith(fullReport());
  assert.equal(isUsableJob({ ...base, id: "dx_20261128000000_zzzzzz" }, RUN), false);
  assert.equal(isUsableJob({ ...base, status: "cancelled" }, RUN), false);
  assert.equal(isUsableJob({ ...base, stages: { collect: stage, stats: stage } }, RUN), false);
  assert.equal(isUsableJob({ ...base, request: {} }, RUN), false);
});

test("gate.jaccard 键缺失（undefined）必须拒绝；null 必须放行", () => {
  // 三个消费点都写成 `jaccard === null ? "未计算" : jaccard.toFixed()`
  // —— undefined 会穿过 null 判断再炸成 500，所以"键不存在"和"值为 null"必须区别对待。
  const missing = fullReport() as Record<string, unknown>;
  delete (missing.gate as Record<string, unknown>).jaccard;
  assert.equal(isUsableJob(jobWith(missing), RUN), false, "缺 jaccard 键应被拒绝");

  const nulled = fullReport() as Record<string, unknown>;
  (nulled.gate as Record<string, unknown>).jaccard = null;
  assert.equal(isUsableJob(jobWith(nulled), RUN), true, "jaccard=null 是合法的「未计算」");
});

test("report 是数组要拒绝（typeof [] === 'object' 会漏过）", () => {
  assert.equal(isUsableJob(jobWith([]), RUN), false);
});

// ============================================================
// 防「过严」的主闸门：拿仓库里真实的 data/jobs.json 跑一遍。
//
// 为什么必须有这条：手写 fixture 是照着校验器写的（ci95 曾写成对象、questions 曾写成字符串数组），
// 它能通过校验，却证明不了真实报告能过。线上真实报告包含两种 gate 形状
// （8/10 是旧形状，没有 mode/groups/primaryEngine），往里加字段就是把这些报告变成 404。
//
// CI 上没有 data/jobs.json 时跳过；本地跑全量时会真实执行。
// ============================================================
test("真实作业样本必须全部通过（含旧 gate 形状）——这条是防过严的红线", (t) => {
  const file = path.join(process.cwd(), "data", "jobs.json");
  if (!fs.existsSync(file)) {
    t.skip("本机没有 data/jobs.json（CI 环境正常），跳过真实样本回归");
    return;
  }
  const jobs = JSON.parse(fs.readFileSync(file, "utf8")) as Array<{ id: string; report: unknown }>;
  const withReport = jobs.filter((job) => job.report);
  assert.ok(withReport.length > 0, "样本里应有带报告的作业");
  const rejected = withReport.filter((job) => !isUsableJob(job, job.id)).map((job) => job.id);
  assert.deepEqual(rejected, [], `不得拒绝真实报告：${rejected.join(", ")}`);
});
