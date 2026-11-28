// ============================================================
// 诊断表：把 report 翻成用户能读的六行结论
//
// 这份测试守的是三条产品纪律，不是实现细节：
//   1. n = 0 必须说「不可判」，不许说 0%——null 不是 0，分母为 0 没有结论；
//   2. 每条结论都必须带「依据」和「下一步做什么」，只给分数不给动作的表是废表；
//   3. 不可判的维度要显式列进 unknowns，不能从表里悄悄消失。
// ============================================================
import assert from "node:assert/strict";
import test from "node:test";
import {
  buildDiagnosisTable,
  DIAGNOSIS_MIN_N,
  diagnosisCsv,
  VERDICT_LABEL,
} from "../lib/diagnosis-table";
import { CSV_BOM, csvCell, toCsv } from "../lib/csv";
import type {
  CompetitorMention,
  DiagnosisReport,
  EngineId,
  EngineRate,
  GateVerdict,
  RateStat,
} from "../lib/types";

function rate(p: number | null, n: number): RateStat {
  // ci95 在 RateStat 里是必填（可以是 null）：n=0 或 p=null 时确实没有区间
  if (p === null || n === 0) return { p: null, n, ci95: null };
  const half = 0.1;
  return { p, n, ci95: [Math.max(0, p - half), Math.min(1, p + half)] };
}

function engine(
  id: EngineId,
  p: number | null,
  n: number,
  status: EngineRate["status"] = "ok",
): EngineRate {
  return { engine: id, name: `引擎${id}`, status, rate: rate(p, n), errorCode: null };
}

