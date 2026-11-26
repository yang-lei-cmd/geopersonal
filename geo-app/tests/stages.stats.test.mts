// ============================================================
// lib/stages/stats.ts 单测：分母口径 / 跨链路 Jaccard / null 语义
//
// 关键口径：
//  - 分母只含 valid=true；全失败 → p=null（不是 0）
//  - 任一侧引用域名为空集 → jaccard=null（不是 0）
//  - 空并集表示「没测到」，0 表示「有引用但完全不同」
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";

const { buildStats, extractUrls, __statsInternals } = await import("../lib/stages/stats.ts");

type Cell = {
  question: string;
  engine: "deepseek" | "doubao" | "kimi";
  attempt: number;
  answer: string;
  valid: boolean;
  mentioned: boolean;
  judgement: "observed" | "explicit_unknown" | "unjudged";
  durationMs: number;
  errorCode?: string;
};

function cell(over: Partial<Cell> = {}): Cell {
  return {
    question: "咖啡机怎么选？",
    engine: "deepseek",
    attempt: 1,
    answer: "",
    valid: true,
    mentioned: false,
    judgement: "observed",
    durationMs: 100,
    ...over,
  };
}

function spec(over: Record<string, unknown> = {}) {
  return {
    profile: "baseline",
    questions: ["咖啡机怎么选？"],
    engines: ["deepseek", "doubao"],
    r: 2,
    temperature: 0.2,
    categoryTerm: "咖啡机",
    plannedCalls: 8,
    ...over,
  } as Parameters<typeof buildStats>[0];
}

test("extractUrls：只认 http(s)，剥掉尾部标点", () => {
  const urls = extractUrls("见 https://a.com/x。还有 http://b.com/y, 以及 ftp://c.com 和 not-a-url");
  assert.deepEqual(urls, ["https://a.com/x", "http://b.com/y"]);
});

test("分母只含 valid=true：失败样本不进分母", () => {
  const cells: Cell[] = [
    cell({ answer: "推荐问石" , mentioned: true }),
    cell({ valid: false, errorCode: "http_429" }),
    cell({ valid: false, errorCode: "timeout" }),
  ];
  const stats = buildStats(spec({ engines: ["deepseek"] }), cells as never);
  assert.equal(stats.mentionRate.n, 1);
  assert.equal(stats.mentionRate.p, 1);
  assert.equal(stats.byEngine.deepseek.n, 1);
});

test("全失败：p 与 ci95 都是 null，不是 0", () => {
  const cells: Cell[] = [cell({ valid: false, errorCode: "timeout" }), cell({ valid: false, errorCode: "empty" })];
  const stats = buildStats(spec({ engines: ["deepseek"] }), cells as never);
  assert.equal(stats.mentionRate.p, null);
  assert.equal(stats.mentionRate.n, 0);
  assert.equal(stats.mentionRate.ci95, null);
});

test("两条链路：提及率按引擎分组，Jaccard 用域名交集/并集", () => {
  const cells: Cell[] = [
    cell({ engine: "deepseek", mentioned: true, answer: "见 https://www.a.com/x 和 https://b.com/y" }),
    cell({ engine: "deepseek", mentioned: true, answer: "见 https://a.com/z" }),
    cell({ engine: "doubao", mentioned: false, answer: "见 https://b.com/y 和 https://c.com/w" }),
    cell({ engine: "doubao", mentioned: false, answer: "见 https://c.com/v" }),
  ];
  const stats = buildStats(spec(), cells as never);

  assert.equal(stats.mentionRate.n, 4);
  assert.equal(stats.mentionRate.p, 0.5);
  assert.equal(stats.byEngine.deepseek.p, 1);
  assert.equal(stats.byEngine.doubao.p, 0);
  assert.deepEqual(stats.sourceDomains.deepseek, ["a.com", "b.com"]);
  assert.deepEqual(stats.sourceDomains.doubao, ["b.com", "c.com"]);
  assert.deepEqual(stats.chains, ["deepseek", "doubao"]);
  assert.ok(stats.jaccard !== null);
  assert.ok(Math.abs(stats.jaccard - 1 / 3) < 1e-9);
  assert.deepEqual(stats.jaccardInput, { aCount: 2, bCount: 2, inter: 1, union: 3 });
});

