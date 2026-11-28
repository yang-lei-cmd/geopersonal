// ============================================================
// 任务队列
// 默认：进程内队列（零依赖、本地可运行）
// 预留：Upstash Redis + BullMQ（配置 REDIS_URL 后启用）
//
// 2026-11 修复轮：
//  - handler 同步抛错不再让 draining 永久为 true（否则整个队列锁死）
//  - 进程重启时把非终态任务标 failed，避免永远停在 queued
// ============================================================
import crypto from "node:crypto";
import { ENGINES, EngineId, DiagnosisJob, EngineProgress } from "./types";
import { db } from "./db";
import { runScan } from "./geo-scanner";

type TaskHandler = (job: DiagnosisJob) => Promise<void>;

let handler: TaskHandler | null = null;
const queue: DiagnosisJob[] = [];
let draining = false;
const INSTANCE_ID = crypto.randomUUID();
const LEASE_MS = 5 * 60 * 1000;
// 队列上限：防止突发提交把内存撑爆（单实例约 50MB 上限）
const MAX_QUEUE = 200;
export function queueInstanceId(): string { return INSTANCE_ID; }

export function registerTaskHandler(fn: TaskHandler) {
  handler = fn;
  drain();
}

function drain() {
  if (draining || !handler) return;
  draining = true;
  const next = queue.shift();
  if (!next) {
    draining = false;
    return;
  }
  const activeHandler = handler;
  let task: Promise<void>;
  try {
    // handler 可能在返回 Promise 之前就同步抛错（例如磁盘写失败）
    task = Promise.resolve(activeHandler(next));
  } catch (err) {
    task = Promise.reject(err);
  }
  task
    .catch((err: unknown) => {
      console.error(`[queue] 任务 ${next.id} 执行失败:`, err);
      try {
        db.updateJob(next.id, {
          status: "failed",
          error: err instanceof Error ? err.message : String(err),
        });
      } catch (updateErr) {
        console.error(`[queue] 任务 ${next.id} 状态回写失败:`, updateErr);
      }
    })
    .finally(() => {
      draining = false;
      drain();
    });
}

export function enqueue(job: DiagnosisJob): void {
  if (process.env.REDIS_URL) {
    // 预留 BullMQ 分支（启用时取消注释）：
    // const q = new Queue("geo-scans", { connection: redisOpts });
    // q.add(job.id, { jobId: job.id, request: job.request }, {
    //   attempts: 2, backoff: { type: "exponential", delay: 5000 },
    // });
    // return;
  }
  if (queue.length >= MAX_QUEUE) {
    console.warn(`[queue] 队列已满（${MAX_QUEUE}），拒绝入队 ${job.id}`);
    try {
      db.updateJob(job.id, { status: "failed", error: "服务繁忙，排队任务过多，请稍后重试" });
    } catch (e) { /* ignore */ }
    return;
  }
  queue.push(job);
  db.updateJob(job.id, { ownerInstanceId: INSTANCE_ID, leaseUntil: new Date(Date.now() + LEASE_MS).toISOString() });
  drain();
}

/** 默认任务处理器：依次驱动三引擎扫描，流式写进度，完成后落结果 */
export function defaultScanHandler(job: DiagnosisJob): Promise<void> {
  let progress: EngineProgress[] = job.progress.map((p) => ({ ...p }));
  const existing = db.getJob(job.id);
  if (existing && existing.status !== "queued") return Promise.resolve();
  if (existing?.ownerInstanceId && existing.ownerInstanceId !== INSTANCE_ID) return Promise.resolve();
  db.updateJob(job.id, { status: "scanning", ownerInstanceId: INSTANCE_ID, leaseUntil: new Date(Date.now() + LEASE_MS).toISOString() });
  // 心跳续租：单任务最长可达 ~520s（采集+竞品+采样+深度），远超 300s 租约；
  // 每 60s 刷一次 leaseUntil，避免被另一实例按「静默」判死并重复认领
  const heartbeat = setInterval(() => {
    try {
      db.updateJob(job.id, { leaseUntil: new Date(Date.now() + LEASE_MS).toISOString() });
    } catch (e) { /* 心跳失败不阻断扫描 */ }
  }, 60 * 1000);
  if (typeof heartbeat.unref === "function") heartbeat.unref();

  return runScan(job.request, (engine: EngineId, status: "running" | "done" | "skipped" | "error") => {
    progress = progress.map((p): EngineProgress => p.engine === engine ? { engine, status: status === "done" ? "ok" : status } : p);
    db.updateJob(job.id, { progress, status: "scanning", leaseUntil: new Date(Date.now() + LEASE_MS).toISOString() });
  }, { runId: job.id })
    .then((result) => {
      const progress: EngineProgress[] = ENGINES.map((e) => ({
        engine: e.id,
        // 缺失状态不再默认成功，如实记 skipped
        status: (result.engineStatus?.[e.id] ?? "skipped") as EngineProgress["status"],
      }));
      db.updateJob(job.id, {
        status: "completed",
        result,
        progress,
        completedAt: new Date().toISOString(),
      });
    })
    .finally(() => clearInterval(heartbeat));
    // 统一交给 drain 回写失败；这里吞掉会让队列误以为任务成功结束。
}