function rival(name: string, p: number | null, n: number): CompetitorMention {
  return { name, role: "competitor", answers: n, hits: p === null ? 0 : Math.round(p * n), rate: rate(p, n), hitQuestions: [] };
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

function rowOf(table: ReturnType<typeof buildDiagnosisTable>, key: string) {
  const row = table.rows.find((item) => item.key === key);
  assert.ok(row, `诊断表必须有 ${key} 这一行`);
  return row!;
}

test("n = 0 时可见度说「不可判」，绝不说 0%", () => {
  const table = buildDiagnosisTable(
    report({ mentionRate: rate(null, 0), sample: { planned: 4, executed: 4, valid: 0, mentioned: 0, skipped: 4, failed: 0, unit: "call" } }),
  );
  const row = rowOf(table, "visibility");
  assert.equal(row.verdict, "unknown");
  assert.ok(!row.metric.includes("0.0%"), `不可判时不能显示 0%：${row.metric}`);
  assert.ok(row.metric.includes("不可判"), row.metric);
  assert.ok(table.unknowns.some((item) => item.includes("可见度")), "不可判的维度要列进 unknowns");
  assert.equal(table.verdict, "unknown", "核心维度不可判时，整张表不能给结论");
});

test("可见度阈值按 0.6 / 0.3 分档，边界取「达线即可」", () => {
  const at = (p: number) => rowOf(buildDiagnosisTable(report({ mentionRate: rate(p, 20) })), "visibility").verdict;
  assert.equal(at(0.6), "strong");
  assert.equal(at(0.59), "medium");
  assert.equal(at(0.3), "medium");
  assert.equal(at(0.29), "weak");
});

test("有效样本少于 6 条时不给档位，只给方向", () => {
  const table = buildDiagnosisTable(report({ mentionRate: rate(1, 4) }));
  const row = rowOf(table, "visibility");
  assert.equal(row.verdict, "unknown", `n=${4} < ${DIAGNOSIS_MIN_N} 时不该下强弱结论`);
  assert.ok(row.conclusion.includes("样本"), row.conclusion);
  assert.ok(row.action.length > 0);
});

test("闸口 rejected 时稳定性判「弱」，skipped 判「不可判」", () => {
  const rejected = buildDiagnosisTable(report({ gate: { ...PASSED_GATE, status: "rejected", reason: "两批样本对不上" } }));
  assert.equal(rowOf(rejected, "stability").verdict, "weak");
  const skipped = buildDiagnosisTable(report({ gate: { ...PASSED_GATE, status: "skipped", reason: "样本太薄" } }));
  assert.equal(rowOf(skipped, "stability").verdict, "unknown");
});

test("没填竞品时说「无法比较」，而不是判你领先", () => {
  const table = buildDiagnosisTable(
    report({ competitorMentions: [{ name: "问石", role: "brand", answers: 8, hits: 5, rate: rate(0.625, 8), hitQuestions: [] }] }),
  );
  const row = rowOf(table, "competition");
  assert.equal(row.verdict, "unknown");
  assert.ok(row.conclusion.includes("竞品"), row.conclusion);
});

test("竞品对比：领先 / 胶着 / 落后 三档按相对差判定", () => {
  const withRival = (p: number | null) =>
    rowOf(
      buildDiagnosisTable(
        report({
          competitorMentions: [
            { name: "问石", role: "brand", answers: 10, hits: 6, rate: rate(0.6, 10), hitQuestions: [] },
            rival("竞品A", p, 10),
          ],
        }),
      ),
      "competition",
    ).verdict;
  assert.equal(withRival(0.4), "strong", "品牌 60% vs 竞品 40% 应判领先");
  assert.equal(withRival(0.58), "medium", "差距在噪声内应判胶着");
  assert.equal(withRival(0.7), "weak", "被竞品压过应判落后");
});

test("信源：一条回答都没有时不可判；有回答但零引用也不可判（直连不回传来源）", () => {
  const noAnswers = rowOf(
    buildDiagnosisTable(report({ citationDomainMeta: { citedAnswers: 0, totalAnswers: 0, distinctDomains: 0 }, citationDomains: [] })),
    "sources",
  );
  assert.equal(noAnswers.verdict, "unknown");
  // 直连通道拿不到引用来源是「没有回传」，不是「AI 没引用」——把测量盲区当结论就是撒谎。
  const noCitation = rowOf(
    buildDiagnosisTable(report({ citationDomainMeta: { citedAnswers: 0, totalAnswers: 8, distinctDomains: 0 }, citationDomains: [] })),
    "sources",
  );
  assert.equal(noCitation.verdict, "unknown");
  assert.ok(noCitation.basis.includes("没有出现网站来源"), noCitation.basis);
  assert.ok(noCitation.action.length > 0);
});

test("信源覆盖率 0.5 以上判强，并把最大域名写进依据", () => {
  const row = rowOf(buildDiagnosisTable(report()), "sources");
  assert.equal(row.verdict, "strong");
  assert.ok(row.basis.includes("zhihu.com"), row.basis);
});

test("覆盖广度按「能看见你的引擎 / 可用引擎」算", () => {
  const all = buildDiagnosisTable(report({ byEngine: [engine("deepseek", 0.6, 4), engine("qwen", 0.5, 4)] }));
  assert.equal(rowOf(all, "coverage").verdict, "strong");
  const one = buildDiagnosisTable(
    report({
      byEngine: [engine("deepseek", 0.75, 4), engine("qwen", 0, 4), engine("doubao", null, 0, "error")],
    }),
  );
  assert.equal(rowOf(one, "coverage").verdict, "weak");
  const none = buildDiagnosisTable(report({ byEngine: [engine("deepseek", null, 0, "unconfigured")] }));
  assert.equal(rowOf(none, "coverage").verdict, "unknown");
});

test("样本可信度按有效 / 计划算，样本崩了整表降级", () => {
  const weakSample = buildDiagnosisTable(
    report({ sample: { planned: 8, executed: 8, valid: 3, mentioned: 2, skipped: 2, failed: 3, unit: "call" } }),
  );
  assert.equal(rowOf(weakSample, "sample").verdict, "weak");
  assert.equal(weakSample.verdict, "unknown", "样本塌了就不能给整表结论");
  assert.ok(weakSample.headline.includes("样本"), weakSample.headline);
});

test("整表结论取「可见度 + 稳定性」里更差的那一档，且不会好过核心维度", () => {
  const both = buildDiagnosisTable(report());
  assert.equal(rowOf(both, "visibility").verdict, "strong");
  assert.equal(rowOf(both, "stability").verdict, "strong");
  assert.equal(both.verdict, "strong");

  const shaky = buildDiagnosisTable(report({ gate: { ...PASSED_GATE, status: "rejected", reason: "两批对不上" } }));
  assert.equal(shaky.verdict, "medium", "可见度强但结论不稳 → 整表降一档");
});

test("六行齐全、判定可翻译、每行都给了下一步动作", () => {
  const table = buildDiagnosisTable(report());
  assert.deepEqual(table.rows.map((row) => row.key), ["visibility", "coverage", "competition", "stability", "sources", "sample"]);
  for (const row of table.rows) {
    assert.ok(row.label.length > 0, `${row.key} 缺标题`);
    assert.ok(row.metric.length > 0, `${row.key} 缺实测值`);
    assert.ok(row.conclusion.length > 0, `${row.key} 缺结论`);
    assert.ok(row.basis.length > 0, `${row.key} 缺依据`);
    assert.ok(row.action.length > 0, `${row.key} 缺建议动作——没有动作的诊断表是废表`);
    assert.ok(VERDICT_LABEL[row.verdict].length > 0, `${row.key} 的判定没有中文标签`);
  }
});

test("CSV 单元格：逗号/引号/换行要转义，公式开头要打掉", () => {
  assert.equal(csvCell("普通"), "普通");
  assert.equal(csvCell("a,b"), '"a,b"');
  assert.equal(csvCell('说"重点"'), '"说""重点"""');
  assert.equal(csvCell("两行\n内容"), '"两行\n内容"');
  assert.equal(csvCell("=1+1"), "'=1+1");
  assert.equal(csvCell("+86"), "'+86");
  assert.equal(csvCell(null), "");
  assert.equal(toCsv([["a", "b,c"], ["d", null]]), 'a,"b,c"\r\nd,');
});

test("诊断表导出的 CSV 带 BOM、含表头与每一行的动作", () => {
  const table = buildDiagnosisTable(report());
  const csv = diagnosisCsv(table);
  assert.ok(csv.startsWith(CSV_BOM), "Excel 没有 BOM 会把中文读成乱码");
  const lines = csv.slice(CSV_BOM.length).split("\r\n");
  assert.ok(lines[0].includes("维度"), lines[0]);
  assert.ok(lines[0].includes("建议"), lines[0]);
  for (const row of table.rows) assert.ok(csv.includes(row.label), `CSV 少了 ${row.label}`);
  assert.ok(csv.includes(table.brandName), "CSV 要带品牌名，否则导出后不知道是谁的");
});


// ---------- 第二轮审查补的用例：小样本不许出「强」 ----------

test("quick 档 3 条样本：可见度与整表都必须「不可判」，不能凑成「中」", () => {
  const table = buildDiagnosisTable(
    report({
      sample: { planned: 3, executed: 3, valid: 3, mentioned: 2, skipped: 0, failed: 0, unit: "call" },
      mentionRate: rate(0.667, 3),
      gate: { ...PASSED_GATE, status: "skipped", reason: "样本太薄" },
    }),
  );
  assert.equal(rowOf(table, "visibility").verdict, "unknown");
  assert.equal(table.verdict, "unknown", "3 条样本不能推出整表「中」");
  assert.ok(!table.headline.includes("有时能看到你"), table.headline);
});

test("样本 3/3 不判「强」：没失败不等于样本够", () => {
  const row = rowOf(
    buildDiagnosisTable(
      report({
        sample: { planned: 3, executed: 3, valid: 3, mentioned: 3, skipped: 0, failed: 0, unit: "call" },
        mentionRate: rate(1, 3),
      }),
    ),
    "sample",
  );
  assert.equal(row.verdict, "medium");
  assert.ok(!row.conclusion.includes("可以当结论"), row.conclusion);
});

test("只测了一家引擎时，覆盖广度不判「强」", () => {
  const row = rowOf(
    buildDiagnosisTable(report({ byEngine: [engine("deepseek", 1 / 3, 3)], mentionRate: rate(1 / 3, 3) })),
    "coverage",
  );
  assert.equal(row.verdict, "medium");
  assert.ok(row.conclusion.includes("1 家"), row.conclusion);
});

test("竞品位次：12.5% 对 0% 不算「领先」", () => {
  const row = rowOf(
    buildDiagnosisTable(
      report({
        mentionRate: rate(0.125, 8),
        competitorMentions: [
          { name: "问石", role: "brand", answers: 8, hits: 1, rate: rate(0.125, 8), hitQuestions: [] },
          rival("竞品A", 0, 8),
        ],
      }),
    ),
    "competition",
  );
  assert.equal(row.verdict, "medium", "双方都几乎没被提到时只能说胶着");
});

test("竞品只有 1 条回答时不参与比较，不能把你判成落后", () => {
  const row = rowOf(
    buildDiagnosisTable(
      report({
        competitorMentions: [
          { name: "问石", role: "brand", answers: 8, hits: 5, rate: rate(0.625, 8), hitQuestions: [] },
          rival("竞品A", 1, 1),
        ],
      }),
    ),
    "competition",
  );
  assert.equal(row.verdict, "unknown");
  assert.ok(row.basis.includes("n=1"), row.basis);
});

test("闸口通过了但每组只有 2 条，稳定性只给「中」", () => {
  const table = buildDiagnosisTable(report({ gate: { ...PASSED_GATE, groups: { a: 2, b: 2 } } }));
  assert.equal(rowOf(table, "stability").verdict, "medium");
  assert.equal(table.verdict, "medium");
});

test("可见度判「强」还要区间下界过中档线", () => {
  const row = rowOf(
    buildDiagnosisTable(report({ mentionRate: { p: 0.75, n: 6, ci95: [0.28, 0.96] } })),
    "visibility",
  );
  assert.equal(row.verdict, "medium");
  assert.ok(row.basis.includes("下界"), row.basis);
});

test("可见度不再声称「主动提到」，依据里说明分母含品牌直问", () => {
  const row = rowOf(buildDiagnosisTable(report()), "visibility");
  assert.ok(row.conclusion.includes("提及率"), row.conclusion);
  assert.ok(row.basis.includes("品牌直问"), row.basis);
});

test("样本把整表拖成不可判时，unknowns 要写明是样本的原因", () => {
  const weak = buildDiagnosisTable(
    report({ sample: { planned: 8, executed: 8, valid: 3, mentioned: 2, skipped: 2, failed: 3, unit: "call" } }),
  );
  assert.ok(weak.unknowns.some((item) => item.startsWith("整表")), weak.unknowns.join(" | "));
});

// CSV 是拿去开会的东西：品牌名里带逗号/引号时，列不能被切错，否则整张表在 Excel 里错位。
function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          cell += '"';
          i += 1;
        } else {
          quoted = false;
        }
      } else {
        cell += ch;
      }
      continue;
    }
    if (ch === '"') {
      quoted = true;
    } else if (ch === ",") {
      row.push(cell);
      cell = "";
    } else if (ch === "\r" && text[i + 1] === "\n") {
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
      i += 1;
    } else {
      cell += ch;
    }
  }
  if (cell.length > 0 || row.length > 0) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

