// GET /api/config —— 把「免费模式的边界」告诉前端
//
// 为什么不在前端直接读 process.env：client component 打包时 process.env 会被静态替换，
// 服务端改配置前端不会跟着变；而且把限流额度写在客户端也容易被误当成「服务端已信任」。
// 统一由一个接口下发，前端只用来展示文案。
import { NextResponse } from "next/server";
import {
  FREE_MODE,
  FREE_PROFILE,
  GLOBAL_DAILY,
  LEAD_PER_IP,
  LEAD_TTL_DAYS,
  OPERATOR_CONTACT_EMAIL,
  OPERATOR_NAME,
  PER_IP,
  PRIVACY_VERSION,
  PUBLIC_BRAND_NAME,
  REPORT_TTL_DAYS,
} from "@/lib/config";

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
    leadTtlDays: LEAD_TTL_DAYS,
    privacyVersion: PRIVACY_VERSION,
    // 合规信息：前端要能显示"谁在收数据"与保留期。
    // 只回传"是否已配置"，不回传备案号等长串——前端展示用页脚/隐私页的服务端渲染即可。
    operatorConfigured: Boolean(OPERATOR_NAME && OPERATOR_CONTACT_EMAIL),
    publicBrandName: PUBLIC_BRAND_NAME,
  });
}
