// ============================================================
// 真实报告形状回归（脱敏 fixture 版）
//
// 为什么要这个文件：persist-shape.test.mts 里那条「真实作业样本必须全部通过」读的是
// process.cwd()/data/jobs.json —— 该文件不进仓库（含客户品牌与全部回答原文），
// 所以它在 CI 上只能 t.skip()。结果是：CI 对「校验器过严、把真实报告拒成 404」
// 这件事**零保护**，而那是比「太松」更可怕的回归（客户以为报告没了）。
//
// 这里的 fixture 不是照着校验器手写的，而是从本地真实作业里整包取出 report 后**只替换文本**：
//   tests/fixtures/report-legacy-gate.json   —— 旧 gate 形状：jaccard=null，无 mode/primaryEngine/groups
//   tests/fixtures/report-current-gate.json  —— 新 gate 形状：mode + primaryEngine + groups + jaccard 数值 + exploratory
// 字段、类型、数组长度、嵌套层级一律不动 —— fixture 的全部价值就在于「形状是真的」。
// 历史上手写 fixture 把 mentionRate.ci95 写成对象、spec.questions 写成字符串数组，
// 它能通过校验却证明不了真实报告能过，就是因为形状是照校验器编的。
//
// 脱敏清单（只换文本，不改形状）：
//   report.brandName / report.categoryTerm / report.competitorMentions[].name
//   report.spec.questions[].text      —— 换成按序号区分的占位（保留 id / intent / 顺序）
//   report.competitorMentions[].hitQuestions —— 走同一张题面映射，保持「命中 ⊆ 题面」
//   report.evidence[].question / .answer     —— 题面走映射，回答整体换成占位串
//   report.industry 两份真实样本都是 null —— 保持 null（不改类型）
// 引擎名（DeepSeek / 智谱 GLM）是公开厂商名，不是客户信息，保留。
//
// 纪律：这条测试和「真实数据」冲突时，改 fixture，不要改 lib/persist.ts 的校验器。
//
// 另注：本项目 tsconfig 的 include 是 `**/*.ts`，**不覆盖 .mts**（`tsc --listFiles` 里只有
// node_modules 的一个 .d.mts），所以 `tsc --noEmit` 通过不代表这个文件被类型检查过 ——
// 它真正的执行入口是 `tsx --test`（package.json 的 npm test 已经会带上它）。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isUsableJob } from "../lib/persist.ts";
import { buildDiagnosisTable } from "../lib/diagnosis-table.ts";
import type { DiagnosisJob, DiagnosisReport, StageState } from "../lib/types.ts";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURE_DIR = path.join(HERE, "fixtures");

/** 两份样本的定位：形状差异就是本文件的测点 */
const FIXTURES = [
  {
    file: "report-legacy-gate.json",
    label: "旧 gate 形状（jaccard=null，无 mode/primaryEngine/groups）",
  },
  {
    file: "report-current-gate.json",
    label: "新 gate 形状（mode + primaryEngine + groups + jaccard 数值）",
  },
] as const;

/**
 * fixture 是入库资产：缺失/解析失败要**直接报错**，不许像 data/jobs.json 那样 skip。
 * 一 skip，CI 就又回到「零保护」，而这个文件的全部意义就是不许 skip。
 */
function loadReport(file: string): DiagnosisReport {
  const full = path.join(FIXTURE_DIR, file);
  const text = fs.readFileSync(full, "utf8");
  return JSON.parse(text) as DiagnosisReport;
}

function deepCopy<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

const STAGE: StageState = {
  status: "succeeded",
  startedAt: null,
  finishedAt: null,
  attempt: 1,
  error: null,
  note: null,
};

/**
 * 把 report 包成一份完整的 DiagnosisJob。
 * id 必须等于 report.runId —— isUsableJob 的第一步就是 `job.id !== runId` 拒绝，
 * 所以这里不允许硬编码一个假 runId。
 */
function jobFor(report: DiagnosisReport): DiagnosisJob {
  return {
    id: report.runId,
    createdAt: report.createdAt,
    updatedAt: report.createdAt,
    status: "succeeded",
    request: { brandName: report.brandName },
    stages: { collect: { ...STAGE }, stats: { ...STAGE }, gate: { ...STAGE } },
    report,
    error: null,
  };
}

/** 供「键缺失」「类型被改」这类反向用例使用：拿到 job.report 里一层可任意改写的裸对象 */
function nested(job: DiagnosisJob, key: "gate" | "mentionRate"): Record<string, unknown> {
  return (job.report as unknown as Record<string, Record<string, unknown>>)[key];
}

// ------------------------------------------------------------
// 用例 1：防过严主闸门 —— 两份真实形状都必须放行
// ------------------------------------------------------------
test("两份真实形状的报告都必须放行（CI 上防「过严误杀真实报告」的红线）", () => {
  for (const { file, label } of FIXTURES) {
    const report = loadReport(file);
    const job = jobFor(report);
    assert.equal(
      isUsableJob(job, job.id),
      true,
      `${label} 被 isUsableJob 拒绝 —— 真实报告会变成 404，客户以为报告没了`,
    );

    // 脱敏哨兵：客户与 AI 的回答原文进仓库是红线。占位串一律以「（已脱敏」开头，
    // 真实原文不会 —— 有人把 jobs.json 里的原始 report 直接拷进 fixtures 时，这里立刻红。
    for (const e of report.evidence) {
      assert.ok(e.answer.startsWith("（已脱敏"), `${file} 的 evidence[].answer 疑似未脱敏`);
      assert.ok(e.question.startsWith("（已脱敏"), `${file} 的 evidence[].question 疑似未脱敏`);
    }
    for (const q of report.spec.questions) {
      assert.ok(q.text.startsWith("（已脱敏"), `${file} 的 spec.questions[].text 疑似未脱敏`);
    }
  }
});

