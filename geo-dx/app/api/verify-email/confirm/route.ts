// POST /api/verify-email/confirm —— 第二步：用 6 位验证码换令牌
//
// 与 /api/verify-email 的分工：
//   · /api/verify-email          —— 发码（method:"code"）或降级直通（method:"basic"）
//   · /api/verify-email/confirm  —— 验码 → 签令牌 → 「校验过就算用掉」
//
// 「校验过就算用掉」的落脚点在这里：验码成功的那一刻就 recordVerifiedEmail + pushVerifiedEmail。
// 为什么不在发码时落：客户可能填了邮箱却没收到信、或者换了个邮箱——
// 发码即记「已用」会把没走完流程的人白白锁死。只有真的填入收到的码才算证明所有权。
//
// 三条纪律（与 /api/verify-email 同款）：
//   1) 限流：验码是猜码的入口，每 IP 10 分钟 20 次；单条码另有「错 5 次作废」兜底；
//      畸形 JSON 不耗额度（否则垃圾请求就能把正常用户的额度吃光）。
//   2) 日志脱敏：只打 a***@b.com；验证码本身一个字都不进日志。
//   3) 错误码齐全：CODE_EXPIRED / CODE_WRONG / CODE_MISSING 是 400（改行为再试），
//      CODE_TOO_MANY 是 429（这条码已经废了，必须重新发）。
import { NextResponse } from "next/server";
import { isValidEmail, normalizeEmail, signEmailToken } from "@/lib/email-verify";
import { clientIp, hit, peek } from "@/lib/rate-limit";
import { checkCodeWithCloud } from "@/lib/verify-codes";
import {
  maskEmail as maskVerifiedEmail,
  pushVerifiedEmail,
  recordVerifiedEmail,
} from "@/lib/verified-emails";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** 每 IP 10 分钟 20 次：正常用户输错一两次就够，猜码的会立刻撞墙 */
const RATE = { windowMs: 10 * 60 * 1000, max: 20 } as const;

/** VerifyCodeFailure → 对外错误码 / 文案 / 状态码。文案都是我们自己写的，不含内部细节 */
const FAILURE_MAP = {
  EXPIRED: {
    code: "CODE_EXPIRED",
    message: "验证码已过期，请重新发送验证码。",
    status: 400,
  },
  WRONG: {
    code: "CODE_WRONG",
    message: "验证码不对，请检查后重试。",
    status: 400,
  },
  MISSING: {
    code: "CODE_MISSING",
    message: "没有可用的验证码，请先获取验证码。",
    status: 400,
  },
  TOO_MANY: {
    code: "CODE_TOO_MANY",
    message: "验证码错误次数过多，已作废，请重新发送。",
    status: 429,
  },
} as const;

/** 日志脱敏：a***@b.com。绝对不要打全量邮箱进 CLS */
function maskEmail(raw: unknown): string {
  const email = typeof raw === "string" ? raw.trim() : "";
  const at = email.lastIndexOf("@");
  if (at <= 0) return "(invalid)";
  return `${email.slice(0, 1)}***@${email.slice(at + 1)}`;
}

function fail(code: string, message: string, status: number, headers?: Record<string, string>): NextResponse {
  return NextResponse.json(
    { ok: false, code, message },
    { status, headers: { "Cache-Control": "no-store", ...(headers ?? {}) } },
  );
}

export async function POST(request: Request): Promise<NextResponse> {
  const ip = clientIp(request.headers);
  const ipKey = `verify-email-confirm:${ip}`;

  // 先 peek 再 hit：被拦下的请求不该继续消耗额度
  const gate = peek(ipKey, RATE.windowMs, RATE.max);
  if (!gate.ok) {
    return fail("RATE_LIMITED", "验证码提交太频繁，请稍后再试。", 429, {
      "Retry-After": String(Math.max(1, Math.ceil(gate.retryAfterMs / 1000))),
    });
  }

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    // 畸形 JSON 不计额度
    return fail("INVALID_JSON", "请求体不是合法 JSON。", 400);
  }

  const payload = body as { email?: unknown; code?: unknown } | null;
  const emailRaw = payload?.email;
  const codeRaw = payload?.code;
  hit(ipKey, RATE.windowMs, RATE.max);

  // 邮箱归一化后再比对：发码时存的是归一化后的键，这里不归一会永远 MISSING
  const email = normalizeEmail(emailRaw);
  if (!isValidEmail(email)) {
    console.warn(`[verify-email/confirm] INVALID_EMAIL ${maskEmail(emailRaw)}`);
    return fail("INVALID_EMAIL", "邮箱格式不正确，请返回上一步重新填写。", 400);
  }

  let checked: Awaited<ReturnType<typeof checkCodeWithCloud>>;
  try {
    checked = await checkCodeWithCloud(email, codeRaw);
  } catch {
    // lib/verify-codes 在「文件读不动」时会上抛——那确实是服务端故障，别报成「码错了」
    console.error(`[verify-email/confirm] 验证码存储异常 ${maskEmail(email)}`);
    return fail("INTERNAL_ERROR", "验证暂时不可用，请稍后重试。", 500);
  }

  if (!checked.ok) {
    const mapped = FAILURE_MAP[checked.reason];
    // 只留脱敏邮箱 + 结果码；codeRaw 绝不进日志
    console.warn(`[verify-email/confirm] ${mapped.code} ${maskEmail(email)}`);
    return fail(mapped.code, mapped.message, mapped.status);
  }

  // 验码通过 → 签发 30 分钟短时令牌，/api/submit 用它确认「这次提交来自刚刚验证过的地址」
  const signed = signEmailToken(email);

  // 「校验过就算用掉」：立刻落一条记录 + 推云端做跨实例/重启后的兜底。
  // 写盘失败不阻断验码：用户已经把收到的码填对了，不该再让他重走一遍流程；
  // 而本地记录是「已用」的判定依据，写不进去属于需要人看的告警，所以用 console.error 留痕。
  try {
    const record = recordVerifiedEmail({ email, ip });
    void pushVerifiedEmail(record);
  } catch (error) {
    console.error(
      `[verify-email/confirm] 校验记录写入失败 ${maskVerifiedEmail(email)}: ${(error as Error).message}`,
    );
  }

  return NextResponse.json(
    { ok: true, email, token: signed.token, expiresAt: signed.expiresAt },
    { status: 200, headers: { "Cache-Control": "no-store" } },
  );
}
