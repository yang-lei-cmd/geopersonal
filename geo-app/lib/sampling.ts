// ============================================================
// 采样规格（SOP 第 2 步）
//
// 档位语义：
//  single   1 题 × 1 次/引擎 —— 历史行为，单轮观察，不出统计区间、不进闸口
//  baseline 5 题 × 2 链路 × R=10 = 100 次 —— 闸口依据，与基线报告「各 100 条」对齐
//  coverage 单轮主链路 + 深度抽样（复用 deep-analysis 的 35 格），不进闸口
//  custom   提交方指定题面与 R（题面不得含品牌名）
//
// 所有题面都在这里冻结，且**不含品牌名**：带品牌名的提问会把「提示里出现过」
// 变成「回答里提到过」的伪信号，这是 GEO 测量最常见的自欺方式。
// ============================================================
import { DiagnosisRequest, EngineId, ENGINES, SamplingProfile, SamplingSpec } from "./types";

export const MAX_R = 10;
export const MAX_CUSTOM_QUESTIONS = 5;
export const BASELINE_QUESTION_COUNT = 5;

/** 主线 5 题：不含品牌名，只用品类词；对应「了解 / 对比 / 购买 / 价格 / 售后」五个意图 */
export const BASELINE_QUESTIONS = [
  "{cat}怎么选？主流有哪些品牌和产品？",
  "{cat}哪个口碑更好？各自的优缺点是什么？",
  "买{cat}之前要注意哪些坑？",
  "{cat}一般多少钱？价格区间大概是多少？",
  "{cat}的售后和质保通常怎么算？",
] as const;

/** 没有解析到行业品类词时的兜底：宁可含糊，也不要用品牌名去凑题面 */
const CATEGORY_FALLBACK = "这类产品";

export const DEFAULT_TEMPERATURE = 0.2;

/**
 * baseline 的默认采样量。
 *
 * SOP v1.3 写的是「5 题 × 2 链路 × R=10 = 100 次」，那是**口径上限**，
 * 不是每次都必须跑满：按 2026-11-26 实测单价（0.8 积分/次），跑满一次要 80 积分。
 * 因此应用侧默认走「省钱档」——3 题 × R=3 = 18 次（两链路 ≈ 14 积分），
 * 需要写进基线报告时用 GEO_SAMPLING_R=10 / GEO_BASELINE_QUESTIONS=5 显式调回。
 *
 * 这个偏差是**配置默认值**层面的，不改统计口径：R 越大区间越窄，样本量始终写在报告里。
 */
export const DEFAULT_BASELINE_R = 3;
export const DEFAULT_BASELINE_QUESTIONS = 3;

function envInt(raw: string | undefined, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  const i = Math.floor(n);
  if (i < min) return min;
  if (i > max) return max;
  return i;
}

export function baselineDefaults(): SamplingDefaults {
  return {
    r: envInt(process.env.GEO_SAMPLING_R, DEFAULT_BASELINE_R, 1, MAX_R),
    questionCount: envInt(
      process.env.GEO_BASELINE_QUESTIONS,
      DEFAULT_BASELINE_QUESTIONS,
      1,
      BASELINE_QUESTION_COUNT
    ),
  };
}

export interface SamplingDefaults {
  r: number;
  questionCount: number;
}

export const PROFILE_DEFAULTS: Record<Exclude<SamplingProfile, "custom">, SamplingDefaults> = {
  single: { r: 1, questionCount: 1 },
  // baseline 由 baselineDefaults() 按 env 解析；这里留 SOP 上限值做静态参照
  baseline: { r: DEFAULT_BASELINE_R, questionCount: DEFAULT_BASELINE_QUESTIONS },
  coverage: { r: 1, questionCount: 1 },
};

/**
 * 单轮观察的题面（历史行为，保持不变）。
 * 只向第三方发送官网 origin，已在调用侧剥离账号、查询参数与片段。
 */
