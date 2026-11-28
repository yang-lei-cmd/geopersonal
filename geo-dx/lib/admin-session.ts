// ============================================================
// 管理后台的登录态：一枚 HttpOnly 签名 cookie
//
// 为什么不直接用 ?token= 走到底：
//   把口令放在地址栏里，会进浏览器历史、进反向代理访问日志、进任何人截的屏；
//   而「登录一次、后续带 cookie」只有 cookie 会出现在请求头里，且 nosniff + HttpOnly
//   可以挡住 JS 读取。口令本身仍然是唯一的秘密（GEO_ADMIN_TOKEN），这里只做**短时凭证**。
//
// 模型：
//   cookie 值 = "<签发时间戳>.<HMAC-SHA256(口令, 'admin.v1.' + 时间戳) 的 base64url>"
//   有效期 12 小时；`timingSafeEqual` 比较，长度不等直接拒。
//   口令（GEO_ADMIN_TOKEN）一旦轮换，所有旧 cookie 立即失效——这是我们要的行为。
//   **未配置口令 = 后台关闭**（不是默认放行），与 lib/admin-gate.ts 同一口径。
// ============================================================
import crypto from "node:crypto";
import { cookies } from "next/headers";

export const ADMIN_COOKIE = "geo_admin";
export const SESSION_TTL_MS = 12 * 60 * 60 * 1000;
export const SESSION_MAX_AGE_SEC = Math.floor(SESSION_TTL_MS / 1000);

const CONTEXT = "admin.v1.";

/** 当前配置的口令；未配置返回 null（= 后台关闭） */
export function sessionSecret(): string | null {
  const token = (process.env.GEO_ADMIN_TOKEN ?? "").trim();
  return token.length > 0 ? token : null;
}

function digest(issuedAt: number, secret: string): Buffer {
  return crypto.createHmac("sha256", secret).update(`${CONTEXT}${issuedAt}`).digest();
}

/** 签发：返回 "<ms>.<base64url 签名>" */
export function createSessionValue(issuedAt: number, secret: string): string {
  return `${issuedAt}.${digest(issuedAt, secret).toString("base64url")}`;
}

/**
 * 校验。宽松只体现在「容忍前后空白」，其余任何异常一律 false：
 * 格式不对、时间戳非整数、未来时间（时钟回拨/伪造）、超过 12 小时、签名不符。
 */
export function verifySessionValue(value: string | null | undefined, secret: string, now: number = Date.now()): boolean {
  if (!value) return false;
  const trimmed = value.trim();
  const dot = trimmed.indexOf(".");
  if (dot <= 0 || dot === trimmed.length - 1) return false;

  const stampRaw = trimmed.slice(0, dot);
  const signature = trimmed.slice(dot + 1);
  if (!/^\d{1,16}$/.test(stampRaw)) return false;

  const issuedAt = Number(stampRaw);
  if (!Number.isSafeInteger(issuedAt)) return false;
  const age = now - issuedAt;
  // 未来时间留 60s 余量给多机时钟漂移，超过就当作伪造
  if (age < -60_000 || age > SESSION_TTL_MS) return false;

  const expected = digest(issuedAt, secret);
  const presented = Buffer.from(signature, "base64url");
  if (presented.length !== expected.length) return false;
  return crypto.timingSafeEqual(presented, expected);
}

/** 从 Cookie 请求头里取某个 cookie（不引第三方解析器：这里只需要一个名字） */
export function readCookieValue(header: string | null | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const eq = part.indexOf("=");
    if (eq <= 0) continue;
    if (part.slice(0, eq).trim() !== name) continue;
    const raw = part.slice(eq + 1).trim();
    if (!raw) return null;
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return null;
}

/** 拼 Set-Cookie：HttpOnly 一定在；Secure 只在 https 下加（本地 http 调试也要能登录） */
export function buildSessionCookie(value: string, secure: boolean, maxAgeSec: number = SESSION_MAX_AGE_SEC): string {
  const parts = [
    `${ADMIN_COOKIE}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${maxAgeSec}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

/** 清 cookie：Max-Age=0 让它立刻过期（值留空，避免被当成有效凭证） */
export function buildClearCookie(secure: boolean): string {
  const parts = [`${ADMIN_COOKIE}=`, "Path=/", "HttpOnly", "SameSite=Lax", "Max-Age=0"];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

/** 反向代理后面看 X-Forwarded-Proto；没有就按 URL 判断 */
export function isSecureRequest(request: Request): boolean {
  const proto = request.headers.get("x-forwarded-proto");
  if (proto) return proto.split(",")[0]?.trim() === "https";
  try {
    return new URL(request.url).protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * 接口侧（同步）：请求里是否带了一个有效后台 cookie。
 * 给 lib/admin-gate.ts 复用，这样 /history、/api/jobs 也能吃 cookie，不必每次把口令塞进地址。
 */
export function hasAdminSessionCookie(request: Request): boolean {
  const secret = sessionSecret();
  if (!secret) return false;
  return verifySessionValue(readCookieValue(request.headers.get("cookie"), ADMIN_COOKIE), secret);
}

/** 服务端组件侧（异步）：当前请求是否已登录 */
export async function isAdminSession(): Promise<boolean> {
  const secret = sessionSecret();
  if (!secret) return false;
  const store = await cookies();
  return verifySessionValue(store.get(ADMIN_COOKIE)?.value ?? null, secret);
}

/** 是否配置了后台口令（未配置时页面要给引导，而不是让人对着登录框输空口令） */
export async function isAdminConfigured(): Promise<boolean> {
  return sessionSecret() !== null;
}
