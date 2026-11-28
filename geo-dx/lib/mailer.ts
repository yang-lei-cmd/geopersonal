// ============================================================
// 发信（QQ 邮箱 SMTP）—— 只为「邮箱验证码」这一件事存在
//
// 边界与取舍：
//   · 凭据**只从环境变量读**（GEO_SMTP_USER / GEO_SMTP_PASS），代码里不落任何默认账号密码；
//     缺任一就 smtpConfigured()=false，上层自动退回「格式校验 + 直接签令牌」的老模式。
//     这样线上没配 SMTP 时只是降级，不会因为「少一个变量」整站 500。
//   · sendVerificationCode **永不抛**：调用方是 route handler，异常逃出去就是 500 白页；
//     统一归一成 { ok:false, error }，让上层决定回 502 还是别的。
//   · error 先 scrub 再截断：SMTP 报错原文里可能带 「Auth user=xxx@qq.com」
//     甚至把授权码回显出来，这些绝不允许进响应体、更不允许进 CLS。
//   · 传输层日志（logger/debug）显式关掉：nodemailer 的 debug 会把 DATA 段打进日志，
//     而正文里就有验证码。日志泄漏验证码等于验证码作废。
//
// 超时（毫秒）：connectionTimeout 10s / greetingTimeout 10s / socketTimeout 15s，
// 外面再套一层 20s 的总闸——Socket 层的超时偶尔会因代理/防火墙表现为「连上了但一直不动」。
// ============================================================
import { createTransport } from "nodemailer";
import type { SendMailOptions } from "nodemailer";

/** 缺省 SMTP 主机与端口：QQ 邮箱（465 = SMTPS，SSL 直连） */
const DEFAULT_HOST = "smtp.qq.com";
const DEFAULT_PORT = 465;

/** 与 nodemailer 的连接级超时；20s 总闸兜住「连上不动」的假死 */
const CONNECTION_TIMEOUT_MS = 10_000;
const GREETING_TIMEOUT_MS = 10_000;
const SOCKET_TIMEOUT_MS = 15_000;
const SEND_TIMEOUT_MS = 20_000;

/** 错误文本上限：够看清「是哪一类失败」，又不至于把上游细节整段带出去 */
const ERROR_TEXT_LIMIT = 120;

/** 主题固定，前端/客户一眼能认出来自 GEO 诊断 */
const SUBJECT = "【GEO 诊断】邮箱验证码";

export interface SmtpConfig {
  host: string;
  port: number;
  user: string;
  pass: string;
}

export interface SendVerificationInput {
  /** 收件人（会做 trim + 小写归一，与 lib/email-verify 的归一化一致） */
  to: string;
  /** 6 位验证码 */
  code: string;
  /** 有效期分钟数，用于正文里那句话；非法值按 10 分钟 */
  ttlMinutes: number;
}

export type SendVerificationResult = { ok: true } | { ok: false; error: string };

function parsePort(raw: string): number {
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isInteger(parsed) || parsed <= 0 || parsed > 65535) return DEFAULT_PORT;
  return parsed;
}

/**
 * 读环境变量。每次调用都重读（不在模块顶层缓存）：
 * 测试里换掉 env 立即生效，配置热更新也不必重启进程。
 */
function readConfig(): SmtpConfig | null {
  const user = process.env.GEO_SMTP_USER?.trim() ?? "";
  const pass = process.env.GEO_SMTP_PASS?.trim() ?? "";
  // 两个都给齐才算「配了」：只有 user 没 pass 是半配置，发信必然 535 失败，
  // 那种情况不如直接降级到 basic 模式，用户至少还能提交体检。
  if (!user || !pass) return null;

  const host = process.env.GEO_SMTP_HOST?.trim() || DEFAULT_HOST;
  const port = parsePort(process.env.GEO_SMTP_PORT?.trim() ?? "");
  return { host, port, user, pass };
}

/** 是否配置了 SMTP。false 时上层退回 basic 模式（格式校验 + 直接签令牌） */
export function smtpConfigured(): boolean {
  return readConfig() !== null;
}

/**
 * 把敏感串从文本里抹掉。
 * 只处理长度 ≥ 3 的串：太短的串做全局替换会误伤正常文案（例如端口号、单个字母）。
 */
function scrub(text: string, secrets: readonly string[]): string {
  let out = text;
  for (const secret of secrets) {
    if (!secret || secret.length < 3) continue;
    out = out.split(secret).join("***");
  }
  return out;
}

