// ============================================================
// 交付闸口
//
// 一份 GEO 报告最贵的错误不是数值偏低，而是**换了问法/换了引擎就翻盘的结论被当成事实交出去**。
// 闸口就是拦这个。但「怎么比」决定了它拦得对不对——
//
// 2026-11-27 口径修正（依据 SOP v1.4 说明②）：
//   SOP 的交叉核对是「两路 DeepSeek 链路（各 R=10）」，即**同一家引擎的两批样本**。
//   它控制的是厂商变量，测的是采样稳定性：同一家重跑两次都说不一致，那结论就是噪声。
//
//   旧版比的是两家不同厂商（DeepSeek vs GLM），把「厂商差异」当成「不稳定」判掉了——
//   实测同引擎基线 0.333、跨厂商 0.112，差 3 倍，用同一把尺子量两种东西是错的。
//   所以：**闸口只判同引擎双组**；跨厂商重合度作为探索指标(exploratory)保留，不参与判定。
//
// 三条判据（都可复算，都有默认阈值）：
//   1) 有效样本数够不够（默认 ≥4 条回答）；
//   2) 至少一家引擎能给出两组各 ≥2 条有效回答，且这些回答来自 ≥2 个不同轮次
//      （只跑 1 轮时「两组」只是不同题面，不能当重跑证据）；
//   3) 主引擎 A/B 两组的证据 Jaccard ≥ minJaccard，且提及率差 ≤ maxDelta。
//
// 2026-11-28 口径修正（样本量对等）：
//   A/B 原来按「奇数轮 = A / 偶数轮 = B」分，轮次为奇数时两组样本量会差一倍
//   （实测 4 题 × 3 轮 = A 8 / B 4）。Jaccard 比集合：成员多的一组多带进「只有它见过」
//   的内容，交集不变、并集被撑大，同一份内容也会被算成「两批不一致」。
//   现在采集侧按题面分层、把每一轮的样本对半分给两组（sampling.gateGroupForSlot），
//   4 题 × 3 轮 = 6/6，4 题 × 2 轮 = 4/4。正常流程下两组等量；只有「题数 × 轮次」为奇数
//   或旧工件用奇偶轮分组时才可能等不了量，此时 reason 里会明写「两组样本量不等…Jaccard 会被压低」。
// ============================================================
import { engineName } from "../engines";
import { evidenceSet, jaccard } from "../stats/jaccard";
import type { EngineId, EngineRate, GateVerdict, RateStat, SampleCell } from "../types";

export const DEFAULT_THRESHOLDS = { minJaccard: 0.15, maxDelta: 0.35 } as const;
export const DEFAULT_MIN_VALID = 4;
/** 一条链路至少要有这么多条有效回答，才配参与交叉校验 */
const MIN_CHAIN_ANSWERS = 2;

export interface GateInput {
  cells: readonly SampleCell[];
  byEngine: readonly EngineRate[];
  mentionRate: RateStat;
  thresholds?: { minJaccard?: number; maxDelta?: number };
  minValid?: number;
}

/** 分组：优先读落盘的 group；旧工件没有该字段时按轮次奇偶回退推导（旧采集口径） */
function groupOf(cell: SampleCell): "A" | "B" {
  return cell.group ?? (cell.round % 2 === 1 ? "A" : "B");
}

function groupRate(cells: readonly SampleCell[]): { p: number | null; n: number } {
  const n = cells.length;
  if (n === 0) return { p: null, n: 0 };
  return { p: cells.filter((cell) => cell.brandMentioned).length / n, n };
}

function answersOf(cells: readonly SampleCell[]): string[] {
  return cells.map((cell) => cell.answer);
}

/** 跨厂商重合度：只作探索参考，不参与闸口判定 */
function buildExploratory(
  buckets: Map<EngineId, { A: SampleCell[]; B: SampleCell[] }>,
): GateVerdict["exploratory"] {
  const ids = [...buckets.keys()];
  if (ids.length < 2) return null;
  const pairs: Array<{ a: EngineId; b: EngineId; jaccard: number }> = [];
  for (let i = 0; i < ids.length; i += 1) {
    for (let j = i + 1; j < ids.length; j += 1) {
      const left = buckets.get(ids[i])!;
      const right = buckets.get(ids[j])!;
      pairs.push({
        a: ids[i],
        b: ids[j],
        jaccard: jaccard(evidenceSet(answersOf([...left.A, ...left.B])), evidenceSet(answersOf([...right.A, ...right.B]))),
      });
    }
  }
  return { pairs };
}

const round4 = (value: number): number => Math.round(value * 1e4) / 1e4;

/**
 * 两组样本量不等时必须在理由里写清楚，不允许静默。
 *
 * Jaccard 是集合比：多出来的那些格子里若含「另一组没见过的内容」，并集被撑大、交集不变，
 * 相似度就会被机械压低——读报告的人只会看到「两批说法不重合」，却不知道那是取样量差异。
 * 采集侧已经按题面分层把每轮对半分（见 sampling.gateGroupForSlot），正常情况下两组等量；
 * 这里兜的是「题数 × 轮次为奇数」和「旧工件用奇偶轮分组」这两种确实等不了量的情况。
 */
function imbalanceNotice(a: number, b: number): string | null {
  if (a === b) return null;
  return `两组样本量不等（A ${a} 条 / B ${b} 条），Jaccard 会被压低：多出来的一侧带进了另一侧没机会看到的内容，这部分差异来自取样量，不是答案不稳定。`;
}

