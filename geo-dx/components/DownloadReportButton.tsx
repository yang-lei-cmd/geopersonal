"use client";

// ============================================================
// 下载报告（Markdown）
//
// 报告页拿到的是「骨架」——evidence[].answer 是空串（云端默认不下发原文，
// 免得整包被 SCF 的 Response 日志抄走）。所以导出前必须先按页把原文补回来，
// 否则客户存档里会缺掉全部回答原文，这是静默回归。
//
// 补不回来时必须**在文件里写明**，不能导出空原文假装正常——客户拿它去汇报，
// 别人看不出"这里本该有原文"。
// ============================================================
import { useState } from "react";
import { buildReportMarkdown } from "@/lib/export-markdown";
import { artifactFileName } from "@/lib/file-name";
import type { DiagnosisReport } from "@/lib/types";

const PAGE_SIZE = 5;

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

  const handleDownload = async (): Promise<void> => {
    if (busy) return;
    setBusy(true);
    try {
      const { report: full, missing } = await hydrateAnswers(report, token);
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
    } finally {
      setBusy(false);
    }
  };

  return (
    <button
      onClick={() => void handleDownload()}
      disabled={busy}
      className="pill pill--accent"
      style={{ cursor: "pointer" }}
      title="导出前会按页取回答原文（不随页面下发）"
    >
      {busy ? "准备中…" : "下载报告（Markdown）"}
    </button>
  );
}
