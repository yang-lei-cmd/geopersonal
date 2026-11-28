// GET /api/config —— 把「免费模式的边界」告诉前端
//
// 为什么不在前端直接读 process.env：client component 打包时 process.env 会被静态替换，
// 服务端改配置前端不会跟着变；而且把限流额度写在客户端也容易被误当成「服务端已信任」。
// 统一由一个接口下发，前端只用来展示文案。
import { NextResponse } from "next/server";
import { FREE_MODE, FREE_PROFILE, GLOBAL_DAILY, LEAD_PER_IP, PER_IP, PRIVACY_VERSION, REPORT_TTL_DAYS } from "@/lib/config";

export const dynamic = "force-dynamic";

export async function GET(): Promise<NextResponse> {
  return NextResponse.json({
    freeMode: FREE_MODE,
    profile: FREE_PROFILE,
    perIpMax: PER_IP.max,
    perIpWindowHours: PER_IP.windowMs / 3600000,
    globalDailyMax: GLOBAL_DAILY.max,
    leadPerIpMax: LEAD_PER_IP.max,
    reportTtlDays: REPORT_TTL_DAYS,
    privacyVersion: PRIVACY_VERSION,
  });
}
