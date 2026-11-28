// ============================================================
// 提交校验（唯一入口）
//
// 校验放在 lib 而不是 route 里，是为了能被单测直接打——表单能绕过前端，
// 但绕不过这里。所有错误一次性全返回（不是遇到第一个就 throw），
// 用户改一次就能全对。
// ============================================================
import type { DiagnosisRequest, SampleSpec } from "./types";
import { coreBrandName, normalizeText } from "./judge";

export type Validated =
  | { ok: true; request: DiagnosisRequest }
  | { ok: false; errors: string[] };

const MAX_BRAND = 40;
const MAX_COMPETITORS = 3;
const MAX_COMPETITOR_LEN = 30;
const MAX_QUESTIONS = 12;
const MAX_QUESTION_LEN = 120;

const PROFILES: readonly SampleSpec["profile"][] = ["quick", "standard", "baseline", "custom"];

function asString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function asStringList(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.map((item) => asString(item)).filter((item) => item.length > 0);
}

/** 两个名字是否指同一主体：原文归一化后相等，或去通用后缀后的核心名相等 */
function sameBrand(brandName: string, competitor: string): boolean {
  const brand = normalizeText(brandName);
  const other = normalizeText(competitor);
  if (!brand || !other) return false;
  const compact = (value: string) => value.replace(/[\s·・\-—_/|.,、，。()（）]/g, "");
  const brandCompact = compact(brand);
  const otherCompact = compact(other);
  if (brandCompact === otherCompact) return true;
  return coreBrandName(brandCompact) === otherCompact || coreBrandName(otherCompact) === brandCompact;
}

export function validateSubmission(input: unknown): Validated {
  const errors: string[] = [];
  const body = (input ?? {}) as Record<string, unknown>;

  const brandName = asString(body.brandName);
  if (!brandName) errors.push("品牌名必填");
  else if (brandName.length > MAX_BRAND) errors.push(`品牌名最多 ${MAX_BRAND} 个字`);

  const officialSite = asString(body.officialSite);
  if (officialSite && !/^https?:\/\/[^\s]+$/i.test(officialSite)) {
    errors.push("官网地址需以 http:// 或 https:// 开头");
  }

  const industry = asString(body.industry);
  const categoryTerm = asString(body.categoryTerm);

  const competitors = asStringList(body.competitors).slice(0, MAX_COMPETITORS);
  // 品牌别名（可选）：AI 回答常用简称/英文名，最多 5 个、单个不超过品牌名上限
  const aliases = asStringList(body.aliases)
    .filter((alias) => alias.length >= 2 && alias.length <= MAX_BRAND)
    .slice(0, 5);
  // 关键事实（可选）：价格带/资质/服务范围，最多 6 条，只用于防御题核对
  const facts = asStringList(body.facts)
    .filter((fact) => fact.length >= 2 && fact.length <= 40)
    .slice(0, 6);
  if (Array.isArray(body.competitors) && body.competitors.length > MAX_COMPETITORS) {
    errors.push(`竞品最多 ${MAX_COMPETITORS} 个`);
  }
  for (const competitor of competitors) {
    if (competitor.length > MAX_COMPETITOR_LEN) errors.push(`竞品名最多 ${MAX_COMPETITOR_LEN} 个字：${competitor}`);
    // 「蔚来汽车」与「蔚来」是同一家：主品牌名的核心名也算同名，否则会把自己当竞品测
    if (sameBrand(brandName, competitor)) errors.push(`竞品不能与主品牌同名：${competitor}`);
  }

  const rawSampling = (body.sampling ?? {}) as Record<string, unknown>;
  const profileRaw = asString(rawSampling.profile);
  // 空串/不传都算「没选档」；非空却对不上任何一档时必须报错。
  // 静默回落会让用户以为选了档、实际跑的是默认档，这比报错更坑。
  const knownProfile = (PROFILES as readonly string[]).includes(profileRaw);
  const profile = knownProfile ? (profileRaw as SampleSpec["profile"]) : undefined;
  if (profileRaw && !knownProfile) errors.push(`未知的采样档位：${profileRaw}`);

  const questions = asStringList(rawSampling.questions);
  // custom 的题面是硬依赖：这里不拦，就得等运行期 buildSampleSpec 抛错，
  // 用户看到的是「提交成功 → 跑挂了（PIPELINE_ERROR）」。能在提交时说的话不要留到运行期。
  if (profile === "custom" && questions.length === 0) {
    errors.push("自定义档位（custom）至少需要 1 条题面");
  }
  if (questions.length > MAX_QUESTIONS) errors.push(`自定义题面最多 ${MAX_QUESTIONS} 条`);
  for (const question of questions) {
    if (question.length > MAX_QUESTION_LEN) errors.push(`单条题面最多 ${MAX_QUESTION_LEN} 个字`);
  }

  let rounds: number | undefined;
  if (rawSampling.rounds !== undefined && rawSampling.rounds !== null) {
    const parsed = Number(rawSampling.rounds);
    if (!Number.isFinite(parsed) || parsed < 1 || parsed > 5) errors.push("每题的重复轮次需在 1–5 之间");
    else rounds = Math.floor(parsed);
  }

  if (errors.length > 0) return { ok: false, errors };

  const request: DiagnosisRequest = { brandName };
  if (aliases.length > 0) request.aliases = aliases;
  if (facts.length > 0) request.facts = facts;
  if (officialSite) request.officialSite = officialSite;
  if (industry) request.industry = industry;
  if (categoryTerm) request.categoryTerm = categoryTerm;
  if (competitors.length > 0) request.competitors = competitors;
  if (profile || rounds || questions.length > 0) {
    request.sampling = {};
    if (profile) request.sampling.profile = profile;
    if (rounds) request.sampling.rounds = rounds;
    if (questions.length > 0) request.sampling.questions = questions;
  }

  return { ok: true, request };
}