test("单链路：chains 只有一条，jaccard 为 null", () => {
  const cells: Cell[] = [cell({ engine: "deepseek", mentioned: true, answer: "https://a.com" })];
  const stats = buildStats(spec({ engines: ["deepseek", "doubao"] }), cells as never);
  assert.deepEqual(stats.chains, ["deepseek"]);
  assert.equal(stats.jaccard, null);
  assert.equal(stats.jaccardInput, null);
});

test("两条链路都没引用域名：jaccard=null（没测到），不是 0", () => {
  const cells: Cell[] = [
    cell({ engine: "deepseek", mentioned: true, answer: "推荐问石，没有链接" }),
    cell({ engine: "doubao", mentioned: false, answer: "没有链接" }),
  ];
  const stats = buildStats(spec(), cells as never);
  assert.equal(stats.chains.length, 2);
  assert.equal(stats.jaccard, null);
  assert.deepEqual(stats.sourceDomains.deepseek, []);
  assert.deepEqual(stats.sourceDomains.doubao, []);
});

test("两条链路引用完全不同：jaccard=0（与 null 语义区分）", () => {
  const cells: Cell[] = [
    cell({ engine: "deepseek", answer: "https://a.com" }),
    cell({ engine: "doubao", answer: "https://b.com" }),
  ];
  const stats = buildStats(spec(), cells as never);
  assert.equal(stats.jaccard, 0);
});

test("不在 spec.engines 里的 cell 不进 byEngine", () => {
  const cells: Cell[] = [cell({ engine: "deepseek", answer: "https://a.com" }), cell({ engine: "kimi" })];
  const stats = buildStats(spec({ engines: ["deepseek"] }), cells as never);
  assert.deepEqual(Object.keys(stats.byEngine), ["deepseek"]);
});

test("域名归一化：www./大小写/端口 视为同一域名", () => {
  const cells: Cell[] = [
    cell({ engine: "deepseek", answer: "https://WWW.A.com:8443/x https://a.com/y" }),
    cell({ engine: "doubao", answer: "https://a.com/z" }),
  ];
  const stats = buildStats(spec(), cells as never);
  assert.deepEqual(stats.sourceDomains.deepseek, ["a.com"]);
  assert.equal(stats.jaccard, 1);
  assert.equal(__statsInternals.domainsOf(cells as never).length, 1);
});

test("cell.sources 优先于正文抽 URL（带检索的通道正文只有 [citation:n]，抽不出链接）", () => {
  // 正文里没有任何 URL，但采集层单独回传了来源：不能因此算成「没有引用」
  const cells: Cell[] = [
    cell({ engine: "deepseek", answer: "推荐德龙 [citation:1]" , sources: ["https://www.ccn.com.cn/a.html"] }),
    cell({ engine: "doubao", answer: "推荐飞利浦 [citation:2]", sources: ["https://cctv.com/b.html", "https://www.ccn.com.cn/a.html"] }),
  ];
  const stats = buildStats(spec(), cells as never);
  assert.deepEqual(stats.sourceDomains.deepseek, ["ccn.com.cn"]);
  assert.deepEqual(stats.sourceDomains.doubao, ["cctv.com", "ccn.com.cn"]);
  assert.equal(stats.jaccard, 1 / 2, "并集 {ccn,cctv}，交集 {ccn}");
});

test("sources 为空数组时退回正文抽 URL（不因空数组丢掉正文引用）", () => {
  const cells: Cell[] = [cell({ engine: "deepseek", answer: "参考 https://a.com/x", sources: [] })];
  const stats = buildStats(spec({ engines: ["deepseek"] }), cells as never);
  assert.deepEqual(stats.sourceDomains.deepseek, ["a.com"]);
});

test("一条链路完全不给引用（纯生成常见）→ jaccard=null，不是 0", () => {
  // 实测形态：直连纯生成一条链接都不给，带检索的通道一次给八个域名。
  // 算 0 会把「这类通道不给链接」误判成「两条链路不一致」，还会白白退回补采。
  const cells: Cell[] = [
    cell({ engine: "deepseek", answer: "推荐德龙与飞利浦，没有给链接。" }),
    cell({ engine: "doubao", answer: "参考 [citation:1][citation:2]", sources: ["https://www.ccn.com.cn/a", "https://cctv.com/b"] }),
  ];
  const stats = buildStats(spec(), cells as never);
  assert.equal(stats.jaccard, null);
  assert.deepEqual(stats.sourceDomains.deepseek, []);
  assert.equal(stats.sourceDomains.doubao.length, 2);
});
