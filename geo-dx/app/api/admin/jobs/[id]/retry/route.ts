// ============================================================
// POST /api/admin/jobs/<id>/retry —— 用同一条请求重跑
//
// 语义：**新建**一条作业，而不是把旧记录改回 queued。
//   - 旧记录是历史证据（它失败了，这一点要留着）；
//   - 新记录有自己的 id 与工件目录，报告链接不会和旧的串在一起。
//
// 拒绝条件（409）：这条作业正在跑、或还在队列里——重跑只会让两条作业抢上游配额。
// ============================================================
import { NextResponse } from "next/server";
import { adminGateMessage, isAdminAuthorized } from "@/lib/admin-gate";
import { queueState } from "@/lib/queue";
import { getJob } from "@/lib/store";
import { submitDiagnosis } from "@/lib/pipeline";
import { statusHref } from "@/lib/report-token";

export const dynamic = "force-dynamic";

function noStore(body: unknown, status: number): NextResponse {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });
}

export async function POST(request: Request, context: { params: Promise<{ id: string }> }): Promise<NextResponse> {
  if (!isAdminAuthorized(request)) {
    return noStore({ error: adminGateMessage("api"), code: "ADMIN_REQUIRED" }, 401);
  }

  const { id } = await context.params;
  const job = getJob(id);
  if (!job) return noStore({ error: "作业不存在。" }, 404);

  const queue = queueState();
  const active = job.status === "running" || job.status === "queued" || queue.running === id || queue.waiting.includes(id);
  if (active) {
    return noStore({ error: "这条作业还在队列里或正在运行，等它结束再重跑。" }, 409);
  }

  const result = submitDiagnosis(job.request);
  return noStore(
    {
      ok: true,
      jobId: result.jobId,
      position: result.position,
      statusUrl: statusHref(result.jobId),
      message: `已按同一份请求新建作业 ${result.jobId}（原作业 ${id} 保留为历史记录）。`,
    },
    202,
  );
}
