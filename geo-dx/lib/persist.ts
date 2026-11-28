// ============================================================
// 报告持久化中转（云函数 geo-persist + PG 表 geo_dx_jobs）
//
// 为什么需要：容器 /app/data 是临时盘，一发版就清库，客户手里的报告链接会 404。
// 这里做「写穿透 + 读回源」：
//   - 作业收官时把整包 job 推一份到云端（pushJob）；
//   - 本地 miss 时从云端拉回来（fetchJob）。
// 本地文件仍是第一优先（快、且离线可用），云端只是兜底。
//
// 设计约束：
//   1. 全部 best-effort —— 云端不可用时**绝不能让作业失败**，只记日志；
//   2. 未配置 GEO_PERSIST_URL / GEO_PERSIST_TOKEN 时整体禁用（本地开发零依赖）；
//   3. 不把 token 写进 URL，走 header。
// ============================================================
import type { DiagnosisJob } from "./types";
import { assertInfraEgressAllowed, InfraEgressBlockedError } from "./egress";

const PERSIST_URL = (process.env.GEO_PERSIST_URL || "").trim().replace(/\/+$/, "");
const PERSIST_TOKEN = (process.env.GEO_PERSIST_TOKEN || "").trim();
const TIMEOUT_MS = 8_000;
const RUN_ID_RE = /^dx_[0-9]{14}_[a-z0-9]{6}$/;
const JOB_STATUSES = new Set(["queued", "running", "succeeded", "failed"]);

/**
 * 回源的作业必须「页面能安全使用」。
 *
 * 只校验 id 是不够的：云端可能返回半包（只有 id、或 report 里没有 citationDomains），
 * 那时页面会在 Object.entries(job.stages) 或 report.citationDomains.map 上抛 TypeError
 * —— 客户看到 500；/api/result 甚至会把半包当有效报告返回 200。
 * 结构不合格一律按「取不到」处理，让上层走 404 / 「稍后重试」而不是崩。
 */
export function isUsableJob(value: unknown, runId: string): boolean {
  if (!value || typeof value !== "object") return false;
  const job = value as Record<string, unknown>;
  if (job.id !== runId) return false;
  if (typeof job.status !== "string" || !JOB_STATUSES.has(job.status)) return false;

  const stages = job.stages as Record<string, unknown> | undefined;
  if (!stages || typeof stages !== "object") return false;
  for (const name of ["collect", "stats", "gate"]) {
    if (!stages[name] || typeof stages[name] !== "object") return false;
  }

  const request = job.request as { brandName?: unknown } | undefined;
  if (!request || typeof request !== "object" || typeof request.brandName !== "string") return false;

  if (job.report !== null && job.report !== undefined) {
    const report = job.report as Record<string, unknown>;
    if (typeof report !== "object") return false;
    if (report.runId !== runId) return false;
    // 这些字段 /result 页面会无条件读（.map/.filter/.length/取值），
    // 缺任何一个都会在渲染时抛 TypeError。宁可当"取不到"，也不要给客户 500。
    if (!Array.isArray(report.citationDomains)) return false;
    if (!Array.isArray(report.byEngine)) return false;
    if (!Array.isArray(report.competitorMentions)) return false;
    if (!Array.isArray(report.evidence)) return false;
    if (!Array.isArray(report.limits)) return false;
    if (!Array.isArray(report.warnings)) return false;
    if (!report.mentionRate || typeof report.mentionRate !== "object") return false;
    if (!report.gate || typeof report.gate !== "object") return false;
    if (!report.sample || typeof report.sample !== "object") return false;
    if (!report.spec || typeof report.spec !== "object") return false;
    if (!report.cost || typeof report.cost !== "object") return false;

    // 第二层嵌套：页面是 `report.gate.thresholds.minJaccard`、`report.spec.questions.length`
    // 这种直接下钻的写法，缺一层就是 TypeError（不是显示 undefined）。
    // 这些字段线上真实报告全部存在（已用线上样本逐项确认）。
    const gate = report.gate as Record<string, unknown>;
    const sample = report.sample as Record<string, unknown>;
    const spec = report.spec as Record<string, unknown>;
    if (!gate.thresholds || typeof gate.thresholds !== "object") return false;
    if (!Array.isArray(gate.chains)) return false;
    if (!Array.isArray(spec.questions)) return false;
    if (!Array.isArray(spec.engines)) return false;
    if (!report.citationDomainMeta || typeof report.citationDomainMeta !== "object") return false;
    if (typeof sample.valid !== "number") return false;
    if (typeof report.brandName !== "string") return false;
    if (typeof report.createdAt !== "string") return false;

    // 第三层：这三处实测会在 buildDiagnosisTable / 页面里抛 TypeError（缺失即 500）。
    // 注意只收"会抛且真实生产端一定有"的；gate.mode / groups / primaryEngine 故意不校——
    // 旧报告（10 份里 8 份）没有它们，加进去就是把历史报告全变成 404。
    //
    // jaccard 必须把 undefined 也判掉：三个消费点都写成
    // `jaccard === null ? "未计算" : jaccard.toFixed()`——undefined 会穿过 null 判断再炸。
    const jaccard = gate.jaccard;
    if (jaccard === undefined) return false;
    if (jaccard !== null && typeof jaccard !== "number") return false;
    const byEngineRows = report.byEngine as unknown[];
    if (
      !byEngineRows.every(
        (row) =>
          Boolean(row) &&
          typeof row === "object" &&
          (row as { rate?: { n?: unknown } | null }).rate !== null &&
          typeof (row as { rate?: { n?: unknown } }).rate === "object" &&
          typeof (row as { rate: { n?: unknown } }).rate.n === "number",
      )
    ) {
      return false;
    }
    const competitorRows = report.competitorMentions as unknown[];
    if (
      !competitorRows.every(
        (row) =>
          Boolean(row) &&
          typeof row === "object" &&
          (row as { rate?: unknown }).rate !== null &&
          typeof (row as { rate?: unknown }).rate === "object" &&
          typeof (row as { name?: unknown }).name === "string",
      )
    ) {
      return false;
    }
  }
  return true;
}