/** 进程启动后把上次遗留的非终态任务标记为失败（否则会永远停在 queued/scanning） */
export function recoverInterruptedJobs(): number {
  try {
    const recovered = db.failStaleJobs("服务重启，任务已中断，请重新提交");
    if (recovered > 0) {
      console.warn(`[queue] 已把 ${recovered} 个中断任务标记为失败`);
    }
    return recovered;
  } catch (err) {
    console.error("[queue] 恢复中断任务失败:", err);
    return 0;
  }
}

// 注册默认处理器（仅当没有自定义 handler 时）
/**
 * Recover tasks left non-terminal by a previous instance (container rebuild / scale-to-zero).
 * PG (geo_app_jobs) is the durable copy; only stale (>2min untouched) jobs are pulled so we
 * don't steal work from another live instance.
 */
export async function recoverFromRemote(): Promise<number> {
  const url = process.env.GEO_JOB_INGEST_URL;
  const secret = process.env.GEO_JOB_INGEST_SECRET;
  if (!url || !secret) {
    console.warn("[queue] GEO_JOB_INGEST_URL/SECRET 未配置，跳过远程任务恢复");
    return 0;
  }
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-ingest-secret": secret },
      body: JSON.stringify({ op: "list_pending", limit: 5 }),
      signal: AbortSignal.timeout(5000),
    });
    if (!res.ok) {
      console.warn("[queue] remote recovery failed:", res.status);
      return 0;
    }
    const data = (await res.json()) as { jobs?: DiagnosisJob[] };
    const jobs = Array.isArray(data.jobs) ? data.jobs : [];
    let n = 0;
    for (const remote of jobs) {
      if (!remote || !remote.id) continue;
      const local = db.getJob(remote.id);
      // 只跳过已完成的；重启后本地残留的 queued/scanning（哪怕 lease 还没过期）都属于死实例，可接管
      if (local && local.status === "completed") continue;
      const adopted: DiagnosisJob = {
        ...remote,
        status: "queued",
        progress: Array.isArray(remote.progress) && remote.progress.length
          ? remote.progress
          : ENGINES.map((e) => ({ engine: e.id, status: "pending" as const })),
      };
      db.adoptRemoteJob(adopted, true);
      enqueue(adopted);
      n++;
    }
    if (n > 0) console.warn(`[queue] recovered ${n} pending job(s) from PG`);
    return n;
  } catch (err) {
    console.error("[queue] remote recovery error:", err instanceof Error ? err.message : err);
    return 0;
  }
}

if (!handler) {
  registerTaskHandler(defaultScanHandler);
  // 顺序很重要：先补捞远端未终态任务（enqueue 会给新 lease），再清理本地遗留；
  // 反过来的话 failStaleJobs 会先把可恢复任务标成 failed 并推回 PG，导致永远捡不回来。
  void recoverFromRemote().finally(() => {
    recoverInterruptedJobs();
    try {
      db.pruneJobs();
    } catch (err) {
      console.error("[queue] 清理旧任务失败:", err instanceof Error ? err.message : err);
    }
  });

  // 周期性补捞：容器温热后 instrumentation 不会再执行，只在启动捞一次会漏掉
  // 「启动时还没到 300s 静默期」的任务，所以每 5 分钟再兜一次
  const recoveryTimer = setInterval(() => {
    void recoverFromRemote();
  }, 5 * 60 * 1000);
  if (typeof recoveryTimer.unref === "function") recoveryTimer.unref();
}
