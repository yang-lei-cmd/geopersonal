"use client";

// ============================================================
// 作业表里的行内操作：打开报告 / 重跑 / 删除
//
// 纪律：
//   1) 一个作业同时只允许一个动作在跑——两个按钮一起转圈、两个请求抢同一条作业，
//      结果就是「重跑了又被删了」，谁也说不清现在是什么状态；
//   2) running 的作业不能删也不能重跑：不是前端保守，是服务端本来就会拒；
//   3) 删除不可恢复，必须过 window.confirm，文案要写清后果而不是「确定吗」。
//
// 云端删除失败的处理（本轮新增）：
//   502 + canLocalOnly 时不再弹第二次 confirm（那会产生并发窗口），而是**行内**给两个动作：
//   「只删本地（云端保留）」与「重试云端删除」。选前者成功后必须明说
//   "云端归档仍保留，它会在这一屏以「仅云端」重新出现"——否则管理员看到行又出现，
//   会以为刚才那次删除失败了。
// ============================================================
import { useRouter } from "next/navigation";
import { useCallback, useRef, useState } from "react";

type Pending = "retry" | "delete" | null;

interface ActionResponse {
  error?: unknown;
  canLocalOnly?: unknown;
  cloudRetained?: unknown;
}

export default function AdminJobActions({
  id,
  hasReport,
  href,
  running,
  source = "local",
}: {
  id: string;
  hasReport: boolean;
  href: string;
  running: boolean;
  /** cloud = 只在云端归档里存在（容器重建后本地没有），没有本地作业可重跑 */
  source?: "local" | "cloud";
}): React.ReactElement {
  const router = useRouter();
  const [pending, setPending] = useState<Pending>(null);
  const [error, setError] = useState<string | null>(null);
  /** 云端删不掉时的降级入口（行内，不弹第二个 confirm） */
  const [fallback, setFallback] = useState<string | null>(null);
  /**
   * 并发闸门必须用 ref，不能用 state：
   * setState 要等下一次渲染才生效，快速双击可以在那之前把两个请求都发出去。
   */
  const inFlight = useRef(false);

  const act = useCallback(
    async (action: "retry" | "delete", localOnly = false): Promise<void> => {
      if (inFlight.current) return;
      inFlight.current = true;
      try {
        // 顺序很重要：localOnly 必须优先——云端独有行点「只删本地」时，
        // 若先说「删除这条云端归档…不再出现」，确认框就在骗人。
        const confirmText =
          action === "delete" && localOnly
            ? "只删本地这一条？云端归档会保留，之后会以「仅云端」重新出现在列表里。"
            : source === "cloud"
              ? "删除这条云端归档？删除后历史列表与后台都不再出现，不可恢复。"
              : "删除这条作业和它的工件（含云端归档）？不可恢复。";
        if (action === "delete" && !window.confirm(confirmText)) return;

        setPending(action);
        setError(null);
        // 刻意不清 fallback：这次若是网络错误，用户还需要那个「只删本地」入口。
        // 成功时才清（见下方）。

        const suffix = action === "delete" && localOnly ? "?localOnly=1" : "";
        const res = await fetch(`/api/admin/jobs/${encodeURIComponent(id)}/${action}${suffix}`, {
          method: "POST",
          headers: { "content-type": "application/json" },
        });
        const data = (await res.json().catch(() => null)) as ActionResponse | null;

        if (!res.ok) {
          // 云端删不掉：给一条明确的退路，文案照抄服务端（它已经说清"本地未做任何改动"）
          if (action === "delete" && res.status === 502 && data?.canLocalOnly === true) {
            setFallback(
              typeof data.error === "string" ? data.error : `云端删不掉（HTTP ${res.status}）`,
            );
            return;
          }
          setError(typeof data?.error === "string" ? data.error : `操作失败（HTTP ${res.status}）`);
          return;
        }

        // 成功了就不再需要逃生口
        setFallback(null);

        // 只删本地成功：必须说清云端还在。
        // 提示不能留在组件 state 里——行会被 router.refresh() 换掉、组件卸载，提示跟着丢。
        // 改写成 URL 查询参数，由页面（服务端）渲染，刷新也在。
        if (data?.cloudRetained === true) {
          router.replace("/admin?note=localOnlyRetained");
          return;
        }
        // 让服务端重新渲染这一页：统计数字、队列表格都要跟着变，不能只改这一行
        router.refresh();
      } catch {
        setError("网络错误，请重试");
      } finally {
        inFlight.current = false;
        setPending(null);
      }
    },
    [id, router, source],
  );

  return (
    <div className="admin-actions">
      {hasReport ? <a href={href}>打开报告</a> : <span className="muted">无报告</span>}

      <button
        type="button"
        className="pill btn-ghost"
        onClick={() => void act("retry")}
        disabled={source === "cloud" || running || pending !== null}
        title={
          source === "cloud"
            ? "这条只在云端归档里，本机没有可重跑的作业"
            : running
              ? "正在运行，不能重跑"
              : undefined
        }
      >
        {pending === "retry" ? "重跑中…" : "重跑"}
      </button>

      <button
        type="button"
        className="pill btn-ghost"
        onClick={() => void act("delete")}
        disabled={running || pending !== null}
        title={running ? "正在运行，不能删" : undefined}
      >
        {pending === "delete" ? "删除中…" : "删除"}
      </button>

      {fallback !== null && (
        <>
          <span className="admin-err note--warn">{fallback}</span>
          <button
            type="button"
            className="pill btn-ghost"
            onClick={() => void act("delete", true)}
            disabled={pending !== null}
            title="本地记录与工件立刻删除；云端归档会保留，之后仍会以「仅云端」出现在列表里"
          >
            只删本地（云端保留）
          </button>
          <button
            type="button"
            className="pill btn-ghost"
            onClick={() => void act("delete")}
            disabled={pending !== null}
          >
            重试云端删除
          </button>
        </>
      )}

      {error !== null && (
        <span className="admin-err" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
