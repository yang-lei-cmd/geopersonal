export interface SubmissionInput {
  brandName: string;
  officialSite: string;
  phone: string;
  email?: string;
  industry?: string;
  /** 可选竞品品牌名，最多 3 个，每个 2–50 字符，复用品牌名校验风格 */
  competitors?: string[];
  /** 是否做深度诊断（意图覆盖矩阵 + 语义对齐）；默认关，会产生额外模型调用 */
  deepAnalysis?: boolean;
  /** 采样档位（缺省由 resolveSamplingSpec 决定）；custom 可带题面 */
  sampling?: { profile?: "single" | "coverage" | "baseline" | "custom"; r?: number; questions?: string[] };
}

const SAMPLING_PROFILES = ["single", "coverage", "baseline", "custom"] as const;
const MAX_QUESTIONS = 5;
const MAX_R = 10;

export function parseSubmission(value: unknown): { ok: true; value: SubmissionInput } | { ok: false; error: string } {
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false, error: "请求必须是 JSON 对象" };
  const body = value as Record<string, unknown>;
  for (const key of ["brandName", "officialSite", "phone", "email", "industry"]) {
    if (body[key] !== undefined && typeof body[key] !== "string") return { ok: false, error: `${key} 必须是字符串` };
  }
  const brandName = (body.brandName as string ?? "").trim();
  if (brandName.length < 2) return { ok: false, error: "品牌名至少 2 个字符" };
  if (brandName.length > 50) return { ok: false, error: "品牌名最多 50 个字符" };
  if (/[\u0000-\u001f\u007f]/.test(brandName)) return { ok: false, error: "品牌名包含非法字符" };
  const rawSite = (body.officialSite as string ?? "").trim();
  let officialSite = "";
  if (rawSite) {
    try {
      if (rawSite.length > 200) throw new Error();
      const url = new URL(rawSite);
      if (!["http:", "https:"].includes(url.protocol)) return { ok: false, error: "官网地址必须以 http:// 或 https:// 开头" };
      officialSite = url.origin;
    } catch { return { ok: false, error: "官网地址格式不正确" }; }
  }
  const phone = (body.phone as string ?? "").trim();
  if (!/^1\d{10}$/.test(phone)) return { ok: false, error: "请填写 11 位中国大陆手机号" };
  const email = (body.email as string ?? "").trim();
  if (email && (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))) return { ok: false, error: "邮箱格式不正确" };
  const industry = (body.industry as string ?? "").trim();
  if (industry && !/^[a-z0-9][a-z0-9-]{0,39}$/.test(industry)) return { ok: false, error: "行业参数不合法" };

  let competitors: string[] | undefined;
  if (body.competitors !== undefined) {
    if (!Array.isArray(body.competitors)) return { ok: false, error: "竞品列表必须是字符串数组" };
    if (body.competitors.length > 3) return { ok: false, error: "竞品最多只能填 3 个" };
    const cleaned: string[] = [];
    for (const c of body.competitors) {
      if (typeof c !== "string") return { ok: false, error: "每个竞品必须是字符串" };
      const v = c.trim();
      if (!v) return { ok: false, error: "竞品名不能为空" };
      if (v.length < 2 || v.length > 50) return { ok: false, error: "竞品名长度需在 2–50 字符之间" };
      if (/[\u0000-\u001f\u007f]/.test(v)) return { ok: false, error: "竞品名包含非法字符" };
      cleaned.push(v);
    }
    competitors = cleaned;
  }

  let sampling: SubmissionInput["sampling"];
  if (body.sampling !== undefined) {
    if (!body.sampling || typeof body.sampling !== "object" || Array.isArray(body.sampling)) {
      return { ok: false, error: "sampling 必须是对象" };
    }
    const s = body.sampling as Record<string, unknown>;
    let profile: (typeof SAMPLING_PROFILES)[number] | undefined;
    if (s.profile !== undefined) {
      if (typeof s.profile !== "string" || !(SAMPLING_PROFILES as readonly string[]).includes(s.profile)) {
        return { ok: false, error: `sampling.profile 只能是 ${SAMPLING_PROFILES.join("/")}` };
      }
      profile = s.profile as (typeof SAMPLING_PROFILES)[number];
    }
    let r: number | undefined;
    if (s.r !== undefined) {
      const n = typeof s.r === "number" ? s.r : Number(s.r);
      if (!Number.isSafeInteger(n) || n < 1 || n > MAX_R) {
        return { ok: false, error: `sampling.r 必须是 1–${MAX_R} 的整数` };
      }
      r = n;
    }
    let questions: string[] | undefined;
    if (s.questions !== undefined) {
      if (!Array.isArray(s.questions)) return { ok: false, error: "sampling.questions 必须是字符串数组" };
      if (s.questions.length > MAX_QUESTIONS) return { ok: false, error: `自定义题面最多 ${MAX_QUESTIONS} 条` };
      if (profile !== undefined && profile !== "custom") {
        return { ok: false, error: "自定义题面仅 custom 档可用" };
      }
      const cleaned: string[] = [];
      for (const q of s.questions) {
        if (typeof q !== "string") return { ok: false, error: "每条题面必须是字符串" };
        const v = q.trim();
        if (v.length < 2 || v.length > 120) return { ok: false, error: "每条题面长度需在 2–120 字符之间" };
        if (/[\u0000-\u001f\u007f]/.test(v)) return { ok: false, error: "题面包含非法字符" };
        // 带品牌名的题面会把「提示里出现过」变成「回答里提到过」的伪信号
        if (v.toLowerCase().includes(brandName.toLowerCase())) {
          return { ok: false, error: "题面不得包含品牌名" };
        }
        cleaned.push(v);
      }
      questions = cleaned;
    }
    sampling = { profile, r, questions };
  }

  return {
    ok: true,
    value: {
      brandName,
      officialSite,
      phone,
      email: email || undefined,
      industry: industry && industry !== "auto" ? industry : undefined,
      competitors,
      deepAnalysis: body.deepAnalysis === true || body.deepAnalysis === "true" ? true : undefined,
      sampling,
    },
  };
}

export function rateLimitValue(raw: string | undefined): number {
  const n = Number(raw ?? 5);
  return Number.isSafeInteger(n) && n >= 1 && n <= 100 ? n : 5;
}
