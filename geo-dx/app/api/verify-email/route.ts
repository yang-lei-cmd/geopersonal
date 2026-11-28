// POST /api/verify-email —— 免费体检开始前的邮箱校验（签发短时令牌）
//
// 前端流程：先调本接口拿到 token → 提交体检时把它一并带上。
// 注意这里的语义边界：**没有发信、没有验证码，所以它不证明邮箱归谁所有**，
// 只挡住随手乱填的地址。真正的所有权证明需要邮件验证码 + 邮件服务，
// 当前环境没有，所以不要把本接口当成「邮箱已验证」对外表述。
//
// 策略由 lib/email-verify.ts 决定（默认只做格式校验，GEO_VERIFY_STRICT=1 才加严）。
//
// 三件必须做对的事：
//   1) 限流：这是公网无鉴权接口，且 strict 档会触发 DNS 查询——每 IP 10 分钟 10 次；
//   2) 日志脱敏：邮箱是个人信息，日志里只留 a***@b.com；DNS 原始错误一律不回显；
//   3) 错误码与状态码一一对应，前端才能区分「改邮箱」和「稍后重试」。
import { NextResponse } from "next/server";
import { verifyEmailForFreeCheck } from "@/lib/email-verify";
import { clientIp, hit, peek } from "@/lib/rate-limit";
import { maskEmail as maskVerifiedEmail, isEmailUsedForFree, pushVerifiedEmail, recordVerifiedEmail } from "@/lib/verified-emails";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** 每 IP 10 分钟 10 次：正常用户填错一两次就够用，刷库的会立刻撞墙 */
const RATE = { windowMs: 10 * 60 * 1000, max: 10 } as const;

/** 日志脱敏：a***@b.com。绝对不要打全量邮箱进 CLS */
function maskEmail(raw: unknown): string {
  const email = typeof raw === "string" ? raw.trim() : "";
  const at = email.lastIndexOf("@");
  if (at <= 0) return "(invalid)";
  return `${email.slice(0, 1)}***@${email.slice(at + 1)}`;
}

/** 失败码 → HTTP 状态：400 是「改邮箱」，422 是「这个域名收不到信」，其余按服务端异常 */
function statusFor(code: string): number {
  if (code === "INVALID_EMAIL" || code === "FREE_MAIL_DOMAIN") return 400;
  if (code === "NO_MX") return 422;
  return 500;
}

function fail(code: string, message: string, status: number, headers?: Record<string, string>): NextResponse {
  return NextResponse.json(
    { ok: false, code, message },
    { status, headers: { "Cache-Control": "no-store", ...(headers ?? {}) } },
  );
}

export async function POST(request: Request): Promise<NextResponse> {
  const ipKey = `verify-email:${clientIp(request.headers)}`;

  // 先 peek 再 hit：被拦下的请求不该继续消耗额度（与 /api/submit 同一套写法）
  const gate = peek(ipKey, RATE.windowMs, RATE.max);
  if (!gate.ok) {
    return fail("RATE_LIMITED", "邮箱校验请求太频繁，请稍后再试。", 429, {
      "Retry-After": String(Math.max(1, Math.ceil(gate.retryAfterMs / 1000))),
    });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    // 畸形 JSON 不计额度：否则一串垃圾请求就能把同一个出口 IP 下正常用户的 10 次吃光
    return fail("INVALID_JSON", "请求体不是合法 JSON。", 400);
  }

  const emailRaw = (body as { email?: unknown } | null)?.email;
  hit(ipKey, RATE.windowMs, RATE.max);

  let result: Awaited<ReturnType<typeof verifyEmailForFreeCheck>>;
  try {
    result = await verifyEmailForFreeCheck(emailRaw);
  } catch {
    // 任何未预期异常都收敛成 500，且不把内部错误文本回给调用方
    console.error(`[verify-email] 校验流程异常 ${maskEmail(emailRaw)}`);
    return fail("INTERNAL_ERROR", "邮箱校验暂时不可用，请稍后重试。", 500);
  }

  if (!result.ok) {
    // message 是我们自己写的中文文案，不含 dns 原始错误；日志同样只留脱敏邮箱
    console.warn(`[verify-email] ${result.code} ${maskEmail(emailRaw)}`);
    return fail(result.code, result.message, statusFor(result.code));
  }

  // 「校验过就算用掉」：先判这个邮箱是否已经校验过；已用直接 409，且不再落新记录。
  // 云端不可用时不放行——否则断网就能靠反复校验无限拿免费额度。
  const alreadyUsed = await isEmailUsedForFree(result.email);
  if (alreadyUsed === null) {
    return fail("EMAIL_USED_UNKNOWN", "暂时无法确认该邮箱的使用状态，请稍后重试。", 503);
  }
  if (alreadyUsed) {
    return fail(
      "EMAIL_ALREADY_USED",
      "这个邮箱已经用掉过一次免费体检了。想再测可以换个邮箱，或联系我们开通正式诊断。",
      409,
    );
  }

  // 校验通过即落一条记录（后台要看到「谁校验了邮箱」，即使他没提交体检）。
  // 这条记录本身就是「已用」的凭据：下次同一邮箱来校验会被上面的判断挡住。
  // 记录失败不阻断校验：写盘抖动不该让用户白填一遍邮箱；提交体检时还会再绑一次。
  try {
    const record = recordVerifiedEmail({ email: result.email, ip: clientIp(request.headers) });
    void pushVerifiedEmail(record);
  } catch (error) {
    console.error(`[verify-email] 校验记录写入失败 ${maskVerifiedEmail(result.email)}:`, (error as Error).message);
  }

  return NextResponse.json(
    { ok: true, email: result.email, token: result.token, expiresAt: result.expiresAt, method: result.method },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}
