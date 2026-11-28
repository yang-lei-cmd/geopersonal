// ============================================================
// 管理后台的概览数据（纯函数）
//
// 纪律：这里是**只读聚合**，不判断业务、不改任何状态。页面上看到的数字
// 必须能在 lib/store.ts / lib/leads.ts 的原始记录上一一数出来——
// 后台最怕「统计口径和实际数据不一致」，那种 bug 会让人不敢用后台。
//
// 排序：最近作业按 createdAt 倒序，线索按 createdAt 倒序；时间都是 ISO 字符串，
// 直接字符串比较即可（store 写入时就是 toISOString()）。
// ============================================================
import type { DiagnosisJob, JobStatus } from "./types";
import type { Lead } from "./leads";
import { LEAD_TTL_DAYS, REPORT_TTL_DAYS } from "./config";
import { reportHref } from "./report-token";

export interface AdminJobRow {
  id: string;
  brandName: string;
  status: JobStatus;
  /** 提及率百分比（0–100 的数，已乘 100），无报告时 null */
  mentionRate: number | null;
  valid: number;
  createdAt: string;
  hasReport: boolean;
  href: string;
}

export interface AdminLeadRow {
  id: string;
  jobId: string;
  name: string;
  email: string;
  phone: string;
  question: string;
  createdAt: string;
}

export interface AdminOverview {
  totals: {
    jobs: number;
    byStatus: Record<JobStatus, number>;
    reports: number;
    leads: number;
  };
  queue: { running: string | null; waiting: string[] };
  ttl: { reportTtlDays: number; leadTtlDays: number };
  dataDir: string;
  recent: AdminJobRow[];
  leads: AdminLeadRow[];
}

const STATUSES: readonly JobStatus[] = ["queued", "running", "succeeded", "failed"];

export interface BuildOverviewInput {
  jobs: readonly DiagnosisJob[];
  leads: readonly Lead[];
  queue: { running: string | null; waiting: string[] };
  dataDir: string;
  /** 测试可注入：默认走 lib/report-token.ts 的签名链接 */
  href?: (jobId: string, hasReport: boolean) => string;
  maxRecent?: number;
  maxLeads?: number;
  reportTtlDays?: number;
  leadTtlDays?: number;
}

function byCreatedAtDesc<T extends { createdAt: string }>(items: readonly T[]): T[] {
  // 用时间戳比较，不用字符串：云端 timestamptz 序列化成 `…+08:00`、本地是 `…Z`，
  // 字典序会把 08:00+08:00 排到 01:00Z 前面（实际它更早），导致 slice 截掉真正最新的那条。
  const key = (value: string): number => {
    const ts = Date.parse(value);
    return Number.isFinite(ts) ? ts : 0;
  };
  return [...items].sort((a, b) => key(b.createdAt) - key(a.createdAt));
}

export function buildAdminOverview(input: BuildOverviewInput): AdminOverview {
  const href = input.href ?? ((jobId: string, hasReport: boolean) => (hasReport ? reportHref(jobId) : ""));
  const maxRecent = input.maxRecent ?? 20;
  const maxLeads = input.maxLeads ?? 10;

  const byStatus: Record<JobStatus, number> = { queued: 0, running: 0, succeeded: 0, failed: 0 };
  let reports = 0;
  for (const job of input.jobs) {
    byStatus[job.status] += 1;
    if (job.report) reports += 1;
  }

  const sorted = byCreatedAtDesc(input.jobs);
  const recent: AdminJobRow[] = sorted.slice(0, maxRecent).map((job) => {
    const hasReport = job.report !== null;
    return {
      id: job.id,
      brandName: job.report?.brandName ?? job.request.brandName,
      status: job.status,
      // 报告里的 p 是 0–1；后台统一显示成 0–100，避免两种单位混在一屏
      mentionRate: typeof job.report?.mentionRate.p === "number" ? job.report.mentionRate.p * 100 : null,
      valid: job.report?.sample.valid ?? 0,
      createdAt: job.createdAt,
      hasReport,
      href: href(job.id, hasReport),
    };
  });

  const leads: AdminLeadRow[] = byCreatedAtDesc(input.leads)
    .slice(0, maxLeads)
    .map((lead) => ({
      id: lead.id,
      jobId: lead.jobId,
      name: lead.name,
      email: lead.email ?? "",
      phone: lead.phone ?? "",
      question: lead.question,
      createdAt: lead.createdAt,
    }));

  return {
    totals: { jobs: input.jobs.length, byStatus, reports, leads: input.leads.length },
    queue: { running: input.queue.running, waiting: [...input.queue.waiting] },
    ttl: {
      reportTtlDays: input.reportTtlDays ?? REPORT_TTL_DAYS,
      leadTtlDays: input.leadTtlDays ?? LEAD_TTL_DAYS,
    },
    dataDir: input.dataDir,
    recent,
    leads,
  };
}

/** 页面头部的一句话状态：给运营看的，不是给客户看的 */
export function overviewHeadline(overview: AdminOverview): string {
  const { jobs, byStatus, reports, leads } = overview.totals;
  if (jobs === 0) return "还没有任何作业：可以去 /start 提交一条，或用 scripts/smoke.mts 跑真机冒烟。";
  const running = byStatus.queued + byStatus.running;
  const parts = [`共 ${jobs} 条作业`, `${reports} 份报告`];
  if (running > 0) parts.push(`${running} 条在队列里`);
  if (byStatus.failed > 0) parts.push(`${byStatus.failed} 条失败`);
  if (leads > 0) parts.push(`${leads} 条留资`);
  return parts.join(" · ");
}

export { STATUSES };