/** 计数归一：非有限/负数一律 0，并给上限——脏数据不该有机会撑爆界面 */
function sanitizeCount(value: unknown, max = 1_000_000): number {
  const n = Number(value);
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.min(Math.floor(n), max);
}

/** 是否启用云端兜底（两个变量都配了才算） */
export function persistEnabled(): boolean {
  return Boolean(PERSIST_URL && PERSIST_TOKEN);
}

/**
 * 只配了一个变量 —— 最危险的形态：看起来"已启用"，实际一条都写不上去。
 * 必须在启动时喊出来，否则它只会在健康检查里降级成一句没人看的 degraded。
 */
export function persistMisconfigured(): boolean {
  const hasUrl = Boolean(PERSIST_URL);
  const hasToken = Boolean(PERSIST_TOKEN);
  return (hasUrl || hasToken) && !(hasUrl && hasToken);
}

/**
 * 最近一次写穿透的结果（进程态）。
 *
 * 为什么需要：`persistEnabled()` 只说明"配了地址"，不代表"真的写得上去"。
 * 地址写错 / token 轮换错 / 云函数挂掉时，推送 100% 失败，而健康检查若只看 env
 * 就会继续说 `dataSurvivesRestart: true` —— 那是健康检查在撒谎。
 */
let lastPush: { at: number; ok: boolean; error?: string } | null = null;

export function lastPushResult(): { at: number; ok: boolean; error?: string } | null {
  return lastPush;
}

/** 测试用：清空推送状态 */
export function resetLastPushResult(): void {
  lastPush = null;
}

/**
 * 把整包作业推到云端。
 * 永远不抛：返回 {ok:false} 由调用方决定是否记日志。
 */
