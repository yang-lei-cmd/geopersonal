import type { DiagnosisJob } from "./types";

/**
 * 诊断任务落库（CloudBase PG 的 geo_app_jobs）：
 * - 容器内没有 PG 直连权限，统一经 api-job 云函数写入（x-ingest-secret + { job }）
 * - 失败只记日志，绝不影响诊断主流程
 * - 创建与终态（completed/failed）立即推送；终态失败按 500/1000/2000ms 重试 3 次
 * - 进度类变更做 1.5s 去抖、单次推送（失败只记日志，避免放大流量）
 *
 * 定时器语义：timers 里只保存「尚未触发的去抖定时器」。
 * 终态推送不注册定时器，且任何 persistJobNow 都会先清掉同 id 的残留定时器，
 * 保证任务结束后 timers 中不再保留该 id（否则 Map 会随任务数无限增长）。
 */

/** 终态重试的退避间隔：第 1 次重试前等 500ms，第 2 次 1000ms，第 3 次 2000ms */
const RETRY_DELAYS_MS = [500, 1000, 2000] as const;
/** 单次 fetch 超时 */
const PUSH_TIMEOUT_MS = 5000;
/** 进度类变更的去抖窗口 */
const PROGRESS_DEBOUNCE_MS = 1500;

const timers = new Map<string, ReturnType<typeof setTimeout>>();

function endpoint(): { url: string; secret: string } | null {
  const url = process.env.GEO_JOB_INGEST_URL;
  const secret = process.env.GEO_JOB_INGEST_SECRET;
  return url && secret ? { url, secret } : null;
}

function isTerminalStatus(status: DiagnosisJob["status"]): boolean {
  return status === "completed" || status === "failed";
}

/** 取消并移除某 job 的去抖定时器（幂等：没有定时器时也会清掉 key） */
function clearTimer(id: string): void {
  const timer = timers.get(id);
  if (timer !== undefined) clearTimeout(timer);
  timers.delete(id);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, ms);
    // 避免重试等待阻塞进程退出
    (timer as unknown as { unref?: () => void }).unref?.();
  });
}

/** 单次推送；成功返回 null，失败返回原因（不打印，由调用方按终态/进度决定日志级别） */
async function pushOnce(job: DiagnosisJob): Promise<string | null> {
  const ep = endpoint();
  if (!ep) return "未配置 GEO_JOB_INGEST_URL / GEO_JOB_INGEST_SECRET";
  try {
    const res = await fetch(ep.url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-ingest-secret": ep.secret },
      body: JSON.stringify({ job }),
      signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
    });
    if (res.ok) return null;
    const body = await res.text().catch(() => "");
    return `HTTP ${res.status} ${body.slice(0, 200)}`;
  } catch (err) {
    return err instanceof Error ? err.message : String(err);
  }
}

/**
 * 推送一个 job：
 * - 终态：首次失败后最多重试 3 次（500/1000/2000ms 退避），全部失败才 console.error
 * - 进度类：只尝试 1 次，失败仅记日志（不重试，避免放大流量）
 */
async function push(job: DiagnosisJob): Promise<void> {
  const terminal = isTerminalStatus(job.status);
  const maxAttempts = terminal ? RETRY_DELAYS_MS.length + 1 : 1;
  let lastError = "";
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0) await sleep(RETRY_DELAYS_MS[attempt - 1]);
    const error = await pushOnce(job);
    if (error === null) return;
    lastError = error;
  }
  if (terminal) {
    console.error(
      `[persist] job ${job.id} 终态(${job.status})落库失败，已重试 ${maxAttempts - 1} 次:`,
      lastError
    );
  } else {
    console.error(`[persist] job ${job.id} 进度落库失败:`, lastError);
  }
}

/** 后台推送，永不抛出（落库失败不能影响主流程） */
function fire(job: DiagnosisJob): void {
  void push(job).catch((err: unknown) => {
    console.error("[persist] 落库调用异常:", err instanceof Error ? err.message : err);
  });
}

/** 立即推送（创建 / 终态用） */
export function persistJobNow(job: DiagnosisJob): void {
  // 先清定时器（即使没配置落库地址也要清）：结束后 timers 里不能残留这个 id
  clearTimer(job.id);
  if (!endpoint()) return;
  fire(job);
}

/** 去抖推送（进度变更用）；终态直接转立即推送 */
export function schedulePersist(job: DiagnosisJob): void {
  if (isTerminalStatus(job.status)) {
    persistJobNow(job);
    return;
  }
  if (!endpoint()) return;
  const prev = timers.get(job.id);
  if (prev !== undefined) clearTimeout(prev);
  const timer = setTimeout(() => {
    timers.delete(job.id);
    fire(job);
  }, PROGRESS_DEBOUNCE_MS);
  // 避免阻塞进程退出
  (timer as unknown as { unref?: () => void }).unref?.();
  timers.set(job.id, timer);
}
