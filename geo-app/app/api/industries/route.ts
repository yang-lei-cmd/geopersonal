// ============================================================
// GET /api/industries —— 行业表（前端下拉用）
//
// 口径变更（2026-11）：产品只走 AI 平台直连，内容平台代理默认停用。
// 行业表现在只服务一件事 —— 给深度诊断题面提供品类词，因此**内置表就是事实来源**
// （lib/industries.ts）；只有显式打开红狐（GEO_ENABLE_REDFOX=1）时才去代理取更长的那份。
// 这样代理离线/停用时，提交页与品类词都照常工作，不再依赖「代理兜底」。
import { NextResponse } from "next/server";
import { BUILTIN_INDUSTRIES } from "@/lib/industries";
import { redfoxEnabled, redfoxFetch } from "@/lib/redfox-client";

export const dynamic = "force-dynamic";

export interface IndustryOption {
  id: string;
  name: string;
  baselineTerm: string | null;
  description: string | null;
  keywordCount: number;
}

/** 内置兜底：与 lib/industries.ts 同一份表，不再手抄第二份 */
const FALLBACK: { defaultIndustry: string; industries: IndustryOption[] } = {
  defaultIndustry: "auto",
  industries: BUILTIN_INDUSTRIES.map((item) => ({
    id: item.id,
    name: item.name,
    baselineTerm: item.categoryTerm,
    description: null,
    keywordCount: 0,
  })),
};

// 默认 5 分钟；测试可用 GEO_INDUSTRIES_CACHE_MS=0 关闭缓存，避免用例间串味。
const TTL_MS = (() => {
  const n = Number(process.env.GEO_INDUSTRIES_CACHE_MS ?? 5 * 60 * 1000);
  return Number.isSafeInteger(n) && n >= 0 ? n : 5 * 60 * 1000;
})();
let cache: { at: number; payload: unknown } | null = null;
let inflight: Promise<{ payload: Record<string, unknown>; status: number }> | null = null;

export async function GET() {
  if (!redfoxEnabled()) {
    // 代理停用：直接给内置表（不出网、不报错、不打日志）
    return NextResponse.json(
      { ...FALLBACK, baselineTermOverride: null, source: "builtin" },
      { headers: { "Cache-Control": "no-store" } }
    );
  }

  if (cache && Date.now() - cache.at < TTL_MS) {
    return NextResponse.json(cache.payload, { headers: { "Cache-Control": "no-store" } });
  }

  if (inflight) {
    const pending = await inflight;
    return NextResponse.json(pending.payload, { status: pending.status, headers: { "Cache-Control": "no-store" } });
  }
  inflight = (async () => {
  try {
    const res = await redfoxFetch(`/industries`, { signal: AbortSignal.timeout(5000) });
    if (!res.ok) throw new Error(`proxy HTTP ${res.status}`);
    const data = (await res.json()) as {
      defaultIndustry?: string;
      industries?: IndustryOption[];
      baselineTermOverride?: string | null;
    };
    if (!Array.isArray(data.industries) || data.industries.length === 0 || data.industries.length > 100 || data.industries.some((it) => !it || typeof it.id !== "string" || !/^[a-z0-9][a-z0-9-]{0,39}$/.test(it.id) || typeof it.name !== "string" || !it.name.trim())) {
      throw new Error("empty industries");
    }
    const payload = {
      defaultIndustry: data.defaultIndustry ?? "auto",
      industries: data.industries,
      baselineTermOverride: data.baselineTermOverride ?? null,
      source: "proxy" as const,
    };
    cache = { at: Date.now(), payload };
    return { payload, status: 200 };
  } catch (err) {
    console.error("[industries] 代理不可用，返回兜底列表:", err);
    return { payload: { ...FALLBACK, baselineTermOverride: null, source: "fallback" as const }, status: 200 };
  }
  })();
  try {
    const result = await inflight;
    return NextResponse.json(result.payload, { status: result.status, headers: { "Cache-Control": "no-store" } });
  } finally { inflight = null; }
}
