// ============================================================
// POST /api/admin/jobs/<id>/delete —— 删除一条作业（本地工件 + 云端归档）
//
// 拒绝条件（409）：正在运行 / 还在排队。删一条正在写的作业，会让队列里那个
// task 继续 updateJob()，结果是「记录回来了、状态还是 running」——比不删更糟。
//
// 为什么要同时删云端：报告与留资都归档在 PG 里（容器发版会清本地），
// 只删本地的话，下一屏 /history 会把云端那条又读回来——
// 对客户承诺的「删除」就没兑现，而且看起来像后台在说谎。
//
// 顺序：先删云端（失败还能重试、本地记录还在），再删本地工件。
//
// 逃生口 `?localOnly=1`：云端故障时不应连本地隐私删除都做不了（改前本地删除始终可用）。
// 但**必须**把"云端仍然保留"这件事说清楚——见下面三种返回体：
//   · localOnly 且本地有   → 200 {localDeleted:true,  cloudRetained:true}
//   · localOnly 且本地没有 → 200 {code:"LOCAL_NOTHING_TO_DELETE", cloudRetained:true}
//                            （绝不能回 404：那会被读成"已经删掉了"）
//   · 云端已删但本地写盘失败 → 500 {code:"LOCAL_DELETE_FAILED", cloudDeleted:true}
//
// 「它会回来」这件事在四处说明：本文件头、AdminJobActions 的确认与成功提示、
// /admin 表格的「仅云端」标记、ARCHITECTURE 的 API 契约。
// 注意保留期：云端按 `saved_at`（推送时间）算 30 天，不是按作业时间。
// ============================================================
import { NextResponse } from "next/server";
import { adminGateMessage, isAdminAuthorized } from "@/lib/admin-gate";
import { deleteCloudJob, persistEnabled } from "@/lib/persist";
import { queueState } from "@/lib/queue";
import { deleteJob, getJob } from "@/lib/store";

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

  // 默认仍是「先删云端」，只有管理员显式加 ?localOnly=1 才跳过云端
  const localOnly = new URL(request.url).searchParams.get("localOnly") === "1";
  const cloudOn = persistEnabled();

  // 运行中一律不删：先判状态，再去动云端，避免"云端删了、本地还在跑"
  if (job) {
    const queue = queueState();
    const active =
      job.status === "running" ||
      job.status === "queued" ||
      queue.running === id ||
      queue.waiting.includes(id);
    if (active) {
      return noStore(
        { ok: false, error: "这条作业正在运行或排队，不能删除。等它结束（或失败）再删。", code: "JOB_ACTIVE" },
        409,
      );
    }
  }

  // 云端先删（localOnly 时完全不碰云端）
  const cloud = cloudOn && !localOnly ? await deleteCloudJob(id) : null;
  if (cloud && !cloud.ok) {
    return noStore(
      {
        ok: false,
        error: `云端归档没有删掉（${cloud.error ?? "未知原因"}），本地记录未做任何改动。若只想删本地这条记录，可加 ?localOnly=1 重试——注意云端归档会保留，之后可能重新出现在列表里。`,
        code: "CLOUD_DELETE_FAILED",
        localDeleted: false,
        cloudDeleted: false,
        cloudRetained: true,
        canLocalOnly: true,
      },
      502,
    );
  }

  if (!job) {
    // 逃生口的退化分支：本地本来就没有，云端按你的选择未动。
    // 绝不能回 404——那会被读成"已经不在了"，而云端那份还好好躺着。
    if (localOnly) {
      return noStore(
        {
          ok: true,
          localDeleted: false,
          cloudDeleted: false,
          cloudRetained: cloudOn,
          localOnly: true,
          code: "LOCAL_NOTHING_TO_DELETE",
          message: cloudOn
            ? `本机没有作业 ${id} 的记录，未做任何改动；云端归档按你的选择保留（它会在列表里以「仅云端」继续出现）。`
            : `本机没有作业 ${id} 的记录，未做任何改动。`,
        },
        200,
      );
    }
    if (cloud?.ok) {
      return noStore(
        {
          ok: true,
          localDeleted: false,
          cloudDeleted: true,
          cloudRetained: false,
          deleted: cloud.deleted,
          // deleted=0 说明云端本来就没有这条，别把"删了 0 行"说成"已删除"
          message:
            cloud.deleted > 0
              ? `已删除云端归档 ${id}。`
              : `云端本来就没有 ${id} 这条归档（本地也没有）。`,
        },
        200,
      );
    }
    return noStore(
      {
        ok: false,
        error: "作业不存在。",
        code: "NOT_FOUND",
        localDeleted: false,
        cloudDeleted: false,
        // 走到这里必然 cloudOn=false（否则 cloud.ok 会命中上面），云端没有这条
        cloudRetained: false,
      },
      404,
    );
  }

  // 中间态：本地写盘失败。必须把「云端到底动没动」说准——
  // localOnly 时云端一个字没动，说成「云端归档已删除」就是撒谎。
  let removed = false;
  try {
    removed = deleteJob(id);
  } catch (error) {
    console.error(`[admin/delete] 本地删除失败：${id}（localOnly=${localOnly}）`, error);
    return noStore(
      {
        ok: false,
        code: "LOCAL_DELETE_FAILED",
        error: localOnly
          ? "本地记录没删掉（写盘失败）。云端按你的选择未做任何改动，重试即可。"
          : cloud?.ok
            ? "云端归档已删除，但本地记录没删掉（写盘失败）。稍后重试即可，重试不会再动云端。"
            : "本地记录没删掉（写盘失败），云端未做改动。重试即可。",
        localDeleted: false,
        cloudDeleted: Boolean(cloud?.ok),
        // 云端现在是否还留着这条：localOnly 且云端启用 → 一定还留着
        cloudRetained: localOnly ? cloudOn : false,
        localOnly,
      },
      500,
    );
  }
  if (!removed) {
    // 确认期间记录已被别的路径删掉 → 净效果是「两头都没有」，这是成功，不是错误。
    // 但 localOnly 时云端仍然保留，不能笼统说「都删了」。
    return noStore(
      {
        ok: true,
        code: "LOCAL_ALREADY_GONE",
        localDeleted: false,
        cloudDeleted: Boolean(cloud?.ok),
        cloudRetained: localOnly ? cloudOn : false,
        localOnly,
        message: localOnly
          ? `作业 ${id} 的本地记录在确认期间已不存在；云端归档按你的选择保留。`
          : `作业 ${id} 的本地记录在确认期间已不存在；云端归档已删除或本就不存在。`,
      },
      200,
    );
  }

  // 文案顺序：先判「云端根本没启用」，再说 localOnly——否则没配云端时会错误地宣称"云端保留"
  const cloudNote = !cloudOn
    ? "未配置云端归档，只删了本地。"
    : localOnly
      ? "按你的选择只删了本地记录：云端归档仍然保留，它会在后续列表里以「仅云端」重新出现（最长到云端保留期到期）。"
      : (cloud?.deleted ?? 0) > 0
        ? "云端归档也已删除。"
        : "云端本来就没有这条归档。";

  return noStore(
    {
      ok: true,
      localDeleted: true,
      cloudDeleted: Boolean(cloud?.ok),
      // 只有「明确跳过云端」且「云端确实启用」时，云端才还留着这条。
      // 未配云端（cloudOn=false）不能说"云端仍保留"——那会让管理员去等一个不存在的东西。
      cloudRetained: localOnly && cloudOn,
      localOnly,
      cloudDeletedCount: cloud?.deleted ?? 0,
      message: `已删除作业 ${id} 及其工件目录。${cloudNote}`,
    },
    200,
  );
}
