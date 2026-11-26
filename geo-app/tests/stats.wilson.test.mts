// ============================================================
// lib/stats/wilson.ts 单测：口径基准 + 边界/非法输入
//
// 基准值来自 .spec-workflow/geo-app-quality/sop-pipeline-design.md §6.2 的自检清单。
// 注意：文档里「p=1,n=100 → [0.9637, 1]」与 §6.2 公式实算不符（实算 0.9630065018），
//       本文件断言的是公式结果 [0.963, 1]，偏差已如实记入交付报告，未改公式凑文档。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";

const { rateStat, wilsonInterval, Z_95 } = await import("../lib/stats/wilson.ts");

/** 断言数值已四舍五入到 4 位小数（容忍十进制转二进制的浮点尾差） */
function assertFourDecimals(value: number, label: string): void {
  assert.ok(
    Math.abs(value * 1e4 - Math.round(value * 1e4)) < 1e-6,
    `${label} 应四舍五入到 4 位小数，实际：${String(value)}`
  );
}

test("基准：z 缺省值为 1.959963985", () => {
  assert.equal(Z_95, 1.959963985);
  assert.deepEqual(wilsonInterval(5, 10), wilsonInterval(5, 10, 1.959963985));
});

test("基准 1：rateStat(5,10) → p=0.5，ci95=[0.2366, 0.7634]", () => {
  const stat = rateStat(5, 10);
  assert.equal(stat.p, 0.5);
  assert.equal(stat.n, 10);
  assert.deepEqual(stat.ci95, [0.2366, 0.7634]);
});

test("基准 2：rateStat(0,10) → p=0，ci95=[0, 0.2775]", () => {
  const stat = rateStat(0, 10);
  assert.equal(stat.p, 0);
  assert.equal(stat.n, 10);
  assert.deepEqual(stat.ci95, [0, 0.2775]);
});

test("基准 3：rateStat(100,100) → p=1，ci95=[0.963, 1]（文档写 0.9637，实算 0.9630065）", () => {
  const stat = rateStat(100, 100);
  assert.equal(stat.p, 1);
  assert.equal(stat.n, 100);

  // 按 §6.2 公式：center=(1+z²/200)/(1+z²/100)、half=z*sqrt(z²/40000)/(1+z²/100)
  // → lower = 0.9630065017762940，四舍五入到 4 位为 0.963。
  // 若断言文档里的 0.9637，会与公式结果冲突（差额 0.0007，不是浮点噪声），
  // 此处如实断言公式结果，不改公式去凑文档。
  const ci = stat.ci95;
  assert.ok(ci !== null, "n=100 时 ci95 不应为 null");
  assert.equal(ci[0], 0.963);
  assert.equal(ci[1], 1);
});

test("基准 4：rateStat(0,0) → p=null、n=0、ci95=null（不用 0 代替）", () => {
  const stat = rateStat(0, 0);
  assert.equal(stat.p, null);
  assert.equal(stat.n, 0);
  assert.equal(stat.ci95, null);

  // wilsonInterval 在 n=0 时同样返回 null，而不是 [0,0]
  assert.equal(wilsonInterval(0, 0), null);
});

test("基准 5：n=1..30 全枚举——区间包含 p 且 0<=lower<=upper<=1，且均为 4 位小数", () => {
  for (let n = 1; n <= 30; n += 1) {
    for (let successes = 0; successes <= n; successes += 1) {
      const stat = rateStat(successes, n);
      const label = `rateStat(${successes},${n})`;

      if (stat.p === null || stat.ci95 === null) {
        throw new Error(`${label}：n>0 时 p/ci95 不应为 null`);
      }

      const p = stat.p;
      const [lower, upper] = stat.ci95;

      assert.ok(lower <= p, `${label}：下界应 <= p（${lower} <= ${p}）`);
      assert.ok(p <= upper, `${label}：上界应 >= p（${p} <= ${upper}）`);
      assert.ok(0 <= lower, `${label}：下界应 >= 0（实际 ${lower}）`);
      assert.ok(lower <= upper, `${label}：下界应 <= 上界（${lower} <= ${upper}）`);
      assert.ok(upper <= 1, `${label}：上界应 <= 1（实际 ${upper}）`);

      assertFourDecimals(p, `${label}.p`);
      assertFourDecimals(lower, `${label}.ci95[0]`);
      assertFourDecimals(upper, `${label}.ci95[1]`);
    }
  }
});

test("基准 6：wilsonInterval(3,10) 与 rateStat(3,10).ci95 完全一致", () => {
  const interval = wilsonInterval(3, 10);
  assert.deepEqual(interval, rateStat(3, 10).ci95);
  assert.deepEqual(interval, [0.1078, 0.6032]);
});

test("基准 7：非法输入一律抛 TypeError（不静默纠正）", () => {
  assert.throws(() => wilsonInterval(-1, 10), TypeError);
  assert.throws(() => wilsonInterval(11, 10), TypeError);
  assert.throws(() => wilsonInterval(1.5, 10), TypeError);
  assert.throws(() => wilsonInterval(1, NaN), TypeError);

  // 同一套校验在 rateStat 入口也要生效
  assert.throws(() => rateStat(-1, 10), TypeError);
  assert.throws(() => rateStat(11, 10), TypeError);
  assert.throws(() => rateStat(1, 1.5), TypeError);
  assert.throws(() => rateStat(1, Infinity), TypeError);
});

test("边界：successes=0 与 successes=n 时区间端点贴边且不越界", () => {
  assert.deepEqual(wilsonInterval(0, 1), [0, 0.7935]);
  assert.deepEqual(wilsonInterval(1, 1), [0.2065, 1]);
});
