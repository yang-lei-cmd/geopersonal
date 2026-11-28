// ============================================================
// POST /api/admin/sweep —— 立刻跑一次保留期清扫
//
// 平时清扫由四个触发点自动完成（启动 / 6 小时定时 / 提交时 / 读路径节流）。
// 这个接口是给运维的「现在就想确认删干净了」用的：返回删了多少条作业与线索，
// 以及 failed 标记（读库失败、或刚发生过坏库隔离——那时不能报「一切正常」）。
// ============================================================
import { NextResponse } from "next/server";
import { adminGateMessage, isAdminAuthorized } from "@/lib/admin-gate";
import { sweepCloudNow, sweepNow } from "@/lib/ttl";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<NextResponse> {
  if (!isAdminAuthorized(request)) {
    return NextResponse.json(
      { error: adminGateMessage("api"), code: "ADMIN_REQUIRED" },
      { status: 401, headers: { "Cache-Control": "no-store" } },
    );
  }

  const result = sweepNow();
  // 手动清扫是运维动作，这里等云端扫完再回话（与读路径的「踢一脚」不同）
  const cloud = await sweepCloudNow();
  const cloudNote = cloud.skipped
    ? "云端未配置或不可达，本次只清了本地。"
    : `云端清理作业 ${cloud.jobs} 条、线索 ${cloud.leads} 条。`;
  return NextResponse.json(
    {
      ok: true,
      jobs: result.jobs,
      leads: result.leads,
      cloudJobs: cloud.jobs,
      cloudLeads: cloud.leads,
      cloudSkipped: cloud.skipped,
      failed: result.failed,
      message: result.failed
        ? `清扫执行了，但读库出过错（可能是库被隔离），请检查 data 目录。${cloudNote}`
        : `已清理 ${result.jobs} 条本地作业、${result.leads} 条本地线索。${cloudNote}`,
    },
    { headers: { "Cache-Control": "no-store" } },
  );
}
