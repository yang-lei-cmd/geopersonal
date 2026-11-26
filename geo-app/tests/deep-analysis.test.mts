import { test } from "node:test";
import assert from "node:assert/strict";

const {
  DEEP_QUESTIONS,
  DEEP_CELLS_TOTAL,
  selectDeepCells,
  renderDeepQuestion,
  parseJudgeVerdict,
  runDeepAnalysis,
} = await import("../lib/deep-analysis.ts");
const { INTENT_DIMS, SCENE_DIMS } = await import("../lib/types.ts");

const engine = { id: "deepseek", base: "http://engine.test/v1", model: "test-model", key: "test-key" };

const base = {
  brandName: "比亚迪",
  categoryTerm: "新能源汽车",
  engine,
  sampleMax: 3,
  callTimeoutMs: 5000,
  budgetMs: 60_000,
};

const ANSWER_SYSTEM_MARK = "中文问答助手";
const JUDGE_SYSTEM_MARK = "口径审核员";

/** 用 fetch mock 区分「答题」与「判定」两类调用 */
function serve(t, { answer, judge, onCall } = {}) {
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    const body = JSON.parse(String(init.body ?? "{}"));
    const system = String(body.messages?.[0]?.content ?? "");
    const user = String(body.messages?.[1]?.content ?? "");
    const kind = system.includes(JUDGE_SYSTEM_MARK) ? "judge" : system.includes(ANSWER_SYSTEM_MARK) ? "answer" : "other";
    onCall?.({ kind, user });
    const content = kind === "judge" ? judge(user) : answer(user);
    if (content instanceof Error) throw content;
    return new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
  });
}

test("frozen question set covers 5 intents x 7 scenes and never contains a brand placeholder", () => {
  assert.equal(DEEP_QUESTIONS.length, INTENT_DIMS.length);
  assert.equal(DEEP_CELLS_TOTAL, INTENT_DIMS.length * SCENE_DIMS.length);
  for (let r = 0; r < INTENT_DIMS.length; r++) {
    assert.equal(DEEP_QUESTIONS[r].length, SCENE_DIMS.length);
    for (const tpl of DEEP_QUESTIONS[r]) {
      assert.ok(tpl.includes("{cat}"), `模板缺少 {cat}: ${tpl}`);
      assert.equal(tpl.includes("{brand}"), false);
    }
  }
});

test("deterministic sampling spreads across every intent row and never duplicates", () => {
  const full = selectDeepCells(DEEP_CELLS_TOTAL);
  assert.equal(full.length, DEEP_CELLS_TOTAL);
  assert.equal(new Set(full.map((c) => `${c.row}:${c.col}`)).size, DEEP_CELLS_TOTAL);

  const ten = selectDeepCells(10);
  assert.equal(ten.length, 10);
  assert.equal(new Set(ten.map((c) => `${c.row}:${c.col}`)).size, 10);
  assert.deepEqual(new Set(ten.map((c) => c.row)), new Set([0, 1, 2, 3, 4]));
  // 不能只落在两列上：10 格应当扫到全部 7 个场景列
  assert.deepEqual(new Set(ten.map((c) => c.col)), new Set([0, 1, 2, 3, 4, 5, 6]));
  // 同一行内不许重复列（重复 = 白烧一次调用）
  for (let row = 0; row < INTENT_DIMS.length; row++) {
    const cols = ten.filter((c) => c.row === row).map((c) => c.col);
    assert.equal(new Set(cols).size, cols.length, `第 ${row} 行有重复列`);
  }
  // 同参数两次抽样必须完全一致（可复现，不随运行漂移）
  assert.deepEqual(selectDeepCells(10), ten);

  // 越界输入收敛到合法区间
  assert.equal(selectDeepCells(0).length, 1);
  assert.equal(selectDeepCells(Number.NaN).length, 10);
  assert.equal(selectDeepCells(999).length, DEEP_CELLS_TOTAL);
});

test("question rendering refuses to run without a category term", () => {
  assert.equal(renderDeepQuestion(0, 0, null), null);
  assert.equal(renderDeepQuestion(0, 0, "   "), null);
  assert.equal(renderDeepQuestion(0, 0, "新能源汽车"), "新能源汽车有哪些值得关注的品牌？");
  assert.equal(renderDeepQuestion(9, 9, "x"), null);
});

test("judge verdict parsing rejects anything it cannot prove", () => {
  assert.deepEqual(parseJudgeVerdict('{"aligned":1,"reason":"切题"}'), { aligned: 1, reason: "切题" });
  assert.deepEqual(parseJudgeVerdict('```json\n{"aligned":0,"reason":"拒答"}\n```'), { aligned: 0, reason: "拒答" });
  assert.deepEqual(parseJudgeVerdict('{"aligned":"0","reason":""}'), { aligned: 0, reason: "" });
  assert.equal(parseJudgeVerdict('{"aligned":2}'), null);
  assert.equal(parseJudgeVerdict("aligned: 1"), null);
  assert.equal(parseJudgeVerdict(""), null);
});

