// ============================================================
// 邮箱验证码存储（进程内 + 本地文件双写）
//
// 为什么还要写文件：容器重建后进程内存清空，但 data/ 在同一个磁盘上，
// 验证码不会因为一次发版/重启就全灭（客户刚收到的码还能用）。
// 但**不依赖**它：文件读不动就上抛、内容坏了就隔离，内存始终是权威工作副本。
// 多实例部署时各实例各算各的（与 lib/rate-limit 同一取舍，由 instance-guard 保证单实例）。
//
// 存储的是 sha256(code + email) 而不是明文：
//   · 文件被误打进备份 / 被打包带走时，拿到文件也反推不出还能用的码；
//   · 日志/后台展示都不需要看到码。
//   比较用逐字节常数时间（timingSafeEqual），避免按位比较泄漏匹配前缀。
//
// 四道闸门（都是硬上限，不接受「稍微超一点」）：
//   1) 同一邮箱 60 秒冷却 —— 双击/连点不该发出两封；
//   2) 同一邮箱 10 分钟内最多 5 次 —— 防拿同一个邮箱刷信；
//   3) 全站每小时最多 200 次 —— QQ 邮箱对单账号有日发信量限制，超了会被封号；
//   4) 校验错 5 次即作废 —— 6 位码有 100 万种，不给枚举机会。
//
// 生效期 10 分钟，成功后立刻删除（一次性）。
// 过期条目保留 1 小时的宽限才清理：这样 checkCode 还能回 EXPIRED（「重新发送」）
// 而不是 MISSING（「你根本没申请过」）——两者对用户是两种完全不同的动作。
// ============================================================
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { deleteVerifyCodeRemote, putVerifyCodeRemote, takeVerifyCodeRemote } from "./persist";

/** 验证码有效期：10 分钟 */
export const CODE_TTL_MS = 10 * 60 * 1000;
/** 同一邮箱两次发码的最小间隔 */
export const COOLDOWN_MS = 60 * 1000;
/** 同一邮箱的滑动窗口与上限 */
export const EMAIL_WINDOW_MS = 10 * 60 * 1000;
export const EMAIL_MAX_PER_WINDOW = 5;
/** 全站滑动窗口与上限 */
export const GLOBAL_WINDOW_MS = 60 * 60 * 1000;
export const GLOBAL_MAX_PER_WINDOW = 200;
/** 一条验证码最多容忍几次错码（第 5 次直接作废） */
export const MAX_ATTEMPTS = 5;

/** 过期条目再留这么久才真正删掉，好让 checkCode 能回 EXPIRED */
const EXPIRY_GRACE_MS = 60 * 60 * 1000;
/** 条目上限：再多就是有人在刷，超出部分按「最先过期」丢弃 */
const MAX_ENTRIES = 2000;

const FILE_NAME = "verify-codes.json";

export type VerifyCodeFailure = "EXPIRED" | "WRONG" | "MISSING" | "TOO_MANY";

export type IssueCodeResult =
  | { ok: true; code: string; expiresAt: string }
  | { ok: false; code: string; message: string };

export type CheckCodeResult = { ok: true } | { ok: false; reason: VerifyCodeFailure };

export interface IssueCodeOptions {
  /** 仅测试注入：把「现在」钉死，否则没法在一个用例里走完 10 分钟 */
  now?: number;
}

export interface CheckCodeOptions {
  /** 仅测试注入，同上 */
  now?: number;
}

export interface ResetOptions {
  /** 仅测试：保留磁盘文件，用来模拟「进程重启但磁盘还在」 */
  keepFile?: boolean;
}

interface CodeEntry {
  /** sha256(code + email) 的十六进制 */
  hash: string;
  issuedAt: number;
  expiresAt: number;
  /** 已经错了多少次 */
  attempts: number;
}

interface VerifyCodesState {
  /** email → 当前有效的那一条码 */
  entries: Record<string, CodeEntry>;
  /** email → 最近发码时刻（滑动窗口用） */
  sent: Record<string, number[]>;
  /** 全站发码时刻（小时窗口用） */
  global: number[];
}

