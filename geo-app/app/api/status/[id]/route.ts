// GET /api/status/[id] —— 轮询任务进度
//
// 2026-11 修复轮：对外不回传 job.error 原文（可能含上游/配置细节），
// 只给中性文案；原文留在服务端日志。显式 no-store 避免轮询被缓存。
import { NextRequest, NextResponse } from "next/server";
import { db } from "@/lib/db";
import { loadRemoteJob } from "@/lib/remote";

export const dynamic = "force-dynamic";

export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  let job;
  try {
    job = db.getJob(id);
  } catch (err) {
    console.error("[api/status] 读取存储失败:", err);
    return NextResponse.json({ error: "服务暂时不可用" }, { status: 503 });
  }

  // 本机没有 → 回读 PG；轮询落到另一个实例/冷启动换容器时靠这条兜底
  if (!job) {
    job = (await loadRemoteJob(id)) ?? undefined;
  }

  if (!job) {
    return NextResponse.json(
      { error: "job not found" },
      { status: 404, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (job.status === "failed" && job.error) {
    console.error(`[api/status] job ${job.id} 失败:`, job.error);
  }

  return NextResponse.json(
    {
      id: job.id,
      status: job.status,
      progress: job.progress,
      // 对外只暴露中性失败文案；开发环境保留细节便于排查
      error:
        job.status === "failed"
          ? process.env.NODE_ENV !== "production"
            ? job.error ?? "扫描失败"
            : "本次扫描失败，请稍后重试"
          : undefined,
      warnings: job.result?.warnings ?? [],
      // 阶段记录与闸口：前端据此显示「采集→统计→闸口」进度与未通过原因
      stages: job.result?.stages ?? [],
      gate: job.result?.gate ?? null,
      stats: job.result?.stats
        ? {
            mentionRate: job.result.stats.mentionRate,
            jaccard: job.result.stats.jaccard,
            chains: job.result.stats.chains,
          }
        : null,
      sample: job.result?.sample ?? null,
      done: job.status === "completed" || job.status === "failed",
      resultUrl: job.status === "completed" ? `/result/${job.id}` : null,
      updatedAt: job.updatedAt,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
