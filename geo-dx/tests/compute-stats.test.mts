// computeStats 是报告表格的数据源（byEngine 直接渲染在结果页与下载版里）。
// 这里守一条口径：**「没跑」不能显示成「跑挂了」**。
// 引擎排到了计划里，但所有格子都被跳过（中止/预算耗尽）时，状态必须是 skipped；
// 标成 error 又给不出错误码，客户只会看到一张「故障但不知道错在哪」的表格。
import test from "node:test";
import assert from "node:assert/strict";

import { computeStats } from "../lib/stages/stats.ts";
import type { SampleCell, SampleSpec } from "../lib/types.ts";

const SPEC: SampleSpec = {
  profile: "standard",
  rounds: 1,
  questions: [{ id: "q1", intent: "品牌认知", text: "蔚来这个品牌怎么样？" }],
  engines: ["deepseek", "qwen"],
  plannedCalls: 2,
};

function cell(patch: Partial<SampleCell> & Pick<SampleCell, "engine" | "status">): SampleCell {
  return {
    index: 0,
    question: "蔚来这个品牌怎么样？",
    round: 1,
    answer: "",
    sources: [],
    brandMentioned: false,
    judged: "missing",
    errorCode: null,
    durationMs: 0,
    ...patch,
  };
}

test("byEngine：格子全被跳过的引擎标 skipped，不冒充 error", () => {
  const result = computeStats({
    spec: SPEC,
    brandName: "蔚来",
    cells: [
      cell({ engine: "deepseek", status: "skipped" }),
      cell({ engine: "qwen", status: "ok", answer: "蔚来不错", brandMentioned: true, judged: "observed" }),
    ],
  });
  const byEngine = new Map(result.byEngine.map((item) => [item.engine, item]));
  assert.equal(byEngine.get("deepseek")?.status, "skipped");
  assert.equal(byEngine.get("deepseek")?.errorCode, null);
  assert.equal(byEngine.get("qwen")?.status, "ok");
});

test("byEngine：真失败仍是 error，并带上错误码（回归）", () => {
  const result = computeStats({
    spec: SPEC,
    brandName: "蔚来",
    cells: [
      cell({ engine: "deepseek", status: "error", errorCode: "network" }),
      cell({ engine: "qwen", status: "skipped" }),
    ],
  });
  const byEngine = new Map(result.byEngine.map((item) => [item.engine, item]));
  assert.equal(byEngine.get("deepseek")?.status, "error");
  assert.equal(byEngine.get("deepseek")?.errorCode, "network");
});

test("byEngine：一格都没有的引擎是 unconfigured（不是 error）", () => {
  const result = computeStats({ spec: SPEC, brandName: "蔚来", cells: [] });
  assert.ok(result.byEngine.every((item) => item.status === "unconfigured"));
});

// ---------------- 候选命中率（v2 主 KPI）----------------
// 口径：分母只算 expectsList=true 的有效回答。旧数据没有该字段 → 不得进入分母（return n=0/p=null）。
test("候选命中率只统计「应该给候选名单」的题面", () => {
  const result = computeStats({
    spec: SPEC,
    brandName: "蔚来",
    cells: [
      // 候选题：2 条里 1 条提到 → 50%
      cell({ engine: "deepseek", status: "ok", expectsList: true, answer: "推荐蔚来", brandMentioned: true, judged: "observed" }),
      cell({ engine: "qwen", status: "ok", expectsList: true, answer: "推荐理想", brandMentioned: false, judged: "observed" }),
      // 非候选题（品牌直问）：不参与候选率
      cell({ engine: "deepseek", status: "ok", expectsList: false, answer: "蔚来不错", brandMentioned: true, judged: "observed" }),
      // 旧数据：没有 expectsList 字段，也不参与
      cell({ engine: "qwen", status: "ok", answer: "蔚来", brandMentioned: true, judged: "observed" }),
      // 失败格子不进分母
      cell({ engine: "deepseek", status: "error", expectsList: true, errorCode: "timeout" }),
    ],
  });
  assert.equal(result.candidate.cells, 2);
  assert.equal(result.candidate.mentions, 1);
  assert.equal(result.candidate.rate.n, 2);
  assert.equal(result.candidate.rate.p, 0.5);
});

