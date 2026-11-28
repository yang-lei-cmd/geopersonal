// ============================================================
// Markdown 导出：客户点「下载报告」拿到的那一份
//
// 守的不是排版好不好看，而是「离线件不能比页面少东西」：
//   页面第一屏的六行诊断表 / 整表判定 / 不可判清单，导出件里必须原样出现；
//   闸口状态必须是中文（页面用 GATE_LABEL，导出件不能把 rejected 直接丢给客户）；
//   表格语法必须扛得住品牌名里自带的 `|`，否则表格一转发就散架。
//
// 反方向也要守：这份文件是客户转发给老板/同事的，**内部信息不能漏出去**——
// warnings（API Key 配置状况 / 跳过原因）、作业 id（dx_…）、成本核算都不进导出件，
// 诊断表文案里的内部口吻（「只能内部参考」「别拿…对外承诺」「可以拿去汇报」）必须被清掉，
// 但客户该看的分母口径、95% CI、能力边界一条都不能少（删内容不是删行）。
// ============================================================
import assert from "node:assert/strict";
import test from "node:test";
import { buildDiagnosisTable, VERDICT_LABEL, type DiagnosisTable } from "../lib/diagnosis-table";
import { buildReportMarkdown, stripInternalWording } from "../lib/export-markdown";
import { REPORT_LIMITS } from "../lib/types";
import type {
  CompetitorMention,
  DiagnosisReport,
  EngineId,
  EngineRate,
  GateVerdict,
  RateStat,
} from "../lib/types";

// ---------- 最小 report（helper 照 tests/diagnosis-table.test.mts 抄一份，不 import 它的私有函数） ----------

function rate(p: number | null, n: number): RateStat {
  if (p === null || n === 0) return { p: null, n, ci95: null };
  const half = 0.1;
  return { p, n, ci95: [Math.max(0, p - half), Math.min(1, p + half)] };
}

function engine(id: EngineId, p: number | null, n: number, status: EngineRate["status"] = "ok"): EngineRate {
  return { engine: id, name: `引擎${id}`, status, rate: rate(p, n), errorCode: null };
}

function rival(name: string, p: number | null, n: number): CompetitorMention {
  return {
    name,
    role: "competitor",
    answers: n,
    hits: p === null ? 0 : Math.round(p * n),
    rate: rate(p, n),
    hitQuestions: [],
  };
}

const PASSED_GATE: GateVerdict = {
  status: "passed",
  mode: "same_engine",
  reason: "同引擎两批样本一致",
  thresholds: { minJaccard: 0.15, maxDelta: 0.35 },
  chains: ["deepseek"],
  primaryEngine: "deepseek",
  groups: { a: 4, b: 4 },
  jaccard: 0.62,
  mentionDelta: 0.12,
  exploratory: null,
};

function report(overrides: Partial<DiagnosisReport> = {}): DiagnosisReport {
  return {
    runId: "dx_20261127120000_abc123",
    createdAt: "2026-11-27T04:00:00.000Z",
    brandName: "问石",
    industry: "企业服务",
    categoryTerm: "数据治理平台",
    spec: {
      profile: "standard",
      rounds: 2,
      questions: [
        { id: "q1", text: "数据治理平台推荐", intent: "recommend" },
        { id: "q2", text: "问石怎么样", intent: "brand" },
      ],
      engines: ["deepseek", "qwen"],
      plannedCalls: 8,
    },
    sample: { planned: 8, executed: 8, valid: 8, mentioned: 5, skipped: 0, failed: 0, unit: "call" },
    mentionRate: rate(0.625, 8),
    byEngine: [engine("deepseek", 0.75, 4), engine("qwen", 0.5, 4)],
    citationDomains: [{ domain: "zhihu.com", answers: 4, urls: 6, share: 0.5 }],
    citationDomainMeta: { citedAnswers: 5, totalAnswers: 8, distinctDomains: 2 },
    competitorMentions: [
      { name: "问石", role: "brand", answers: 8, hits: 5, rate: rate(0.625, 8), hitQuestions: [] },
      rival("竞品A", 0.25, 8),
    ],
    gate: PASSED_GATE,
    evidence: [],
    engineStatus: [],
    cost: { aiCalls: 8, chains: 1, note: "" },
    warnings: [],
    limits: [],
    ...overrides,
  };
}

// ---------- Markdown 表格解析（只认 `\|` 这一种转义，够用来守住表格完整性） ----------

/** 按未转义的 `|` 切单元格：`\|` 还原成 `|`，其余原样。 */
function splitCells(line: string): string[] {
  let text = line.trim();
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|") && !text.endsWith("\\|")) text = text.slice(0, -1);

  const cells: string[] = [];
  let cell = "";
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "\\" && text[i + 1] === "|") {
      cell += "|";
      i += 1;
      continue;
    }
    if (ch === "|") {
      cells.push(cell.trim());
      cell = "";
      continue;
    }
    cell += ch;
  }
  cells.push(cell.trim());
  return cells;
}