/** 读不动时抛这个：调用方该让本次请求失败，而不是把库隔离或清空 */
export class VerifyCodesReadError extends Error {
  constructor(
    message: string,
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = "VerifyCodesReadError";
  }
}

// ------------------------------------------------------------
// 路径与归一化
// ------------------------------------------------------------
/** 每次现算：测试在 import 之后才改 GEO_DATA_DIR 也能生效 */
function dataDir(): string {
  return process.env.GEO_DATA_DIR?.trim() || path.join(process.cwd(), "data");
}

function storageFile(): string {
  return path.join(dataDir(), FILE_NAME);
}

/** 与 lib/email-verify 的 normalizeEmail 同一口径：trim + 小写 */
function normalizeEmail(raw: unknown): string {
  return typeof raw === "string" ? raw.trim().toLowerCase() : "";
}

/**
 * sha256(code + email)。
 * code 固定 6 位数字、紧随其后的 email 含 @，拼接不会产生歧义串。
 */
function hashCode(email: string, code: string): string {
  return crypto.createHash("sha256").update(`${code}${email}`).digest("hex");
}

function timingSafeEqualText(expected: string, actual: string): boolean {
  const left = Buffer.from(expected, "utf8");
  const right = Buffer.from(actual, "utf8");
  if (left.length !== right.length) return false; // 长度不同直接拒，timingSafeEqual 会抛
  return crypto.timingSafeEqual(left, right);
}

// ------------------------------------------------------------
// 读 / 写 / 隔离
// ------------------------------------------------------------
function emptyState(): VerifyCodesState {
  return { entries: {}, sent: {}, global: [] };
}

function cloneState(source: VerifyCodesState): VerifyCodesState {
  return {
    entries: { ...source.entries },
    sent: Object.fromEntries(Object.entries(source.sent).map(([email, list]) => [email, [...list]])),
    global: [...source.global],
  };
}

function numbersOf(raw: unknown): number[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is number => typeof item === "number" && Number.isFinite(item));
}

/** 把磁盘内容逐字段校验成状态：坏行直接丢，不让一条半截记录把整库带崩 */
function sanitize(raw: Record<string, unknown>): VerifyCodesState {
  const next = emptyState();

  const entries = raw.entries;
  if (entries && typeof entries === "object" && !Array.isArray(entries)) {
    for (const [email, value] of Object.entries(entries as Record<string, unknown>)) {
      if (!value || typeof value !== "object") continue;
      const row = value as Record<string, unknown>;
      if (typeof row.hash !== "string" || row.hash.length === 0) continue;
      const expiresAt = Number(row.expiresAt);
      if (!Number.isFinite(expiresAt)) continue;
      const issuedAtRaw = Number(row.issuedAt);
      const attemptsRaw = Number(row.attempts);
      next.entries[normalizeEmail(email)] = {
        hash: row.hash,
        issuedAt: Number.isFinite(issuedAtRaw) ? issuedAtRaw : expiresAt - CODE_TTL_MS,
        expiresAt,
        attempts: Number.isFinite(attemptsRaw) ? Math.max(0, Math.trunc(attemptsRaw)) : 0,
      };
    }
  }

  const sent = raw.sent;
  if (sent && typeof sent === "object" && !Array.isArray(sent)) {
    for (const [email, list] of Object.entries(sent as Record<string, unknown>)) {
      const kept = numbersOf(list);
      if (kept.length > 0) next.sent[normalizeEmail(email)] = kept;
    }
  }

  next.global = numbersOf(raw.global);
  return next;
}

