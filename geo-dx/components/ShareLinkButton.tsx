"use client";

import { useCallback, useState } from "react";

/**
 * 复制当前报告链接。
 *
 * 必须复制 `location.href` 而不是 `origin + pathname`：报告地址带 ?t=<token>，
 * 只拼 pathname 会得到一个没有凭据、打开即 404 的链接——
 * 这种「看起来复制成功、对方打不开」的失败最难自查。
 */
export default function ShareLinkButton({ className }: { className?: string }): JSX.Element {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");

  const handleCopy = useCallback(() => {
    const url = location.href;
    const done = (): void => {
      setState("copied");
      setTimeout(() => setState("idle"), 1800);
    };
    const fail = (): void => {
      setState("failed");
      setTimeout(() => setState("idle"), 2400);
    };

    if (!navigator.clipboard) {
      fail();
      return;
    }
    navigator.clipboard.writeText(url).then(done).catch(fail);
  }, []);

  return (
    <button
      type="button"
      onClick={handleCopy}
      className={className}
      aria-label="复制分享链接"
    >
      {state === "copied" ? (
        <span className="note note--ok">已复制链接</span>
      ) : state === "failed" ? (
        <span className="note note--warn">复制失败，请手动复制地址栏</span>
      ) : (
        <>
          <span className="muted">🔗</span> 复制链接
        </>
      )}
    </button>
  );
}
