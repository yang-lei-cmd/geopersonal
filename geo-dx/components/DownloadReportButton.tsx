"use client";

// ============================================================
// 下载报告（PDF）
//
// 客户要的是 PDF，但**不能在服务端生成**：容器里没有 Chromium，Node 端要生成含中文的 PDF
// 必须嵌入 CJK 字体（仓库里没有字体文件）。所以走浏览器打印为 PDF 这条成熟路径：
//   取回全部回答原文 → 渲染打印专用报告单（PrintReportSheet）→ window.print()
//   → 客户在打印对话框里选「另存为 PDF」。
//
// 三个不能省的细节：
//   1. **原文必须先补回来**：报告页拿到的是「骨架」（evidence[].answer 是空串，云端默认
//      不下发原文，免得整包被 SCF 的 Response 日志抄走）。打印的是独立的纸面文档，
//      不补原文就会得到一份没有证据的报告——这是静默回归。
//   2. **补不回来必须在纸面上写明**（missing > 0 时），不能导出空原文假装正常：
//      客户拿它去汇报，别人看不出「这里本该有原文」。
//   3. **PDF 文件名来自 document.title**：浏览器打印默认用页面标题当文件名，所以打印前把
//      标题切成「<品牌> · AI 可见度诊断」，打印结束（afterprint）再恢复原值——
//      否则客户拿到的就是 result/dx_2026… 这种对不上业务的文件名。
//
// 「导出 Markdown」保留为次要能力（原来那个 .md 下载），主按钮是 PDF。
// ============================================================
import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { buildReportMarkdown } from "@/lib/export-markdown";
import { artifactFileName } from "@/lib/file-name";
import PrintReportSheet from "@/components/PrintReportSheet";
import type { DiagnosisReport } from "@/lib/types";

/** 云端原文接口每页条数上限（见 lib/persist 的 size≤5 约束） */
const PAGE_SIZE = 5;

/** 打印期间挂在 <body> 上：@media print 用它只留打印单子，把结果页 DOM 整体让开 */
const PRINT_BODY_CLASS = "is-printing-report";

interface HydrateResult {
  report: DiagnosisReport;
  missing: number;
}

async function hydrateAnswers(report: DiagnosisReport, token: string): Promise<HydrateResult> {
  const total = report.evidence.length;
  if (total === 0) return { report, missing: 0 };

  const filled = new Map<number, string>();
  let missing = 0;

  for (let from = 0; from < total; from += PAGE_SIZE) {
    try {
      const res = await fetch(
        `/api/answer/${encodeURIComponent(report.runId)}?from=${from}&size=${PAGE_SIZE}&t=${encodeURIComponent(token)}`,
        { cache: "no-store" },
      );
      const data = (await res.json().catch(() => null)) as
        | { answers?: unknown }
        | null;
      const list = Array.isArray(data?.answers) ? (data.answers as unknown[]) : null;
      if (!res.ok || !list) {
        missing += Math.min(PAGE_SIZE, total - from);
        continue;
      }
      for (const item of list) {
        const row = item as { index?: unknown; answer?: unknown };
        if (typeof row.index === "number" && typeof row.answer === "string") {
          filled.set(row.index, row.answer);
        }
      }
    } catch {
      missing += Math.min(PAGE_SIZE, total - from);
    }
  }

  const evidence = report.evidence.map((cell, index) => ({
    ...cell,
    answer: filled.get(index) ?? cell.answer,
  }));

  // 真正缺失的条数 = 结构化后 scan 一遍（比在循环里估更准：页回来了但少条也能算到）
  const reallyMissing = evidence.filter((cell) => cell.answer === "").length;
  return { report: { ...report, evidence }, missing: reallyMissing };
}