/** 从导出件里取出诊断表：表头、分隔行、数据行。 */
function diagnosisBlock(markdown: string): { header: string; separator: string; rows: string[] } {
  const lines = markdown.split("\n");
  const headerIndex = lines.findIndex((line) => line.startsWith("| 维度 |"));
  assert.ok(headerIndex >= 0, "导出件里必须有六行诊断表的表头（| 维度 | …）");
  const rows: string[] = [];
  let index = headerIndex + 2;
  while (index < lines.length && lines[index].startsWith("|")) {
    rows.push(lines[index]);
    index += 1;
  }
  return { header: lines[headerIndex], separator: lines[headerIndex + 1], rows };
}

// ---------- 断言 ----------

test("① 六行维度全部出现（label 与 buildDiagnosisTable 一致），既有各节也没丢", () => {
  const input = report();
  const markdown = buildReportMarkdown(input);
  const table: DiagnosisTable = buildDiagnosisTable(input);

  assert.equal(table.rows.length, 6, "诊断表本身应该是六行");
  for (const label of ["AI 可见度", "覆盖广度", "竞争位次", "答案稳定性", "信源结构", "样本可信度"]) {
    assert.ok(markdown.includes(label), `导出件缺维度：${label}`);
  }
  for (const row of table.rows) {
    assert.ok(markdown.includes(row.label), `导出件缺 buildDiagnosisTable 的实际 label：${row.label}`);
  }
  // 加入诊断表不能把原有小节冲掉：客户留档需要的是整份报告，不是一张表。
  for (const section of [
    "## 主品牌提及率",
    "## 一致性闸口",
    "## 按引擎",
    "## 引用域名",
    "## 逐条证据",
    "## 口径与边界",
  ]) {
    assert.ok(markdown.includes(section), `导出件丢了既有小节：${section}`);
  }
});

test("② 表头含「结论」列，且列结构与分隔行是合法 Markdown 表格", () => {
  const markdown = buildReportMarkdown(report());
  const block = diagnosisBlock(markdown);
  const headers = splitCells(block.header);

  assert.deepEqual(headers, ["维度", "实测", "判定", "结论", "依据", "建议动作"]);
  assert.ok(headers.includes("结论"), "表头必须有「结论」列");
  // 分隔行每列都是 `---`，少一列整张表会被渲染器丢掉。
  assert.match(block.separator, /^\|( --- \|)+$/, `分隔行不合法：${block.separator}`);
  assert.ok(markdown.includes("整表判定"), "整表判定要写进导出件");
  assert.ok(markdown.includes(buildDiagnosisTable(report()).headline), "headline 要写进导出件");
});

test("③ 闸口状态是中文，不出现裸英文枚举", () => {
  const rejected = buildReportMarkdown(
    report({ gate: { ...PASSED_GATE, status: "rejected", reason: "两批样本对不上" } }),
  );
  assert.ok(rejected.includes("- 状态：未通过"), "rejected 必须译成「未通过」");
  assert.ok(!rejected.includes("rejected"), "导出件里不能出现裸英文枚举 rejected");

  const passed = buildReportMarkdown(report());
  assert.ok(passed.includes("- 状态：通过"), "passed 必须译成「通过」");

  const skipped = buildReportMarkdown(
    report({ gate: { ...PASSED_GATE, status: "skipped", reason: "样本太薄" } }),
  );
  assert.ok(skipped.includes("- 状态：未执行"), "skipped 必须译成「未执行」");
  for (const text of [passed, skipped]) {
    assert.doesNotMatch(text, /\bpassed\b|\bskipped\b/, "任何闸口状态下都不许漏出英文枚举");
  }
});

test("④ 表格数据行数与 buildDiagnosisTable(...).rows.length 一致，每行 6 列且判定是中文", () => {
  const input = report();
  const markdown = buildReportMarkdown(input);
  const table = buildDiagnosisTable(input);
  const block = diagnosisBlock(markdown);

  assert.equal(block.rows.length, table.rows.length, "导出件的行数必须与页面同源的诊断表一致");
  for (const row of block.rows) {
    const cells = splitCells(row);
    assert.equal(cells.length, 6, `每行必须 6 列：${row}`);
    assert.ok(Object.values(VERDICT_LABEL).includes(cells[2]), `判定列必须是中文标签：${cells[2]}`);
  }
  // 不可判维度要显式列出，不能只剩表格里一个「不可判」。
  const unknown = buildDiagnosisTable(
    report({
      mentionRate: rate(null, 0),
      sample: { planned: 4, executed: 4, valid: 0, mentioned: 0, skipped: 4, failed: 0, unit: "call" },
    }),
  );
  assert.ok(unknown.unknowns.length > 0, "这份 report 应当有不可判维度");
  const unknownMd = buildReportMarkdown(
    report({
      mentionRate: rate(null, 0),
      sample: { planned: 4, executed: 4, valid: 0, mentioned: 0, skipped: 4, failed: 0, unit: "call" },
    }),
  );
  assert.ok(unknownMd.includes("这几项给不出结论"), "不可判清单要写进导出件");
  for (const item of unknown.unknowns) assert.ok(unknownMd.includes(item), `不可判项缺失：${item}`);
});

