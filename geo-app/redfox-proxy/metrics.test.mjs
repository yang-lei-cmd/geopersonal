import test from "node:test";
import assert from "node:assert/strict";
import { buildSourceRows, classify, medianOf, aggregateBaseline } from "./metrics.mjs";

const r = (name, status, total, baselineStatus = "ok", baselineTotal = 1000) => ({ name, status, total, baselineStatus, baselineTotal });

test("sampled-only platforms never synthesize a 100% distribution", () => {
  const out = buildSourceRows([r("快手", "sampled", 10), r("微博", "sampled", 12)], null);
  assert.equal(out.shareAvailable, false);
  assert.ok(out.sources.every((s) => s.status === "sampled" && !s.includedInShare && s.share === 0));
  assert.equal(out.sources.reduce((a, s) => a + s.share, 0), 0);
});

test("density refuses sampled baselines: the row is excluded, never mixed into the denominator", () => {
  const out = buildSourceRows([r("B站", "ok", 100, "ok", 1000), r("抖音", "ok", 100, "sampled", 10)], { baselineTerm: "行业" });
  assert.equal(out.weightMode, "density");
  assert.deepEqual(out.baselineExcluded, ["抖音"]);
  const bySource = Object.fromEntries(out.sources.map((s) => [s.source, s]));
  assert.equal(bySource["B站"].includedInShare, true);
  assert.equal(bySource["B站"].share, 1);
  assert.equal(bySource["抖音"].includedInShare, false);
  assert.equal(bySource["抖音"].share, 0);
});

test("density falls back to log when no real baseline is available at all", () => {
  const out = buildSourceRows([r("B站", "ok", 100, "sampled", 10), r("抖音", "ok", 100, "error", 0)], { baselineTerm: "行业" });
  assert.equal(out.weightMode, "log");
  assert.deepEqual(out.sources.map((s) => s.share), [0.5, 0.5]);
  assert.ok(out.sources.every((s) => s.weightMode === "log"));
});

test("valid density uses real total baselines only", () => {
  const out = buildSourceRows([r("B站", "ok", 100, "ok", 1000), r("抖音", "ok", 100, "ok", 2000)], { baselineTerm: "行业" });
  assert.equal(out.weightMode, "density");
  assert.deepEqual(out.sources.map((s) => s.share), [0.667, 0.333]);
});

test("zero, sample and failure remain distinct", () => {
  const out = buildSourceRows([r("B站", "empty", 0), r("微博", "sampled", 0), r("抖音", "quota", 0), r("快手", "error", 0)], null);
  assert.deepEqual(out.sources.map((s) => s.status), ["empty", "sampled", "quota", "error"]);
  assert.equal(out.shareAvailable, false);
  assert.equal(out.sources[0].includedInShare, false);
});

test("sample success with missing list is protocol error, not zero", () => {
  assert.equal(classify({ code: 2000, data: {} }).status, "error");
  assert.equal(classify({ code: 2000, data: [] }).status, "empty");
  assert.equal(classify({ code: 2000, data: [1] }).status, "sampled");
});

test("medianOf ignores junk and never invents a zero baseline", () => {
  assert.equal(medianOf([3, 1, 2]), 2);
  assert.equal(medianOf([10, 20]), 15);
  assert.equal(medianOf([7]), 7);
  assert.equal(medianOf([]), null);
  assert.equal(medianOf([0, 0]), 0);
  assert.equal(medianOf([NaN, Infinity, undefined, "5", 4]), 4);
});

test("aggregateBaseline takes the median across terms and skips failed terms", () => {
  const out = aggregateBaseline([
    { term: "汽车", status: "ok", counts: { 抖音: 1000, B站: 300 } },
    { term: "新能源汽车", status: "ok", counts: { 抖音: 3000, B站: 500 } },
    { term: "轿车", status: "error", counts: {} },
  ]);
  assert.equal(out.counts["抖音"], 2000);
  assert.equal(out.counts["B站"], 400);
  assert.equal(out.coverage["抖音"], 2);
  assert.equal(out.termsOk, 2);
  assert.equal(out.termsTotal, 3);
});

test("aggregateBaseline ignores zero/negative and yields no baseline for a platform failed in every term", () => {
  const out = aggregateBaseline([
    { term: "a", status: "ok", counts: { 抖音: 0, 小红书: 50 } },
    { term: "b", status: "ok", counts: { 抖音: -3 } },
    { term: "c", status: "empty", counts: {} },
  ]);
  assert.equal(out.counts["抖音"], undefined);
  assert.equal(out.counts["小红书"], 50);
  assert.equal(out.coverage["小红书"], 1);
});

test("density stays honest when only some platforms have a median baseline", () => {
  const out = buildSourceRows(
    [
      { name: "B站", status: "ok", total: 400, baselineStatus: "ok", baselineTotal: 400 },
      { name: "抖音", status: "ok", total: 9000, baselineStatus: undefined, baselineTotal: 0 },
    ],
    { baselineTerm: "汽车" }
  );
  assert.equal(out.weightMode, "density");
  assert.deepEqual(out.baselineExcluded, ["抖音"]);
  const bili = out.sources.find((s) => s.source === "B站");
  assert.equal(bili.share, 1);
  const douyin = out.sources.find((s) => s.source === "抖音");
  assert.equal(douyin.includedInShare, false);
});
