// ============================================================
// GET /api/jobs —— 列出历史诊断作业（运维视图）
//
// 这个接口返回的是**客户名单**：品牌名 + 行业 + 提及率 + 全部作业 id。
// 而 id 一旦泄漏，就能顺着其它口子换到报告——所以它必须先要凭据。
//
// 闸门：GEO_ADMIN_TOKEN（?token= 或 x-admin-token）。未配置 = 默认关闭，
// 不是默认放行：宁可这个接口不可用，也不把客户名单挂在公网。
// ============================================================
import { NextResponse } from "next/server";
import { adminGateMessage, isAdminAuthorized } from "@/lib/admin-gate";
import { listJobs } from "@/lib/store";

export const dynamic = "force-dynamic";

export async function GET(request: Request): Promise<NextResponse> {
  if (!isAdminAuthorized(request)) {
    return NextResponse.json(
      { error: adminGateMessage("api"), code: "ADMIN_REQUIRED" },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  const jobs = listJobs();
  return NextResponse.json(
    {
      ok: true,
      count: jobs.length,
      items: jobs.map((job) => ({
        id: job.id,
        status: job.status,
        createdAt: job.createdAt,
        updatedAt: job.updatedAt,
        brandName: job.request.brandName,
        industry: job.request.industry,
        categoryTerm: job.request.categoryTerm,
        hasReport: job.report !== null,
        mentionRate: job.report?.mentionRate.p ?? null,
        validAnswers: job.report?.sample.valid ?? 0,
      })),
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
