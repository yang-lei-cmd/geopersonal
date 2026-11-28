// ============================================================
// 填写页的纯逻辑：草稿、分步校验、提交体
//
// 为什么单独成文件：这些规则前端要用、测试也要打。写在 page.tsx 里
// 就只能靠浏览器手点，规则一多必然漂——比如「竞品不能与主品牌同名」
// 在 lib/submission.ts 里已经存在，前端如果自己写一套简化版，
// 客户会看到「下一步能点，提交却被 400 打回来」。
//
// 这里的所有上限都从后端同一组常量抄过来（不是另立一套），
// 改动时两处要一起改，tests/intake.test.mts 会盯住它们是否一致。
// ============================================================
import { coreBrandName, normalizeText } from "./judge";

/** 与 lib/submission.ts 保持一致的上限；UI 用它做 maxLength 提示 */
export const MAX_BRAND = 40;
export const MAX_COMPETITORS = 3;
export const MAX_COMPETITOR_LEN = 30;
export const MAX_QUESTIONS = 12;
export const MAX_QUESTION_LEN = 120;
export const MAX_ALIASES = 5;
export const MAX_ALIAS_LEN = 30;
export const MAX_FACTS = 6;
export const MAX_FACT_LEN = 40;

export const INTAKE_PROFILES = ["quick", "standard", "baseline"] as const;
export type IntakeProfile = (typeof INTAKE_PROFILES)[number];

export type IntakeStep = 1 | 2 | 3 | 4;

export const INTAKE_STEPS: readonly IntakeStep[] = [1, 2, 3, 4];

export const STEP_LABEL: Record<IntakeStep, string> = {
  1: "诊断对象",
  2: "竞品",
  3: "检测方式",
  4: "确认提交",
};

export interface IntakeDraft {
  brandName: string;
  /** 品牌别名（逗号分隔）：AI 回答常用简称/英文名，判定时一起匹配 */
  aliasesText: string;
  /** 关键事实（逗号分隔）：价格带/资质/服务范围，用于品牌防御核对 */
  factsText: string;
  officialSite: string;
  industry: string;
  categoryTerm: string;
  /** 固定 3 个槽位，空串表示没填；不在这里压缩，避免输入时位置跳动 */
  competitors: string[];
  profile: IntakeProfile;
  rounds: number;
  /** 多行原文；按行切分在 questionsOf 里做，保持输入态不被拆散 */
  questionsText: string;
}

export interface IntakeOptions {
  /** 免费档：服务端只认 standard × 2 轮，忽略题面；校验和提交体都要跟着变 */
  freeMode?: boolean;
}

export function emptyDraft(): IntakeDraft {
  return {
    brandName: "",
    aliasesText: "",
    factsText: "",
    officialSite: "",
    industry: "",
    categoryTerm: "",
    competitors: ["", "", ""],
    profile: "standard",
    rounds: 2,
    questionsText: "",
  };
}

/** 题面原文 → 逐条数组（去空行，不截断）；校验要用它，否则「超量」永远看不见 */
export function questionLines(draft: IntakeDraft): string[] {
  return draft.questionsText
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0);
}

/** 题面原文 → 逐条数组（去空行、限量），顺序保留；提交体用它 */
export function questionsOf(draft: IntakeDraft): string[] {
  return questionLines(draft).slice(0, MAX_QUESTIONS);
}

/** 填了自定义题面就跑 custom；否则跑档位 */
export function effectiveProfile(draft: IntakeDraft): IntakeProfile | "custom" {
  return questionsOf(draft).length > 0 ? "custom" : draft.profile;
}

/** 两个名字是否指同一主体（与 lib/submission.ts 同规则：归一化相等，或核心名相等） */
function sameBrand(brandName: string, competitor: string): boolean {
  const brand = normalizeText(brandName);
  const other = normalizeText(competitor);
  if (!brand || !other) return false;
  const compact = (value: string): string => value.replace(/[\s·・\-—_/|.,、，。()（）]/g, "");
  const brandCompact = compact(brand);
  const otherCompact = compact(other);
  if (brandCompact === otherCompact) return true;
  return coreBrandName(brandCompact) === otherCompact || coreBrandName(otherCompact) === brandCompact;
}