test("CSV 遇到品牌名里的逗号与引号，仍能按列还原", () => {
  const tricky = '蔚来,汽车"特别"版';
  const table = buildDiagnosisTable(report({ brandName: tricky }));
  const csv = diagnosisCsv(table);
  assert.ok(csv.startsWith(CSV_BOM), "CSV 必须带 BOM，否则 Excel 打开是乱码");
  const rows = parseCsv(csv.slice(CSV_BOM.length));
  assert.deepEqual(rows[0], ["维度", "实测", "判定", "结论", "依据", "建议动作"]);
  const dataRows = rows.slice(1, 7);
  assert.equal(dataRows.length, 6);
  for (const row of dataRows) assert.equal(row.length, 6, `每行都必须 6 列：${row.join(" | ")}`);
  assert.ok(rows.flat().includes(`诊断对象：${tricky}`), "品牌名必须原样还原");
  // CSV 是客户会下载、转发的东西：内部作业号（dx_…）不该出现在里面
  assert.ok(!csv.includes("作业："), "CSV 里不该再有「作业：dx_…」那一格");
  assert.ok(!csv.includes(table.runId), `CSV 漏出内部作业号：${table.runId}`);
});

// ============================================================
// 以下是「话有没有说对」的回归。三处都来自真实报告里的自相矛盾：
// 数字算对了，但结论句把客户往反方向带。
// ============================================================