test("候选语义题一格都没有时：n=0、p=null（显示未测，而不是 0%）", () => {
  const result = computeStats({
    spec: SPEC,
    brandName: "蔚来",
    cells: [cell({ engine: "deepseek", status: "ok", answer: "蔚来不错", brandMentioned: true, judged: "observed" })],
  });
  assert.equal(result.candidate.cells, 0);
  assert.equal(result.candidate.rate.n, 0);
  assert.equal(result.candidate.rate.p, null);
});

test("候选判定优先用 candidateMention（清单型答案），旧数据回退 brandMentioned", () => {
  const result = computeStats({
    spec: SPEC,
    brandName: "蔚来",
    cells: [
      // 正文提到但不在清单里 → 提及 true，候选 false
      cell({ engine: "deepseek", status: "ok", expectsList: true, answer: "蔚来不错\n1. 甲\n2. 乙\n3. 丙", brandMentioned: true, candidateMention: false, judged: "observed" }),
      // 清单里点到 → 候选 true
      cell({ engine: "qwen", status: "ok", expectsList: true, answer: "1. 蔚来\n2. 乙\n3. 丙", brandMentioned: true, candidateMention: true, judged: "observed" }),
      // 旧数据没有 candidateMention → 回退 brandMentioned
      cell({ engine: "qwen", status: "ok", expectsList: true, answer: "蔚来", brandMentioned: true, judged: "observed" }),
    ],
  });
  assert.equal(result.candidate.cells, 3);
  assert.equal(result.candidate.mentions, 2, "候选必须按 candidateMention 优先，不能把正文提及算进去");
});

test("分平台候选率：只输出有候选语义格子的引擎", () => {
  const result = computeStats({
    spec: SPEC,
    brandName: "蔚来",
    cells: [
      cell({ engine: "deepseek", status: "ok", expectsList: true, answer: "1. 蔚来", brandMentioned: true, candidateMention: true, judged: "observed" }),
      cell({ engine: "deepseek", status: "ok", expectsList: true, answer: "1. 甲", brandMentioned: false, candidateMention: false, judged: "observed" }),
      cell({ engine: "qwen", status: "ok", answer: "蔚来", brandMentioned: true, judged: "observed" }),
    ],
  });
  const deepseek = result.candidate.byEngine.find((row) => row.engine === "deepseek");
  assert.ok(deepseek);
  assert.equal(deepseek.cells, 2);
  assert.equal(deepseek.rate.p, 0.5);
  assert.equal(result.candidate.byEngine.some((row) => row.engine === "qwen"), false, "没有候选语义格子的引擎不出现在分平台表里");
});

test("首位提及聚合与关键事实覆盖（只统计 defense 层）", () => {
  const result = computeStats({
    spec: SPEC,
    brandName: "蔚来",
    competitors: ["理想"],
    facts: ["价格 2-5 万", "ISO9001 认证"],
    cells: [
      cell({ engine: "deepseek", status: "ok", layer: "defense", answer: "蔚来价格 2-5 万", brandMentioned: true, firstMentionRank: 1, factHits: ["价格 2-5 万"], judged: "observed" }),
      cell({ engine: "qwen", status: "ok", layer: "defense", answer: "先看理想，再看蔚来", brandMentioned: true, firstMentionRank: 2, factHits: [], judged: "observed" }),
      cell({ engine: "qwen", status: "ok", expectsList: true, answer: "1. 蔚来", brandMentioned: true, firstMentionRank: 1, judged: "observed" }),
    ],
  });
  assert.equal(result.firstMention.ranked, 3);
  assert.equal(result.firstMention.first, 2);
  assert.equal(result.firstMention.avgRank, 1.33);

  const priceFact = result.factCoverage.find((row) => row.fact === "价格 2-5 万");
  assert.ok(priceFact);
  assert.equal(priceFact.cells, 2, "分母只算 defense 层回答");
  assert.equal(priceFact.hits, 1);
  assert.equal(result.factCoverage.find((row) => row.fact === "ISO9001 认证")?.hits, 0);
});
