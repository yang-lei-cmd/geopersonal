// ============================================================
// POST /api/admin/login —— 用 GEO_ADMIN_TOKEN 换一枚 12 小时的后台 cookie
//
// 为什么要有这一跳：口令放地址栏会被浏览器历史、反向代理日志、截图带走。
// 这里只在 POST body 里收一次口令，回一个 HttpOnly cookie，之后后台页面不再碰口令。
//
// 防护：
//   - 未配置口令 → 503（后台整体关闭，不是「空口令可登录」）；
//   - 每 IP 15 分钟最多 10 次尝试（成功的也计数：连续换 token 本身就是可疑行为）；
//   - 常量时间比较（lib/admin-gate.ts 的 adminTokenMatches）；
//   - 失败一律同一句话，不区分「没配」「口令错」「空的」。
// ============================================================
import { NextResponse } from "next/server";
import { ADMIN_LOGIN_GLOBAL } from "@/lib/config";
import { adminGateConfigured, adminTokenMatches } from "@/lib/admin-gate";
import { buildSessionCookie, createSessionValue, isSecureRequest, sessionSecret } from "@/lib/admin-session";
import { clientIp, hit } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const WINDOW_MS = 15 * 60 * 1000;
const MAX_ATTEMPTS = 10;

function noStore(body: unknown, status: number, headers: Record<string, string> = {}): NextResponse {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store", ...headers } });
}

export async function POST(request: Request): Promise<NextResponse> {
  const secret = sessionSecret();
  if (!secret) {
    return noStore(
      {
        error: adminGateConfigured()
          ? "后台暂时不可用。"
          : "后台未启用：请先在环境变量里设置 GEO_ADMIN_TOKEN=<长随机串> 并重启服务。",
        code: "ADMIN_DISABLED",
      },
      503,
    );
  }

  const ip = clientIp(request.headers);
  // 全站兜底必须排在单 IP 检查之前：clientIp 在平台不注入 x-real-ip 时可被
  // X-Forwarded-For 伪造（实测：换一个伪造头就换一个桶），单 IP 那层等于没有。
  // 口令爆破是对整个后台的尝试，额度按全站算才挡得住。
  const globalLimit = hit("admin-login:global", ADMIN_LOGIN_GLOBAL.windowMs, ADMIN_LOGIN_GLOBAL.max);
  if (!globalLimit.ok) {
    return noStore(
      {
        error: `尝试太频繁，请 ${Math.ceil(globalLimit.retryAfterMs / 60000)} 分钟后再试。`,
        code: "RATE_LIMITED",
      },
      429,
      { "Retry-After": String(Math.ceil(globalLimit.retryAfterMs / 1000)) },
    );
  }

  const limit = hit(`admin-login:${ip}`, WINDOW_MS, MAX_ATTEMPTS);
  if (!limit.ok) {
    return noStore(
      {
        error: `尝试太频繁，请 ${Math.ceil(limit.retryAfterMs / 60000)} 分钟后再试。`,
        code: "RATE_LIMITED",
      },
      429,
      { "Retry-After": String(Math.ceil(limit.retryAfterMs / 1000)) },
    );
  }

  let token = "";
  try {
    const body = (await request.json()) as { token?: unknown };
    token = typeof body.token === "string" ? body.token : "";
  } catch {
    return noStore({ error: "请求格式不对。" }, 400);
  }

  if (!adminTokenMatches(token)) {
    return noStore({ error: "凭据不对。" }, 401);
  }

  const cookie = buildSessionCookie(createSessionValue(Date.now(), secret), isSecureRequest(request));
  return noStore({ ok: true }, 200, { "Set-Cookie": cookie });
}
