// ============================================================
// 邮箱校验记录（免费体检之前那一道校验）
//
// 为什么单独存一份：留资是「自愿填联系方式」，很多访客校验完邮箱就走，
// 既不提交体检也不留资——按留资口径统计会完全看不见这批人。
// 所以校验通过的那一刻就落一条记录，jobId 先留空，提交体检后再回填。
//
// 存储与 leads.json 同款：单文件 + 原子写 + 坏文件隔离 + 读失败上抛。
// 隐私：本地存 email 原值（后台要看全量）+ emailMasked（脱敏，供日志/展示兜底），
// **任何日志都不打原值**。
// ============================================================
import fs from "node:fs";
import path from "node:path";
import { fetchEmailBound, fetchEmailUsed, fetchVerifiedEmails, pushVerifiedEmail as pushVerifiedEmailRemote } from "./persist";

const DATA_DIR = process.env.GEO_DATA_DIR?.trim() || path.join(process.cwd(), "data");
const VERIFIED_FILE = path.join(DATA_DIR, "verified-emails.json");

/** 本地保留上限：校验记录只是线索，5000 条足够覆盖一个季度的量 */
export const DEFAULT_MAX_VERIFIED_EMAILS = 5000;

export interface VerifiedEmail {
  id: string;
  /** 原值。后台列表就是要看全量，所以不脱敏存储。 */
  email: string;
  /** 脱敏形态 a***@b.com：日志/导出等不该出现原值的场合用它 */
  emailMasked?: string;
  /** 校验时的客户端 IP（可能为空：拿不到就空着，不编造） */
  ip: string;
  /** 提交体检后回填；未提交时为空串 */
  jobId: string;
  createdAt: string;
}

export interface VerifiedEmailInput {
  email: string;
  ip?: string;
  jobId?: string;
}

export interface RecordVerifiedEmailOptions {
  /** 仅测试/特殊部署注入：本地保留上限，缺省 5000 */
  max?: number;
}

/** 日志脱敏：a***@b.com。绝对不要打全量邮箱进 CLS */
export function maskEmail(raw: unknown): string {
  const email = typeof raw === "string" ? raw.trim() : "";
  const at = email.lastIndexOf("@");
  if (at <= 0) return "(invalid)";
  return `${email.slice(0, 1)}***@${email.slice(at + 1)}`;
}

function ensureDir(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

/** 读不动时抛这个：调用方该让本次请求失败，而不是把库隔离或清空 */
export class VerifiedEmailsReadError extends Error {
  constructor(
    message: string,
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = "VerifiedEmailsReadError";
  }
}

function readAll(): VerifiedEmail[] {
  ensureDir();
  let raw: string;
  try {
    raw = fs.readFileSync(VERIFIED_FILE, "utf8");
  } catch (error) {
    // 文件不存在 = 空库（首次运行），这不是故障
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    // 其它读失败（被占用 / 无权限 / 磁盘异常 / 路径是目录）一律上抛：
    // 一次瞬时读失败不该把正常库改名隔离，更不该用空数组覆盖。
    throw new VerifiedEmailsReadError(
      `verified-emails.json 读取失败：${(error as Error).message}`,
      error,
    );
  }

  let parsed: unknown;
  try {
    // 剥 BOM：Windows 记事本 / PowerShell 5 的 utf8 都会带 BOM，JSON.parse 直接报错
    parsed = JSON.parse(raw.replace(/^\uFEFF/, ""));
    if (!Array.isArray(parsed)) throw new Error("verified-emails.json 不是数组");
  } catch (error) {
    // 只有「读到了但内容坏了」才隔离；改名失败就上抛，绝不用空数组覆盖
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const quarantine = path.join(DATA_DIR, `verified-emails.corrupt-${stamp}.json`);
    try {
      fs.renameSync(VERIFIED_FILE, quarantine);
    } catch (renameError) {
      throw new VerifiedEmailsReadError(
        `verified-emails.json 已损坏且无法隔离：${(renameError as Error).message}`,
        renameError,
      );
    }
    console.error(`[verified-emails] 文件无法解析，已隔离到 ${quarantine}：`, error);
    return [];
  }

  // 坏行直接丢：后台会无条件读 email / jobId / createdAt，
  // 半截行漏进来就是整页 500，宁可少一条也不要让后台崩。
  return (parsed as unknown[]).flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const row = item as Record<string, unknown>;
    if (typeof row.id !== "string" || typeof row.email !== "string") return [];
    if (typeof row.createdAt !== "string") return [];
    const record: VerifiedEmail = {
      id: row.id,
      email: row.email,
      ip: typeof row.ip === "string" ? row.ip : "",
      jobId: typeof row.jobId === "string" ? row.jobId : "",
      createdAt: row.createdAt,
    };
    if (typeof row.emailMasked === "string" && row.emailMasked) {
      record.emailMasked = row.emailMasked;
    }
    return [record];
  });
}

