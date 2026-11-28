// ============================================================
// Markdown 导出：客户点「下载报告」拿到的那一份
//
// 三条硬约束：
//   1. **与结果页同源**：诊断表直接调 buildDiagnosisTable(report)，导出件里绝不另算一套数字——
//      页面第一屏是什么结论，离线件里就必须是什么结论（客户转发出去的正是这一份）。
//   2. **表格要能活下来**：Markdown 表格里一个裸 `|` 会多切一列、一个换行会截断整张表，
//      所以单元格统一走 mdCell()；正文行内文本走 md()。
//   3. **内部信息不出门**：这份文件会被客户转发给老板/同事，只该留下「客户需要知道的」：
//      - report.warnings **不输出**：里面是「哪几家引擎没配 API Key」「为什么跳过」这类内部状态，
//        客户看了只会困惑（甚至知道我们没接满引擎）。客户该知道的统计量改成从 report 数据现算。
//      - 作业 id（dx_…）不写进正文：它是后台对账用的，客户需要的是品牌 + 生成时间。
//      - 成本核算（调用次数 × 各平台公开价格的结算说明）从不进导出件——那是给我们算账的。
//      - 六行表文案里夹着的内部口吻（「结论只能内部参考」「别拿…对外承诺」「可以拿去汇报」）
//        由 stripInternalWording() 就地清理，**不去改 lib/diagnosis-table.ts**：
//        那个文件是结果页与 CSV 的同一份文案源，改它等于连带改页面。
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

// ============================================================
// 内部口吻清理
//
// 为什么要有这一层：六行表的文案写死在 lib/diagnosis-table.ts，同一份文案同时供结果页、
// CSV 与 Markdown 导出使用，里面夹着**写给我们自己看**的操作指令：
//   「AI 有时能看到你，但结论只能内部参考：别拿公开报告里的一句话对外承诺」
//   「可以拿去汇报；跨厂商的结论仍只作探索，别混着说」
// 页面/CSV 保留它们没问题（内部同事看），但客户下载的这一份是要转发出去的，
// 这些句子会让客户困惑。所以清理只发生在导出这一侧。
//
// 分两步，顺序不能反：
//   1. INTERNAL_REWRITES：已知整句 → 换口吻（保留信息量）。优先于兜底，避免好好的半句被切掉；
//   2. 兜底：整句里只要还残留内部词（INTERNAL_TOKENS），就把那一小句按标点剔掉——
//      以后 diagnosis-table 再冒出新的内部话术，也不会原样漏进客户件。
//
// 刻意**不**清理的东西（删了就伤内容）：
//   - 「别让竞品在同样题面上反超」「别把内容只押在一个域名上」「先看方向，别当结论」——
//     这些是对客户的行动建议，去掉「别」句子就废了；
//   - 「这个数字可以对外引用」「这版可以直接对外引用」——这是给客户的**许可**，不是内部指令；
//   - 「旧口径：跨厂商比对」——口径说明，客户据此理解数字的适用范围。
// ============================================================

/** 已知内部整句：pattern → 客户版说法。 */
const INTERNAL_REWRITES: ReadonlyArray<readonly [RegExp, string]> = [
  // 整表「中」：只留前半句结论，砍掉「内部参考 / 别拿…对外承诺」的尾巴。
  [/[，,]?\s*但结论只能内部参考[：:][^。；]*/g, ""],
  // 稳定性行：先去掉「可以拿去汇报；」这个汇报口径的前缀（后半句交给下一条）。
  [/可以拿去汇报[；;]\s*/g, ""],
  // 稳定性行：「跨厂商的结论仍只作探索，别混着说」——方法学警示保留，内部口吻换成中性表述。
  [/跨厂商的结论仍只作探索[，,]?\s*别混着说/g, "跨引擎的对比结论只作参考，不要与同一引擎重跑的结果混用"],
  // 「先补证据，别急着对外」→「先补证据」
  [/[，,]?\s*别急着对外/g, ""],
  // 「才敢对外说「稳」」「后再对外说「稳」」→ 说给自己听的「对外」删掉
  [/对外说/g, "判断"],
  // 「要对外承诺稳定性」→ 「要论证稳定性」
  [/要对外承诺稳定性/g, "要论证稳定性"],
  // 内部枚举不漏进客户件
  [/\s*same_engine\s*/g, "同引擎 A/B 的"],
  // 「再对外引用具体数字」→「再引用具体数字」；句末的「再对外」直接去掉，别留半个「再」
  [/再对外引用/g, "再引用"],
  [/再对外(?=[）)。，；]|$)/g, ""],
];

/** 残留即判为内部话术的词。命中就整小句剔掉（见 stripInternalWording 的注释）。 */
const INTERNAL_TOKENS: readonly string[] = [
  "内部参考",
  "对外承诺",
  "汇报",
  "只作探索",
  "API Key",
  "api key",
  "未配置",
  "same_engine",
  "别拿",
  "别混",
];

/** 整句都被剔掉时留一句中性指路，别让表格出现空格子（也绝不回填原文）。 */
const STRIPPED_FALLBACK = "详见本行「依据」列";