export async function pushJob(
  job: DiagnosisJob
): Promise<{ ok: boolean; error?: string }> {
  if (!persistEnabled()) return { ok: false, error: "persist disabled" };
  if (!job || typeof job.id !== "string") return { ok: false, error: "invalid job" };
  if (!RUN_ID_RE.test(job.id)) return { ok: false, error: "invalid runId" };
  try {
    // 出网闸门（基础设施类）：只允许打到 GEO_PERSIST_URL 自己的 host。
    // 配置错时这里抛错、被下面的 catch 记成一条明确日志，而不是静默降级。
    assertInfraEgressAllowed(PERSIST_URL, "持久化中转（写作业）");
    const res = await fetch(PERSIST_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-persist-token": PERSIST_TOKEN,
      },
      body: JSON.stringify({ runId: job.id, job }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      // 不要让一次中转把请求重定向到别处
      redirect: "manual",
    });
    if (!res.ok) {
      const error = `HTTP ${res.status}`;
      lastPush = { at: Date.now(), ok: false, error };
      return { ok: false, error };
    }
    // 只看状态码不够：实测 200 text/html（网关错误页）也会被当成成功，
    // 结果是作业静默没落云端。必须确认响应体是预期的成功载荷。
    const body = (await res.json().catch(() => null)) as { ok?: unknown } | null;
    if (!body || body.ok !== true) {
      const error = "响应不是成功载荷";
      lastPush = { at: Date.now(), ok: false, error };
      return { ok: false, error };
    }
    lastPush = { at: Date.now(), ok: true };
    return { ok: true };
  } catch (err) {
    const error = String((err as Error)?.message ?? err).slice(0, 200);
    lastPush = { at: Date.now(), ok: false, error };
    return { ok: false, error };
  }
}

/**
 * 回源结果：把「作业真的不存在」与「云端取不到」分开。
 * 混成一个 null 会让页面在云端抖动时对客户说「作业不存在」——那是假话，
 * 客户会以为报告被删了，而不是「稍后重试」。
 */
export type FetchJobResult =
  | { kind: "ok"; job: DiagnosisJob }
  | { kind: "notfound" }
  | {
      kind: "error";
      error: string;
      /**
       * transport = 网络/超时/5xx（值得重试）
       * shape     = 云端确实回了，但结构不完整（重试一万次也不会好）
       * config    = 服务端自己的出网配置有问题（地址/白名单），更不该重试
       *
       * 上层据此决定 retryable：给 shape/config 也标"可重试"是假承诺。
       */
      reason: "transport" | "shape" | "config";
    }
  | { kind: "disabled" };

/** 从云端取回整包作业，并区分失败原因。永不抛。 */
export async function fetchJobResult(runId: string): Promise<FetchJobResult> {
  if (!persistEnabled()) return { kind: "disabled" };
  if (!RUN_ID_RE.test(runId)) return { kind: "notfound" };
  try {
    assertInfraEgressAllowed(PERSIST_URL, "持久化中转（读作业）");
    const res = await fetch(`${PERSIST_URL}?runId=${encodeURIComponent(runId)}`, {
      headers: { "x-persist-token": PERSIST_TOKEN },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: "manual",
      cache: "no-store",
    });
    // 404 才是「云端确实没有这条」；其余状态码属于「取不到」，不能当不存在
    if (res.status === 404) return { kind: "notfound" };
    if (!res.ok) return { kind: "error", error: `HTTP ${res.status}`, reason: "transport" };
    const body = (await res.json().catch(() => null)) as { job?: unknown } | null;
    const job = body?.job;
    if (!job || typeof job !== "object") {
      return { kind: "error", error: "响应里没有 job", reason: "shape" };
    }
    // 结构校验：半包被当成有效 job 会在页面上炸成 500、在 /api/result 变成半包 200
    if (!isUsableJob(job, runId)) {
      return { kind: "error", error: "云端返回的作业结构不完整", reason: "shape" };
    }
    // 「缺 report 键」与「report 为 null」在语义上是一回事（还没有报告）。
    // 不归一的话，后台的 `job.report !== null` 会把 undefined 当成"有报告"并签发链接。
    const typed = job as DiagnosisJob & { report?: DiagnosisJob["report"] };
    return { kind: "ok", job: { ...typed, report: typed.report ?? null } };
  } catch (err) {
    // 出网白名单/地址配错是**永久**错误，不能混进"网络抖动"里让调用方一直重试
    const isConfig = err instanceof InfraEgressBlockedError || (err as Error)?.name === "InfraEgressBlockedError";
    return {
      kind: "error",
      error: String((err as Error)?.message ?? err).slice(0, 200),
      reason: isConfig ? "config" : "transport",
    };
  }
}

