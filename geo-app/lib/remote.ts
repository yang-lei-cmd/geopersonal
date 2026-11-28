// ============================================================
// 从 PG 回读任务（经 api-job 的 server-to-server 通道）
//
// 为什么需要：容器 MaxNum=2、MinNum=0，轮询可能落到另一个实例，
// 或冷启动换了容器 —— 那时本地 data/jobs.json 里没有这个任务，
// 但 PG（geo_app_jobs）里通常已经有副本。不回读就会出现
// 「刚做完的诊断点开就 404 / 任务已失效」。
// ============================================================
import { db } from "./db";
import type { DiagnosisJob } from "./types";

export async function loadRemoteJob(runId: string): Promise<DiagnosisJob | null> {
  const url = process.env.GEO_JOB_INGEST_URL;
  const secret = process.env.GEO_JOB_INGEST_SECRET;
  if (!url || !secret || !runId) return null;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-ingest-secret": secret },
      body: JSON.stringify({ op: "get", runId }),
      signal: AbortSignal.timeout(4000),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { ok?: boolean; job?: DiagnosisJob };
    if (!data || !data.ok || !data.job) return null;
    try {
      // 只在本地没有该任务时回填，避免覆盖本机更新的状态
      db.adoptRemoteJob(data.job, false);
    } catch (err) {
      console.warn("[remote] adopt job failed:", err instanceof Error ? err.message : err);
    }
    return data.job;
  } catch (err) {
    console.warn("[remote] load job failed:", err instanceof Error ? err.message : err);
    return null;
  }
}
