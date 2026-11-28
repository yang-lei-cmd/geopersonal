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
