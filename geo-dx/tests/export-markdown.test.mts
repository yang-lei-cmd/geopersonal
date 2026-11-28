// ============================================================
// Markdown 导出：客户点「下载报告」拿到的那一份
//
// 守的不是排版好不好看，而是「离线件不能比页面少东西」：
//   页面第一屏的六行诊断表 / 整表判定 / 不可判清单，导出件里必须原样出现；
//   闸口状态必须是中文（页面用 GATE_LABEL，导出件不能把 rejected 直接丢给客户）；
//   表格语法必须扛得住品牌名里自带的 `|`，否则表格一转发就散架。
// ============================================================
import assert from "node:assert/strict";
import test from "node:test";
import { buildDiagnosisTable, VERDICT_LABEL, type DiagnosisTable } from "../lib/diagnosis-table";
import { buildReportMarkdown } from "../lib/export-markdown";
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
