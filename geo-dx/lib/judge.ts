// ============================================================
// 品牌提及判定（确定性规则，不用 LLM 判 LLM）
//
// 为什么必须确定性：这个数字会进合同。用大模型判「回答提到没提到某品牌」，
// 同一份回答换一次温度就可能变一次结论，客户复算时对不上。
//
// 三条规矩：
//   1) 归一化：NFKC（全角→半角）+ 小写 + 去多余空白，抹掉「ＡＢＣ」与「abc」的差别；
//   2) 句级判定：把回答切成句子。**只有同句里出现明确拒答短语，才算「模型说了不知道」**——
//      否则「不了解 A，但 B 口碑不错」这类回答会把 B 的提及一起误杀；
//   3) 宁严不宽：被判为「明确拒答」的样本算「未提及」，但原文会留在证据里可复核。
// ============================================================
import type { MentionJudgement } from "./types";

/** 明确拒答短语：模型在表达「我没有这方面的资料」 */
export const UNKNOWN_PHRASES: readonly string[] = [
  "不了解",
  "不清楚",
  "无法确认",
  "无法核实",
  "查不到",
  "没有找到",
  "没有相关公开",
  "没有可靠",
  "缺乏相关",
  "未听说",
  "未曾听说",
  "无可奉告",
  "没有足够的信息",
  "没有这方面",
  "不知道",
];

export function normalizeText(input: string): string {
  return input
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[\u00a0\u3000]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** 品牌名的几种等价写法：原文、去空白、去常见分隔符、以及「注册名去通用后缀」的核心名 */
function brandTokens(brandName: string): string[] {
  const base = normalizeText(brandName);
  const compact = base.replace(/[\s·・\-—_/|.,、，。()（）]/g, "");
  const tokens = [base, compact].filter((token) => token.length > 0);
  const core = coreBrandName(compact);
  if (core) tokens.push(core);
  return Array.from(new Set(tokens));
}

/**
 * 通用后缀：客户填的常是工商注册名（「蔚来汽车」「××科技有限公司」），
 * 而模型的回答里往往只说核心名（「蔚来」）。只做一次「去后缀」再匹配，
 * 让这类品牌不被系统性漏计；不做任何语义扩展（那会变成猜）。
 * 顺序敏感：长后缀必须排在它的短前缀之前。
 */
const GENERIC_SUFFIXES: readonly string[] = [
  "股份有限公司",
  "有限责任公司",
  "集团有限公司",
  "官方旗舰店",
  "有限公司",
  "旗舰店",
  "专营店",
  "集团",
  "控股",
  "股份",
  "科技",
  "汽车",
  "电器",
  "电子",
  "智能",
  "网络",
  "信息",
  "软件",
  "数据",
  "传媒",
  "文化",
  "旅游",
  "酒店",
  "餐饮",
  "食品",
  "饮料",
  "药业",
  "生物",
  "医疗",
  "健康",
  "教育",
  "银行",
  "保险",
  "证券",
  "商城",
  "超市",
  "之家",
  "官方",
];

/** 核心名：去掉末尾一个通用后缀；剩余不足 2 个字符（或纯 ASCII 不足 3 个）就不猜 */
export function coreBrandName(compactBrandName: string): string | null {
  for (const suffix of GENERIC_SUFFIXES) {
    if (!compactBrandName.endsWith(suffix)) continue;
    const core = compactBrandName.slice(0, compactBrandName.length - suffix.length);
    if (core.length < 2) return null;
    if (/^[a-z0-9]+$/.test(core) && core.length < 3) return null;
    return core;
  }
  return null;
}

/** 按句号/问号/分号/换行切句，保留句子本体（用于 matched 片段） */
function splitSentences(answer: string): string[] {
  return answer
    .split(/[。！？!?；;\n]/)
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length > 0);
}

function findToken(sentence: string, tokens: readonly string[]): string | null {
  const normalized = normalizeText(sentence);
  const compact = normalized.replace(/[\s·・\-—_/|.,、，。()（）]/g, "");
  for (const token of tokens) {
    if (normalized.includes(token)) return token;
    if (token.length >= 2 && compact.includes(token)) return token;
  }
  return null;
}

function snippet(sentence: string): string {
  const trimmed = sentence.trim();
  return trimmed.length > 60 ? `${trimmed.slice(0, 60)}…` : trimmed;
}

/**
 * 判定一条回答是否提及了该品牌。
 * @param answer 引擎原始回答
 * @param brandName 品牌名（客户填写，可能含空格或全角字符）
 */
export function judgeBrandText(answer: string, brandName: string): MentionJudgement {
  const tokens = brandTokens(brandName);
  if (!answer || tokens.length === 0) {
    return { brandMentioned: false, explicitUnknown: false, matched: [] };
  }

  const brandSentences: string[] = [];
  const substantive: string[] = [];
  const unknownSentences: string[] = [];

  for (const sentence of splitSentences(answer)) {
    const normalized = normalizeText(sentence);
    const hasUnknown = UNKNOWN_PHRASES.some((phrase) => normalized.includes(phrase));
    if (hasUnknown) unknownSentences.push(sentence);
    if (findToken(sentence, tokens)) {
      brandSentences.push(sentence);
      if (!hasUnknown) substantive.push(sentence);
    }
  }

  if (brandSentences.length === 0) {
    // 品牌名一次都没出现：既不是提及，也不是「明确拒答」——大概率是模型换了个说法答别的
    return { brandMentioned: false, explicitUnknown: false, matched: [] };
  }

  if (substantive.length === 0) {
    // 品牌名只出现在拒答句里：「不了解 X 这个品牌」→ 不算提及
    return {
      brandMentioned: false,
      explicitUnknown: true,
      matched: brandSentences.slice(0, 3).map(snippet),
    };
  }

  return {
    brandMentioned: true,
    explicitUnknown: false,
    matched: substantive.slice(0, 3).map(snippet),
  };
}