// ------------------------------------------------------------
// 用例 2：渲染路径 —— 两份都必须能建出诊断表（不抛）
// ------------------------------------------------------------
test("两份真实形状的报告都能建出诊断表（buildDiagnosisTable 不许抛）", () => {
  for (const { file, label } of FIXTURES) {
    const report = loadReport(file);
    let table: ReturnType<typeof buildDiagnosisTable> | undefined;
    assert.doesNotThrow(() => {
      table = buildDiagnosisTable(report);
    }, `${label} 在 buildDiagnosisTable 里抛了 —— 页面会在渲染时 500`);
    // 顺手核一下没抛出来的不是空壳
    assert.equal(table?.runId, report.runId);
    assert.equal(table?.brandName, report.brandName);
    assert.ok(Array.isArray(table?.rows) && table.rows.length > 0, `${label} 诊断表没有行`);
  }
});

// ------------------------------------------------------------
// 用例 3：反向保护 —— gate.jaccard「键缺失」必须拒绝
// ------------------------------------------------------------
test("反向保护：删掉 gate.jaccard 键必须被拒绝（键缺失 ≠ 未计算）", () => {
  // 三个消费点都写成 `jaccard === null ? "未计算" : jaccard.toFixed()`：
  // undefined 会穿过 null 判断再炸成 500，所以「键不存在」和「值为 null」必须区别对待。
  // 注意这里是删**键**，不是把值置 null —— 置 null 是合法状态，用例 5 里钉住。
  // 也不许「直接把 report 丢进 isUsableJob」：那样 job.id 就没了，false 是因为壳不合格，
  // 证明不了 jaccard 这一层 —— 必须先包成合法 job（用例 1 已证明它是 true），再只动这一个键。
  for (const { file, label } of FIXTURES) {
    const job = jobFor(deepCopy(loadReport(file)));
    assert.equal(isUsableJob(job, job.id), true, `${label} 的基线 job 本身就不合格，反向用例无意义`);
    delete nested(job, "gate").jaccard;
    assert.equal(isUsableJob(job, job.id), false, `${label} 缺 gate.jaccard 键仍被放行`);
  }
});

// ------------------------------------------------------------
// 用例 4：mentionRate.ci95 不是校验面 —— 改成对象仍必须放行
// ------------------------------------------------------------
test("mentionRate.ci95 改成对象仍必须放行（渲染降级范畴，不是形状拒绝）", () => {
  // 真实数据里 ci95 是 [number, number]，但校验器**不校它**（只校 mentionRate 是对象）。
  // 这条用例的作用是挡住「顺手加严」：把 ci95 变成必校项，就会把所有未升级的旧报告
  // 一起变成 404，而 ci95 坏掉的真实后果只是区间那一格显示降级（不是 TypeError、不是白屏）。
  // 历史上的手写 fixture 恰好把 ci95 写成了对象而没人发现 —— 说明它确实不在校验面上。
  for (const { file, label } of FIXTURES) {
    const job = jobFor(deepCopy(loadReport(file)));
    assert.equal(isUsableJob(job, job.id), true, `${label} 的基线 job 本身就不合格，反向用例无意义`);
    nested(job, "mentionRate").ci95 = { low: 0.5, high: 0.9 };
    assert.equal(
      isUsableJob(job, job.id),
      true,
      `${label} 的 ci95 变成对象后被拒绝 —— 这是加严到渲染降级字段，会把旧报告误杀`,
    );
  }
});

// ------------------------------------------------------------
// 用例 5：形状差异本身要被钉住 —— 旧形状缺 mode/primaryEngine/groups 也照样放行
// ------------------------------------------------------------
test("旧 gate 形状缺 mode/primaryEngine/groups 仍放行；新形状则带这些字段", () => {
  const legacy = loadReport("report-legacy-gate.json");
  const current = loadReport("report-current-gate.json");

  // 旧形状：jaccard 是 null（合法「未计算」），并且**没有**这三个后加字段
  assert.equal(legacy.gate.jaccard, null);
  assert.equal(Object.prototype.hasOwnProperty.call(legacy.gate, "mode"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(legacy.gate, "primaryEngine"), false);
  assert.equal(Object.prototype.hasOwnProperty.call(legacy.gate, "groups"), false);
  assert.equal(Array.isArray(legacy.gate.chains), true);

  // 新形状：有 mode / primaryEngine / groups，jaccard 是数值，还带 exploratory
  assert.equal(current.gate.mode, "same_engine");
  assert.equal(typeof current.gate.primaryEngine, "string");
  assert.equal(typeof current.gate.groups, "object");
  assert.notEqual(current.gate.groups, null);
  assert.equal(typeof current.gate.jaccard, "number");
  assert.equal(typeof current.gate.exploratory, "object");

  // 两者都必须放行：一旦有人把 mode/groups/primaryEngine 写成必填，
  // 这批旧报告（真实数据里是多数）就全部 404 —— 这就是本条用例守的线。
  for (const report of [legacy, current]) {
    assert.equal(isUsableJob(jobFor(report), report.runId), true);
  }
});
