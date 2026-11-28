// ============================================================
// Wilson 区间
//
// 为什么不用「k/n ± 1.96·sqrt(p(1-p)/n)」（Wald）：样本小的时候它会给出负数下界，
// 而 GEO 诊断恰恰是小样本——5 题 × 2 轮 = 10 个回答很常见。n=5、k=5 时 Wald 区间是
// [1.0, 1.0]，等于告诉客户「确定 100%」，这是假精确。
//
// Wilson 在 k=0 和 k=n 时仍然给出不对称的合理区间，且 n 越小越宽——这正是我们要的诚实。
// n=0 时 p 与 ci95 一律 null：**未测就是未测**，不是 0%。
// ============================================================
import type { RateStat } from "../types";

/** 95% 双侧标准正态分位数 */
export const Z_95 = 1.959963984540054;

function round4(value: number): number {
  return Math.round(value * 1e4) / 1e4;
}

/**
 * 成功率的点估计 + Wilson 95% 区间。
 * @param successes 命中数
 * @param n 分母（有效样本数）
 */
export function rateStat(successes: number, n: number, z: number = Z_95): RateStat {
  if (!Number.isFinite(n) || n <= 0) return { p: null, n: 0, ci95: null };
  const k = Math.min(Math.max(0, successes), n);
  const p = k / n;

  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const spread = (z * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n))) / denom;

  return {
    p: round4(p),
    n,
    ci95: [round4(Math.max(0, center - spread)), round4(Math.min(1, center + spread))],
  };
}

/** 百分比展示：「23.1%（n=13，95% CI 8.2%–50.3%）」；未测时返回 null 由调用方决定文案 */
export function formatRate(stat: RateStat): string {
  if (stat.p === null || !stat.ci95) return "未测";
  const pct = (value: number): string => `${(value * 100).toFixed(1)}%`;
  return `${pct(stat.p)}（n=${stat.n}，95% CI ${pct(stat.ci95[0])}–${pct(stat.ci95[1])}）`;
}
