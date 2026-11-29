// ============================================================
// 留资（自愿、不阻断报告）
//
// 参考 free-audit 的产品判断：**先给价值，再要联系方式**。
// 报告不需要留资就能看、能下载；留资放在报告之后，单独一个区块。
// 这样换来的是「愿意进一步聊的人」而不是「被门槛逼走的人」。
//
// 三条硬规矩：
//   1) 不采集手机号（默认只收工作邮箱）——先不制造销售压迫感；
//   2) 留资信息**不进模型、不进公开报告**，只落本地 JSON；
//   3) 默认 90 天删除（LEAD_TTL_DAYS），过期由 purge 清掉。
//
// 存储与 jobs.json 同款：单文件 + 原子写 + 损坏隔离。数据量本来就小。
// ============================================================
import fs from "node:fs";
import path from "node:path";
import { LEAD_TTL_DAYS } from "./config";
import { fetchLeadsForJob, pushLead } from "./persist";

const DATA_DIR = process.env.GEO_DATA_DIR?.trim() || path.join(process.cwd(), "data");
const LEADS_FILE = path.join(DATA_DIR, "leads.json");
const MAX_LEADS = 2000;

export interface Lead {
  id: string;
  /** 关联的诊断作业，便于「问的是哪份报告」 */
  jobId: string;
  name: string;
  email: string;
  /** 手机号（可与邮箱二选一） */
  phone: string;
  question: string;
  createdAt: string;
}

export interface LeadInput {
  jobId: string;
  name: string;
  email?: string;
  phone?: string;
  question?: string;
}

export type LeadValidation =
  | { ok: true; value: { jobId: string; name: string; email: string; phone: string; question: string } }
  | { ok: false; errors: string[] };

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
// 国内手机号：11 位、1 开头；允许用户输入时带空格/短横线
const PHONE_RE = /^1[3-9]\d{9}$/;

/**
 * 校验留资：宽松但要挡住明显的垃圾输入。
 *
 * **必须勾选隐私同意**：这是《个人信息保护法》第 13 条"告知—同意"的技术落点。
 * 勾选框在前端（LeadForm），服务端再校验一次——前端校验能被绕过，
 * 只靠前端就等于"没有同意也能留资"。
 */
export function validateLead(raw: unknown): LeadValidation {
  const errors: string[] = [];
  if (typeof raw !== "object" || raw === null) return { ok: false, errors: ["请求体必须是对象"] };
  const body = raw as Record<string, unknown>;

  const jobId = typeof body.jobId === "string" ? body.jobId.trim() : "";
  if (!jobId) errors.push("缺少 jobId");
  else if (!/^dx_[0-9]{14}_[a-z0-9]{6}$/.test(jobId)) errors.push("jobId 格式不对");

  const name = typeof body.name === "string" ? body.name.trim() : "";
  if (!name) errors.push("请填写姓名");
  else if (name.length > 80) errors.push("姓名过长（最多 80 字）");

  const email = typeof body.email === "string" ? body.email.trim() : "";
  if (email) {
    if (email.length > 254) errors.push("邮箱过长");
    else if (!EMAIL_RE.test(email)) errors.push("邮箱格式不对");
  }

  const phone = (typeof body.phone === "string" ? body.phone : "").replace(/[\s-]/g, "");
  if (phone) {
    if (!PHONE_RE.test(phone)) errors.push("手机号格式不对（11 位国内手机号）");
  } else if (!email) {
    errors.push("请填写邮箱或手机号（至少一项）");
  }

  const question = typeof body.question === "string" ? body.question.trim() : "";
  if (question.length > 1000) errors.push("问题描述过长（最多 1000 字）");

  // 明示同意：必须显式为 true 才算同意（缺字段 / 字符串 / 假值都不接受）
  if (body.privacyAcknowledged !== true) {
    errors.push("请先阅读并同意隐私政策");
  }

  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value: { jobId, name, email, phone, question } };
}

