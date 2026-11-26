// ============================================================
// lib/stages/gate.ts 单测：三种结论（passed / rejected / skipped）与阈值覆盖
//
// 关键口径：skipped ≠ passed。没做核对就写「通过」= 把「没测」卖成「测了没问题」。
// ============================================================
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";

const { evaluateGate, gateThresholds, maxGateAttempts } = await import("../lib/stages/gate.ts");

const ENV_KEYS = ["GEO_GATE_MIN_JACCARD", "GEO_GATE_MAX_DELTA", "GEO_GATE_MAX_ATTEMPTS"] as const;
const saved = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

function rate(p: number | null, n = 10) {
  return { p, n, ci95: p === null ? null : [Math.max(0, p - 0.1), Math.min(1, p + 0.1)] };
}

function stats(over: Record<string, unknown> = {}) {
  return {
    mentionRate: rate(0.5, 20),
    byEngine: { deepseek: rate(0.5), doubao: rate(0.5) },
    jaccard: 0.8,
    jaccardInput: { aCount: 5, bCount: 5, inter: 4, union: 5 },
    sourceDomains: { deepseek: ["a.com"], doubao: ["a.com"] },
    chains: ["deepseek", "doubao"],
    ...over,
  } as Parameters<typeof evaluateGate>[0]["stats"];
}

test("默认阈值：jaccard 0.6、delta 0.15、最多 2 轮", () => {
  delete process.env.GEO_GATE_MIN_JACCARD;
  delete process.env.GEO_GATE_MAX_DELTA;
  delete process.env.GEO_GATE_MAX_ATTEMPTS;
  assert.deepEqual(gateThresholds(), { minJaccard: 0.6, maxDelta: 0.15 });
  assert.equal(maxGateAttempts(), 2);
});

test("只有一条链路 → skipped（不是 passed）", () => {
  const verdict = evaluateGate({ stats: stats({ chains: ["deepseek"], byEngine: { deepseek: rate(0.5) } }), attempts: 1 });
  assert.equal(verdict.status, "skipped");
  assert.equal(verdict.delta, null);
  assert.match(verdict.reason, /一条链路/);
});

test("引用重合度不可比（jaccard=null）→ skipped，并把可测的那项（提及率差）说清楚", () => {
  const verdict = evaluateGate({ stats: stats({ jaccard: null }), attempts: 1 });
  assert.equal(verdict.status, "skipped");
  assert.match(verdict.reason, /不可比/);
  assert.match(verdict.reason, /不是通过/);
});

test("某条链路无有效回答（p=null）→ skipped", () => {
  const verdict = evaluateGate({
    stats: stats({ byEngine: { deepseek: rate(0.5), doubao: rate(null, 0) } }),
    attempts: 1,
  });
  assert.equal(verdict.status, "skipped");
  assert.match(verdict.reason, /有效回答/);
});

test("Jaccard 与差值都达标 → passed，并回报 delta", () => {
  const verdict = evaluateGate({ stats: stats(), attempts: 1 });
  assert.equal(verdict.status, "passed");
  assert.ok(verdict.delta !== null && Math.abs(verdict.delta) < 1e-9);
  assert.match(verdict.reason, /两条链路一致/);
});

test("Jaccard 不达标 → rejected，且提示需退回补采（轮次未用尽）", () => {
  const verdict = evaluateGate({ stats: stats({ jaccard: 0.2 }), attempts: 1 });
  assert.equal(verdict.status, "rejected");
  assert.match(verdict.reason, /需退回补采/);
});

test("提及率差超过上限 → rejected（即使 Jaccard 达标）", () => {
  const verdict = evaluateGate({
    stats: stats({ byEngine: { deepseek: rate(0.9), doubao: rate(0.3) } }),
    attempts: 1,
  });
  assert.equal(verdict.status, "rejected");
  assert.ok(verdict.delta !== null && Math.abs(verdict.delta - 0.6) < 1e-9);
});

test("补采轮次用尽 → rejected，文案改成「已用尽」", () => {
  // roundsLeft = maxGateAttempts - (attempts - 1)；默认上限 2，attempts=3 时轮次已用尽
  const verdict = evaluateGate({ stats: stats({ jaccard: 0.2 }), attempts: 3 });
  assert.equal(verdict.status, "rejected");
  assert.match(verdict.reason, /已用尽/);
});

test("env 可覆盖阈值与轮次上限；非法值回落默认", () => {
  process.env.GEO_GATE_MIN_JACCARD = "0.9";
  process.env.GEO_GATE_MAX_DELTA = "0.05";
  process.env.GEO_GATE_MAX_ATTEMPTS = "3";
  assert.deepEqual(gateThresholds(), { minJaccard: 0.9, maxDelta: 0.05 });
  assert.equal(maxGateAttempts(), 3);

  // 0.8 的 Jaccard 在 0.9 阈值下应被判负
  assert.equal(evaluateGate({ stats: stats(), attempts: 1 }).status, "rejected");

  process.env.GEO_GATE_MIN_JACCARD = "abc";
  process.env.GEO_GATE_MAX_DELTA = "-1";
  process.env.GEO_GATE_MAX_ATTEMPTS = "99";
  assert.deepEqual(gateThresholds(), { minJaccard: 0.6, maxDelta: 0.15 });
  assert.equal(maxGateAttempts(), 2);
});
