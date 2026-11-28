// ============================================================
// 免费体检前的「邮箱校验」（不是邮箱验证）
//
// 先说清楚边界，避免把这件事包装成它做不到的东西：
//   这里**没有**发出任何一封邮件，因此它**不能证明邮箱归提交者所有**。
//   它只做三件事：格式对不对、域名是不是免费邮箱（可选）、域名有没有 MX（可选）。
//   任何拿到别人邮箱地址的人都能通过这道校验。
//   真正的所有权证明需要「邮件验证码」（发信 + 一次性 code + 有效期 + 频率限制），
//   而那需要一套邮件服务（SMTP / 第三方 ESP / 独立发信云函数），当前环境没有。
//   所以这里的定位是：把「随手填一个 a@a.com」的提交挡掉，并给守法用户一个
//   可校验、可过期的短时令牌，让 /api/submit 能确认「这次提交来自刚刚校验过的地址」。
//
// 三层策略（环境变量 GEO_VERIFY_STRICT 控制，默认最宽松）：
//   默认（未设置）：normalize + 格式校验 → 直接签令牌，method 返回 "basic"。
//       免费邮箱（QQ/163/Gmail…）放行，且**不查 MX**——理由是国内用户绝大多数用
//       QQ/163 邮箱，一上来就拒等于把大多数真实访客挡在门外；而查 MX 又是一次
//       出网依赖，域名解析抖动会变成「服务不可用」。
//   GEO_VERIFY_STRICT=1：再拒绝免费邮箱域名（FREE_MAIL_DOMAIN）→ 再查 MX（NO_MX），
//       method 返回 "strict"。这一档适合「只接受企业邮箱」的场景。
//
// 令牌：`${base64url(email)}.${expEpochMs}.${hmac}`，
// hmac = base64url(HMAC-SHA256(secret, `email:${email}:${exp}`)) 前 22 位，
// 与 report-token 同一种无状态思路：不存表、自带过期时间、篡改即失效。
// secret 来源优先级：GEO_VERIFY_SECRET → GEO_RESULT_SECRET → 进程内随机（只警告一次）。
// ============================================================
import crypto from "node:crypto";
import { resolveMx } from "node:dns/promises";

/** token 里 hmac 的截取长度：22 位 base64url ≈ 132 bit，够挡枚举，又不把 URL 拖长 */
const TOKEN_LENGTH = 22;

/** 令牌默认有效期：30 分钟。体检从填邮箱到提交通常几分钟，留足余量又不至于长期可用 */
const DEFAULT_TTL_MS = 30 * 60 * 1000;

/** MX 查询超时：DNS 卡住时 5 秒就放弃，不能让一次提交挂在这里 */
const MX_TIMEOUT_MS = 5000;

// ------------------------------------------------------------
// 免费邮箱域名表（strict 模式用；默认模式放行，仅用于可诊断性/提示）
// ------------------------------------------------------------
export const FREE_MAIL_DOMAINS: readonly string[] = [
  "qq.com",
  "163.com",
  "126.com",
  "gmail.com",
  "outlook.com",
  "hotmail.com",
  "yahoo.com",
  "sina.com",
  "sohu.com",
  "139.com",
  "189.cn",
  "aliyun.com",
  "foxmail.com",
  "yeah.net",
  "free.fr",
  "proton.me",
  "icloud.com",
];

/** 严格模式开关：GEO_VERIFY_STRICT=1（或 true）才开启；缺省关闭 */
export function strictVerifyEnabled(): boolean {
  const raw = process.env.GEO_VERIFY_STRICT?.trim().toLowerCase();
  return raw === "1" || raw === "true";
}

// ------------------------------------------------------------
// 归一化与格式校验
// ------------------------------------------------------------

/**
 * 归一化：trim + 小写。非字符串一律当空串处理——调用方传数字/null 时
 * 后面会落到 INVALID_EMAIL，而不是在 String() 里产出 "undefined" 这种假地址。
 */
export function normalizeEmail(input: unknown): string {
  return typeof input === "string" ? input.trim().toLowerCase() : "";
}