test("⑤ 品牌名里的 | 不会把表格拆散，且能原样还原", () => {
  const tricky = "问|石";
  const input = report({ brandName: tricky });
  const markdown = buildReportMarkdown(input);

  // 行内（标题）也转义，否则 `# 问|石` 在部分渲染器里会被当成分列符。
  assert.ok(markdown.includes("问\\|石"), "标题里的 | 必须转义");

  const block = diagnosisBlock(markdown);
  assert.equal(block.rows.length, buildDiagnosisTable(input).rows.length);
  for (const row of block.rows) {
    assert.equal(splitCells(row).length, 6, `带 | 的品牌名把行切多了：${row}`);
  }
  const cells = block.rows.flatMap((row) => splitCells(row));
  assert.ok(cells.some((cell) => cell.includes(tricky)), "品牌名要在单元格里原样还原");
});

// ---------- ⑥–⑩ 内部信息不出门（客户会把这份文件转发出去） ----------

/**
 * 内部 warnings 的真实来源是 lib/pipeline.ts 的 warningsFor()，逐字抄过来才守得住：
 * 一旦有人把 report.warnings 又接回「本次提示」段，下面 ⑥ 会立刻红。
 */
const INTERNAL_WARNINGS = [
  "以下引擎未配置 API Key，未纳入本次计划：通义千问、豆包、Kimi、文心一言、腾讯元宝。补齐后重跑会得到更稳的结论。",
  "有 5 条回答明确表示不了解该品牌，按未提及计入分母（原文可在证据清单复核）。",
  "本次回答都没有给出可解析的引用域名：这不等于「没有信源」，只说明这一批回答没有引用行为。",
];

test("⑥ warnings / 作业 id / 成本核算都不进导出件", () => {
  const markdown = buildReportMarkdown(
    report({
      warnings: INTERNAL_WARNINGS,
      limits: [...REPORT_LIMITS],
      // 成本说明只该出现在内部视图；即使 report 里带着，导出件也不许抄
      cost: { aiCalls: 16, chains: 2, note: "共发出 16 次 AI 调用（deepseek 8 次 · qwen 8 次），按各平台公开价格自行结算。" },
    }),
  );

  // 我们自己的配置状况 / 跳过原因 / 运行状态
  for (const forbidden of ["API Key", "未配置", "补齐后重跑", "通义千问", "Kimi", "本次提示", "原文可在证据清单复核"]) {
    assert.ok(!markdown.includes(forbidden), `导出件漏出内部信息：${forbidden}`);
  }
  // 内部作业号（report.runId = dx_20261127120000_abc123）
  assert.ok(!markdown.includes("dx_"), "导出件里不该出现 dx_ 作业号");
  assert.ok(!markdown.includes(report().runId), "作业 id 原样漏出去了");
  assert.ok(!markdown.includes("作业："), "「作业：dx_…」那一行必须整行去掉");
  // 成本核算（调用次数 × 各平台公开价格）
  for (const forbidden of ["自行结算", "16 次 AI 调用", "公开价格"]) {
    assert.ok(!markdown.includes(forbidden), `导出件漏出成本核算：${forbidden}`);
  }
});

test("⑦ 客户该看的口径与边界仍在（没删过头）", () => {
  const markdown = buildReportMarkdown(report({ warnings: INTERNAL_WARNINGS, limits: [...REPORT_LIMITS] }));

  // 分母口径是诚实性，客户必须看到
  assert.ok(markdown.includes("分母"), "分母口径不能删");
  assert.ok(markdown.includes("分母一律是有效回答数"), "分母脚注不能删");
  assert.ok(markdown.includes("有效回答：8 条（分母）"), "有效回答数就是分母，不能删");
  // 方法论：Wilson 区间算出来的 95% CI
  assert.ok(markdown.includes("95% CI"), "95% CI 不能删");
  // 能力边界五条逐条在场（REPORT_LIMITS 是设计取舍，免责且有用）
  for (const limit of REPORT_LIMITS) {
    assert.ok(markdown.includes(limit), `能力边界被删了：${limit}`);
  }
  // 统计量：warnings 删掉后，改由 report 数据现算的中性表述还在
  assert.ok(markdown.includes("有效回答：8 条——本次所有比率的分母都取这个数"), "中性统计不能一起删掉");
  // 对客户的行动建议里带「别」的句子不许被当成内部口吻清掉（否则就是删过头）。
  // 断言跟着诊断表的实际文案走：只在文案里真的有这类句子时才要求它原样存在，
  // 免得 diagnosis-table 改文案时这条测试无缘无故变红。
  const advice = buildDiagnosisTable(report())
    .rows.map((row) => row.action)
    .filter((text) => text.includes("别"));
  assert.ok(advice.length > 0, "这份 report 里本该有带「别」的对客建议");
  for (const text of advice) {
    assert.ok(markdown.includes(text), `对客建议不能被清理误伤：${text}`);
  }
});