/** 按标点切成小句（保留标点本身），剔掉命中内部词的从句。 */
function dropInternalClauses(text: string): string {
  if (!INTERNAL_TOKENS.some((token) => text.includes(token))) return text;

  // 奇数位是分隔符，偶数位是句子本体；命中就跳过「本体 + 它后面的分隔符」——
  // 这样剔完不会留下悬空的「，」或「；」。
  const parts = text.split(/([，、；。：])/);
  const kept: string[] = [];
  for (let index = 0; index < parts.length; index += 2) {
    const clause = parts[index] ?? "";
    const delimiter = parts[index + 1] ?? "";
    if (INTERNAL_TOKENS.some((token) => clause.includes(token))) continue;
    kept.push(clause, delimiter);
  }
  return kept.join("");
}

/** 剔除之后收拾残局：空的标点、句首/句尾的逗号、连续空格。 */
function tidyPunctuation(text: string): string {
  return text
    .replace(/[，、；：]{2,}/g, (match) => match.slice(0, 1))
    .replace(/[，、；：]+([。）])/g, "$1")
    .replace(/([（])[，、；：]+/g, "$1")
    .replace(/^[，、；：。]+/, "")
    .replace(/[，、；：]+$/, "")
    .replace(/\s{2,}/g, " ")
    .trim();
}

/**
 * 清掉客户可见文案里的内部口吻（导出专用，不改 diagnosis-table）。
 * 纯函数：同一段文字永远得到同一个结果；没有内部词时逐字不动。
 */
export function stripInternalWording(text: string): string {
  if (text.length === 0) return text;
  let out = text;
  for (const [pattern, replacement] of INTERNAL_REWRITES) out = out.replace(pattern, replacement);
  out = tidyPunctuation(dropInternalClauses(out));
  return out.length > 0 ? out : STRIPPED_FALLBACK;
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
  // 不写 report.runId：dx_… 是后台作业号，客户不需要它，转发出去也没人能拿来干什么。
  // 客户需要的定位信息是「哪家品牌 + 什么时候测的」，这两行已经够。
  lines.push(`- 生成时间：${new Date(report.createdAt).toLocaleString("zh-CN")}`);
  lines.push(`- 行业：${md(report.industry ?? "未注明")}`);
  lines.push(`- 品类词：${md(report.categoryTerm ?? "—")}`);
  lines.push("");

  // ---------- 0. 一页结论（页面第一屏就是它，离线件不能少） ----------
  lines.push("## 诊断表（六行结论）");
  lines.push("");
  lines.push(`**整表判定：${VERDICT_LABEL[diagnosis.verdict]}**`);
  lines.push("");
  lines.push(mdCell(stripInternalWording(diagnosis.headline)));
  lines.push("");
  lines.push(
    ...markdownTable(
      DIAGNOSIS_HEADERS,
      // 维度名 / 实测 / 判定 原样保留（删内容不是删行）；只有「结论 / 依据 / 建议动作」这三列
      // 可能带内部口吻，逐格清理，列数与行数都不变。
      diagnosis.rows.map((row) => [
        row.label,
        row.metric,
        VERDICT_LABEL[row.verdict],
        stripInternalWording(row.conclusion),
        stripInternalWording(row.basis),
        stripInternalWording(row.action),
      ]),
    ),
  );
  lines.push("");
  if (diagnosis.unknowns.length > 0) {
    lines.push("**这几项给不出结论：**");
    lines.push("");
    for (const item of diagnosis.unknowns) {
      lines.push(`- ${mdCell(stripInternalWording(item))}`);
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
  lines.push(`- 理由：${md(stripInternalWording(report.gate.reason))}`);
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

  // ---------- 3. 边界（只留客户该看的） ----------
  lines.push("## 口径与边界");
  lines.push("");
  // limits 是写死在 lib/types.ts 的 REPORT_LIMITS：只测 AI 回答层 / 单次快照 /
  // 文本出现 ≠ 被推荐 / 不做主体消歧 / 未测就是未测——免责且有用，原样保留。
  for (const limit of report.limits) {
    lines.push(`- ${md(stripInternalWording(limit))}`);
  }
  lines.push("");
  // warnings 一律不出现在导出件：它们写着我们的 key 配置状况、哪家引擎被跳过、工件落盘失败之类，
  // 属于内部运行状态。客户需要知道的「分母里装了什么」改成从 report 数据现算（下面是中性统计）。
  lines.push("### 本次统计");
  lines.push("");
  lines.push(`- 有效回答：${report.sample.valid} 条——本次所有比率的分母都取这个数`);
  if (report.sample.skipped > 0) {
    lines.push(`- 跳过：${report.sample.skipped} 次（不计入分母）`);
  }
  if (report.sample.failed > 0) {
    lines.push(`- 失败：${report.sample.failed} 次（不计入分母；「没测到」不等于「没声量」）`);
  }
  const explicitUnknown = report.evidence.filter((cell) => cell.judged === "explicit_unknown").length;
  if (explicitUnknown > 0) {
    // 只陈述数量与计入方式，不解释我们内部怎么判的。
    lines.push(`- 其中 ${explicitUnknown} 条回答表示不了解该品牌，按「未提及」计入分母（原文见「逐条证据」）`);
  }

  return lines.join("\n");
}