export function evaluateGate(input: GateInput): GateVerdict {
  const thresholds = {
    minJaccard: input.thresholds?.minJaccard ?? DEFAULT_THRESHOLDS.minJaccard,
    maxDelta: input.thresholds?.maxDelta ?? DEFAULT_THRESHOLDS.maxDelta,
  };
  const minValid = input.minValid ?? DEFAULT_MIN_VALID;

  const okCells = input.cells.filter((cell) => cell.status === "ok");
  const base: GateVerdict = {
    status: "skipped",
    mode: "same_engine",
    reason: "",
    thresholds,
    chains: [],
    primaryEngine: null,
    groups: null,
    jaccard: null,
    mentionDelta: null,
    exploratory: null,
  };

  if (okCells.length < minValid) {
    return {
      ...base,
      reason: `有效回答只有 ${okCells.length} 条，低于闸口要求的 ${minValid} 条：样本太薄，任何百分比都不可外推。`,
    };
  }

  // ---------- 按引擎拆 A / B 两组 ----------
  const buckets = new Map<EngineId, { A: SampleCell[]; B: SampleCell[] }>();
  for (const cell of okCells) {
    const bucket = buckets.get(cell.engine) ?? { A: [], B: [] };
    bucket[groupOf(cell)].push(cell);
    buckets.set(cell.engine, bucket);
  }

  // ---------- 选主引擎：两组里较小的那组越大越有资格 ----------
  let primary: EngineId | null = null;
  let primaryPairs = 0;
  for (const [engine, bucket] of buckets) {
    const pairs = Math.min(bucket.A.length, bucket.B.length);
    if (pairs > primaryPairs) {
      primaryPairs = pairs;
      primary = engine;
    }
  }

  const exploratory = buildExploratory(buckets);

  if (!primary || primaryPairs < MIN_CHAIN_ANSWERS) {
    const detail = primary
      ? `最多的是 ${engineName(primary)}（A ${buckets.get(primary)!.A.length} 条 / B ${buckets.get(primary)!.B.length} 条）`
      : "没有任何引擎产出有效回答";
    return {
      ...base,
      exploratory,
      reason: `没有一家引擎能提供两组各 ≥${MIN_CHAIN_ANSWERS} 条有效回答（${detail}）：同引擎交叉核对要求每个题面至少跑 2 轮，本次轮次不够，闸口不执行。`,
    };
  }

  // ---------- 主引擎 A vs B ----------
  const bucket = buckets.get(primary)!;
  const name = engineName(primary);

  // 轮次下限（独立于「两组各 ≥2 条」再守一道）：分组改成「题内按轮次交替」之后，
  // 只跑 1 轮也可能凑出两组各 ≥2 条（4 题时 A 2 / B 2），但那两组是**不同题面**，
  // 比出来的是题面差异、不是「同一题面重跑」的稳定性。所以要求主引擎样本来自 ≥2 个轮次。
  const roundsSeen = [...new Set([...bucket.A, ...bucket.B].map((cell) => cell.round))].sort((left, right) => left - right);
  if (roundsSeen.length < 2) {
    return {
      ...base,
      exploratory,
      reason: `${name} 的 A/B 两组都来自同一轮（第 ${roundsSeen[0] ?? 1} 轮）：闸口比的是「同一题面重跑一次」的一致性，只跑 1 轮时两组只是不同题面，不能当作重跑证据——把轮次提到 ≥2 再判。`,
    };
  }

  // 样本量不等时不允许静默：理由开头先说清「Jaccard 被压低、差异来自取样量」，再讲结论。
  const notice = imbalanceNotice(bucket.A.length, bucket.B.length);
  const withNotice = (text: string): string => (notice ? `${notice}${text}` : text);

  const rateA = groupRate(bucket.A);
  const rateB = groupRate(bucket.B);
  const jaccardValue = jaccard(evidenceSet(answersOf(bucket.A)), evidenceSet(answersOf(bucket.B)));
  const delta = round4(Math.abs((rateA.p ?? 0) - (rateB.p ?? 0)));

  const verdict: GateVerdict = {
    status: "passed",
    mode: "same_engine",
    reason: withNotice(
      `${name} 的 A/B 两批样本证据重合度 ${jaccardValue.toFixed(3)}（阈值 ${thresholds.minJaccard}），提及率差 ${(delta * 100).toFixed(1)} 个百分点（上限 ${(thresholds.maxDelta * 100).toFixed(0)}）：同一家引擎重跑稳定，可以作共识外推。`,
    ),
    thresholds,
    chains: [primary, primary],
    primaryEngine: primary,
    groups: { a: bucket.A.length, b: bucket.B.length },
    jaccard: jaccardValue,
    mentionDelta: delta,
    exploratory,
  };

  if (jaccardValue < thresholds.minJaccard) {
    return {
      ...verdict,
      status: "rejected",
      reason: withNotice(
        `${name} 的两批样本说法几乎不重合（Jaccard ${jaccardValue.toFixed(3)} < ${thresholds.minJaccard}）：同一家引擎重跑都不稳，这批结论不能外推——先查温度、模型版本与限流，再决定要不要补采。`,
      ),
    };
  }

  if (delta > thresholds.maxDelta) {
    return {
      ...verdict,
      status: "rejected",
      reason: withNotice(
        `${name} 两批样本的提及率相差 ${(delta * 100).toFixed(1)} 个百分点（上限 ${(thresholds.maxDelta * 100).toFixed(0)}）：同一家引擎重跑都能差这么多，说明结论强依赖采样时刻，不能合并成一个数字。`,
      ),
    };
  }

  return verdict;
}
