// ============================================================
// lib/stats/jaccard.ts 单测：host 归一化 + 集合相似度
//
// 基准值来自 .spec-workflow/geo-app-quality/sop-pipeline-design.md §6.3：
//   {a.com,b.com} vs {b.com,c.com} → 1/3；两者皆空 → null；完全相同 → 1。
// 关键语义：null = 没测到，0 = 有引用但完全不同，两者不可混。
// ============================================================
import { test } from "node:test";
import assert from "node:assert/strict";

const { hostOf, domainSet, jaccard } = await import("../lib/stats/jaccard.ts");

test("基准 8：{a.com,b.com} vs {b.com,c.com} → 1/3", () => {
  const value = jaccard(new Set(["a.com", "b.com"]), new Set(["b.com", "c.com"]));
  assert.ok(value !== null, "非空并集不应返回 null");
  assert.ok(Math.abs(value - 1 / 3) < 1e-12, `期望 1/3，实际 ${String(value)}`);
});

test("基准 9：相同集合→1，完全不相交→0，任一侧为空→null（不可比）", () => {
  assert.equal(jaccard(new Set(["a.com", "b.com"]), new Set(["a.com", "b.com"])), 1);
  assert.equal(jaccard(new Set(["a.com", "b.com"]), new Set(["c.com", "d.com"])), 0);

  // 两边都空 = 没测到，必须是 null 而不是 0
  assert.equal(jaccard(new Set<string>(), new Set<string>()), null);
  assert.equal(jaccard([], []), null);

  // 一边空 = 这一侧没给出引用 → 也是「不可比」，不是 0。
  // 0 保留给「两侧都给了引用、但完全不重合」，否则纯生成链路会被判成「不一致」。
  assert.equal(jaccard(new Set(["a.com"]), new Set<string>()), null);
  assert.equal(jaccard(new Set<string>(), new Set(["a.com"])), null);
});

test("基准 10：重复元素不影响结果（数组里有重复项）", () => {
  const value = jaccard(["a.com", "b.com", "b.com", "a.com"], ["b.com", "c.com", "c.com"]);
  assert.ok(value !== null);
  assert.ok(Math.abs(value - 1 / 3) < 1e-12, `期望 1/3，实际 ${String(value)}`);

  // 相同集合带大量重复 → 仍是 1
  assert.equal(jaccard(["a.com", "a.com", "a.com"], ["a.com"]), 1);
});

test("返回值是原始浮点，不做四舍五入", () => {
  // |A|=1, |B|=3, 交集=1 → 1/3 = 0.3333333333333333，不能被截成 0.3333
  const value = jaccard(new Set(["a.com"]), new Set(["a.com", "b.com", "c.com"]));
  assert.ok(value !== null);
  assert.notEqual(value, 0.3333);
  assert.equal(value, 1 / 3);

  // 1/7 这类无限小数同样保持原样
  assert.equal(jaccard(["a.com"], ["a.com", "b", "c", "d", "e", "f", "g"]), 1 / 7);
});

test("基准 11：hostOf 归一化——小写/去端口/去 www./去结尾点/非法返回 null", () => {
  assert.equal(hostOf("https://www.Example.com:443/path?q=1"), "example.com");
  assert.equal(hostOf("http://sub.example.com."), "sub.example.com");
  assert.equal(hostOf("not a url"), null);
  assert.equal(hostOf("ftp://x.com/a"), null);

  // 补充边界
  assert.equal(hostOf("https://EXAMPLE.COM/"), "example.com");
  assert.equal(hostOf("http://example.com:8080/a/b#frag"), "example.com");
  assert.equal(hostOf("https://www.www.example.com/"), "www.example.com", "只去一层 www.");
  assert.equal(hostOf(""), null);
  assert.equal(hostOf("example.com/path"), null, "裸域名不算可解析 URL");
  assert.equal(hostOf("javascript:alert(1)"), null);
});

test("基准 12：domainSet 去重并保序，丢弃非法项", () => {
  const domains = domainSet([
    "https://www.Brand.com/a",
    "not a url",
    "https://brand.com/b",
    "http://news.site.org:8080/x",
    "ftp://skip.me/a",
    "https://sub.brand.com.",
    "http://BRAND.COM",
  ]);

  assert.deepEqual(domains, ["brand.com", "news.site.org", "sub.brand.com"]);
});

test("端到端：URL 列表先 domainSet 再 jaccard，口径打通", () => {
  const chainA = [
    "https://www.zhihu.com/question/1",
    "https://baijiahao.baidu.com/s?id=1",
    "https://zhihu.com/question/2",
    "not a url",
  ];
  const chainB = [
    "http://baijiahao.baidu.com/s?id=9",
    "https://36kr.com/p/1",
  ];

  const a = domainSet(chainA);
  const b = domainSet(chainB);

  assert.deepEqual(a, ["zhihu.com", "baijiahao.baidu.com"]);
  assert.deepEqual(b, ["baijiahao.baidu.com", "36kr.com"]);

  const value = jaccard(a, b);
  assert.ok(value !== null);
  assert.ok(Math.abs(value - 1 / 3) < 1e-12, `期望 1/3，实际 ${String(value)}`);

  // 两条链路都只有非法 URL → 两边都空 → null（闸口应判 skipped）
  assert.deepEqual(domainSet(["not a url", "ftp://x.com"]), []);
  assert.equal(jaccard(domainSet(["not a url"]), domainSet([])), null);

  // domainSet 的返回值可直接作为 jaccard 入参，重复调用结果稳定
  assert.equal(jaccard(a, b), value);
});