function readFromDisk(): VerifyCodesState {
  const file = storageFile();
  // 目录建不出来就是存储故障，让它自然上抛（调用方按 500 处理）
  fs.mkdirSync(path.dirname(file), { recursive: true });

  let text: string;
  try {
    text = fs.readFileSync(file, "utf8");
  } catch (error) {
    // 文件不存在 = 空库（首次运行 / 刚 reset），这不是故障
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return emptyState();
    // 其它读失败（被占用 / 无权限 / 路径是目录 / 磁盘异常）一律上抛：
    // 一次瞬时读失败不该把正常库改名隔离，更不该用空状态覆盖。
    throw new VerifyCodesReadError(`verify-codes.json 读取失败：${(error as Error).message}`, error);
  }

  let parsed: unknown;
  try {
    // 剥 BOM：Windows 记事本 / PowerShell 5 的 utf8 都会带 BOM，JSON.parse 直接报错
    parsed = JSON.parse(text.replace(/^\uFEFF/, ""));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      throw new Error("verify-codes.json 不是对象");
    }
  } catch (error) {
    // 只有「读到了但内容坏了」才隔离；改名失败就上抛，绝不用空状态覆盖现场
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const quarantine = path.join(dataDir(), `verify-codes.corrupt-${stamp}.json`);
    try {
      fs.renameSync(file, quarantine);
    } catch (renameError) {
      throw new VerifyCodesReadError(
        `verify-codes.json 已损坏且无法隔离：${(renameError as Error).message}`,
        renameError,
      );
    }
    console.error(`[verify-codes] 文件无法解析，已隔离到 ${quarantine}：`, error);
    return emptyState();
  }

  return sanitize(parsed as Record<string, unknown>);
}

/**
 * 原子写：先写同目录 tmp 再 rename。
 * 直接覆盖原文件时，进程被 kill / 磁盘写满会留下半截 JSON——那正是「隔离」分支的来路。
 */
function writeAll(next: VerifyCodesState): void {
  const file = storageFile();
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), `.${FILE_NAME}.${process.pid}.${Date.now()}.tmp`);
  try {
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), "utf8");
    fs.renameSync(tmp, file);
  } catch (error) {
    // 写的中间产物别留在 data/ 里：下次别人看到 .tmp 只会以为是垃圾
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      // 删不掉也无所谓，tmp 名字带 pid+时间戳，不会覆盖正式文件
    }
    throw error;
  }
}

// ------------------------------------------------------------
// 内存副本
// ------------------------------------------------------------
let state: VerifyCodesState | null = null;

function load(): VerifyCodesState {
  if (state === null) state = readFromDisk();
  return state;
}

/** 先落盘再换内存：写失败时内存状态与磁盘保持一致（都不会有这条记录） */
function persist(next: VerifyCodesState): void {
  writeAll(next);
  state = next;
}

/** 清理过期的码、滑出窗口的发送记录，并把条目数压到上限内 */
function prune(source: VerifyCodesState, now: number): VerifyCodesState {
  const next = cloneState(source);

  next.global = next.global.filter((at) => now - at < GLOBAL_WINDOW_MS);

  for (const [email, list] of Object.entries(next.sent)) {
    const kept = list.filter((at) => now - at < EMAIL_WINDOW_MS);
    if (kept.length === 0) delete next.sent[email];
    else next.sent[email] = kept;
  }

  for (const [email, entry] of Object.entries(next.entries)) {
    if (entry.expiresAt + EXPIRY_GRACE_MS <= now) delete next.entries[email];
  }

  const keys = Object.keys(next.entries);
  if (keys.length > MAX_ENTRIES) {
    // 先丢「最先过期」的：它们本来也快没用了
    keys.sort((a, b) => next.entries[a].expiresAt - next.entries[b].expiresAt);
    for (const key of keys.slice(0, keys.length - MAX_ENTRIES)) delete next.entries[key];
  }

  return next;
}

function nowOf(injected: number | undefined): number {
  return typeof injected === "number" && Number.isFinite(injected) ? injected : Date.now();
}

// ------------------------------------------------------------
// 对外：发码 / 验码 / 撤码 / 重置
// ------------------------------------------------------------

