"use client";

// ============================================================
// 后台顶栏工具条：页面入口 + 立即清扫 + 退出
//
// 清扫是「立刻把过期的报告和线索删掉」，不是「刷新页面」——所以结果要报数字，
// 并且 3 秒后自己消失：一条常驻的「已清理 0 条」会让人以为页面坏了。
// 退出走 POST，成功后强制 replace 到登录页：用 push 的话，浏览器后退还能回到
// 一屏已经没有会话的数据，看着像没退干净。
// ============================================================
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";

export default function AdminToolbar(): React.ReactElement {
  const router = useRouter();
  const [sweeping, setSweeping] = useState(false);
  const [quitting, setQuitting] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // 卸载时清掉定时器：3 秒后对已卸载组件 setState 是无意义的写入
  useEffect(() => {
    return () => {
      if (timer.current !== null) clearTimeout(timer.current);
    };
  }, []);

  const flash = useCallback((text: string): void => {
    setNotice(text);
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = setTimeout(() => {
      setNotice(null);
      timer.current = null;
    }, 3000);
  }, []);

  const sweep = useCallback(async (): Promise<void> => {
    setSweeping(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/sweep", {
        method: "POST",
        headers: { "content-type": "application/json" },
      });
      const data = (await res.json().catch(() => null)) as {
        error?: unknown;
        jobs?: unknown;
        leads?: unknown;
        failed?: unknown;
      } | null;
      if (!res.ok) {
        setError(typeof data?.error === "string" ? data.error : `清扫失败（HTTP ${res.status}）`);
        return;
      }
      const jobs = typeof data?.jobs === "number" ? data.jobs : 0;
      const leads = typeof data?.leads === "number" ? data.leads : 0;
      // failed=true 表示某一侧库读不动、这次没扫干净——数字照报，但不能说「成功」
      flash(
        data?.failed === true
          ? `清扫未完全成功：清理 ${jobs} 条作业 / ${leads} 条线索`
          : `已清理 ${jobs} 条作业 / ${leads} 条线索`,
      );
      router.refresh();
    } catch {
      setError("网络错误，请重试");
    } finally {
      setSweeping(false);
    }
  }, [flash, router]);

  const quit = useCallback(async (): Promise<void> => {
    setQuitting(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/logout", { method: "POST" });
      if (!res.ok) {
        setError(`退出失败（HTTP ${res.status}）`);
        return;
      }
      router.replace("/admin/login");
    } catch {
      setError("网络错误，请重试");
    } finally {
      setQuitting(false);
    }
  }, [router]);

  return (
    <div className="admin-bar">
      <Link href="/start" className="pill pill--accent">
        填写页
      </Link>
      <Link href="/history" className="pill pill--accent">
        历史报告
      </Link>
      <button type="button" className="pill btn-ghost" onClick={() => void sweep()} disabled={sweeping}>
        {sweeping ? "清扫中…" : "立即清扫"}
      </button>
      <button type="button" className="pill btn-ghost" onClick={() => void quit()} disabled={quitting}>
        {quitting ? "退出中…" : "退出"}
      </button>

      {notice !== null && (
        <span className="muted" role="status">
          {notice}
        </span>
      )}
      {error !== null && (
        <span className="admin-err" role="alert">
          {error}
        </span>
      )}
    </div>
  );
}
