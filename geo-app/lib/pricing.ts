// ============================================================
// 成本核算：把「外部调用次数」换算成计费积分
//
// 为什么要单独一层：
//   AI 采样已全部改为「用户自有 key 直连」——按 token 计费，不产生代理积分；
//   唯一还会扣积分的只剩内容平台来源分布（GEO_SOURCES_MODE!==off 时的 /sources）。
//   实测 2026-11-26 流水：一次 /sources（内部打 8 个内容平台）≈ 3.6 积分（0.4–0.6/平台）。
//   不显式化，就会出现「跑一次扫描花掉几十积分却没人知道」。
//
// 铁律：
//   - 单价来自配置（env），代码里只放实测默认值，不硬编码成事实；
//   - 只统计「会扣积分」的调用：直连模型走用户自己的 key，积分记 0，
//     但要在 note 里说明「按 token 另计」，不能当成真的免费；
//   - 预算是硬约束：到点停采并标 truncated=true，绝不「先花超再说」。
// ============================================================

/** 实测默认：一次平台侧 AI 搜索问答的积分消耗（直连自有 key 时不用它） */
export const DEFAULT_AI_SEARCH_CREDITS = 0.8;
/** 实测默认：/sources 每次内部打 8 个平台，单平台 0.4–0.6，取中位估计 */
export const DEFAULT_SOURCES_CREDITS = 3.6;

function positiveNumber(raw: string | undefined, fallback: number): number {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
}

export function priceAiSearch(): number {
  return positiveNumber(process.env.REDFOX_PRICE_AI_SEARCH, DEFAULT_AI_SEARCH_CREDITS);
}

export function priceSources(): number {
  return positiveNumber(process.env.REDFOX_PRICE_SOURCES, DEFAULT_SOURCES_CREDITS);
}

/**
 * 积分预算：未配置返回 null（= 不限制）。
 * 0 是合法值，表示「一次都不许花钱」——所以不能用 `||` 兜底。
 */
export function creditBudget(): number | null {
  const raw = process.env.GEO_RUN_CREDIT_BUDGET;
  if (raw === undefined || raw.trim() === "") return null;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) return null;
  return n;
}

export interface CostInput {
  /** 会扣积分的 AI 调用次数（走计费网关的；自有 key 直连记 0） */
  paidAiCalls: number;
  /** 不扣积分的 AI 调用（自有 key 直连，按 token 另计） */
  freeAiCalls: number;
  /** /sources 调用次数（0/1/1+竞品数） */
  sourceQueries: number;
  budget?: number | null;
}

export interface CostEstimate {
  /** 预计总积分 */
  credits: number;
  aiCredits: number;
  sourceCredits: number;
  paidAiCalls: number;
  freeAiCalls: number;
  sourceQueries: number;
  /** 配置的预算（null=未限制） */
  budget: number | null;
  /** 预计是否会被预算截断 */
  exceedsBudget: boolean;
  /** 人话说明，直接进报告/提交页 */
  note: string;
}

export function estimateRunCost(input: CostInput): CostEstimate {
  const paid = Math.max(0, Math.floor(input.paidAiCalls));
  const free = Math.max(0, Math.floor(input.freeAiCalls));
  const sources = Math.max(0, Math.floor(input.sourceQueries));
  const aiCredits = paid * priceAiSearch();
  const sourceCredits = sources * priceSources();
  const credits = aiCredits + sourceCredits;
  const budget = input.budget === undefined ? creditBudget() : input.budget;
  const exceedsBudget = budget !== null && credits > budget;
  const parts = [
    paid > 0 ? `${paid} 次计费 AI 搜索 ≈ ${aiCredits.toFixed(2)} 积分` : null,
    sources > 0 ? `${sources} 次内容平台来源查询 ≈ ${sourceCredits.toFixed(2)} 积分` : null,
    free > 0 ? `${free} 次自有 key 直连（按 token 另计，不占积分）` : null,
  ].filter(Boolean);
  const head = credits > 0 ? `本次预计消耗 ${credits.toFixed(2)} 积分` : "本次不消耗积分";
  const tail =
    budget === null
      ? "（未设置积分预算）"
      : exceedsBudget
        ? `；已超过积分预算 ${budget}，采集会被截断`
        : `；积分预算 ${budget}`;
  return {
    credits,
    aiCredits,
    sourceCredits,
    paidAiCalls: paid,
    freeAiCalls: free,
    sourceQueries: sources,
    budget,
    exceedsBudget,
    note: parts.length > 0 ? `${head}：${parts.join("，")}${tail}` : `${head}（AI 采样全部走自有 key 直连）${tail}`,
  };
}