/** 逗号/顿号/换行分隔的短句 → 数组（别名与关键事实共用） */
export function splitCsv(value: string): string[] {
  return value
    .split(/[,，、\n]/)
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

/** 只做归一化，不判对错：trim、轮次取整夹紧、档位回落 */
export function normalizeDraft(draft: IntakeDraft): IntakeDraft {
  const profile = (INTAKE_PROFILES as readonly string[]).includes(draft.profile) ? draft.profile : "standard";
  const rounds = Number.isFinite(draft.rounds) ? Math.min(5, Math.max(1, Math.floor(draft.rounds))) : 2;
  const slots = draft.competitors.slice(0, MAX_COMPETITORS);
  while (slots.length < MAX_COMPETITORS) slots.push("");
  return {
    brandName: draft.brandName.trim(),
    aliasesText: draft.aliasesText.trim(),
    factsText: draft.factsText.trim(),
    officialSite: draft.officialSite.trim(),
    industry: draft.industry.trim(),
    categoryTerm: draft.categoryTerm.trim(),
    competitors: slots.map((item) => item.trim()),
    profile,
    rounds,
    questionsText: draft.questionsText,
  };
}

/**
 * 单步校验：返回该步的问题清单（空数组 = 可进下一步）。
 * 第 4 步是「确认」，把前三步的问题全收一遍——点提交时不该还有隐藏错误。
 */
export function validateStep(step: IntakeStep, draft: IntakeDraft, options: IntakeOptions = {}): string[] {
  const value = normalizeDraft(draft);
  const errors: string[] = [];
  const checkTarget = step === 1 || step === 4;
  const checkRivals = step === 2 || step === 4;
  const checkSampling = step === 3 || step === 4;

  if (checkTarget) {
    if (!value.brandName) errors.push("品牌名必填");
    else if (value.brandName.length > MAX_BRAND) errors.push(`品牌名最多 ${MAX_BRAND} 个字`);
    if (value.officialSite && !/^https?:\/\/[^\s]+$/i.test(value.officialSite)) {
      errors.push("官网地址需以 http:// 或 https:// 开头");
    }
    const aliases = splitCsv(value.aliasesText);
    if (aliases.length > MAX_ALIASES) errors.push(`品牌别名最多 ${MAX_ALIASES} 个`);
    for (const alias of aliases) {
      if (alias.length > MAX_ALIAS_LEN) errors.push(`别名最多 ${MAX_ALIAS_LEN} 个字：${alias}`);
    }
    const facts = splitCsv(value.factsText);
    if (facts.length > MAX_FACTS) errors.push(`关键事实最多 ${MAX_FACTS} 条`);
    for (const fact of facts) {
      if (fact.length > MAX_FACT_LEN) errors.push(`单条事实最多 ${MAX_FACT_LEN} 个字：${fact}`);
    }
  }

  if (checkRivals) {
    const filled = value.competitors.filter((item) => item.length > 0);
    if (filled.length > MAX_COMPETITORS) errors.push(`竞品最多 ${MAX_COMPETITORS} 个`);
    for (const competitor of filled) {
      if (competitor.length > MAX_COMPETITOR_LEN) {
        errors.push(`竞品名最多 ${MAX_COMPETITOR_LEN} 个字：${competitor}`);
      }
      if (sameBrand(value.brandName, competitor)) errors.push(`竞品不能与主品牌同名：${competitor}`);
    }
    const seen = new Set<string>();
    for (const competitor of filled) {
      const key = normalizeText(competitor);
      if (seen.has(key)) errors.push(`竞品名重复：${competitor}`);
      seen.add(key);
    }
  }

  // 免费档不支持自定义口径：题面与轮次都不进提交体，就不该拿它们拦人
  if (checkSampling && !options.freeMode) {
    // 注意：这里看的是未经 normalizeDraft 夹紧的原值。归一化会把 0 悄悄改成 1，
    // 先归一化再校验等于把错误擦掉了——校验必须对着用户真正输入的数字。
    if (!Number.isFinite(draft.rounds) || draft.rounds < 1 || draft.rounds > 5) {
      errors.push("每题的重复轮次需在 1–5 之间");
    }
    const questions = questionLines(draft);
    if (questions.length > MAX_QUESTIONS) errors.push(`自定义题面最多 ${MAX_QUESTIONS} 条`);
    for (const question of questions) {
      if (question.length > MAX_QUESTION_LEN) errors.push(`单条题面最多 ${MAX_QUESTION_LEN} 个字`);
    }
  }

  return errors;
}

export function canAdvance(step: IntakeStep, draft: IntakeDraft, options: IntakeOptions = {}): boolean {
  return validateStep(step, draft, options).length === 0;
}

export function nextStep(step: IntakeStep): IntakeStep {
  return step >= 4 ? 4 : ((step + 1) as IntakeStep);
}

export function prevStep(step: IntakeStep): IntakeStep {
  return step <= 1 ? 1 : ((step - 1) as IntakeStep);
}

/**
 * 提交体：与 app/page.tsx 里 POST /api/submit 的 body 完全同构。
 * 免费档强制 standard × 2 轮、丢弃题面——服务端也会这么覆盖，
 * 但前端先按同一口径显示计划数，客户看到的就不是一个会被改掉的数。
 */
export function buildSubmitPayload(draft: IntakeDraft, options: IntakeOptions = {}): {
  brandName: string;
  aliases: string[];
  facts: string[];
  officialSite: string;
  industry: string;
  categoryTerm: string;
  competitors: string[];
  sampling: { profile: string; rounds?: number; questions?: string[] };
} {
  const value = normalizeDraft(draft);
  const competitors = value.competitors.filter((item) => item.length > 0);
  const aliases = splitCsv(value.aliasesText);
  const facts = splitCsv(value.factsText);
  if (options.freeMode) {
    return {
      brandName: value.brandName,
      aliases,
      facts,
      officialSite: value.officialSite,
      industry: value.industry,
      categoryTerm: value.categoryTerm,
      competitors,
      sampling: { profile: "standard", rounds: 2 },
    };
  }
  const questions = questionsOf(value);
  return {
    brandName: value.brandName,
    aliases,
    facts,
    officialSite: value.officialSite,
    industry: value.industry,
    categoryTerm: value.categoryTerm,
    competitors,
    sampling: {
      profile: questions.length > 0 ? "custom" : value.profile,
      rounds: value.rounds,
      ...(questions.length > 0 ? { questions } : {}),
    },
  };
}

export const DRAFT_STORAGE_KEY = "geo-dx.intake.draft.v1";
const DRAFT_VERSION = 1;

/** 草稿落盘：只存结构，不存任何提交结果或凭据 */
export function serializeDraft(draft: IntakeDraft): string {
  return JSON.stringify({ v: DRAFT_VERSION, draft: normalizeDraft(draft) });
}

/** 读草稿：版本不符、字段缺失、类型不对一律返回 null（宁可让用户重填，也不能塞进脏数据） */
export function parseDraft(raw: string | null | undefined): IntakeDraft | null {
  if (!raw) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== "object" || parsed === null) return null;
  const wrapper = parsed as { v?: unknown; draft?: unknown };
  if (wrapper.v !== DRAFT_VERSION) return null;
  if (typeof wrapper.draft !== "object" || wrapper.draft === null) return null;
  const source = wrapper.draft as Record<string, unknown>;
  if (typeof source.brandName !== "string") return null;
  const competitors = Array.isArray(source.competitors)
    ? source.competitors.filter((item): item is string => typeof item === "string")
    : [];
  return normalizeDraft({
    brandName: source.brandName,
    aliasesText: typeof source.aliasesText === "string" ? source.aliasesText : "",
    factsText: typeof source.factsText === "string" ? source.factsText : "",
    officialSite: typeof source.officialSite === "string" ? source.officialSite : "",
    industry: typeof source.industry === "string" ? source.industry : "",
    categoryTerm: typeof source.categoryTerm === "string" ? source.categoryTerm : "",
    competitors,
    profile: (typeof source.profile === "string" ? source.profile : "standard") as IntakeProfile,
    rounds: typeof source.rounds === "number" ? source.rounds : 2,
    questionsText: typeof source.questionsText === "string" ? source.questionsText : "",
  });
}
