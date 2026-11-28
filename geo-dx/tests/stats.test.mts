import test from "node:test";
import assert from "node:assert/strict";
import { aggregateCitationDomains, domainOf, extractUrls } from "../lib/stats/citations";
import { evidenceSet, jaccard, shingles } from "../lib/stats/jaccard";
import { buildMentionComparison } from "../lib/stats/mentions";
import { formatRate, rateStat } from "../lib/stats/wilson";

// ---------------- Wilson ----------------
test("Wilson：n=0 时 p 与区间都是 null（未测不是 0%）", () => {
  const stat = rateStat(0, 0);
  assert.equal(stat.p, null);
  assert.equal(stat.n, 0);
  assert.equal(stat.ci95, null);
  assert.equal(formatRate(stat), "未测");
});

test("Wilson：k=0/n=10 上界约 0.28，下界为 0", () => {
  const stat = rateStat(0, 10);
  assert.equal(stat.p, 0);
  assert.equal(stat.ci95?.[0], 0);
  assert.ok(stat.ci95![1] > 0.26 && stat.ci95![1] < 0.29, String(stat.ci95![1]));
});

test("Wilson：k=n 时下界不为 1（小样本不做假精确）", () => {
  const stat = rateStat(10, 10);
  assert.equal(stat.p, 1);
  assert.ok(stat.ci95![0] < 0.95, String(stat.ci95![0]));
  assert.equal(stat.ci95![1], 1);
});

test("Wilson：区间包含点估计，且随 n 增大而变窄", () => {
  const small = rateStat(3, 6);
  const large = rateStat(50, 100);
  assert.ok(small.ci95![0] <= small.p! && small.p! <= small.ci95![1]);
  assert.ok(large.ci95![1] - large.ci95![0] < small.ci95![1] - small.ci95![0]);
});

test("Wilson：successes 超界时被夹到 [0,n]", () => {
  assert.equal(rateStat(99, 10).p, 1);
  assert.equal(rateStat(-5, 10).p, 0);
});

// ---------------- 引用域名 ----------------
test("extractUrls 抠出链接并去掉中文尾标点", () => {
  const urls = extractUrls("参考 https://www.zhihu.com/question/1，以及 http://x.test/a。");
  assert.deepEqual(urls, ["https://www.zhihu.com/question/1", "http://x.test/a"]);
});

test("domainOf 小写并去掉 www.", () => {
  assert.equal(domainOf("https://WWW.Zhihu.com/a/b"), "zhihu.com");
  assert.equal(domainOf("not-a-url"), null);
});

test("引用域名：分母是带引用的回答数，同一回答同域名只算一次", () => {
  const aggregate = aggregateCitationDomains([
    { answer: "见 https://zhihu.com/a 与 https://zhihu.com/b", sources: [] },
    { answer: "见 https://www.zhihu.com/c" },
    { answer: "没有任何链接" },
  ]);
  assert.equal(aggregate.meta.totalAnswers, 3);
  assert.equal(aggregate.meta.citedAnswers, 2);
  assert.equal(aggregate.meta.distinctDomains, 1);
  const row = aggregate.rows[0];
  assert.equal(row.domain, "zhihu.com");
  assert.equal(row.answers, 2);
  assert.equal(row.urls, 3);
  assert.equal(row.share, 1);
});

test("引用域名：全都没有引用时 share 为 null，不假装 0%", () => {
  const aggregate = aggregateCitationDomains([{ answer: "没有链接" }]);
  assert.equal(aggregate.meta.citedAnswers, 0);
  assert.equal(aggregate.rows.length, 0);
});

test("引用域名：按 answers 降序并受 cap 限制，但 distinctDomains 仍是真实总数", () => {
  const entries = [
    { answer: "https://a.test/1 https://b.test/1 https://c.test/1" },
    { answer: "https://a.test/2" },
  ];
  const aggregate = aggregateCitationDomains(entries, 2);
  assert.equal(aggregate.rows.length, 2);
  assert.equal(aggregate.rows[0].domain, "a.test");
  assert.equal(aggregate.meta.distinctDomains, 3);
});

// ---------------- Jaccard ----------------
test("jaccard：完全相同为 1，无交集为 0，两边都空为 1", () => {
  assert.equal(jaccard(new Set(["a", "b"]), new Set(["a", "b"])), 1);
  assert.equal(jaccard(new Set(["a"]), new Set(["b"])), 0);
  assert.equal(jaccard(new Set(), new Set()), 1);
  assert.equal(jaccard(new Set(), new Set(["a"])), 0);
});