/** 需要从错误文本里抹掉的东西：授权码、发件地址、收件地址、验证码本身 */
function secretsOf(config: SmtpConfig, to: string, code: string): string[] {
  const list = [config.pass, code, config.user, config.user.toLowerCase(), to, to.toLowerCase()];
  return [...new Set(list.filter((item) => item.length > 0))];
}

/** 关闭连接：失败也不该影响返回值，异常一律吞掉 */
function closeQuietly(transporter: unknown): void {
  const close = (transporter as { close?: () => void }).close;
  if (typeof close !== "function") return;
  try {
    close.call(transporter);
  } catch {
    // 已经断了 / 从没连上：无所谓
  }
}

function buildMessage(config: SmtpConfig, to: string, code: string, ttlMinutes: number): SendMailOptions {
  // 纯文本，不用 HTML：QQ 邮箱默认拦外链图片，HTML 模板在外贸邮件客户端里还可能被降级成一堆框
  const text = [
    "您好：",
    "",
    "您正在为 GEO 诊断申请邮箱验证码，本次验证码是：",
    "",
    `    ${code}`,
    "",
    `如果不是你本人操作请忽略，验证码 ${ttlMinutes} 分钟内有效。`,
    "",
    "—— GEO 诊断（本邮件由系统自动发送，请勿直接回复）",
  ].join("\n");

  return {
    // 发信人必须就是 SMTP 认证账号：QQ 邮箱 / 多数企业邮箱都会校验 From 与登录账号一致，
    // 不一致直接 501/553 拒掉。需要「显示名」时在 GEO_SMTP_USER 里配不了，这里就不硬塞了。
    from: config.user,
    to,
    subject: SUBJECT,
    text,
  };
}

/** 真正投递：建连接 → 发信 → 无论成败都关掉连接，并套一层总超时 */
async function deliver(config: SmtpConfig, message: SendMailOptions): Promise<void> {
  const transporter = createTransport({
    host: config.host,
    port: config.port,
    // 465 是 SMTPS（连上就 TLS）；587/25 走 STARTTLS，用 requireTLS 强制升级，
    // 不允许「服务器不支持 STARTTLS 就明文发」——明文会把正文里的验证码送到链路中间人手上。
    secure: config.port === 465,
    requireTLS: config.port !== 465,
    auth: { user: config.user, pass: config.pass },
    connectionTimeout: CONNECTION_TIMEOUT_MS,
    greetingTimeout: GREETING_TIMEOUT_MS,
    socketTimeout: SOCKET_TIMEOUT_MS,
    // 传输层日志必须关：debug 会把 DATA 段（含验证码）写进日志
    logger: false,
    debug: false,
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      transporter.sendMail(message),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          // 先关连接再失败：否则这个 socket 会挂着，进程里留一堆半死连接
          closeQuietly(transporter);
          reject(new Error(`SMTP 发送超时（>${SEND_TIMEOUT_MS}ms）`));
        }, SEND_TIMEOUT_MS);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    closeQuietly(transporter);
  }
}

/**
 * 发送一封验证码邮件。
 * **永不抛**：任何失败都归一成 { ok:false, error }，error 已 scrub 且截断到 120 字符。
 */
export async function sendVerificationCode(input: SendVerificationInput): Promise<SendVerificationResult> {
  const to = typeof input?.to === "string" ? input.to.trim().toLowerCase() : "";
  const code = typeof input?.code === "string" ? input.code.trim() : "";
  const ttlMinutes =
    Number.isFinite(input?.ttlMinutes) && input.ttlMinutes > 0 ? Math.floor(input.ttlMinutes) : 10;

  const config = readConfig();
  if (!config) return { ok: false, error: "smtp not configured" };
  if (!to || !code) return { ok: false, error: "missing recipient or code" };

  const secrets = secretsOf(config, to, code);
  try {
    await deliver(config, buildMessage(config, to, code, ttlMinutes));
    return { ok: true };
  } catch (error) {
    // String(err) 比 err.message 多带一层类型名（如 "Error: ..."），排查时更好认；
    // 但它同样可能带凭据，所以必须先 scrub 再截断，顺序不能反。
    const safe = scrub(String(error), secrets).slice(0, ERROR_TEXT_LIMIT);
    return { ok: false, error: safe };
  }
}