/**
 * 从云端取回整包作业；取不到返回 null。
 * 保留这个签名给「本地 miss 就当不存在」的调用方（status / lead 路由），
 * 需要区分原因的（报告页）用 fetchJobResult。
 */
export async function fetchJob(runId: string): Promise<DiagnosisJob | null> {
  const result = await fetchJobResult(runId);
  return result.kind === "ok" ? result.job : null;
}

// ── 留资（leads）────────────────────────────────────────────
// 留资比报告更要紧：报告能重跑，客户联系方式丢了就真丢了。
// 同样 best-effort，云端挂了不能让留资请求失败（本地仍写成功）。

/** 结构类型：不 import leads.ts，避免循环依赖 */
export interface PersistedLead {
  id: string;
  jobId: string;
  name: string;
  email?: string;
  phone?: string;
  question: string;
  createdAt: string;
}

const LEAD_ID_RE = /^lead_[0-9]{14}_[a-z0-9]{2,8}$/;

/** 把一条留资推到云端；永不抛 */
export async function pushLead(lead: PersistedLead): Promise<{ ok: boolean; error?: string }> {
  if (!persistEnabled()) return { ok: false, error: "persist disabled" };
  if (!lead || !LEAD_ID_RE.test(String(lead.id || ""))) return { ok: false, error: "invalid lead id" };
  try {
    assertInfraEgressAllowed(PERSIST_URL, "持久化中转（写留资）");
    const res = await fetch(PERSIST_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-persist-token": PERSIST_TOKEN,
      },
      body: JSON.stringify({ kind: "lead", lead }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: "manual",
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String((err as Error)?.message ?? err).slice(0, 200) };
  }
}

/** 取某个作业的留资；取不到返回 null（调用方按「没有留资」处理） */
export async function fetchLeadsForJob(jobId: string): Promise<PersistedLead[] | null> {
  if (!persistEnabled()) return null;
  if (!RUN_ID_RE.test(jobId)) return null;
  try {
    assertInfraEgressAllowed(PERSIST_URL, "持久化中转（读留资）");
    const res = await fetch(
      `${PERSIST_URL}?kind=lead&jobId=${encodeURIComponent(jobId)}`,
      {
        headers: { "x-persist-token": PERSIST_TOKEN },
        signal: AbortSignal.timeout(TIMEOUT_MS),
        redirect: "manual",
        cache: "no-store",
      },
    );
    if (!res.ok) return null;
    const body = (await res.json().catch(() => null)) as { leads?: unknown } | null;
    if (!Array.isArray(body?.leads)) return null;
    // 必须按 jobId 过滤：云端按 job_id 查询，但返回体不可信——
    // 一旦混入别的作业，就是把别人的姓名邮箱显示在这份报告上（PII 串单）。
    return body.leads.filter(
      (item): item is PersistedLead =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as PersistedLead).id === "string" &&
        (item as PersistedLead).jobId === jobId,
    );
  } catch {
    return null;
  }
}

/**
 * 取云端最近的全量留资（后台用）。
 * 容器重建后本地 leads.json 是空的——没有这一条，管理员会以为「一条留资都没有」，
 * 而实际上客户填过的联系方式都好好躺在云端。
 */