function ensureDir(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

/** leads.json 读不动时抛这个：调用方该让本次请求失败，而不是把库隔离或清空 */
export class LeadsReadError extends Error {
  constructor(
    message: string,
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = "LeadsReadError";
  }
}

function readAll(): Lead[] {
  ensureDir();
  let raw: string;
  try {
    raw = fs.readFileSync(LEADS_FILE, "utf8");
  } catch (error) {
    // 文件不存在 = 空库（首次运行），这不是故障
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    // 其它读失败（被占用 / 无权限 / 磁盘异常 / 路径是目录）一律上抛。
    // 旧实现把「读不动」和「内容坏」塞进同一个 catch：一次瞬时读失败就会把正常库
    // 改名隔离，改名再失败还会用 "[]" 覆盖主文件——一次抖动清空全部留资。
    // TTL 清扫现在挂在 HTTP 读路径上，这个洞的触发面比之前更大，必须按 store.ts 的口径修。
    throw new LeadsReadError(`leads.json 读取失败：${(error as Error).message}`, error);
  }
  try {
    // 剥 BOM：Windows 记事本 / PowerShell 5 的 utf8 都会带 BOM，JSON.parse 直接报错。
    // 这种「看起来坏、其实只是多个不可见字符」的情况不该触发隔离、更不该丢线索。
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, "")) as unknown;
    if (!Array.isArray(parsed)) throw new Error("leads.json 不是数组");
    return parsed as Lead[];
  } catch (error) {
    // 只有「读到了但内容坏了」才隔离；改名失败就上抛，绝不用空数组覆盖
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const quarantine = path.join(DATA_DIR, `leads.corrupt-${stamp}.json`);
    try {
      fs.renameSync(LEADS_FILE, quarantine);
    } catch (renameError) {
      throw new LeadsReadError(
        `leads.json 已损坏且无法隔离：${(renameError as Error).message}`,
        renameError,
      );
    }
    console.error(`[leads] leads.json 无法解析，已隔离到 ${quarantine}：`, error);
    return [];
  }
}

function writeAll(leads: Lead[]): void {
  ensureDir();
  const tmp = path.join(DATA_DIR, `.leads.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(leads.slice(-MAX_LEADS), null, 2), "utf8");
  fs.renameSync(tmp, LEADS_FILE);
}

function newLeadId(): string {
  const stamp = new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
  return `lead_${stamp}_${Math.random().toString(36).slice(2, 8)}`;
}

export function createLead(value: { jobId: string; name: string; email: string; phone: string; question: string }): Lead {
  const lead: Lead = {
    id: newLeadId(),
    jobId: value.jobId,
    name: value.name,
    email: value.email,
    phone: value.phone,
    question: value.question,
    createdAt: new Date().toISOString(),
  };
  const leads = readAll();
  leads.push(lead);
  writeAll(leads);
  return lead;
}

export function listLeads(): Lead[] {
  return readAll().sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

/** 同一作业的留资（用于报告页显示「已提交」） */
export function leadsForJob(jobId: string): Lead[] {
  return readAll().filter((lead) => lead.jobId === jobId);
}

/**
 * 写入一条留资，并尽力备份到云端。
 * 本地写成功即视为成功——云端挂了不能让客户白填一遍表单。
 */
export async function createLeadPersisted(value: {
  jobId: string;
  name: string;
  email: string;
  phone: string;
  question: string;
}): Promise<Lead> {
  const lead = createLead(value);
  const pushed = await pushLead(lead);
  if (!pushed.ok && pushed.error !== "persist disabled") {
    console.error(`[leads] 云端备份失败 id=${lead.id}: ${pushed.error}`);
  }
  return lead;
}

/**
 * 报告页用：本地有就返回本地；本地为空（容器重建后）再回源云端。
 * 这样「已提交过留资」的状态不会因为发版而消失，客户不会重复填。
 */
export async function leadsForJobWithCloud(jobId: string): Promise<Lead[]> {
  const local = leadsForJob(jobId);
  if (local.length > 0) return local;
  const remote = await fetchLeadsForJob(jobId);
  if (!remote || remote.length === 0) return local;
  return remote.map((row) => ({
    id: row.id,
    jobId: row.jobId,
    name: row.name,
    email: row.email ?? "",
    phone: row.phone ?? "",
    question: row.question,
    createdAt: row.createdAt,
  }));
}

/** 清掉超过 TTL 的留资，返回删除条数 */
export function purgeExpiredLeads(now: number = Date.now()): number {
  const leads = readAll();
  const cutoff = now - LEAD_TTL_DAYS * 24 * 60 * 60 * 1000;
  const kept = leads.filter((lead) => {
    const ts = Date.parse(lead.createdAt);
    return Number.isFinite(ts) ? ts >= cutoff : false;
  });
  const removed = leads.length - kept.length;
  if (removed > 0) writeAll(kept);
  return removed;
}