test("旧口径闸口（无 mode）不得被描述成「同引擎两批样本对不上」", () => {
  // 真实案例 dx_20261126143235_d1zvgr：旧报告没有 mode，闸口是**跨厂商**比对，
  // jaccard 0.1121 判 rejected；同批 evidence 按同引擎 A/B 重算是 0.3038（应 passed）。
  // 沿用「同一家引擎两批样本对不上」等于告诉客户「你的答案不稳定」——与事实相反。
  const legacyGate = {
    ...PASSED_GATE,
    status: "rejected" as const,
    mode: undefined,
    groups: undefined,
    chains: ["deepseek", "zhipu"],
    jaccard: 0.1121,
    reason: "DeepSeek 和 智谱 GLM 各说各的",
  } as unknown as GateVerdict;

  const row = rowOf(buildDiagnosisTable(report({ gate: legacyGate })), "stability");
  assert.match(row.conclusion, /旧版对比/);
  assert.doesNotMatch(row.conclusion, /同一家 AI 两次问出来的答案差得比较多/);
  assert.match(row.basis, /跨厂商/);
});

test("同引擎闸口 rejected 仍然要说「两批样本对不上」（上面那条不能把它削弱）", () => {
  const sameEngineGate = { ...PASSED_GATE, status: "rejected" as const, reason: "两批样本对不上" };
  const row = rowOf(buildDiagnosisTable(report({ gate: sameEngineGate })), "stability");
  assert.match(row.conclusion, /同一家 AI 两次问出来的答案差得比较多/);
});

