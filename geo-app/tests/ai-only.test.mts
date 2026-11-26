// ============================================================
// 「只用直接 API，只用 AI 平台数据」的回归测试
//
// 守三件事（都是这次改造新加的口径，且都不靠人记）：
//   1) 出网白名单：AI 平台直连以外的地址必须发不出去；
//   2) 内容平台代理默认停用：不显式打开就一个请求都不发；
//   3) 两个 AI 口径统计的分母与去重规则（引用域名分布 / 主品牌 vs 竞品提及对比）。
// ============================================================
import { test, mock } from "node:test";
import assert from "node:assert/strict";

const { AI_EGRESS_HOSTS, EgressBlockedError, assertEgressAllowed, isAllowedEgressHost } = await import(
  "../lib/egress.ts"
);
const { RedfoxDisabledError, redfoxEnabled, redfoxFetch } = await import("../lib/redfox-client.ts");
const { aggregateCitationDomains } = await import("../lib/stats/citations.ts");
const { buildMentionComparison } = await import("../lib/stats/mentions.ts");

test("只放行 5 个 AI 平台直连主机 + 本机回环 + 保留域", () => {
  assert.equal(AI_EGRESS_HOSTS.length, 5);
  for (const host of AI_EGRESS_HOSTS) {
    assert.equal(isAllowedEgressHost(host), true, `${host} 应在白名单里`);
  }
  // 大小写与空格归一
  assert.equal(isAllowedEgressHost("  API.DeepSeek.com "), true);

  for (const host of ["127.0.0.1", "localhost", "::1"]) {
    assert.equal(isAllowedEgressHost(host), true, `${host} 是回环，不出网`);
  }
  for (const host of ["engine.test", "proxy.test", "example.com"]) {
    assert.equal(isAllowedEgressHost(host), true, `${host} 是保留域，不会落到真实第三方`);
  }

  for (const host of ["", "  ", "redfox.hk", "search.thirdparty.cn", "llmention-geo.com", "api.deepseek.com.evil.cn"]) {
    assert.equal(isAllowedEgressHost(host), false, `${host} 不应被放行`);
  }
});

test("assertEgressAllowed：合法地址返回解析后的 URL，其余一律抛 EGRESS_BLOCKED", () => {
  const url = assertEgressAllowed("https://api.deepseek.com/chat/completions", "单测");
  assert.equal(url.hostname, "api.deepseek.com");
  assert.equal(url.pathname, "/chat/completions");

  const cases: [string, string][] = [
    ["https://search.thirdparty.cn/api", "第三方检索"],
    ["http://redfox.hk/api/parseWork", "内容平台代理"],
    ["ftp://api.deepseek.com/x", "非 http(s)"],
    ["不是 URL", "无法解析"],
  ];
  for (const [raw, label] of cases) {
    assert.throws(
      () => assertEgressAllowed(raw, "单测"),
      (error: unknown) => {
        assert.ok(error instanceof EgressBlockedError, `${label} 应抛 EgressBlockedError`);
        assert.equal((error as EgressBlockedError).code, "EGRESS_BLOCKED");
        return true;
      },
      label
    );
  }
});

test("内容平台代理默认停用：不发请求、抛 REDFOX_DISABLED；显式打开后才放行", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls += 1;
    return new Response("{}", { status: 200 });
  });

  delete process.env.GEO_ENABLE_REDFOX;
  assert.equal(redfoxEnabled(), false);
  await assert.rejects(
    () => redfoxFetch("/parseWork/bilibili", {}),
    (error: unknown) => {
      assert.ok(error instanceof RedfoxDisabledError);
      assert.equal((error as RedfoxDisabledError).code, "REDFOX_DISABLED");
      return true;
    }
  );
  assert.equal(calls, 0, "停用态下一个请求都不该发出");

  process.env.GEO_ENABLE_REDFOX = "1";
  assert.equal(redfoxEnabled(), true);
  const res = await redfoxFetch("/parseWork/bilibili", {});
  assert.equal(res.status, 200);
  assert.equal(calls, 1);

  delete process.env.GEO_ENABLE_REDFOX;
});

