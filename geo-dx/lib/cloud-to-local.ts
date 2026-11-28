// ============================================================
// 云端摘要 → 本地形态的唯一转换点
//
// 为什么单独一个文件：这条映射原先在 /history 与 /admin 各写一遍（约 40 行），
// 兜底常量（未知品牌、has_report → 是否签链接）和排序口径都有两份实现，
// 改一处必然漏另一处；而且内联在服务端组件里**没法单测**。
//
// 这里同时收掉两个真问题：
//   1) 时间排序：云端 PG 的 timestamptz 序列化成 `…+08:00`，本地是 `…Z`，
//      直接比字符串会错位（"T08" > "T01"），必须归一成时间戳再比；
//   2) 状态：云端 status 是文本列，直接 `as JobStatus` 会让
//      `byStatus[unknown] += 1` 变成 NaN、四个状态之和不等于总数。
// ============================================================
import type { DiagnosisJob, DiagnosisReport, JobStatus, JobSummary, StageName, StageState } from "./types";
import type { CloudJobRow } from "./persist";
import { reportHref } from "./report-token";

const JOB_STATUSES: readonly JobStatus[] = ["queued", "running", "succeeded", "failed"];

/** 运行时守卫：类型断言挡不住库里的脏数据，这个能 */
export function isJobStatus(value: unknown): value is JobStatus {
  return typeof value === "string" && (JOB_STATUSES as readonly string[]).includes(value);
}

/**
 * 统一时间排序键。
 * 解析不出来时返回 0：让它沉到列表末尾，而不是污染整体顺序（也避免 NaN 参与比较）。
 */
export function timeKey(iso: string | null | undefined): number {
  if (!iso) return 0;
  const ts = Date.parse(iso);
  return Number.isFinite(ts) ? ts : 0;
}

/**
 * 状态归一：未知值按 failed 计。
 * 这样 `byStatus` 四个键之和 == 作业总数（后台最怕"加起来对不上"），
 * 同时回报原始值，让调用方能记一条日志而不是静默吞掉。
 */
export function normalizeStatus(raw: unknown): { status: JobStatus; unknown: string | null } {
  if (isJobStatus(raw)) return { status: raw, unknown: null };
  const text = String(raw ?? "").trim();
  return { status: "failed", unknown: text ? text.slice(0, 40) : "(空)" };
}

const UNKNOWN_BRAND = "（未知品牌）";

/** 云端行 → 历史列表行（含签名规则：没有报告就不签链接） */
export function cloudRowToSummary(row: CloudJobRow): JobSummary {
  const { status } = normalizeStatus(row.status);
  const hasReport = Boolean(row.has_report);
  // created_at 缺失/非字符串时不能原样往下传：`new Date(null)` 会渲染成 1970/1/1，
  // 而 timeKey(null)=0 又把它排到最后——显示与排序会自相矛盾。空串交给页面显示「—」。
  const createdAt = typeof row.created_at === "string" ? row.created_at : "";
  return {
    id: row.id,
    brandName: row.brand_name ?? UNKNOWN_BRAND,
    industry: row.industry ?? null,
    categoryTerm: row.category_term ?? null,
    status,
    mentionRate: row.mention_rate ?? null,
    valid: row.valid ?? 0,
    hasReport,
    // 云端只归档了 saved_at，没有单独的 updated_at；两者同值是诚实的
    createdAt,
    updatedAt: createdAt,
    href: hasReport ? reportHref(row.id) : "",
  };
}

function emptyStage(): StageState {
  return { status: "pending", startedAt: null, finishedAt: null, attempt: 0, error: null, note: null };
}

/**
 * 云端行 → buildAdminOverview 能吃的作业形态。
 *
 * 云端只存了摘要，没有完整的 diagnosis report。这里**只填聚合函数真正读到的字段**
 * （brandName / mentionRate.p / sample.valid），其余用受控断言补一个最小壳——
 * 断言集中在这一处，页面里不再出现 `as unknown as DiagnosisJob`。
 */
export function cloudRowToAdminJob(row: CloudJobRow): DiagnosisJob {
  const { status } = normalizeStatus(row.status);
  const brandName = row.brand_name ?? UNKNOWN_BRAND;
  const hasReport = Boolean(row.has_report);

  const report = hasReport
    ? ({
        brandName,
        mentionRate: { p: row.mention_rate },
        sample: { valid: row.valid ?? 0 },
      } as unknown as DiagnosisReport)
    : null;

  const stages = {
    collect: emptyStage(),
    stats: emptyStage(),
    gate: emptyStage(),
  } satisfies Record<StageName, StageState>;

  return {
    id: row.id,
    createdAt: row.created_at,
    updatedAt: row.created_at,
    status,
    request: {
      brandName,
      industry: row.industry ?? undefined,
      categoryTerm: row.category_term ?? undefined,
    },
    stages,
    report,
    error: null,
  };
}

export interface MergeSummariesResult {
  rows: JobSummary[];
  /** 云端取不到（null）而不是「云端为空」（[]）：页面要区别对待，否则会把抖动说成"没有数据" */
  cloudUnavailable: boolean;
  /** 出现过的未知状态原文（调用方记日志用） */
  unknownStatuses: string[];
}

/**
 * 本地 + 云端合并：同一 id 以本地为准（本地带完整 report、状态更新）。
 * 排序用 timeKey 归一，避免两种时间写法混排。
 */
export function mergeSummaries(
  local: readonly JobSummary[],
  cloud: readonly CloudJobRow[] | null,
  limit = 200,
): MergeSummariesResult {
  const byId = new Map<string, JobSummary>();
  for (const row of local) byId.set(row.id, row);

  const unknownStatuses: string[] = [];
  for (const raw of cloud ?? []) {
    const { unknown } = normalizeStatus(raw.status);
    if (unknown) unknownStatuses.push(`${raw.id}:${unknown}`);
    if (byId.has(raw.id)) continue;
    byId.set(raw.id, cloudRowToSummary(raw));
  }

  const rows = [...byId.values()]
    .sort((a, b) => timeKey(b.createdAt) - timeKey(a.createdAt))
    .slice(0, limit);

  return { rows, cloudUnavailable: cloud === null, unknownStatuses };
}