// local 段：允许常见的 RFC 5322 可见字符，但**不允许**首尾点与连续点
const LOCAL_PART = /^[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[A-Za-z0-9!#$%&'*+/=?^_`{|}~-]+)*$/;
// 域名标签：字母数字开头结尾，中间可有连字符，单段 ≤ 63
const DOMAIN_LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;
// 顶级域：纯字母 ≥ 2 位，或 punycode（xn--…）
const TOP_LABEL = /^(?:[A-Za-z]{2,63}|xn--[A-Za-z0-9-]{2,59})$/;
// 完整域名形状（MX 查询前用：必须至少两段）
const DOMAIN_SHAPE =
  /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)+$/;

/**
 * 格式校验。刻意比 `\S+@\S+\.\S+` 严格：
 *   那个宽松正则会放过 "a@@b.com"、"a@b..com"、"a@-b.com"、"a@b.c"，
 *   让「格式校验通过」变成一句空话。
 * 不支持带引号的 local 段与中文字面域名（需先转 punycode）——对我们够用。
 */
export function isValidEmail(email: string): boolean {
  if (typeof email !== "string" || email.length === 0 || email.length > 254) return false;

  const at = email.indexOf("@");
  if (at <= 0) return false; // 没有 @ 或 @ 在开头
  if (email.indexOf("@", at + 1) !== -1) return false; // 多个 @

  const local = email.slice(0, at);
  const domain = email.slice(at + 1);
  if (local.length > 64 || !LOCAL_PART.test(local)) return false;
  if (domain.length === 0 || domain.length > 253) return false;

  const labels = domain.split(".");
  if (labels.length < 2) return false; // 至少 domain.tld
  if (!labels.every((label) => DOMAIN_LABEL.test(label))) return false;
  return TOP_LABEL.test(labels.at(-1) ?? "");
}

/** 是否免费邮箱域名；含子域（mail.qq.com 算），但不误伤 qq.com.cn 这种不同域名 */
export function isFreeMailDomain(email: string): boolean {
  const at = email.lastIndexOf("@");
  if (at < 0) return false;
  const domain = email
    .slice(at + 1)
    .trim()
    .toLowerCase()
    .replace(/\.$/, "");
  if (!domain) return false;
  return FREE_MAIL_DOMAINS.some((free) => domain === free || domain.endsWith(`.${free}`));
}

// ------------------------------------------------------------
// MX 可收信判断
// ------------------------------------------------------------
type MxAnswer = Awaited<ReturnType<typeof resolveMx>>;

/**
 * 域名是否有可收信的 MX 记录。
 * 任何失败（NXDOMAIN、无 MX、超时、DNS 服务不可用）都返回 false——
 * 对调用方只区分「能收 / 不能确认」；原始错误不往外传，避免把基础设施细节回显给客人。
 */
export async function checkMx(domain: string): Promise<boolean> {
  const target = String(domain ?? "")
    .trim()
    .toLowerCase()
    .replace(/\.$/, "");
  if (!DOMAIN_SHAPE.test(target)) return false; // 形状不对就不必出网

  const answer = await new Promise<MxAnswer | null>((resolve) => {
    // 计时器与解析都收敛在 executor 里：谁先结束谁 resolve，并顺手清掉计时器，
    // 不把 timeout 挂在外面（也就不会出现「定时器忘了 clear」的泄漏）。
    const timer = setTimeout(() => resolve(null), MX_TIMEOUT_MS);
    resolveMx(target).then(
      (records) => {
        clearTimeout(timer);
        resolve(records);
      },
      () => {
        clearTimeout(timer);
        resolve(null);
      },
    );
  });

  if (answer === null) return false;
  return answer.some((record) => record.exchange.trim().length > 0);
}

// ------------------------------------------------------------
// secret 与令牌
// ------------------------------------------------------------
let cachedSecret: string | null = null;
let warnedEphemeral = false;

function verifySecret(): string {
  if (cachedSecret) return cachedSecret;

  const fromVerify = process.env.GEO_VERIFY_SECRET?.trim();
  if (fromVerify) {
    cachedSecret = fromVerify;
    return cachedSecret;
  }

  // 退回复用报告密钥：只配了一个 GEO_RESULT_SECRET 的部署不必再记一个新变量
  const fromResult = process.env.GEO_RESULT_SECRET?.trim();
  if (fromResult) {
    cachedSecret = fromResult;
    return cachedSecret;
  }

  if (!warnedEphemeral) {
    warnedEphemeral = true;
    console.error(
      "[email-verify] 未配置 GEO_VERIFY_SECRET / GEO_RESULT_SECRET：本次进程改用临时随机 secret，" +
        "重启后此前签发的邮箱令牌全部失效（用户提交时会看到「校验过期」）。部署环境请配置 GEO_VERIFY_SECRET。",
    );
  }
  cachedSecret = crypto.randomBytes(32).toString("hex");
  return cachedSecret;
}

function signPayload(email: string, exp: number): string {
  return crypto
    .createHmac("sha256", verifySecret())
    .update(`email:${email}:${exp}`)
    .digest("base64url")
    .slice(0, TOKEN_LENGTH);
}

function timingSafeEqualText(expected: string, actual: string): boolean {
  const left = Buffer.from(expected, "utf8");
  const right = Buffer.from(actual, "utf8");
  if (left.length !== right.length) return false; // 长度不同直接拒，timingSafeEqual 会抛
  return crypto.timingSafeEqual(left, right);
}

/** 严格解码 base64url：Buffer 解码很宽容，必须回编码比对，否则垃圾串也能解出东西 */
function decodePayload(payload: string): string | null {
  try {
    const decoded = Buffer.from(payload, "base64url").toString("utf8");
    if (!decoded) return null;
    if (Buffer.from(decoded, "utf8").toString("base64url") !== payload) return null;
    return decoded;
  } catch {
    return null;
  }
}

/**
 * 签发短时令牌。email 在这里也归一化：签名与校验两侧用同一形态，
 * 用户大小写不同地重填也能验过（令牌本来就不该区分大小写写法）。
 * ttlMs 传负数即得到一枚已过期的令牌（测试用）。
 */
export function signEmailToken(email: string, ttlMs: number = DEFAULT_TTL_MS): { token: string; expiresAt: string } {
  const normalized = normalizeEmail(email);
  const ttl = Number.isFinite(ttlMs) ? ttlMs : DEFAULT_TTL_MS;
  const exp = Math.floor(Date.now() + ttl);
  const payload = Buffer.from(normalized, "utf8").toString("base64url");
  const hmac = signPayload(normalized, exp);
  return { token: `${payload}.${exp}.${hmac}`, expiresAt: new Date(exp).toISOString() };
}

/**
 * 校验令牌。四关全过才 true：
 *   1) 结构是 base64url(email).exp.hmac（恰好三段，都不为空）；
 *   2) exp 是正整数且**未过期**；
 *   3) payload 严格解出，且就是要校验的那个邮箱；
 *   4) hmac 常数时间比较通过（改一位、改 exp 都会换签名内容）。
 */
export function verifyEmailToken(email: string, token: unknown): boolean {
  if (typeof token !== "string" || token.length === 0) return false;

  const parts = token.split(".");
  if (parts.length !== 3) return false;
  const [payload, expRaw, signature] = parts;
  if (!payload || !expRaw || !signature) return false;

  const exp = Number(expRaw);
  if (!Number.isSafeInteger(exp) || exp <= 0) return false;
  if (exp <= Date.now()) return false;

  const decoded = decodePayload(payload);
  if (decoded === null) return false;
  if (decoded !== normalizeEmail(email)) return false;

  return timingSafeEqualText(signPayload(decoded, exp), signature);
}

// ------------------------------------------------------------
// 主入口
// ------------------------------------------------------------
export type EmailVerifyFailureCode = "INVALID_EMAIL" | "FREE_MAIL_DOMAIN" | "NO_MX";

export type EmailVerifyResult =
  | { ok: true; email: string; token: string; expiresAt: string; method: "basic" | "strict" }
  | { ok: false; code: string; message: string };

export interface VerifyEmailOptions {
  /**
   * 仅测试注入：替换 DNS 查询，避免单元测试真的出网。
   * 生产调用（route handler）不传，走真实 checkMx。
   */
  checkMx?: (domain: string) => Promise<boolean>;
}

/**
 * 免费体检前的邮箱校验。顺序：归一化 → 格式 →（strict）免费域名 →（strict）MX → 签发。
 * 默认档不查 DNS：国内免费邮箱用户占绝大多数，且 DNS 抖动不该变成提交失败。
 */
export async function verifyEmailForFreeCheck(
  emailRaw: unknown,
  options: VerifyEmailOptions = {},
): Promise<EmailVerifyResult> {
  const email = normalizeEmail(emailRaw);
  if (!isValidEmail(email)) {
    return { ok: false, code: "INVALID_EMAIL", message: "邮箱格式不正确，请填写常用邮箱（例如 you@your-company.com）。" };
  }

  const strict = strictVerifyEnabled();

  if (!strict) {
    // 默认最宽松：免费邮箱放行、不查 MX，直接签发
    const signed = signEmailToken(email);
    return { ok: true, email, token: signed.token, expiresAt: signed.expiresAt, method: "basic" };
  }

  if (isFreeMailDomain(email)) {
    return {
      ok: false,
      code: "FREE_MAIL_DOMAIN",
      message: "当前启用了严格校验：请使用企业或机构邮箱，QQ / 163 / Gmail 等免费邮箱无法通过。",
    };
  }

  const domain = email.slice(email.lastIndexOf("@") + 1);
  let receivable = false;
  try {
    receivable = await (options.checkMx ?? checkMx)(domain);
  } catch {
    // 注入的解析器抛错也只当「不能确认」，不把异常细节带到响应里
    receivable = false;
  }
  if (!receivable) {
    return {
      ok: false,
      code: "NO_MX",
      message: "该域名收不到邮件（未查到 MX 记录），请换一个能正常收信的邮箱域名。",
    };
  }

  const signed = signEmailToken(email);
  return { ok: true, email, token: signed.token, expiresAt: signed.expiresAt, method: "strict" };
}
