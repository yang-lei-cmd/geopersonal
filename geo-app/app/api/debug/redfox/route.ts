// GET /api/debug/redfox —— 内容平台数据代理连通性诊断
//
// 2026-11 修复轮：这个端点原来无鉴权、且每次 GET 都跑一次完整 runScan
// （3 引擎 + 真实付费调用）——等于给任何人一个烧额度的免费按钮。
// 现在：生产环境默认关闭；只做代理连通性检查，不再触发引擎扫描。
import { NextRequest, NextResponse } from "next/server";
import crypto from "node:crypto";
import { redfoxFetch } from "@/lib/redfox-client";

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const token = process.env.GEO_DEBUG_TOKEN;
  const provided = req.headers.get("x-debug-token") ?? "";

  // 只有「显式配置了 GEO_DEBUG_TOKEN 且请求带对了 token」才放行；
  // 未配置时仅在非生产环境开放，生产环境一律 404。
  const a = Buffer.from(provided), b = Buffer.from(token ?? "");
  const allowedByToken = !!token && a.length === b.length && crypto.timingSafeEqual(a, b);
  const allowedByEnv = !token && process.env.NODE_ENV !== "production";
  if (!allowedByToken && !allowedByEnv) {
    return NextResponse.json({ error: "not found" }, { status: 404 });
  }

  const brand = (req.nextUrl.searchParams.get("brand") ?? "").trim();
  if (brand.length > 50) return NextResponse.json({ error: "invalid brand" }, { status: 400 });
  const out: Record<string, unknown> = {
    envMode: process.env.GEO_SCANNER_MODE,
    engineConfig: {
      deepseek: !!process.env.DEEPSEEK_API_KEY,
      kimi: !!(process.env.KIMI_API_KEY || process.env.GEO_ENGINE_CONFIG),
      doubao: !!(process.env.DOUBAO_API_KEY || process.env.GEO_ENGINE_CONFIG),
    },
  };

  try {
    const h = await redfoxFetch(`/health`, { signal: AbortSignal.timeout(5000) });
    if (!h.ok) return NextResponse.json({ error: "proxy unavailable" }, { status: 502 });
    out.health = await h.json();
  } catch (e) {
    out.healthError = e instanceof Error ? e.name : "Error";
    return NextResponse.json(out, { status: 502 });
  }

  if (brand) {
    try {
      const s = await redfoxFetch(`/sources?brand=${encodeURIComponent(brand)}`, {
        signal: AbortSignal.timeout(30_000),
      });
      const j = (await s.json()) as {
        usedReal?: boolean;
        cached?: boolean;
        sources?: { source: string; share: number; mentionCount: number }[];
      };
      out.sources = {
        usedReal: j.usedReal,
        cached: j.cached,
        total: j.sources?.reduce((a, b) => a + b.mentionCount, 0) ?? 0,
        platforms: j.sources?.map((x) => x.source) ?? [],
      };
    } catch (e) {
      out.sourcesError = e instanceof Error ? e.name : "Error";
    }
  } else {
    out.hint = "加 ?brand=品牌名 可检查来源分布（会消耗一次来源分布查询，10 分钟缓存）";
  }

  return NextResponse.json(out);
}