export async function listCloudLeads(limit = 200): Promise<PersistedLead[] | null> {
  if (!persistEnabled()) return null;
  const requested = Number(limit);
  const n = Number.isFinite(requested) ? Math.min(500, Math.max(1, Math.floor(requested))) : 200;
  try {
    assertInfraEgressAllowed(PERSIST_URL, "持久化中转（留资列表）");
    const res = await fetch(`${PERSIST_URL}?kind=leads&limit=${n}`, {
      headers: { "x-persist-token": PERSIST_TOKEN },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: "manual",
      cache: "no-store",
    });
    if (!res.ok) return null;
    const body = (await res.json().catch(() => null)) as { leads?: unknown } | null;
    if (!Array.isArray(body?.leads)) return null;
    return body.leads.filter(
      (item): item is PersistedLead =>
        Boolean(item) &&
        typeof item === "object" &&
        typeof (item as PersistedLead).id === "string" &&
        typeof (item as PersistedLead).jobId === "string" &&
        // 后台会直接 lead.question.length / lead.name 渲染：缺字段就是整页 500
        typeof (item as PersistedLead).name === "string" &&
        // 邮箱与手机号改为可选（至少一项），旧数据只有 email，新数据可能有 phone
        (typeof (item as PersistedLead).email === "string" || typeof (item as PersistedLead).phone === "string") &&
        typeof (item as PersistedLead).question === "string" &&
        typeof (item as PersistedLead).createdAt === "string",
    );
  } catch {
    return null;
  }
}

// ── 邮箱校验记录（verified emails）──────────────────────────
// 免费体检前的邮箱校验一旦通过就落一条：很多人校验完就走，既不提交体检也不留资，
// 按留资口径完全看不见这批人。同样 best-effort，云端挂了不能影响校验本身。

/** 结构类型：不 import verified-emails.ts，避免循环依赖 */
export interface PersistedVerifiedEmail {
  id: string;
  email: string;
  emailMasked?: string;
  ip?: string;
  /** 提交体检后回填；未提交时为空串 */
  jobId?: string;
  createdAt: string;
}

const VERIFIED_ID_RE = /^vmail_[0-9]{14}_[a-z0-9]{2,8}$/;

/** 校验过的邮箱推到云端；永不抛 */
export async function pushVerifiedEmail(
  record: PersistedVerifiedEmail,
): Promise<{ ok: boolean; error?: string }> {
  if (!persistEnabled()) return { ok: false, error: "persist disabled" };
  if (!record || !VERIFIED_ID_RE.test(String(record.id ?? ""))) {
    return { ok: false, error: "invalid verified id" };
  }
  if (typeof record.email !== "string" || record.email.length === 0) {
    return { ok: false, error: "invalid verified email" };
  }
  try {
    assertInfraEgressAllowed(PERSIST_URL, "持久化中转（写邮箱校验）");
    const res = await fetch(PERSIST_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-persist-token": PERSIST_TOKEN,
      },
      body: JSON.stringify({ kind: "verify", verify: record }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: "manual",
    });
    if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
    return { ok: true };
  } catch (err) {
    return { ok: false, error: String((err as Error)?.message ?? err).slice(0, 200) };
  }
}

/**
 * 取云端最近的全量邮箱校验记录（后台用）。
 * 容器重建后本地文件是空的——没有这一条，管理员会以为「没人校验过邮箱」。
 */
export async function fetchVerifiedEmails(limit = 200): Promise<PersistedVerifiedEmail[] | null> {
  if (!persistEnabled()) return null;
  const requested = Number(limit);
  const n = Number.isFinite(requested) ? Math.min(500, Math.max(1, Math.floor(requested))) : 200;
  try {
    assertInfraEgressAllowed(PERSIST_URL, "持久化中转（邮箱校验列表）");
    const res = await fetch(`${PERSIST_URL}?kind=verified&limit=${n}`, {
      headers: { "x-persist-token": PERSIST_TOKEN },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: "manual",
      cache: "no-store",
    });
    if (!res.ok) return null;
    const body = (await res.json().catch(() => null)) as { verified?: unknown } | null;
    if (!Array.isArray(body?.verified)) return null;
    // 后台直接渲染 email / createdAt：缺字段的行漏进去就是整页 500
    return body.verified.flatMap((item) => {
      if (!item || typeof item !== "object") return [];
      const row = item as Record<string, unknown>;
      if (typeof row.id !== "string" || typeof row.email !== "string") return [];
      if (typeof row.createdAt !== "string") return [];
      const record: PersistedVerifiedEmail = {
        id: row.id,
        email: row.email,
        ip: typeof row.ip === "string" ? row.ip : "",
        // PG 里未回填的 job_id 是 NULL，归一成空串让上层统一按「未提交」判断
        jobId: typeof row.jobId === "string" ? row.jobId : "",
        createdAt: row.createdAt,
      };
      if (typeof row.emailMasked === "string" && row.emailMasked) {
        record.emailMasked = row.emailMasked;
      }
      return [record];
    });
  } catch {
    return null;
  }
}