/**
 * 生成并记下一条验证码。
 * 失败时返回的 `code` 是**失败码**（COOLDOWN / TOO_MANY / GLOBAL_LIMIT / INVALID_EMAIL），
 * 成功时返回的 `code` 才是 6 位验证码——同名不同义，调用方必须先看 ok。
 */
export function issueCode(emailRaw: unknown, options: IssueCodeOptions = {}): IssueCodeResult {
  const email = normalizeEmail(emailRaw);
  if (!email) return { ok: false, code: "INVALID_EMAIL", message: "邮箱地址为空。" };

  const now = nowOf(options.now);
  const next = prune(load(), now);

  const history = next.sent[email] ?? [];

  // 先判窗口上限、再判冷却：窗口满了是「等等也没用（要等 10 分钟）」，冷却只是「再等 N 秒」，
  // 顺序反了会把「已经 5 封了」误报成「等 30 秒就行」。
  if (history.length >= EMAIL_MAX_PER_WINDOW) {
    return {
      ok: false,
      code: "TOO_MANY",
      message: `同一邮箱 10 分钟内最多发送 ${EMAIL_MAX_PER_WINDOW} 次，请稍后再试。`,
    };
  }

  const lastSent = history.at(-1);
  if (lastSent !== undefined && now - lastSent < COOLDOWN_MS) {
    const waitSec = Math.max(1, Math.ceil((COOLDOWN_MS - (now - lastSent)) / 1000));
    return { ok: false, code: "COOLDOWN", message: `发送太频繁，请 ${waitSec} 秒后再试。` };
  }

  if (next.global.length >= GLOBAL_MAX_PER_WINDOW) {
    // 全站闸：QQ 邮箱单账号日发信量有限，超了会被封，宁可拒也不发
    return { ok: false, code: "GLOBAL_LIMIT", message: "当前发信量过大，请稍后再试。" };
  }

  // 6 位数字：randomInt 是密码学安全的（Math.random 可预测，等于码可猜）
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  const expiresAt = now + CODE_TTL_MS;

  // 重新发码就意味着旧码作废：entries 直接覆盖，attempts 归零
  next.entries[email] = { hash: hashCode(email, code), issuedAt: now, expiresAt, attempts: 0 };
  next.sent[email] = [...history, now];
  next.global.push(now);

  persist(next);
  return { ok: true, code, expiresAt: new Date(expiresAt).toISOString() };
}

/**
 * 校验验证码。成功即删除（一次性）。
 * 错第 5 次直接作废并回 TOO_MANY——告诉前端「别再试了，重新发一封」。
 */
export function checkCode(emailRaw: unknown, codeRaw: unknown, options: CheckCodeOptions = {}): CheckCodeResult {
  const email = normalizeEmail(emailRaw);
  const code = typeof codeRaw === "string" ? codeRaw.trim() : "";
  const now = nowOf(options.now);

  // 没填码：不算一次错（否则误触空提交就能把 5 次额度耗光）
  if (!code) return { ok: false, reason: "MISSING" };
  if (!email) return { ok: false, reason: "MISSING" };

  const current = load();
  const entry = current.entries[email];
  if (!entry) return { ok: false, reason: "MISSING" };

  if (entry.expiresAt <= now) {
    // 过期：顺手删掉，避免同一个死码反复进 EXPIRED 分支
    const next = cloneState(current);
    delete next.entries[email];
    persist(next);
    return { ok: false, reason: "EXPIRED" };
  }

  if (!timingSafeEqualText(entry.hash, hashCode(email, code))) {
    const attempts = entry.attempts + 1;
    const next = cloneState(current);
    if (attempts >= MAX_ATTEMPTS) {
      delete next.entries[email];
      persist(next);
      return { ok: false, reason: "TOO_MANY" };
    }
    next.entries[email] = { ...entry, attempts };
    persist(next);
    return { ok: false, reason: "WRONG" };
  }

  // 对上了：一次性，立刻删除
  const next = cloneState(current);
  delete next.entries[email];
  persist(next);
  return { ok: true };
}