test("单引擎且 0 命中：必须是 weak，且不能出现「看得到你」", () => {
  // 真实报告 dx_20261126014226_0tnscg：0/1 家能看到你，verdict 却是 medium，
  // conclusion 写「能说明这一家看得到你」——同一格里自相矛盾。
  const table = buildDiagnosisTable(
    report({ byEngine: [engine("deepseek", 0, 10)], mentionRate: rate(0, 10) }),
  );
  const row = rowOf(table, "coverage");
  assert.equal(row.verdict, "weak");
  assert.doesNotMatch(row.conclusion, /看得到你/);
  assert.match(row.metric, /0\/1/);
});

test("单引擎但确实命中：封顶 medium（不因上面那条被抬成 strong）", () => {
  const table = buildDiagnosisTable(
    report({ byEngine: [engine("deepseek", 0.5, 10)], mentionRate: rate(0.5, 10) }),
  );
  const row = rowOf(table, "coverage");
  assert.equal(row.verdict, "medium");
  assert.match(row.conclusion, /只测了 1 家引擎/);
});

test("差距 20 个百分点不能叫「接近」或「胶着」", () => {  // 品牌 20%（n=10）vs 竞品 0%：绝对差 20pp 已过 10pp 门槛，
  // 但自身可见度没到中档，verdict 只能是 medium——文案不能顺势说成「接近」。
  const table = buildDiagnosisTable(
    report({
      mentionRate: rate(0.2, 10),
      competitorMentions: [
        { name: "问石", role: "brand", answers: 10, hits: 2, rate: rate(0.2, 10), hitQuestions: [] },
        rival("竞品A", 0, 10),
      ],
    }),
  );
  const row = rowOf(table, "competition");
  assert.equal(row.verdict, "medium");
  assert.doesNotMatch(row.conclusion, /接近|胶着/);
  assert.match(row.conclusion, /20 个百分点/);
});

// ============================================================
// 题面 priming：题面里直接写了品牌名时，「回答提到品牌」是题面送的。
// 真实案例 1jvwdk：全量 16/16 vs 8/16 = 领先 50pp，
// 但剔除品牌直问题面后是 8/8 vs 7/8 = 12.5pp —— 差 4 倍。
// ============================================================
test("题面自带品牌名时必须识别并说明（不能把白送的命中当领先）", () => {
  const questions = [
    { id: "q1", text: "问石怎么样", intent: "brand" },
    { id: "q2", text: "数据治理平台推荐", intent: "recommend" },
    { id: "q3", text: "问石的口碑如何", intent: "reputation" },
    { id: "q4", text: "企业服务品牌推荐", intent: "recommend" },
  ];
  const cells = questions.flatMap((question) =>
    [1, 2].flatMap((round) =>
      ["deepseek", "qwen"].map((engine) => ({
        engine,
        question: question.text,
        answer: "",
        sources: [],
        brandMentioned: true,
        explicitUnknown: false,
        judged: "observed",
        round,
      })),
    ),
  );

  const primedReport = report({
    brandName: "问石",
    spec: {
      profile: "standard",
      rounds: 2,
      questions,
      engines: ["deepseek", "qwen"],
      plannedCalls: 16,
    },
    evidence: cells as unknown as DiagnosisReport["evidence"],
    mentionRate: rate(1, 16),
    competitorMentions: [
      { name: "问石", role: "brand", answers: 16, hits: 16, rate: rate(1, 16), hitQuestions: [] },
      {
        name: "竞品A",
        role: "competitor",
        answers: 16,
        hits: 8,
        rate: rate(0.5, 16),
        hitQuestions: ["数据治理平台推荐"],
      },
    ],
  });

  const row = rowOf(buildDiagnosisTable(primedReport), "competition");
  // 4 题里 2 题题面含品牌名 → 8/16 条回答属于 priming
  assert.match(row.metric, /8\/16 条回答的题面自带品牌名/);
  assert.match(row.metric, /已按不含品牌名的题面重算/);
  assert.match(row.basis, /题面直接写了品牌名/);
  // 重算后的分母是「不含品牌名的题面」那 8 条，不是全部 16 条
  assert.match(row.metric, /n = 8/);
});

