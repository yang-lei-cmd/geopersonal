// ============================================================
// lib/sampling.ts 单测：档位解析 / 题面渲染 / R 钳制 / 闸口资格
//
// 核心口径：题面（除 single/coverage 的历史行为外）绝不带品牌名，
// 否则「提示里出现过」会被误读成「回答里提到过」。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";

const {
  MAX_R,
  MAX_CUSTOM_QUESTIONS,
  BASELINE_QUESTIONS,
  renderQuestion,
  buildBrandQuestion,
  pickChainEngines,
  resolveSamplingSpec,
  isGateEligible,
} = await import("../lib/sampling.ts");

type Req = Parameters<typeof resolveSamplingSpec>[0];

function req(over: Partial<Req> = {}): Req {
  return {
    brandName: "问石",
    officialSite: "https://example.com/path?q=1",
    phone: "13800000000",
    ...over,
  };
}

test("基线题面：5 条模板，均不含品牌名占位", () => {
  assert.equal(BASELINE_QUESTIONS.length, 5);
  for (const t of BASELINE_QUESTIONS) {
    assert.ok(t.includes("{cat}"), `模板应含 {cat}：${t}`);
  }
});

test("renderQuestion：替换 {cat}；null/空品类词退兜底且不使用品牌名", () => {
  assert.equal(renderQuestion("{cat}怎么选？", "咖啡机"), "咖啡机怎么选？");
  assert.equal(renderQuestion("{cat}怎么选？", "   "), "这类产品怎么选？");
  assert.equal(renderQuestion("{cat}怎么选？", null), "这类产品怎么选？");
});

test("buildBrandQuestion：只带官网 origin，不带账号/查询串/片段", () => {
  const q = buildBrandQuestion(req());
  assert.ok(q.includes("问石"));
  assert.ok(q.includes("https://example.com"));
  assert.ok(!q.includes("?q=1"));
  assert.ok(!q.includes("/path"));
});

test("pickChainEngines：DeepSeek > 豆包 > Kimi，最多 2 条", () => {
  assert.deepEqual(pickChainEngines(["kimi", "doubao", "deepseek"]), ["deepseek", "doubao"]);
  assert.deepEqual(pickChainEngines(["kimi"]), ["kimi"]);
  assert.deepEqual(pickChainEngines([]), []);
});

test("缺省档位是 single：1 题 × 1 次，题面带品牌名（历史行为）", () => {
  const spec = resolveSamplingSpec(req(), ["deepseek", "doubao"], "咖啡机");
  assert.equal(spec.profile, "single");
  assert.equal(spec.questions.length, 1);
  assert.equal(spec.r, 1);
  assert.ok(spec.questions[0].includes("问石"));
  assert.equal(spec.plannedCalls, 1 * 2 * 1);
});

test("baseline 默认走省钱档：3 题 × 2 链路 × R=3 = 18 次，题面不含品牌名", () => {
  const spec = resolveSamplingSpec(req({ sampling: { profile: "baseline" } }), ["deepseek", "qwen"], "咖啡机");
  assert.equal(spec.profile, "baseline");
  assert.equal(spec.questions.length, 3);
  assert.equal(spec.r, 3);
  assert.equal(spec.engines.length, 2);
  assert.equal(spec.plannedCalls, 18);
  for (const q of spec.questions) {
    assert.ok(q.includes("咖啡机"));
    assert.ok(!q.includes("问石"), `基线题面不得含品牌名：${q}`);
  }
});

test("baseline 可用 env 调回 SOP 上限（R=10、5 题）", () => {
  const oldR = process.env.GEO_SAMPLING_R, oldQ = process.env.GEO_BASELINE_QUESTIONS;
  process.env.GEO_SAMPLING_R = "10";
  process.env.GEO_BASELINE_QUESTIONS = "5";
  try {
    const spec = resolveSamplingSpec(req({ sampling: { profile: "baseline" } }), ["deepseek", "qwen"], "咖啡机");
    assert.equal(spec.questions.length, 5);
    assert.equal(spec.r, MAX_R);
    assert.equal(spec.plannedCalls, 5 * 2 * 10);
  } finally {
    if (oldR === undefined) delete process.env.GEO_SAMPLING_R; else process.env.GEO_SAMPLING_R = oldR;
    if (oldQ === undefined) delete process.env.GEO_BASELINE_QUESTIONS; else process.env.GEO_BASELINE_QUESTIONS = oldQ;
  }
});

test("baseline 的 R 可被请求覆盖，并钳制到 1..10", () => {
  const mk = (r: unknown) =>
    resolveSamplingSpec(req({ sampling: { profile: "baseline", r: r as number } }), ["deepseek"], "咖啡机").r;
  assert.equal(mk(2), 2);
  assert.equal(mk(0), 1);
  assert.equal(mk(99), MAX_R);
  assert.equal(mk(Number.NaN), 3); // 非数值回落到默认省钱档 R=3
});

test("custom：题面裁剪到 5 条、去掉空串，题面不得带品牌名由提交层校验", () => {
  const spec = resolveSamplingSpec(
    req({
      sampling: {
        profile: "custom",
        r: 3,
        questions: ["q1", "  ", "q2", "q3", "q4", "q5", "q6"],
      },
    }),
    ["deepseek", "kimi"],
    "咖啡机"
  );
  assert.equal(spec.profile, "custom");
  assert.deepEqual(spec.questions, ["q1", "q2", "q3", "q4", "q5"]);
  assert.equal(spec.questions.length, MAX_CUSTOM_QUESTIONS);
  assert.equal(spec.r, 3);
  assert.equal(spec.plannedCalls, 5 * 2 * 3);
});

test("custom 无题面时回落到单轮品牌提问（不产出空题面）", () => {
  const spec = resolveSamplingSpec(req({ sampling: { profile: "custom", questions: [] } }), ["deepseek"], null);
  assert.equal(spec.questions.length, 1);
  assert.ok(spec.questions[0].includes("问石"));
});

test("无可用引擎：spec 仍然返回，plannedCalls=0，不抛错", () => {
  const spec = resolveSamplingSpec(req({ sampling: { profile: "baseline" } }), [], "咖啡机");
  assert.equal(spec.engines.length, 0);
  assert.equal(spec.plannedCalls, 0);
});

test("isGateEligible：至少 2 条链路且 R>=2 才算具备核对条件", () => {
  const mk = (engines: string[], r: number) => ({ engines, r } as Parameters<typeof isGateEligible>[0]);
  assert.equal(isGateEligible(mk(["deepseek", "doubao"], 10)), true);
  assert.equal(isGateEligible(mk(["deepseek"], 10)), false);
  assert.equal(isGateEligible(mk(["deepseek", "doubao"], 1)), false);
});