test("deep analysis fills measured cells and leaves the rest null", async (t) => {
  const calls = [];
  serve(t, {
    answer: () => "新能源汽车里，比亚迪、特斯拉、蔚来讨论度都比较高。",
    judge: () => '{"aligned":1,"reason":"切题"}',
    onCall: (c) => calls.push(c.kind),
  });
  const out = await runDeepAnalysis(base);
  const targets = selectDeepCells(3);
  assert.equal(out.deepMeta.asked, 3);
  assert.equal(out.deepMeta.planned, 3);
  assert.equal(out.deepMeta.judged, 3);
  assert.equal(out.deepMeta.aligned, 3);
  assert.equal(out.semanticAlignment, 1);
  assert.equal(out.intentCoverage.length, INTENT_DIMS.length);
  // 抽到的格子 = 1（回答里出现品牌文本），其余保持 null
  let filled = 0;
  for (let r = 0; r < INTENT_DIMS.length; r++) {
    for (let c = 0; c < SCENE_DIMS.length; c++) {
      const v = out.intentCoverage[r][c];
      if (v === null) continue;
      filled++;
      const hit = targets.some((x) => x.row === r && x.col === c);
      assert.ok(hit, `未抽样格子被填值 ${r}:${c}`);
      assert.equal(v, 1);
    }
  }
  assert.equal(filled, targets.length);
  assert.equal(out.deepProbes.length, 3);
  assert.ok(out.deepProbes.every((p) => p.brandMentioned && p.aligned === 1 && p.excerpt.length <= 160));
  assert.equal(calls.filter((k) => k === "answer").length, 3);
  assert.equal(calls.filter((k) => k === "judge").length, 3);
  assert.ok(out.measurementLimits.some((x) => x.includes("确定性抽样")));
});

test("an answer without the brand is a measured 0, not a missing cell", async (t) => {
  serve(t, { answer: () => "这类产品建议多对比几家，注意续航与保值率。", judge: () => '{"aligned":1}' });
  const out = await runDeepAnalysis({ ...base, sampleMax: 2 });
  const targets = selectDeepCells(2);
  for (const { row, col } of targets) assert.equal(out.intentCoverage[row][col], 0);
  assert.equal(out.semanticAlignment, 1);
  assert.equal(out.deepProbes.every((p) => p.brandMentioned === false), true);
});

test("unparsable judge output drops from the alignment denominator instead of guessing", async (t) => {
  serve(t, { answer: () => "比亚迪在这个价位讨论度很高。", judge: () => "我觉得还行" });
  const out = await runDeepAnalysis({ ...base, sampleMax: 2 });
  assert.equal(out.deepMeta.judged, 0);
  assert.equal(out.deepMeta.aligned, 0);
  assert.equal(out.semanticAlignment, null);
  assert.equal(out.deepProbes.every((p) => p.aligned === null), true);
});

test("engine failures leave cells null and say so", async (t) => {
  serve(t, {
    answer: () => new Error("boom"),
    judge: () => '{"aligned":1}',
  });
  const out = await runDeepAnalysis({ ...base, sampleMax: 3 });
  assert.equal(out.deepMeta.asked, 0);
  assert.equal(out.semanticAlignment, null);
  for (let r = 0; r < INTENT_DIMS.length; r++) {
    for (let c = 0; c < SCENE_DIMS.length; c++) assert.equal(out.intentCoverage[r][c], null);
  }
  assert.ok(out.warnings.some((w) => w.includes("调用失败")));
});

test("missing category term or engine skips the run with a reason, never a fake matrix", async (t) => {
  serve(t, { answer: () => "比亚迪", judge: () => '{"aligned":1}' });

  const noCategory = await runDeepAnalysis({ ...base, categoryTerm: null });
  assert.equal(noCategory.semanticAlignment, null);
  assert.equal(noCategory.deepMeta.planned, 0);
  assert.ok(noCategory.deepMeta.skippedReason?.includes("品类词"));
  assert.ok(noCategory.warnings.some((w) => w.includes("品类词")));

  const noEngine = await runDeepAnalysis({ ...base, engine: null });
  assert.equal(noEngine.semanticAlignment, null);
  assert.ok(noEngine.deepMeta.skippedReason?.includes("引擎凭证"));

  for (const out of [noCategory, noEngine]) {
    for (let r = 0; r < INTENT_DIMS.length; r++) {
      for (let c = 0; c < SCENE_DIMS.length; c++) assert.equal(out.intentCoverage[r][c], null);
    }
  }
});

test("budget exhaustion stops early and marks the run truncated", async (t) => {
  serve(t, { answer: () => "比亚迪", judge: () => '{"aligned":1}' });
  const out = await runDeepAnalysis({ ...base, sampleMax: 10, budgetMs: 0 });
  assert.equal(out.deepMeta.truncated, true);
  assert.ok(out.deepMeta.asked < 10, `预算耗尽后仍问了 ${out.deepMeta.asked} 题`);
  assert.ok(out.warnings.some((w) => w.includes("时间上限")));
});
