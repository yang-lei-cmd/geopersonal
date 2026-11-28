// GET /api/result/[id] —— 读取 job 结果，供结果页渲染
//
// 2026-11 修复轮：
//  - 白名单 DTO，手机号脱敏，不再整包回传 job（避免 PII 随分享链接外泄）
//  - 显式 force-dynamic + no-store，避免 404 被缓存后长期拿不到报告
import { NextResponse } from "next/server";
import { db } from "@/lib/db";
import { loadRemoteJob } from "@/lib/remote";

export const dynamic = "force-dynamic";

function maskPhone(phone: string): string {
  if (phone.length !== 11) return "***";
  return `${phone.slice(0, 3)}****${phone.slice(7)}`;
}

export async function GET(
  _req: Request,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  let job;
  try {
    job = db.getJob(id);
  } catch (err) {
    console.error("[api/result] 读取存储失败:", err);
    return NextResponse.json({ error: "服务暂时不可用" }, { status: 503 });
  }

  // 本机没有 → 回读 PG（换实例/冷启动后报告不丢）
  if (!job) {
    job = (await loadRemoteJob(id)) ?? undefined;
  }

  if (!job || job.status !== "completed" || !job.result) {
    return NextResponse.json(
      { error: "job not found or not completed" },
      { status: 404, headers: { "Cache-Control": "no-store" } }
    );
  }

  const { brandName, officialSite } = job.request;
  return NextResponse.json(
    {
      id: job.id,
      status: job.status,
      request: {
        brandName,
        officialSite,
        // 手机号脱敏：结果页不需要完整号码
        phone: maskPhone(job.request.phone),
      },
      progress: job.progress,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
      completedAt: job.completedAt ?? job.updatedAt,
      result: job.result,
    },
    { headers: { "Cache-Control": "no-store" } }
  );
}
