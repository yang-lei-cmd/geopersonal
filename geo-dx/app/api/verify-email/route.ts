// POST /api/verify-email —— 免费体检开始前的邮箱校验（第一步：发码 / 签发短时令牌）
//
// 两种模式，由**环境变量是否配了 SMTP** 决定，前端按响应里的 method 分流：
//
//   A. code 模式（配了 GEO_SMTP_USER + GEO_SMTP_PASS）
//      校验格式 → 判该邮箱是否已用掉免费额度 → 生成 6 位验证码并发信
//      → 200 { ok:true, method:"code", pending:true, expiresAt }，**不发令牌**。
//      真正的令牌在第二步 POST /api/verify-email/confirm 用验证码换。
//      这一档才真正证明「邮箱归提交者所有」。
//
//   B. basic 模式（没配 SMTP —— 线上降级路径，绝不允许因此整站不可用）
//      沿用老逻辑：格式校验通过就直接签一枚短时令牌，method:"basic"。
//      注意这一档**没有发信、没有验证码，不能证明邮箱归谁所有**，
//      只挡住「随手填一个 a@a.com」。不要把 basic 模式的通过当成「邮箱已验证」对外表述。
//
// 两档都必须做对的事（改动时别退步）：
//   1) 限流：公网无鉴权接口，且 strict 档会触发 DNS 查询——每 IP 10 分钟 10 次；
//   2) 日志脱敏：邮箱是个人信息，日志里只留 a***@b.com；验证码**一个字都不许进日志**；
//      SMTP 报错原文可能带授权码，只留在 lib/mailer 里 scrub 过的那份；
//   3) 错误码与状态码一一对应，前端才能区分「改邮箱」「稍后重试」「重新发码」。
import { NextResponse } from "next/server";
import { verifyEmailForFreeCheck } from "@/lib/email-verify";
import { clientIp, hit, peek } from "@/lib/rate-limit";
import { maskEmail as maskVerifiedEmail, isEmailUsedForFree, pushVerifiedEmail, recordVerifiedEmail } from "@/lib/verified-emails";
import { sendVerificationCode, smtpConfigured } from "@/lib/mailer";
import { CODE_TTL_MS, discardCode, issueCodeWithCloud } from "@/lib/verify-codes";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** 每 IP 10 分钟 10 次：正常用户填错一两次就够用，刷库的会立刻撞墙 */
const RATE = { windowMs: 10 * 60 * 1000, max: 10 } as const;

/** 发码失败时告诉前端「多久后可以重发」：与 lib/verify-codes 的冷却一致 */
const RESEND_RETRY_AFTER_SEC = 60;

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
  const ip = clientIp(request.headers);
  const ipKey = `verify-email:${ip}`;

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

  // 「校验过就算用掉」：先判这个邮箱是否已经用掉过免费额度；已用直接 409，且不再落新记录。
  // 云端不可用时不放行——否则断网就能靠反复校验无限拿免费额度。
  // 两种模式都要判：basic 模式判完就落记录，code 模式判完才发信（配额不能被白刷）。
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

  // ---------------------------------------------------------------
  // B. basic 模式：没配 SMTP，维持原逻辑（格式校验通过 → 直接签令牌）
  // ---------------------------------------------------------------
  if (!smtpConfigured()) {
    // 校验通过即落一条记录（后台要看到「谁校验了邮箱」，即使他没提交体检）。
    // 这条记录本身就是「已用」的凭据：下次同一邮箱来校验会被上面的判断挡住。
    // 记录失败不阻断校验：写盘抖动不该让用户白填一遍邮箱；提交体检时还会再绑一次。
    try {
      const record = recordVerifiedEmail({ email: result.email, ip });
      void pushVerifiedEmail(record);
    } catch (error) {
      console.error(`[verify-email] 校验记录写入失败 ${maskVerifiedEmail(result.email)}:`, (error as Error).message);
    }

    return NextResponse.json(
      { ok: true, email: result.email, token: result.token, expiresAt: result.expiresAt, method: result.method },
      { status: 200, headers: { "Cache-Control": "no-store" } },
    );
  }

  // ---------------------------------------------------------------
  // A. code 模式：发码，不发令牌（令牌要等第二步验码成功才换）
  // ---------------------------------------------------------------
  // 注意：这里**不**调 recordVerifiedEmail。code 模式下「校验过」= 真的收到信并填对码，
  // 那一步在 /api/verify-email/confirm 里落记录。提前落会把「只填了邮箱」当成「已用掉」。
  const issued = await issueCodeWithCloud(result.email);
  if (!issued.ok) {
    // 冷却/窗口/全站上限：都是「等一等再来」，429。冷却给 Retry-After，其余不给（等 10 分钟才有意义）
    console.warn(`[verify-email] 发码被限 ${issued.code} ${maskEmail(result.email)}`);
    return fail(
      issued.code,
      issued.message,
      429,
      issued.code === "COOLDOWN" ? { "Retry-After": String(RESEND_RETRY_AFTER_SEC) } : undefined,
    );
  }

  const sent = await sendVerificationCode({
    to: result.email,
    code: issued.code,
    ttlMinutes: Math.round(CODE_TTL_MS / 60000),
  });

  if (!sent.ok) {
    // 信没发出去：把刚生成的码和这次发码时刻一起撤掉，
    // 否则用户点「重试」会撞 60 秒冷却——而他根本没收到任何邮件。
    discardCode(result.email);
    // sent.error 已由 lib/mailer scrub（授权码/邮箱/验证码都被抹成 ***）并截断到 120 字符
    console.error(`[verify-email] 验证码发送失败 ${maskEmail(result.email)}: ${sent.error}`);
    return fail("MAIL_SEND_FAILED", "验证码发送失败，请稍后重试", 502);
  }

  return NextResponse.json(
    { ok: true, method: "code", pending: true, expiresAt: issued.expiresAt },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}