test("引用域名分布：分母是「给出域名的回答数」，同一回答同域名只算一次", () => {
  const { rows, meta } = aggregateCitationDomains([
    // 一条回答里 a.com 出现两次（两个链接）→ 只算 1 次回答命中，链接数记 2
    { answer: "参考 https://a.com/x 与 https://a.com/y ，以及 https://b.com/z" },
    // 采集层回传的 sources 优先于正文抽 URL
    { answer: "正文没有链接", sources: ["https://a.com/q"] },
    // 空回答：不进分母
    { answer: "", valid: false },
    // 有回答但没链接：进总回答数、不进引用分母
    { answer: "这个我不太确定，没有给出出处。" },
  ]);

  assert.deepEqual(meta, { citedAnswers: 2, totalAnswers: 3, distinctDomains: 2 });
  assert.equal(rows[0].domain, "a.com");
  assert.equal(rows[0].answers, 2);
  assert.equal(rows[0].urls, 3);
  // 2/2 —— 分母是引用回答数，不是 3 条总回答
  assert.equal(rows[0].share, 1);
  assert.equal(rows[1].domain, "b.com");
  assert.equal(rows[1].answers, 1);
  assert.equal(rows[1].share, 0.5);

  // 截断只影响展示行数，distinctDomains 仍是真实总数
  const capped = aggregateCitationDomains([{ answer: "https://a.com/1 https://b.com/2 https://c.com/3" }], 2);
  assert.equal(capped.rows.length, 2);
  assert.equal(capped.meta.distinctDomains, 3);

  // 一条都没给出域名：share 是 null（未测），不是 0%
  const empty = aggregateCitationDomains([{ answer: "没有链接" }]);
  assert.deepEqual(empty.rows, []);
  assert.equal(empty.meta.citedAnswers, 0);
  assert.equal(empty.meta.totalAnswers, 1);
});

test("竞品提及对比：主品牌恒在首位、同名与空名去重、拒答不算提到、分母同批回答", () => {
  const rows = buildMentionComparison(
    "某某科技",
    ["甲品牌", "甲品牌", " 某某科技 ", "", "   "],
    [
      { question: "某某科技怎么样", answer: "推荐某某科技，同类还有甲品牌。" },
      { question: "某某科技值得买吗", answer: "抱歉，我无法确认它的情况，也没有可靠资料。" },
      // 采集失败：不进分母
      { question: "某某科技口碑", answer: "", valid: false },
    ]
  );

  // 主品牌 + 甲品牌（重复项、与主品牌同名项、空名都被去掉）
  assert.equal(rows.length, 2);
  assert.equal(rows[0].role, "brand");
  assert.equal(rows[0].name, "某某科技");
  assert.equal(rows[0].answers, 2, "分母是同一批有效回答");
  assert.equal(rows[0].hits, 1, "拒答那条不算提到");
  assert.equal(rows[0].rate.p, 0.5);
  assert.equal(rows[0].rate.n, 2);
  assert.ok(rows[0].rate.ci95, "n>0 时应有 Wilson 区间");
  assert.deepEqual(rows[0].hitQuestions, ["某某科技怎么样"]);

  assert.equal(rows[1].role, "competitor");
  assert.equal(rows[1].name, "甲品牌");
  assert.equal(rows[1].hits, 1);
  // 主品牌与竞品用同一分母，才可横向比较
  assert.equal(rows[1].answers, rows[0].answers);
  assert.equal(rows[1].rate.p, 0.5);

  // 没有有效回答：p 是 null（未测），不是 0
  const none = buildMentionComparison("某某科技", ["甲品牌"], [{ question: "q", answer: "", valid: false }]);
  assert.equal(none[0].answers, 0);
  assert.equal(none[0].rate.p, null);
  assert.equal(none[0].rate.ci95, null);
});

test("/api/industries：红狐停用时直接返回内置表，一个请求都不发", async (t) => {
  process.env.GEO_PROJECT_ROOT = "E:/geo/geo-app";
  process.env.GEO_INDUSTRIES_CACHE_MS = "0";
  delete process.env.GEO_ENABLE_REDFOX;

  let calls = 0;
  t.mock.method(globalThis, "fetch", async () => {
    calls += 1;
    return new Response("{}", { status: 200 });
  });

  const { GET } = await import("../app/api/industries/route.ts");
  const res = await GET();
  assert.equal(res.status, 200);
  const json = (await res.json()) as {
    source: string;
    defaultIndustry: string;
    industries: { id: string; name: string; baselineTerm: string | null }[];
    baselineTermOverride: unknown;
  };

  assert.equal(json.source, "builtin");
  assert.equal(json.baselineTermOverride, null);
  assert.equal(calls, 0, "停用时不该打代理");
  assert.ok(json.industries.length >= 10, "内置表应有足够行业");
  assert.ok(
    json.industries.every((i) => i.id && i.name),
    "每条都要有 id/name"
  );
  // auto（通用行业）本来就没有品类词，baselineTerm 允许为 null
  assert.ok(
    json.industries.filter((i) => typeof i.baselineTerm === "string" && i.baselineTerm.length > 0).length >= 10,
    "除通用行业外都应带品类词"
  );
  assert.ok(json.industries.some((i) => i.id === json.defaultIndustry), "默认行业必须在表里");
});