test("⑧ 六行表照样六行、六列，行内不留内部口吻（删内容不是删行）", () => {
  const input = report({ warnings: INTERNAL_WARNINGS, limits: [...REPORT_LIMITS] });
  const table = buildDiagnosisTable(input);
  const markdown = buildReportMarkdown(input);
  const block = diagnosisBlock(markdown);

  assert.equal(table.rows.length, 6, "诊断表本身应该是六行");
  assert.equal(block.rows.length, 6, "清文案不能清掉行");
  for (const row of table.rows) {
    assert.ok(markdown.includes(row.label), `维度名被删了：${row.label}`);
  }
  for (const row of block.rows) {
    assert.equal(splitCells(row).length, 6, `每行必须仍是 6 列：${row}`);
  }
  // diagnosis-table 里那几句内部话术，一句都不许原样出现在客户件里
  for (const forbidden of ["内部参考", "别拿", "别混着说", "可以拿去汇报", "只作探索", "对外承诺", "same_engine"]) {
    assert.ok(!markdown.includes(forbidden), `导出件漏出内部口吻：${forbidden}`);
  }
});

test("⑨ 行内混入内部口吻时按句剔掉：行还在、空格子不出现", () => {
  // 注入点用 gate.reason：它会原样流进「一致性闸口 · 理由」和六行表的「依据」列。
  // 用自己造的数据而不是 diagnosis-table 的现成文案，这条才能守住「内部话术不进客户件」，
  // 也不会因为别人改文案而莫名其妙变红。
  const input = report({ gate: { ...PASSED_GATE, reason: "同引擎两批样本一致；可以拿去汇报，别混着说" } });
  const markdown = buildReportMarkdown(input);

  for (const forbidden of ["可以拿去汇报", "别混着说", "汇报"]) {
    assert.ok(!markdown.includes(forbidden), `注入的内部口吻没清掉：${forbidden}`);
  }
  // 客户该看的口径要留下——只剔那半句内部话，不能整段删掉
  assert.ok(markdown.includes("- 理由：同引擎两批样本一致"), "理由的前半句要留下");

  const block = diagnosisBlock(markdown);
  assert.equal(block.rows.length, 6, "清理不能清掉行");
  const stability = block.rows.find((row) => row.includes("答案稳定性"));
  assert.ok(stability, "稳定性行不能被清掉");
  const cells = splitCells(stability);
  assert.equal(cells.length, 6, "清理不能清掉列");
  for (const cell of cells) assert.ok(cell.length > 0, "清理不能把单元格清空");
  assert.ok(cells[4].includes("同引擎 A/B 两批样本"), `依据列的口径说明要留下：${cells[4]}`);
});

test("⑩ stripInternalWording：清内部口吻，但不伤对客建议", () => {
  // 内部指令 → 中性表述（不是清空：建议动作列不能变空格子）
  const action = stripInternalWording("可以拿去汇报；跨厂商的结论仍只作探索，别混着说");
  assert.ok(!action.includes("汇报"), `还留着「汇报」：${action}`);
  assert.ok(!action.includes("探索"), `还留着「探索」：${action}`);
  assert.ok(action.includes("只作参考"), `内部口吻应当换成中性表述：${action}`);

  // 只留前半句结论
  assert.equal(
    stripInternalWording("AI 有时能看到你，但结论只能内部参考：别拿公开报告里的一句话对外承诺"),
    "AI 有时能看到你",
  );
  // 「对外说」这类自说自话要去掉（句子本身还是完整的）
  assert.ok(!stripInternalWording("加轮次到 3 轮，让两组各 ≥4 条再复测一次，才敢对外说「稳」").includes("对外"));

  // 幂等：没有内部词的句子逐字不动
  for (const keep of [
    "先看方向，别当结论",
    "守住优势：把已被引用的页面按月复测，别让竞品在同样题面上反超",
    "这个数字可以对外引用",
    "分母 = 8 条有效回答，其中含品牌直问",
  ]) {
    assert.equal(stripInternalWording(keep), keep, `不该改动：${keep}`);
  }
});