test("题面不含品牌名时不出现 priming 提示（不能无中生有）", () => {
  const clean = report({
    brandName: "问石",
    spec: {
      profile: "standard",
      rounds: 2,
      questions: [
        { id: "q1", text: "数据治理平台推荐", intent: "recommend" },
        { id: "q2", text: "企业服务软件怎么选", intent: "recommend" },
      ],
      engines: ["deepseek", "qwen"],
      plannedCalls: 8,
    },
    evidence: [
      { engine: "deepseek", question: "数据治理平台推荐", answer: "", sources: [], brandMentioned: true, explicitUnknown: false, judged: "observed", round: 1 },
      { engine: "deepseek", question: "企业服务软件怎么选", answer: "", sources: [], brandMentioned: false, explicitUnknown: false, judged: "observed", round: 1 },
    ] as unknown as DiagnosisReport["evidence"],
    mentionRate: rate(0.5, 2),
    competitorMentions: [
      { name: "问石", role: "brand", answers: 2, hits: 1, rate: rate(0.5, 2), hitQuestions: [] },
      rival("竞品A", 0, 2),
    ],
  });
  const row = rowOf(buildDiagnosisTable(clean), "competition");
  assert.doesNotMatch(row.metric, /题面自带品牌名/);
  assert.doesNotMatch(row.basis, /题面直接写了品牌名/);
});

// ============================================================
// 客户可见文案（review 反馈）：诊断表是给客户看的东西。
// 里面写「只能内部参考」「别拿公开报告里的一句话对外承诺」「拿去汇报」，
// 客户读完只会想「那我买的这份报告到底能干什么」——既失礼，也和报告本身的价值矛盾。
// 要的是**说清能用到什么程度**，不是**叫你别用**。
// ============================================================

test("整表判定与建议动作不出现内部口吻：内部参考 / 别拿 / 别混着说 / 汇报", () => {
  const BANNED = ["内部参考", "别拿", "别混着说", "汇报"];
  const scan = (text: string, label: string) => {
    for (const word of BANNED) {
      assert.ok(!text.includes(word), `${label} 出现内部口吻「${word}」：${text}`);
    }
  };

  // 中档整表判定：可见度强但闸口 rejected → 整表 medium，走的正是被点名的那一句
  const medium = buildDiagnosisTable(report({ gate: { ...PASSED_GATE, status: "rejected", reason: "两批对不上" } }));
  assert.equal(medium.verdict, "medium");
  scan(medium.headline, "整表判定（中档）");

  // 同引擎闸口通过时的稳定性建议动作（原句：可以拿去汇报…别混着说）
  const passed = buildDiagnosisTable(report());
  scan(rowOf(passed, "stability").action, "稳定性建议动作");

  // 六行的结论与动作一起扫一遍，避免只改到被点名的那两句、别的行还留着同样的口吻
  for (const row of [...passed.rows, ...medium.rows]) {
    scan(row.conclusion, `${row.label}·结论`);
    scan(row.action, `${row.label}·建议动作`);
  }

  // 删词不是目的：中档判定仍要说清「能用到什么程度」与前提，不能改成一句好听话
  assert.match(medium.headline, /(优先级|引用|样本)/, `中档判定要说清用途与前提：${medium.headline}`);
  // 稳定性动作仍要保住「两种对比不能混」这条信息，只是换成客户读得懂的说法
  assert.match(rowOf(passed, "stability").action, /分开说明|互相替代/, rowOf(passed, "stability").action);
});