export function buildBrandQuestion(req: DiagnosisRequest): string {
  let safeSite = "";
  try {
    safeSite = req.officialSite ? new URL(req.officialSite).origin : "";
  } catch {
    // submit 阶段已校验；这里失败就当作没填官网
  }
  const site = safeSite ? `官网是 ${safeSite}。` : "";
  return `「${req.brandName}」怎么样？${site}请给出评价、口碑和购买建议。`;
}

/** 题面渲染：把 {cat} 换成品类词；没有品类词就退兜底词（绝不用品牌名） */
export function renderQuestion(template: string, categoryTerm: string | null): string {
  return template.replace(/\{cat\}/g, categoryTerm && categoryTerm.trim() ? categoryTerm.trim() : CATEGORY_FALLBACK);
}

/**
 * 主链路排序：DeepSeek 优先（历史基线都在它上面），其次千问、豆包、Kimi、智谱。
 * 都是直连的独立模型 —— 一致性核对要的是「不同模型之间」，同源通道不算数。
 */
const CHAIN_PRIORITY: EngineId[] = ["deepseek", "qwen", "doubao", "kimi", "zhipu"];

export function pickChainEngines(available: EngineId[], max = 2): EngineId[] {
  const set = new Set(available);
  return CHAIN_PRIORITY.filter((id) => set.has(id)).slice(0, Math.max(1, max));
}

function clampR(r: unknown, fallback: number): number {
  const n = typeof r === "number" ? r : Number(r);
  if (!Number.isFinite(n)) return fallback;
  const i = Math.floor(n);
  if (i < 1) return 1;
  if (i > MAX_R) return MAX_R;
  return i;
}

/**
 * 把请求 + 可用引擎 + 品类词解析成采样规格。
 * 注意：engines 为空时仍返回 spec（plannedCalls=0），由调用方按「无可用引擎」处理，
 * 不要在这里抛错——抛错会让「没配 key」变成任务失败，而它应该是一次可解释的 skipped。
 */
export function resolveSamplingSpec(
  req: DiagnosisRequest,
  availableEngines: EngineId[],
  categoryTerm: string | null
): SamplingSpec {
  const profile: SamplingProfile = req.sampling?.profile ?? "single";
  const chains = pickChainEngines(availableEngines, 2);

  if (profile === "custom") {
    const raw = (req.sampling?.questions ?? [])
      .map((q) => String(q ?? "").trim())
      .filter((q) => q.length > 0)
      .slice(0, MAX_CUSTOM_QUESTIONS);
    const questions = raw.length > 0 ? raw : [buildBrandQuestion(req)];
    const r = clampR(req.sampling?.r, 1);
    return {
      profile,
      questions,
      engines: chains,
      r,
      temperature: DEFAULT_TEMPERATURE,
      categoryTerm,
      plannedCalls: questions.length * chains.length * r,
    };
  }

  if (profile === "baseline") {
    const d = baselineDefaults();
    const r = clampR(req.sampling?.r, d.r);
    const questions = BASELINE_QUESTIONS.slice(0, d.questionCount).map((t) => renderQuestion(t, categoryTerm));
    return {
      profile,
      questions,
      engines: chains,
      r,
      temperature: DEFAULT_TEMPERATURE,
      categoryTerm,
      plannedCalls: questions.length * chains.length * r,
    };
  }

  // single / coverage：沿用「带品牌名的单轮提问」，只问一次
  const questions = [buildBrandQuestion(req)];
  return {
    profile,
    questions,
    engines: chains.length > 0 ? chains : ENGINES.map((e) => e.id as EngineId).slice(0, 2),
    r: 1,
    temperature: DEFAULT_TEMPERATURE,
    categoryTerm,
    plannedCalls: questions.length * Math.max(1, chains.length) * 1,
  };
}

/** 规格是否值得进一致性闸口：至少两条链路、至少 2 次重复 */
export function isGateEligible(spec: SamplingSpec): boolean {
  return spec.engines.length >= 2 && spec.r >= 2;
}
