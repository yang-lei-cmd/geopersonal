// ============================================================
// SOP 第 5 步：跨平台验证闸口
//
// 判据（默认值可在 env 覆盖）：
//   jaccard >= 0.6  且  |p_A - p_B| <= 0.15
//
// 三种结论，绝不含糊：
//   passed   两条链路都跑够、Jaccard 与差值都在阈值内
//   rejected 跑了但没过，且退回次数已用尽
//   skipped  根本不具备核对条件（单链路 / 采样太浅 / 域名集合为空）
//
// 关键原则：skipped 不是 passed。没做核对就写「通过」，
// 等于把「没测」卖成「测了没问题」——这是要防的第一件事。
// ============================================================
import { GateVerdict, StatsArtifact } from "../types";

export const DEFAULT_MIN_JACCARD = 0.6;
export const DEFAULT_MAX_DELTA = 0.15;
export const DEFAULT_MAX_ATTEMPTS = 2;

function boundedFloat(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n) || n < min || n > max) return fallback;
  return n;
}

export function gateThresholds(): { minJaccard: number; maxDelta: number } {
  return {
    minJaccard: boundedFloat(process.env.GEO_GATE_MIN_JACCARD, DEFAULT_MIN_JACCARD, 0, 1),
    maxDelta: boundedFloat(process.env.GEO_GATE_MAX_DELTA, DEFAULT_MAX_DELTA, 0, 1),
  };
}

export function maxGateAttempts(): number {
  const n = Number(process.env.GEO_GATE_MAX_ATTEMPTS);
  if (!Number.isFinite(n) || n < 0 || n > 5) return DEFAULT_MAX_ATTEMPTS;
  return Math.floor(n);
}

export interface GateInput {
  stats: StatsArtifact;
  /** 已用掉的采集轮次（首轮为 1） */
  attempts: number;
}

export function evaluateGate(input: GateInput): GateVerdict {
  const thresholds = gateThresholds();
  const { stats, attempts } = input;
  const base = { jaccard: stats.jaccard, thresholds, attempts };

  if (stats.chains.length < 2) {
    return {
      ...base,
      status: "skipped",
      delta: null,
      reason: "只有一条链路有有效回答，未做一致性核对（不是通过）",
    };
  }

  const [a, b] = stats.chains;
  const pa = stats.byEngine[a]?.p ?? null;
  const pb = stats.byEngine[b]?.p ?? null;
  const delta = pa === null || pb === null ? null : Math.abs(pa - pb);

  if (stats.jaccard === null) {
    // 区分两种「没测到」：两侧都没给引用 vs 只有一侧给了。
    // 后者要顺带给出台阶上唯一能核对的那一项（提及率差），否则读者只看到「未做」却不知道差多少。
    const sideNote =
      delta === null
        ? "至少一条链路没有有效回答"
        : `引用重合度不可比（一侧链路没有给出引用），提及率差 ${(delta * 100).toFixed(1)}pp（上限 ${(thresholds.maxDelta * 100).toFixed(0)}pp）`;
    return {
      ...base,
      status: "skipped",
      delta,
      reason: `${sideNote}，未做一致性核对（不是通过）`,
    };
  }

  if (delta === null) {
    return {
      ...base,
      status: "skipped",
      delta,
      reason: "至少一条链路没有有效回答，未做一致性核对",
    };
  }

  const pass = stats.jaccard >= thresholds.minJaccard && delta <= thresholds.maxDelta;
  if (pass) {
    return {
      ...base,
      status: "passed",
      delta,
      reason: `两条链路一致：Jaccard ${stats.jaccard.toFixed(2)} ≥ ${thresholds.minJaccard}，提及率差 ${(delta * 100).toFixed(1)}pp ≤ ${(thresholds.maxDelta * 100).toFixed(0)}pp`,
    };
  }

  const roundsLeft = maxGateAttempts() - (attempts - 1);
  if (roundsLeft > 0) {
    return {
      ...base,
      status: "rejected",
      delta,
      reason: `两条链路不一致：Jaccard ${stats.jaccard.toFixed(2)}（阈值 ${thresholds.minJaccard}），提及率差 ${(delta * 100).toFixed(1)}pp（上限 ${(thresholds.maxDelta * 100).toFixed(0)}pp）；建议人工复测确认`,
    };
  }

  return {
    ...base,
    status: "rejected",
    delta,
    reason: `已用尽 ${attempts} 轮补采仍不一致（Jaccard ${stats.jaccard.toFixed(2)}，提及率差 ${(delta * 100).toFixed(1)}pp），交付件按「未通过一致性核对」标注`,
  };
}