/**
 * 撤销某邮箱当前的验证码（仅内部/测试用）。
 *
 * 谁会调它：/api/verify-email 在「发信失败」时调——码发出去了但 SMTP 没发成，
 * 用户马上重试会撞 60 秒冷却，而他根本没收到任何邮件。所以这里连同
 * 最近那一次发码时刻一起撤掉，把冷却解掉。
 *
 * 全站计数（global）**不撤**：SMTP 资源确实被消耗了，而且这道闸本来就是防连点刷信。
 */
export function discardCode(emailRaw: unknown): void {
  const email = normalizeEmail(emailRaw);
  if (!email) return;

  const current = load();
  const hasEntry = Object.prototype.hasOwnProperty.call(current.entries, email);
  const history = current.sent[email];
  if (!hasEntry && !history) return;

  const next = cloneState(current);
  delete next.entries[email];

  if (history && history.length > 0) {
    const trimmed = history.slice(0, -1);
    if (trimmed.length === 0) delete next.sent[email];
    else next.sent[email] = trimmed;
  }

  persist(next);
}

/**
 * 清空进程内状态（仅测试）。默认连磁盘文件一起删。
 * keepFile: true 只丢内存、保留文件——用来模拟「容器重启，磁盘还在」。
 */
export function resetVerifyCodes(options: ResetOptions = {}): void {
  state = null;
  if (options.keepFile) return;
  try {
    fs.rmSync(storageFile(), { force: true, recursive: true });
  } catch {
    // 删不掉就算了：下一次 load 还会读到它，测试自己看着办
  }
}

// ------------------------------------------------------------
// 云端副本（容器发版/重启会丢 data 目录，正在验证的用户不该拿到 CODE_MISSING）
// ------------------------------------------------------------

/**
 * 发码 + 把哈希写到云端。
 *
 * 本地仍是快路径：云端写失败也不影响本次发码（用户照常收信），
 * 只是这次发版后重启会丢——所以只记日志，不阻断。
 */
export async function issueCodeWithCloud(
  emailRaw: unknown,
  options: IssueCodeOptions = {},
): Promise<IssueCodeResult> {
  const result = issueCode(emailRaw, options);
  if (result.ok) {
    const email = normalizeEmail(emailRaw);
    const pushed = await putVerifyCodeRemote({
      email,
      codeHash: hashCode(email, result.code),
      expiresAt: result.expiresAt,
    });
    if (!pushed) console.warn("[verify-codes] 云端写码失败（本地仍有效，重启会丢）");
  }
  return result;
}

/**
 * 验码：先本地（未配持久化时行为与以前完全一致），本地没有该邮箱的码
 * （典型是容器刚发版/重启）再问云端。
 */
export async function checkCodeWithCloud(
  emailRaw: unknown,
  codeRaw: unknown,
  options: CheckCodeOptions = {},
): Promise<CheckCodeResult> {
  const email = normalizeEmail(emailRaw);
  const code = typeof codeRaw === "string" ? codeRaw.trim() : "";
  if (!email || !code) return { ok: false, reason: "MISSING" };

  const local = checkCode(email, code, options);
  if (local.ok) {
    // 本地成功后清掉云端副本；清不掉也有 10 分钟过期兜底
    void deleteVerifyCodeRemote(email);
    return local;
  }
  // 本地已能明确判定（错码/过期/作废）就直接用，不必再问云端
  if (local.reason !== "MISSING") return local;

  const remote = await takeVerifyCodeRemote(email, hashCode(email, code));
  if (remote === null) return { ok: false, reason: "MISSING" };
  if (remote === "ok") return { ok: true };
  if (remote === "wrong") return { ok: false, reason: "WRONG" };
  if (remote === "expired") return { ok: false, reason: "EXPIRED" };
  if (remote === "too_many") return { ok: false, reason: "TOO_MANY" };
  return { ok: false, reason: "MISSING" };
}