function writeAll(records: VerifiedEmail[], max: number = DEFAULT_MAX_VERIFIED_EMAILS): void {
  ensureDir();
  const cap = Number.isFinite(max) ? Math.max(1, Math.floor(max)) : DEFAULT_MAX_VERIFIED_EMAILS;
  // 插入顺序即时间顺序（新记录 push 到尾部），截断丢最旧的
  const kept = records.slice(-cap);
  const tmp = path.join(DATA_DIR, `.verified-emails.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(kept, null, 2), "utf8");
  fs.renameSync(tmp, VERIFIED_FILE);
}

function newVerifiedEmailId(): string {
  const stamp = new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
  return `vmail_${stamp}_${Math.random().toString(36).slice(2, 8)}`;
}

function normalizeEmailInput(raw: unknown): string {
  return typeof raw === "string" ? raw.trim().toLowerCase() : "";
}

/**
 * 记录一条邮箱校验。jobId 通常为空（还没提交体检），提交后由
 * markVerifiedEmailSubmitted 回填。
 */
export function recordVerifiedEmail(
  input: VerifiedEmailInput,
  options: RecordVerifiedEmailOptions = {},
): VerifiedEmail {
  const email = normalizeEmailInput(input?.email);
  const record: VerifiedEmail = {
    id: newVerifiedEmailId(),
    email,
    emailMasked: maskEmail(email),
    ip: typeof input?.ip === "string" ? input.ip.trim().slice(0, 64) : "",
    jobId: typeof input?.jobId === "string" ? input.jobId.trim() : "",
    createdAt: new Date().toISOString(),
  };

  const all = readAll();
  all.push(record);
  writeAll(all, options.max ?? DEFAULT_MAX_VERIFIED_EMAILS);
  return record;
}

/** 全部校验记录，createdAt 倒序（最新在前） */
export function listVerifiedEmails(): VerifiedEmail[] {
  return readAll().sort((a, b) => {
    const diff = Date.parse(b.createdAt) - Date.parse(a.createdAt);
    // 同一毫秒内写入的多条保持插入顺序（V8 sort 稳定，返回 0 即可）
    return Number.isFinite(diff) ? diff : 0;
  });
}

/**
 * 提交体检后回填 jobId。找不到就静默——记录可能已被上限截断或被人工清理，
 * 这不该让提交失败。
 */
export function markVerifiedEmailSubmitted(id: string, jobId: string): void {
  if (typeof id !== "string" || !id) return;
  const target = typeof jobId === "string" ? jobId.trim() : "";
  if (!target) return;

  const all = readAll();
  const index = all.findIndex((record) => record.id === id);
  if (index < 0) return;
  if (all[index].jobId === target) return;

  all[index] = { ...all[index], jobId: target };
  writeAll(all);
}

/** 把一条校验记录推到云端；永不抛（失败只返回 {ok:false}） */
export async function pushVerifiedEmail(
  record: VerifiedEmail,
): Promise<{ ok: boolean; error?: string }> {
  return pushVerifiedEmailRemote({
    id: record.id,
    email: record.email,
    emailMasked: record.emailMasked,
    ip: record.ip,
    jobId: record.jobId,
    createdAt: record.createdAt,
  });
}

/** 取云端最近 N 条校验记录；取不到返回 null（调用方按「云端不可用」处理） */
export async function listCloudVerifiedEmails(limit = 200): Promise<VerifiedEmail[] | null> {
  const rows = await fetchVerifiedEmails(limit);
  if (rows === null) return null;
  return rows.map((row) => ({
    id: row.id,
    email: row.email,
    emailMasked: row.emailMasked ?? maskEmail(row.email),
    ip: row.ip ?? "",
    jobId: row.jobId ?? "",
    createdAt: row.createdAt,
  }));
}

/**
 * 「不在限制之内的邮箱」名单：逗号分隔的环境变量 `GEO_EMAIL_WHITELIST`。
 *
 * 用途：内部/客户测试号需要反复跑免费体检，不该被「一个邮箱只能用一次」挡住。
 * 放环境变量而不是写死代码：改名单不需要发版，也不会把真实邮箱写进仓库。
 */
export function isEmailExempt(emailRaw: string): boolean {
  const email = normalizeEmailInput(emailRaw);
  if (!email) return false;
  const raw = process.env.GEO_EMAIL_WHITELIST?.trim();
  if (!raw) return false;
  return raw
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean)
    .includes(email);
}

/**
 * 该邮箱是否已经用掉免费体检。
 *
 * 口径：**校验通过即算用掉**（不看有没有提交作业）——同一邮箱反复校验就是在反复拿免费额度。
 * jobId 只用于后台展示「是否已提交体检」，不再参与判定。
 * 例外：`GEO_EMAIL_WHITELIST` 里的邮箱永远视为「未用」。
 */
export function isEmailUsedLocally(emailRaw: string): boolean {
  const email = normalizeEmailInput(emailRaw);
  if (!email) return false;
  if (isEmailExempt(email)) return false;
  return readAll().some((record) => normalizeEmailInput(record.email) === email);
}

/**
 * 「同一邮箱只能免费体检一次」的统一判定（**校验侧**）：只要校验过就算用掉。
 * 返回 null 表示云端不可用（调用方应按「不确定」处理，别放行）。
 */
export async function isEmailUsedForFree(emailRaw: string): Promise<boolean | null> {
  const email = normalizeEmailInput(emailRaw);
  if (!email) return false;
  if (isEmailExempt(email)) return false;
  if (isEmailUsedLocally(email)) return true;
  return fetchEmailUsed(email);
}

/** 该邮箱是否已经绑定过作业（本地）。提交侧用它，避免把「刚校验完的自己」挡在外面。 */
export function isEmailBoundLocally(emailRaw: string): boolean {
  const email = normalizeEmailInput(emailRaw);
  if (!email) return false;
  if (isEmailExempt(email)) return false;
  return readAll().some(
    (record) => normalizeEmailInput(record.email) === email && Boolean(record.jobId && record.jobId.trim()),
  );
}

/**
 * 「同一邮箱只能免费体检一次」的提交侧判定：已绑定作业才算用掉。
 * 云端不可用返回 null（不放行；否则断网就能无限刷）。
 */
export async function isEmailBoundForFree(emailRaw: string): Promise<boolean | null> {
  const email = normalizeEmailInput(emailRaw);
  if (!email) return false;
  if (isEmailExempt(email)) return false;
  if (isEmailBoundLocally(email)) return true;
  return fetchEmailBound(email);
}

/**
 * 提交成功后把邮箱绑定到这次作业（本地回填 + 云端补写）。
 * 云端失败只记日志：本地已经拦住重复提交，云端是跨实例/重启后的兜底。
 */
export async function bindEmailToJob(emailRaw: string, jobId: string): Promise<boolean> {
  const email = normalizeEmailInput(emailRaw);
  const target = typeof jobId === "string" ? jobId.trim() : "";
  if (!email || !target) return false;

  const all = readAll();
  const index = all.findIndex(
    (record) => normalizeEmailInput(record.email) === email && !(record.jobId && record.jobId.trim()),
  );

  let record: VerifiedEmail;
  if (index < 0) {
    // 没有待绑定的校验记录（老流程 / 云端恢复过的容器）：补一条，保证后续能判定「已用」
    record = recordVerifiedEmail({ email, jobId: target });
  } else {
    all[index] = { ...all[index], jobId: target };
    writeAll(all);
    record = all[index];
  }

  const pushed = await pushVerifiedEmail(record);
  if (!pushed.ok && pushed.error !== "persist disabled") {
    console.error(`[verified-emails] 云端补写失败 id=${record.id}: ${pushed.error}`);
  }
  return true;
}
