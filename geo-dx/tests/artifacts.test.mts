import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "geo-dx-artifacts-"));
process.env.GEO_DATA_DIR = TMP;

const { writeArtifacts } = await import("../lib/artifacts");

/** 只填 evidenceMarkdown 会读到的字段：这份测试关心的是「落盘了没有、能不能复核」，不是报告全文 */
function makeReport(runId: string): Parameters<typeof writeArtifacts>[0] {
  return {
    runId,
    createdAt: "2026-11-27T02:00:00.000Z",
    brandName: "某某科技",
    industry: "美妆",
    categoryTerm: "护肤品",
    spec: { profile: "quick", questions: [{ id: "q1", text: "某某科技怎么样？", intent: "awareness" }], engines: ["deepseek"], rounds: 1, plannedCalls: 2 },
    sample: { planned: 2, executed: 2, valid: 1, mentioned: 1, skipped: 0, failed: 1, unit: "call" },
    mentionRate: { p: 1, n: 1, ci95: [0.2, 1] },
    byEngine: [],
    citationDomains: [],
    citationDomainMeta: { citedAnswers: 0, totalAnswers: 1, distinctDomains: 0 },
    competitorMentions: [],
    gate: { status: "skipped", mode: "same_engine", reason: "样本不足", thresholds: { minJaccard: 0.15, maxDelta: 0.35 }, chains: [], primaryEngine: null, groups: null, jaccard: null, mentionDelta: null, exploratory: null },
    evidence: [],
    engineStatus: [],
    cost: { aiCalls: 2, engines: 1, chains: 1, note: "测试" },
    warnings: [],
    limits: ["未测就是未测"],
  } as unknown as Parameters<typeof writeArtifacts>[0];
}

const CELLS = [
  { index: 0, engine: "deepseek", question: "某某科技怎么样？", round: 1, group: "A", status: "ok", answer: "某某科技不错。", sources: ["https://www.zhihu.com/q/1"], brandMentioned: true, judged: "observed", errorCode: null, durationMs: 1200 },
  { index: 1, engine: "deepseek", question: "某某科技怎么样？", round: 2, group: "B", status: "error", answer: "", sources: [], brandMentioned: false, judged: "missing", errorCode: "timeout", durationMs: 45000 },
  { index: 2, engine: "deepseek", question: "某某科技怎么样？", round: 2, group: "B", status: "skipped", answer: "", sources: [], brandMentioned: false, judged: "missing", errorCode: null, durationMs: 0 },
] as unknown as Parameters<typeof writeArtifacts>[1];

test("工件三件套都落盘，且 samples.jsonl 保留失败/跳过的原因", () => {
  const runId = "dx_20261127020000_artf01";
  const paths = writeArtifacts(makeReport(runId), CELLS);

  assert.equal(fs.existsSync(paths.reportPath), true);
  assert.equal(fs.existsSync(paths.evidencePath), true);
  assert.equal(fs.existsSync(paths.samplesPath), true);

  const raw = fs.readFileSync(paths.samplesPath, "utf8").trim().split("\n");
  assert.equal(raw.length, 3, "一行一个格子，ok/error/skipped 都要留");

  const rows = raw.map((line) => JSON.parse(line) as { status: string; errorCode: string | null; sources: string[] });
  assert.deepEqual(rows.map((row) => row.status), ["ok", "error", "skipped"]);
  assert.equal(rows[1].errorCode, "timeout", "失败格子的错误码必须能从工件读回来");
  assert.deepEqual(rows[0].sources, ["https://www.zhihu.com/q/1"], "每格的引用也要留，否则引用域名无法重算");

  // 报告 JSON 必须仍能被解析（原子写不能写坏）
  assert.doesNotThrow(() => JSON.parse(fs.readFileSync(paths.reportPath, "utf8")));
});

test("工件目录里不留 .tmp 残留（先写临时文件再 rename）", () => {
  const runId = "dx_20261127020100_artf02";
  const paths = writeArtifacts(makeReport(runId), CELLS);
  const leftovers = fs.readdirSync(paths.dir).filter((name) => name.endsWith(".tmp"));
  assert.deepEqual(leftovers, []);
});
