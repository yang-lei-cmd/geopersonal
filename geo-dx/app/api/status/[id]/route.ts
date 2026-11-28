// ============================================================
// GET /api/status/[id] —— 作业进度（不含报告正文）
//
// 这里必须校验签名：返回体里带着 resultUrl，那是一枚**可用的**报告凭据。
// 只校验 id 存在就把签名链接发出去，等于替所有人盖章——id 一泄漏，
// 报告就跟着泄漏（审计 P1-8）。所以这个口子与报告页同一套校验：
// 少了 t 或 t 不对，一律 404，并且不区分「不存在」和「没凭据」，避免枚举信号。
// ============================================================
import { NextResponse } from "next/server";
import { verifyReportToken, reportHref, resultGuardEnabled } from "@/lib/report-token";
import { queueState } from "@/lib/queue";
import { getJob } from "@/lib/store";
import { fetchJobResult } from "@/lib/persist";
import { describeUpstreamFailure } from "@/lib/upstream-failure";
import { maybeSweep } from "@/lib/ttl";

export const dynamic = "force-dynamic";

/** 带凭据的响应不能被任何中间层缓存：缓存就是第二份泄漏 */
function noStore(body: unknown, status = 200, extraHeaders: Record<string, string> = {}): NextResponse {
  return NextResponse.json(body, {
    status,
    headers: { "Cache-Control": "no-store", ...extraHeaders },
  });
}

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;

  const token = new URL(request.url).searchParams.get("t");
  if (!verifyReportToken(id, token)) {
    // 与报告页/结果接口保持同一句文案：不区分「不存在」和「没凭据」
    return noStore({ error: "作业不存在" }, 404);
  }

  // 轮询是最常见的读路径：顺手做一次带节流的 TTL 清扫。
  // 必须放在鉴权之后——否则伪造 id 的匿名请求也能触发全量写盘与云端删除。
  maybeSweep();

  // 本地没有就回源；结构不合格的云端作业按「取不到」处理（见 isUsableJob）。
  // 「取不到」（503）与「不存在」（404）分开：脚本可以把 503 当可重试、404 当已消失。
  // 注意客户端现状：app/page.tsx 与 app/start/page.tsx 对任何非 2xx 都继续轮询，
  // 所以这个区分目前只对脚本/外部调用方生效——要真影响前端，得同时改那里（已在交接记录）。
  let job = getJob(id);
  if (!job) {
    const fetched = await fetchJobResult(id);
    if (fetched.kind === "ok") {
      job = fetched.job;
    } else if (fetched.kind === "error") {
      // 调试态（GEO_RESULT_GUARD=0）没有 token 闸门，503 会成为存在性预言机 → 折回 404
      if (!resultGuardEnabled()) return noStore({ error: "作业不存在" }, 404);
      const failure = describeUpstreamFailure(fetched.reason, "作业状态");
      return noStore(failure.body, failure.status, failure.headers);
    }
  }
  if (!job) return noStore({ error: "作业不存在" }, 404);

  const queue = queueState();
  const waitingIndex = queue.waiting.indexOf(id);

  return noStore({
    id: job.id,
    status: job.status,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    stages: job.stages,
    error: job.error,
    queue: {
      // 只能告诉我们「你这一单是不是正在跑」，绝不能回全局的 running id——
      // 那是**别人**正在跑的作业号，客户拿到它就能对我们的队列做越权推测
      // （配合 /api/lead 只校验 jobId 存在，还能抢注别人的留资）。
      running: queue.running === id,
      ahead: waitingIndex >= 0 ? waitingIndex : 0,
    },
    // 结果链接由服务端签好（带 ?t=）：前端不拼 URL，也就不会漏掉凭据
    resultUrl: job.status === "succeeded" ? reportHref(job.id) : null,
  });
}
