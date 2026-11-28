// ============================================================
// POST /api/admin/logout —— 清掉后台 cookie
//
// 不需要鉴权：能清掉自己浏览器里的 cookie 不是权限，是常识。
// 清的时候顺手把值置空 + Max-Age=0，避免「cookie 还在但没人看」的歧义。
// ============================================================
import { NextResponse } from "next/server";
import { buildClearCookie, isSecureRequest } from "@/lib/admin-session";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<NextResponse> {
  return NextResponse.json(
    { ok: true },
    {
      status: 200,
      headers: {
        "Cache-Control": "no-store",
        "Set-Cookie": buildClearCookie(isSecureRequest(request)),
      },
    },
  );
}
