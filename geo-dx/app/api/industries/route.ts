// 内置行业表（离线，不出网）
//
// 为什么它原来是 force-static：这份表是编译期常量，任何人都能拿到，
// 公开放没有风险。但审计指出两个问题，本文件按更保守的口径处理：
//   1) 它被 service-intro 的预热脚本每分钟调用 → 变成"公网可放大的唤醒器"；
//   2) 它没有任何鉴权与限流。
//
// 现在：**预热改打 /api/health**（本来就是探活接口），本接口保持静态缓存，
// 但加上限流兜底——静态资源被反复拉不花钱，却会占满网关连接；
// 真被刷时至少不会拖慢同实例其它请求。
import { NextResponse } from "next/server";
import { BUILTIN_INDUSTRIES } from "@/lib/industries";
import { hit } from "@/lib/rate-limit";
import { clientIp } from "@/lib/rate-limit";

export const dynamic = "force-static";

/** 每 IP 每 10 分钟最多 60 次（正常浏览一次页面只会拉 1 次） */
const INDUSTRIES_PER_IP = { windowMs: 10 * 60 * 1000, max: 60 } as const;

export function GET(request: Request): NextResponse {
  const ip = clientIp(request.headers);
  const limit = hit(`industries:${ip}`, INDUSTRIES_PER_IP.windowMs, INDUSTRIES_PER_IP.max);
  if (!limit.ok) {
    return NextResponse.json(
      { error: "请求过于频繁，请稍后再试", code: "RATE_LIMITED" },
      { status: 429, headers: { "Retry-After": String(Math.ceil(limit.retryAfterMs / 1000)) } },
    );
  }

  return NextResponse.json(
    {
      ready: true,
      source: "builtin",
      items: BUILTIN_INDUSTRIES.map((item) => ({
        id: item.id,
        name: item.name,
        baselineTerm: item.categoryTerm,
      })),
    },
    { headers: { "Cache-Control": "public, max-age=300" } },
  );
}
