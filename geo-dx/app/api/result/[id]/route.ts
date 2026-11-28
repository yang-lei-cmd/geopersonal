// GET /api/result/[id]?t=<token> —— 报告全文（给外部系统/自助复核用）
//
// 报告含客户品牌与全部回答原文，不能靠「知道 id」就放行：
// token 不对时按「作业不存在」回 404，不用 401/403 区分——不确认 id 是否存在，少给枚举者一个信号。
import { NextResponse } from "next/server";
import { verifyReportToken, resultGuardEnabled } from "@/lib/report-token";
import { getJob } from "@/lib/store";
import { fetchJobResult } from "@/lib/persist";
import { describeUpstreamFailure } from "@/lib/upstream-failure";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;
  const token = new URL(request.url).searchParams.get("t");
  if (!verifyReportToken(id, token)) {
    return NextResponse.json({ error: "作业不存在" }, { status: 404 });
  }
  // 先看本地；容器重建后本地会空，再回源到云端兜底（PG 里的整包作业）。
  //
  // 「云端说没有」和「云端取不到」必须分开：前者是 404（作业真的不存在），
  // 后者是 503 + retryable（调用方该重试，而不是以为报告被删了）。
  // 反枚举不受影响：云端不可用时，不存在的 id 也走这条 503，状态码不透露 id 是否存在。
  let job = getJob(id);
  if (!job) {
    const fetched = await fetchJobResult(id);
    if (fetched.kind === "ok") {
      job = fetched.job;
    } else if (fetched.kind === "error") {
      // 安全例外：GEO_RESULT_GUARD=0（调试态）时 verifyReportToken 恒真，
      // 这时 503/404 的差异会变成「这个 id 存不存在」的预言机 —— 折回 404。
      if (!resultGuardEnabled()) {
        return NextResponse.json({ error: "作业不存在" }, { status: 404 });
      }
      // transport/shape/config 三种性质分开（见 lib/upstream-failure.ts）：
      // 结构坏了或配置坏了标成"可重试"是假承诺。
      const failure = describeUpstreamFailure(fetched.reason, "报告");
      return NextResponse.json(failure.body, { status: failure.status, headers: failure.headers });
    }
  }
  if (!job) return NextResponse.json({ error: "作业不存在" }, { status: 404 });
  if (!job.report) {
    return NextResponse.json(
      { error: "报告尚未生成", status: job.status, jobError: job.error },
      { status: 409 },
    );
  }
  return NextResponse.json(job.report);
}
