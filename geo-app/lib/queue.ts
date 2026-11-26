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
  return runScan(job.request, (engine: EngineId, status: "running" | "done" | "skipped" | "error") => {
    progress = progress.map((p): EngineProgress => p.engine === engine ? { engine, status: status === "done" ? "ok" : status } : p);
    db.updateJob(job.id, { progress, status: "scanning", leaseUntil: new Date(Date.now() + LEASE_MS).toISOString() });
  }, { runId: job.id })
    .then((result) => {
      const progress: EngineProgress[] = ENGINES.map((e) => ({
        engine: e.id,
        status: (result.engineStatus?.[e.id] ?? "ok") as EngineProgress["status"],
      }));
      db.updateJob(job.id, {
        status: "completed",
        result,
        progress,
        completedAt: new Date().toISOString(),
      });
    })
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
if (!handler) {
  registerTaskHandler(defaultScanHandler);
  recoverInterruptedJobs();
}