/**
 * 云端判定「这个邮箱是否已经用掉免费体检」。
 * 返回 null 表示云端不可用——调用方不能把它当成「没用过」，否则断网时人人都能刷第二次。
 */
export async function fetchEmailUsed(email: string): Promise<boolean | null> {
  // 未配置持久化 = 单机部署，本地记录就是全部事实：不能返回 null（那会被当成「云端未知」而拒放行）
  if (!persistEnabled()) return false;
  const normalized = typeof email === "string" ? email.trim().toLowerCase() : "";
  if (!normalized || normalized.indexOf("@") < 0) return false;
  try {
    assertInfraEgressAllowed(PERSIST_URL, "持久化中转（邮箱是否已用）");
    const res = await fetch(`${PERSIST_URL}?kind=email_used&email=${encodeURIComponent(normalized)}`, {
      headers: { "x-persist-token": PERSIST_TOKEN },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: "manual",
      cache: "no-store",
    });
    if (!res.ok) return null;
    const body = (await res.json().catch(() => null)) as { used?: unknown } | null;
    if (typeof body?.used !== "boolean") return null;
    return body.used;
  } catch {
    return null;
  }
}

/**
 * 云端判定「这个邮箱是否已经绑定过作业」（= 真的用掉过一次免费体检）。
 * 与 fetchEmailUsed 的区别：后者只要校验过就算用掉（用于拦截二次校验）；
 * 提交侧必须用这个，否则刚校验完的正常用户会被自己那条校验记录挡住。
 */
export async function fetchEmailBound(email: string): Promise<boolean | null> {
  // 同上：未配置持久化时以本地为准，返回 false 而不是 null
  if (!persistEnabled()) return false;
  const normalized = typeof email === "string" ? email.trim().toLowerCase() : "";
  if (!normalized || normalized.indexOf("@") < 0) return false;
  try {
    assertInfraEgressAllowed(PERSIST_URL, "持久化中转（邮箱是否已绑定作业）");
    const res = await fetch(`${PERSIST_URL}?kind=email_bound&email=${encodeURIComponent(normalized)}`, {
      headers: { "x-persist-token": PERSIST_TOKEN },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: "manual",
      cache: "no-store",
    });
    if (!res.ok) return null;
    const body = (await res.json().catch(() => null)) as { bound?: unknown } | null;
    if (typeof body?.bound !== "boolean") return null;
    return body.bound;
  } catch {
    return null;
  }
}

// 容器重建后本地列表是空的，但云端还有记录：/history 与 /admin 需要合并。
// 清理同理——「30 天删除」必须对云端也成立，否则这句承诺只对本地成立。

// ── 邮箱验证码（云端副本，防发版/重启丢码）──────────────────
export type RemoteCodeResult = "ok" | "wrong" | "expired" | "missing" | "too_many" | null;