test("jaccard：部分重叠落在 (0,1)", () => {
  const value = jaccard(new Set(["a", "b", "c"]), new Set(["b", "c", "d"]));
  assert.equal(value, 0.5);
});

test("shingles 中文按 2-gram、英文按整词，完全确定性", () => {
  const first = shingles("小米科技 deepseek 好用");
  const second = shingles("小米科技 deepseek 好用");
  assert.deepEqual([...first].sort(), [...second].sort());
  assert.ok(first.has("小米"));
  assert.ok(first.has("deepseek"));
});

test("evidenceSet 合并多条回答的证据面", () => {
  const merged = evidenceSet(["小米科技不错", "华为也很强"]);
  assert.ok(merged.has("小米"));
  assert.ok(merged.has("华为"));
});

// ---------------- 竞品提及 ----------------
test("竞品对比：主品牌恒首位，分母相同", () => {
  const rows = buildMentionComparison("某某科技", ["甲品牌", "乙品牌"], [
    { question: "q1", answer: "某某科技和甲品牌都不错" },
    { question: "q2", answer: "只有甲品牌" },
  ]);
  assert.equal(rows[0].role, "brand");
  assert.equal(rows[0].hits, 1);
  assert.equal(rows[0].answers, 2);
  assert.equal(rows[1].hits, 2);
  assert.equal(rows[2].hits, 0);
  assert.equal(rows[2].rate.p, 0);
});

test("竞品对比：与主品牌同名或重复的竞品被跳过", () => {
  const rows = buildMentionComparison("某某科技", ["某某科技", "  ", "甲品牌", "甲品牌"], [
    { question: "q", answer: "甲品牌" },
  ]);
  assert.deepEqual(rows.map((row) => row.name), ["某某科技", "甲品牌"]);
});

test("竞品对比：明确拒答不计入命中", () => {
  const rows = buildMentionComparison("某某科技", [], [{ question: "q", answer: "我不了解某某科技" }]);
  assert.equal(rows[0].hits, 0);
  assert.equal(rows[0].rate.p, 0);
});

test("竞品对比：无回答时提及率为 null 而非 0", () => {
  const rows = buildMentionComparison("某某科技", ["甲品牌"], []);
  assert.equal(rows[0].rate.p, null);
  assert.equal(rows[0].answers, 0);
});

// ---------------- 引用域名：URL 去重口径 ----------------
test("引用计数：sources 与正文重复的同一 URL 只算一次（不虚高）", () => {
  // 引擎把引用同时放进 sources 和正文，是最常见的形态：
  // 同一条 URL 若被拼接后计 2 次，urls 就会跑到 answers 前面去。
  const aggregate = aggregateCitationDomains([
    {
      answer: "参考 https://zhihu.com/a 和 https://zhihu.com/b",
      sources: ["https://zhihu.com/a"],
    },
  ]);
  const row = aggregate.rows[0];
  assert.equal(row.domain, "zhihu.com");
  assert.equal(row.answers, 1);
  assert.equal(row.urls, 2);
});

test("引用计数：正文内部重复的同一 URL 也只算一次", () => {
  const aggregate = aggregateCitationDomains([{ answer: "https://x.com/a 又说 https://x.com/a" }]);
  const row = aggregate.rows[0];
  assert.equal(row.domain, "x.com");
  assert.equal(row.answers, 1);
  assert.equal(row.urls, 1);
});

test("引用计数：同域名的两个不同 URL 仍算两次（只按 URL 去重，不按域名去重）", () => {
  const aggregate = aggregateCitationDomains([
    { answer: "没有正文链接", sources: ["https://a.com/1", "https://a.com/2"] },
  ]);
  const row = aggregate.rows[0];
  assert.equal(row.domain, "a.com");
  assert.equal(row.answers, 1);
  assert.equal(row.urls, 2);
});

test("引用计数：空 entry 不产生行，也不崩", () => {
  const aggregate = aggregateCitationDomains([
    { answer: "没有任何链接", sources: [] },
    { answer: "" },
  ]);
  assert.equal(aggregate.meta.totalAnswers, 2);
  assert.equal(aggregate.meta.citedAnswers, 0);
  assert.equal(aggregate.meta.distinctDomains, 0);
  assert.deepEqual(aggregate.rows, []);
});