export default function DownloadReportButton({
  report,
  token,
}: {
  report: DiagnosisReport;
  token: string;
}): React.ReactElement {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [mdState, setMdState] = useState<"idle" | "done" | "failed">("idle");
  /** 打印单子的内容；每次点「下载 PDF」都换一个新对象（seq），用来驱动打印 effect */
  const [printJob, setPrintJob] = useState<{ report: DiagnosisReport; missing: number; seq: number } | null>(
    null,
  );

  /** 原始页面标题：打印前被我们改成报告标题，打印后要还回去 */
  const baseTitle = useRef<string>("");
  /** 补全过的报告缓存：同一页面上「下载 PDF」与「导出 Markdown」不必各拉一遍原文 */
  const hydrated = useRef<HydrateResult | null>(null);
  const seq = useRef(0);

  useEffect(() => {
    baseTitle.current = document.title;
  }, []);

  const ensureHydrated = useCallback(async (): Promise<HydrateResult> => {
    if (hydrated.current) return hydrated.current;
    const result = await hydrateAnswers(report, token);
    hydrated.current = result;
    return result;
  }, [report, token]);

  const handlePrint = useCallback(async (): Promise<void> => {
    if (busy) return;
    setError(null);
    setBusy(true);
    try {
      const { report: full, missing } = await ensureHydrated();
      seq.current += 1;
      setPrintJob({ report: full, missing, seq: seq.current });
    } catch {
      setError("生成 PDF 失败：回答原文没能取回，请刷新后重试。");
    } finally {
      setBusy(false);
    }
  }, [busy, ensureHydrated]);

  // 打印单子渲染完 → 换标题 → 调打印 → afterprint 收尾。
  // 必须等两帧：React 已经把 DOM 提交，但浏览器还没完成这份纸面文档的排版，
  // 太早调 print() 会拿到空快照（尤其是回答原文很多、要重新分页的情况）。
  useEffect(() => {
    if (!printJob) return;

    const printTitle = `${printJob.report.brandName} · AI 可见度诊断`;
    document.title = printTitle;
    document.body.classList.add(PRINT_BODY_CLASS);

    const restore = (): void => {
      document.body.classList.remove(PRINT_BODY_CLASS);
      // 只还原「我们自己改的那一次」：如果别的组件在这期间改了标题，就别覆盖它
      if (document.title === printTitle) document.title = baseTitle.current || printTitle;
    };

    // 打印结束后把纸面条摘掉，不留残余 DOM。
    // 为什么要延后 300ms：个别浏览器 afterprint 早于真正出纸，立刻卸载会拿到空白 PDF；
    // 摘除用 seq 比对，避免「连点两次」时前一次的定时器把后一次的任务清掉。
    const jobSeq = printJob.seq;
    let removalTimer = 0;
    const finish = (): void => {
      restore();
      removalTimer = window.setTimeout(() => {
        setPrintJob((current) => (current !== null && current.seq === jobSeq ? null : current));
      }, 300);
    };

    window.addEventListener("afterprint", finish);

    let innerFrame = 0;
    const outerFrame = requestAnimationFrame(() => {
      innerFrame = requestAnimationFrame(() => {
        try {
          window.print();
        } catch {
          finish();
          setError("这个浏览器不支持直接调起打印，请用 Ctrl/⌘ + P 手动打印并另存为 PDF。");
        }
      });
    });

    return () => {
      cancelAnimationFrame(outerFrame);
      cancelAnimationFrame(innerFrame);
      window.clearTimeout(removalTimer);
      window.removeEventListener("afterprint", finish);
    };
  }, [printJob]);

  // ---------- 次要能力：导出 Markdown（保留原来的 .md 下载） ----------
  const handleMarkdown = useCallback(async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const { report: full, missing } = await ensureHydrated();
      const note =
        missing > 0
          ? `> ⚠️ 本文件有 ${missing} 条回答的原文未能取回（云端归档暂时不可用），原文部分以空行代替。\n> 请回到报告页逐条展开确认，或联系顾问重新导出。\n\n`
          : "";
      const blob = new Blob([note + buildReportMarkdown(full)], {
        type: "text/markdown;charset=utf-8",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = artifactFileName("报告", report.brandName, report.runId, "md");
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      setMdState("done");
      setTimeout(() => setMdState("idle"), 1800);
    } catch {
      setMdState("failed");
      setTimeout(() => setMdState("idle"), 2400);
    } finally {
      setBusy(false);
    }
  }, [busy, ensureHydrated, report.brandName, report.runId]);

  return (
    <>
      {/* 整个操作组在打印时被 .report-actions 规则整体隐藏（小字提示也不该印在纸上） */}
      <span
        className="report-actions"
        style={{ display: "inline-flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}
      >
        <button
          type="button"
          onClick={() => void handlePrint()}
          disabled={busy}
          className="pill pill--accent"
          style={{ cursor: "pointer" }}
          title="打印对话框里选择「另存为 PDF」；文件名自动取报告标题"
        >
          {busy ? "准备中…" : "下载 PDF"}
        </button>
        <span className="muted" style={{ fontSize: 12 }}>
          在打印对话框里选择「另存为 PDF」
        </span>
        <button
          type="button"
          onClick={() => void handleMarkdown()}
          disabled={busy}
          className="pill"
          style={{ cursor: "pointer" }}
          title="备用格式：带原文的 Markdown 文件"
        >
          {mdState === "done" ? "已导出 .md" : mdState === "failed" ? "导出失败" : "导出 Markdown"}
        </button>
      </span>
      {error ? (
        <span className="err" role="alert">
          {error}
        </span>
      ) : null}
      {printJob
        ? createPortal(
            <PrintReportSheet report={printJob.report} missing={printJob.missing} />,
            document.body,
          )
        : null}
    </>
  );
}