/** 把一条验证码的哈希写到云端；失败返回 false（本地仍然可用） */
export async function putVerifyCodeRemote(input: {
  email: string;
  codeHash: string;
  expiresAt: string;
}): Promise<boolean> {
  if (!persistEnabled()) return false;
  try {
    assertInfraEgressAllowed(PERSIST_URL, "持久化中转（写验证码）");
    const res = await fetch(PERSIST_URL, {
      method: "POST",
      headers: { "content-type": "application/json", "x-persist-token": PERSIST_TOKEN },
      body: JSON.stringify({ kind: "code_put", code: input }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: "manual",
    });
    return res.ok;
  } catch {
    return false;
  }
}

/** 云端原子取码；null = 云端不可用（调用方按本地/失败处理） */
export async function takeVerifyCodeRemote(email: string, codeHash: string): Promise<RemoteCodeResult> {
  if (!persistEnabled()) return null;
  const normalized = typeof email === "string" ? email.trim().toLowerCase() : "";
  if (!normalized) return null;
  try {
    assertInfraEgressAllowed(PERSIST_URL, "持久化中转（校验码）");
    const res = await fetch(PERSIST_URL, {
      method: "POST",
      headers: { "content-type": "application/json", "x-persist-token": PERSIST_TOKEN },
      body: JSON.stringify({ kind: "code_take", email: normalized, codeHash }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: "manual",
    });
    if (!res.ok) return null;
    const body = (await res.json().catch(() => null)) as { result?: unknown } | null;
    const value = typeof body?.result === "string" ? body.result : "";
    if (value === "ok" || value === "wrong" || value === "expired" || value === "missing" || value === "too_many") {
      return value;
    }
    return null;
  } catch {
    return null;
  }
}

/** 删除云端验证码（成功校验后 / 发信失败撤码） */
export async function deleteVerifyCodeRemote(email: string): Promise<void> {
  if (!persistEnabled()) return;
  const normalized = typeof email === "string" ? email.trim().toLowerCase() : "";
  if (!normalized) return;
  try {
    assertInfraEgressAllowed(PERSIST_URL, "持久化中转（删验证码）");
    await fetch(PERSIST_URL, {
      method: "POST",
      headers: { "content-type": "application/json", "x-persist-token": PERSIST_TOKEN },
      body: JSON.stringify({ kind: "code_del", email: normalized }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: "manual",
    });
  } catch {
    // 删不掉不影响主流程：码本身有 10 分钟过期
  }
}

/** 云端作业摘要（列名来自 PG 函数 geo_dx_list_jobs，snake_case） */
export interface CloudJobRow {
  id: string;
  brand_name: string | null;
  industry: string | null;
  category_term: string | null;
  status: string;
  mention_rate: number | null;
  valid: number | null;
  has_report: boolean;
  created_at: string;
}

/** 取云端最近 N 条作业摘要；取不到返回 null（调用方按「没有云端数据」处理） */
export async function listCloudJobs(limit = 100): Promise<CloudJobRow[] | null> {
  if (!persistEnabled()) return null;
  const requested = Number(limit);
  // NaN / Infinity 会让 Math.floor 失效（NaN 能一路穿过滤网），必须显式判有限
  const n = Number.isFinite(requested) ? Math.min(500, Math.max(1, Math.floor(requested))) : 100;
  try {
    assertInfraEgressAllowed(PERSIST_URL, "持久化中转（列表）");
    const res = await fetch(`${PERSIST_URL}?kind=list&limit=${n}`, {
      headers: { "x-persist-token": PERSIST_TOKEN },
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: "manual",
      cache: "no-store",
    });
    if (!res.ok) return null;
    const body = (await res.json()) as { jobs?: unknown };
    if (!Array.isArray(body?.jobs)) return null;
    return body.jobs.filter(
      (item): item is CloudJobRow =>
        Boolean(item) && typeof item === "object" && typeof (item as CloudJobRow).id === "string",
    );
  } catch {
    return null;
  }
}

export interface CloudPurgeResult {
  jobs: number;
  leads: number;
}
/** 触发云端保留期清理；失败返回 null（调用方只记日志，不影响本地清扫结果） */
export async function purgeCloud(
  jobDays: number,
  leadDays: number
): Promise<CloudPurgeResult | null> {
  if (!persistEnabled()) return null;
  try {
    assertInfraEgressAllowed(PERSIST_URL, "持久化中转（清理）");
    const res = await fetch(PERSIST_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-persist-token": PERSIST_TOKEN,
      },
      body: JSON.stringify({ kind: "purge", jobDays, leadDays }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: "manual",
    });
    if (!res.ok) return null;
    const body = (await res.json().catch(() => null)) as { jobs?: unknown; leads?: unknown } | null;
    return { jobs: sanitizeCount(body?.jobs), leads: sanitizeCount(body?.leads) };
  } catch {
    return null;
  }
}

export interface CloudDeleteResult {  ok: boolean;
  /** 云端实际删掉的行数（0 = 本来就不在云端） */
  deleted: number;
  error?: string;
}

/**
 * 删除云端归档。
 * 隐私删除必须两头都删：本地删了、云端还在，谁来读都读得回来，等于没删。
 */
export async function deleteCloudJob(runId: string): Promise<CloudDeleteResult> {
  if (!persistEnabled()) return { ok: false, deleted: 0, error: "persist disabled" };
  if (!/^dx_[0-9]{14}_[a-z0-9]{6}$/.test(runId)) {
    return { ok: false, deleted: 0, error: "invalid runId" };
  }
  try {
    assertInfraEgressAllowed(PERSIST_URL, "持久化中转（删除）");
    const res = await fetch(PERSIST_URL, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-persist-token": PERSIST_TOKEN,
      },
      body: JSON.stringify({ kind: "delete", runId }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
      redirect: "manual",
    });
    if (!res.ok) return { ok: false, deleted: 0, error: `HTTP ${res.status}` };
    // 与 pushJob 对齐：200 但响应体不是 {ok:true}（网关 HTML 错误页 / 云函数异常）
    // 绝不能当"删掉了"——否则删除路由会告诉管理员"云端本来就没有这条"，
    // 而记录仍在云端，下一屏 /history 又把它读回来。
    const body = (await res.json().catch(() => null)) as { deleted?: unknown; ok?: unknown } | null;
    if (!body || body.ok !== true) {
      return { ok: false, deleted: 0, error: "响应不是成功载荷（云端可能未删除）" };
    }
    return { ok: true, deleted: sanitizeCount(body.deleted) };
  } catch (err) {
    return { ok: false, deleted: 0, error: String((err as Error)?.message ?? err).slice(0, 200) };
  }
}

// ============================================================
// 按页拉取「回答原文」
//
// 为什么单独一个入口：云函数默认下发的 job 骨架里 evidence[].answer 是空串——
// SCF 会把完整响应体记进 CLS 日志，整包原文等于把客户报告抄进日志。
// 页面点开某条证据时才拉它那一条（单页上限 5，云端也强制）。
// ============================================================
export interface AnswerPageResult {
  kind: "ok" | "error" | "disabled";
  total?: number;
  answers?: { index: number; answer: string }[];
  error?: string;
  reason?: "transport" | "shape" | "config";
}

export async function fetchEvidenceAnswers(
  runId: string,
  from: number,
  size: number,
): Promise<AnswerPageResult> {
  if (!persistEnabled()) return { kind: "disabled", error: "persist disabled" };
  if (!RUN_ID_RE.test(runId)) return { kind: "error", error: "invalid runId", reason: "shape" };

  try {
    assertInfraEgressAllowed(PERSIST_URL, "持久化中转（读回答原文）");
  } catch (err) {
    const isConfig =
      err instanceof InfraEgressBlockedError || (err as Error)?.name === "InfraEgressBlockedError";
    return {
      kind: "error",
      error: String((err as Error)?.message ?? err).slice(0, 200),
      reason: isConfig ? "config" : "transport",
    };
  }

  try {
    const url = `${PERSIST_URL}?runId=${encodeURIComponent(runId)}&answers=${from},${size}`;
    const res = await fetch(url, {
      headers: { "x-persist-token": PERSIST_TOKEN },
      redirect: "manual",
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) return { kind: "error", error: `HTTP ${res.status}`, reason: "transport" };

    const body = (await res.json().catch(() => null)) as
      | { ok?: unknown; total?: unknown; answers?: unknown }
      | null;
    if (!body || body.ok !== true || !Array.isArray(body.answers)) {
      return { kind: "error", error: "响应结构不完整", reason: "shape" };
    }

    const answers = body.answers
      .map((item) => {
        const row = item as { index?: unknown; answer?: unknown };
        if (typeof row.index !== "number" || typeof row.answer !== "string") return null;
        return { index: row.index, answer: row.answer };
      })
      .filter((item): item is { index: number; answer: string } => item !== null);

    return {
      kind: "ok",
      total: typeof body.total === "number" ? body.total : answers.length,
      answers,
    };
  } catch (err) {
    return {
      kind: "error",
      error: String((err as Error)?.message ?? err).slice(0, 200),
      reason: "transport",
    };
  }
}