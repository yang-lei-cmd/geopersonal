// ============================================================
// 工件落盘
//
// 报告页是可读的呈现，工件是可复核的证据。客户问「凭什么说我 23%」时，
// 我们给 evidence.md：每一条回答的原文、哪家引擎、第几轮、判没判提及。
//
// 存放位置 data/runs/<runId>/，已被 .gitignore 忽略（里面有客户品牌名与原始回答）。
// ============================================================
import fs from "node:fs";
import path from "node:path";
import type { DiagnosisReport, SampleCell } from "./types";

function runsDir(): string {
  const base = process.env.GEO_DATA_DIR?.trim() || path.join(process.cwd(), "data");
  return path.join(base, "runs");
}

function safeSegment(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, "_").slice(0, 80) || "run";
}

/** 先写 tmp 再 rename：进程中断不会留下半个 JSON 冒充完整工件 */
function writeAtomic(target: string, content: string): void {
  const tmp = `${target}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, content, "utf8");
  fs.renameSync(tmp, target);
}

function evidenceMarkdown(report: DiagnosisReport): string {
  const { sample, mentionRate } = report;
  const lines: string[] = [
    `# 证据清单 · ${report.brandName}`,
    "",
    `- 作业：\`${report.runId}\``,
    `- 生成时间：${report.createdAt}`,
    `- 检验范围：${report.industry ?? "未注明行业"}${report.categoryTerm ? ` / ${report.categoryTerm}` : ""}`,
    `- 采样：${report.spec.questions.length} 题 × ${report.spec.rounds} 轮 × ${report.spec.engines.length} 家 = ${report.spec.plannedCalls} 次计划调用`,
    `- 有效回答：${sample.valid} 条；其中提及主品牌 ${sample.mentioned} 条`,
    `- 提及率：${mentionRate.p === null ? "未测（无有效回答）" : `${(mentionRate.p * 100).toFixed(1)}%`}${mentionRate.ci95 ? `，95% CI ${(mentionRate.ci95[0] * 100).toFixed(1)}%–${(mentionRate.ci95[1] * 100).toFixed(1)}%` : ""}`,
    `- 闸口：${report.gate.status} —— ${report.gate.reason}`,
    "",
    "> 判定规则（确定性，可复算）：品牌名归一化后按句匹配；若品牌名只出现在「不了解/没查到」类句子里，判为**明确拒答**，按未提及计。",
    "",
    "## 逐条回答",
    "",
  ];

  for (const item of report.evidence) {
    lines.push(
      `### ${item.engine} · 第 ${item.round} 轮 · ${item.judged === "explicit_unknown" ? "明确拒答" : item.brandMentioned ? "提及" : "未提及"}`,
      "",
      `**问**：${item.question}`,
      "",
      `**答**：`,
      "",
      item.answer.trim() || "（空）",
      "",
    );
  }

  const failures = report.engineStatus.filter((item) => item.failed > 0);
  if (failures.length > 0) {
    lines.push("## 失败记录", "");
    for (const item of failures) {
      lines.push(`- ${item.name}：失败 ${item.failed} 次，错误码 \`${item.errorCode ?? "unknown"}\``);
    }
    lines.push("");
  }

  lines.push("## 能力边界", "");
  for (const limit of report.limits) lines.push(`- ${limit}`);
  lines.push("");

  return lines.join("\n");
}

/**
 * 原始采样格子，一行一条 JSONL。
 *
 * 为什么单独落这份：report.json 只留「有效回答」（evidence 只含 status=ok），
 * 于是「这家引擎为什么失败」「跳过的理由是什么」「每格带回了哪些引用」
 * 全部不可复核——引用域名之类的指标也就没法从工件重算。
 * samples.jsonl 保留全部格子（ok / error / skipped）与判定结果，是「可复算」的前提。
 */
function samplesJsonl(cells: readonly SampleCell[]): string {
  if (cells.length === 0) return "";
  return cells.map((cell) => JSON.stringify(cell)).join("\n") + "\n";
}

export interface ArtifactPaths {
  dir: string;
  reportPath: string;
  evidencePath: string;
  samplesPath: string;
}

export function writeArtifacts(report: DiagnosisReport, cells: readonly SampleCell[] = []): ArtifactPaths {
  const dir = path.join(runsDir(), safeSegment(report.runId));
  fs.mkdirSync(dir, { recursive: true });

  const reportPath = path.join(dir, "report.json");
  const evidencePath = path.join(dir, "evidence.md");
  const samplesPath = path.join(dir, "samples.jsonl");

  writeAtomic(reportPath, JSON.stringify(report, null, 2));
  writeAtomic(evidencePath, evidenceMarkdown(report));
  writeAtomic(samplesPath, samplesJsonl(cells));

  return { dir, reportPath, evidencePath, samplesPath };
}
