// ============================================================
// Markdown 导出：客户点「下载报告」拿到的那一份
//
// 两条硬约束：
//   1. **与结果页同源**：诊断表直接调 buildDiagnosisTable(report)，导出件里绝不另算一套数字——
//      页面第一屏是什么结论，离线件里就必须是什么结论（客户转发出去的正是这一份）。
//   2. **表格要能活下来**：Markdown 表格里一个裸 `|` 会多切一列、一个换行会截断整张表，
//      所以单元格统一走 mdCell()；正文行内文本走 md()。
//
// 这里是纯函数（report → string），不碰 DOM、不碰 Blob，才能在 tests/export-markdown.test.mts 里直接断言。
// ============================================================
import { buildDiagnosisTable, GATE_LABEL, VERDICT_LABEL } from "./diagnosis-table";
import type { DiagnosisReport } from "./types";

function pct(value: number | null): string {
  return value === null ? "—" : `${(value * 100).toFixed(1)}%`;
}

function ci(stat: { p: number | null; ci95: [number, number] | null }): string {
  if (!stat.ci95) return "区间未计算";
  return `95% CI ${pct(stat.ci95[0])} – ${pct(stat.ci95[1])}`;
}

/**
 * 把可能来自用户输入的文本塞进 Markdown 行内时先转义。
 * 不转义的后果很具体：品牌名里一个 `|` 会把表格撑坏，一个 `#` 会把下一行变成标题。
 * 注意：**回答原文不转义**——它是证据，宁可结构略微异常也不能改字。
 */
function md(text: string): string {
  return text.replace(/[\\`*_{}[\]()#+\-.!|]/g, (char) => `\\${char}`).replace(/\s*\n\s*/g, " ");
}

/**
 * 表格单元格（以及生成文案进正文）的转义。
 * - 反斜杠先双写，否则内容里自带的 `\` 会把后面的字符当转义吃掉；
 * - `|` 转成 GFM 的合法转义 `\|`，否则一行会被多切一列；
 * - 换行压平成空格，否则表格在那一行直接断掉。
 */
export function mdCell(text: string): string {
  return text.replace(/\\/g, "\\\\").replace(/\|/g, "\\|").replace(/\r\n|\r|\n/g, " ");
}

/** 六行诊断表的列，与诊断表 CSV 同口径（依据也带上，导出件不该只剩一句结论）。 */
const DIAGNOSIS_HEADERS = ["维度", "实测", "判定", "结论", "依据", "建议动作"];

function markdownTable(headers: string[], rows: string[][]): string[] {
  const render = (cells: string[]): string => `| ${cells.map(mdCell).join(" | ")} |`;
  return [render(headers), `| ${headers.map(() => "---").join(" | ")} |`, ...rows.map(render)];
}

/**
 * 一份报告 → 一份可离线留档的 Markdown。
 * 结构跟结果页一致：结论表在最前（页面第一屏就是它），后面才是数字、证据与边界。
 */
export function buildReportMarkdown(report: DiagnosisReport): string {
  const diagnosis = buildDiagnosisTable(report);
  const lines: string[] = [];

  lines.push(`# ${md(report.brandName)} · AI 可见度诊断`);
  lines.push("");
  lines.push(`- 作业：${report.runId}`);
  lines.push(`- 生成时间：${new Date(report.createdAt).toLocaleString("zh-CN")}`);
  lines.push(`- 行业：${md(report.industry ?? "未注明")}`);
  lines.push(`- 品类词：${md(report.categoryTerm ?? "—")}`);
  lines.push("");

  // ---------- 0. 一页结论（页面第一屏就是它，离线件不能少） ----------
  lines.push("## 诊断表（六行结论）");
  lines.push("");
  lines.push(`**整表判定：${VERDICT_LABEL[diagnosis.verdict]}**`);
  lines.push("");
  lines.push(mdCell(diagnosis.headline));
  lines.push("");
  lines.push(
    ...markdownTable(
      DIAGNOSIS_HEADERS,
      diagnosis.rows.map((row) => [
        row.label,
        row.metric,
        VERDICT_LABEL[row.verdict],
        row.conclusion,
        row.basis,
        row.action,
      ]),
    ),
  );
  lines.push("");
  if (diagnosis.unknowns.length > 0) {
    lines.push("**这几项给不出结论：**");
    lines.push("");
    for (const item of diagnosis.unknowns) {
      lines.push(`- ${mdCell(item)}`);
    }
    lines.push("");
  }
  lines.push("> 口径：分母一律是有效回答数；n = 0 记「不可判」，不记 0%。");
  lines.push("");

  // ---------- 1. 多少 ----------
  lines.push("## 主品牌提及率");
  lines.push("");
  lines.push(`- 提及率：${pct(report.mentionRate.p)}`);
  lines.push(`- 有效回答：${report.sample.valid} 条（分母）`);
  lines.push(`- 置信区间：${ci(report.mentionRate)}`);
  lines.push(`- 计划调用：${report.sample.planned} 次，执行：${report.sample.executed} 次，有效：${report.sample.valid} 条`);
  lines.push(`- 提及：${report.sample.mentioned} 条，失败：${report.sample.failed} 次`);
  lines.push("");

  // ---------- 2. 可信吗 ----------
  lines.push("## 一致性闸口");
  lines.push("");
  // 客户看的是中文，不能把 passed/rejected 这种枚举直接丢给他。
  lines.push(`- 状态：${GATE_LABEL[report.gate.status]}`);
  lines.push(`- 理由：${md(report.gate.reason)}`);
  lines.push(`- 证据 Jaccard：${report.gate.jaccard === null ? "未计算" : report.gate.jaccard.toFixed(3)}`);
  lines.push(`- 两组提及率差：${report.gate.mentionDelta === null ? "—" : `${(report.gate.mentionDelta * 100).toFixed(1)} 个百分点`}`);
  lines.push("");

  lines.push("## 按引擎");
  lines.push("");
  for (const row of report.byEngine) {
    lines.push(`- ${md(row.name)}（${row.engine}）：${pct(row.rate.p)}，n=${row.rate.n}，${ci(row.rate)}`);
  }
  lines.push("");

  lines.push("## 引用域名");
  lines.push("");
  if (report.citationDomains.length === 0) {
    lines.push("- 无引用域名记录");
  } else {
    for (const row of report.citationDomains) {
      lines.push(`- ${md(row.domain)}：${row.answers} 条回答命中，占比 ${pct(row.share)}`);
    }
  }
  lines.push("");

  lines.push("## 逐条证据");
  lines.push("");
  for (const ev of report.evidence) {
    lines.push(`### [${ev.engine}] ${md(ev.question)}`);
    lines.push("");
    lines.push(ev.answer);
    lines.push(`- 品牌提及：${ev.brandMentioned ? "是" : "否"} · ${ev.judged} · 第 ${ev.round} 轮`);
    lines.push("");
  }

  lines.push("## 口径与边界");
  lines.push("");
  for (const limit of report.limits) {
    lines.push(`- ${md(limit)}`);
  }
  if (report.warnings.length > 0) {
    lines.push("");
    lines.push("### 本次提示");
    for (const warning of report.warnings) {
      lines.push(`- ${md(warning)}`);
    }
  }

  return lines.join("\n");
}
