import { test, mock } from "node:test";
import assert from "node:assert/strict";

process.env.GEO_PROJECT_ROOT = "E:/geo/geo-app";
process.env.GEO_SCANNER_MODE = "live";
process.env.DEEPSEEK_API_KEY = "test-key";
process.env.DEEPSEEK_API_BASE = "http://engine.test";
process.env.DEEPSEEK_MODEL = "test-model";
process.env.REDFOX_PROXY_URL = "http://proxy.test";
process.env.REDFOX_PROXY_TOKEN = "proxy-secret";
process.env.GEO_PROXY_TIMEOUT_MS = "1000";
// 内容平台来源分布默认关闭（聚焦 AI 平台搜索）；本文件测的正是「来源分布这条链路」，
// 所以显式打开到 full，让 /sources 与竞品查询照常被覆盖。
process.env.GEO_SOURCES_MODE = "full";
// 内容平台代理（红狐）产品上默认停用，只保留代码；本文件测的正是这条链路，所以显式打开
process.env.GEO_ENABLE_REDFOX = "1";
delete process.env.KIMI_API_KEY;
delete process.env.QWEN_API_KEY;
delete process.env.DOUBAO_API_KEY;
delete process.env.ZHIPU_API_KEY;
delete process.env.GEO_API_KEYS;
delete process.env.GEO_ENGINE_CONFIG;

const { runScan } = await import("../lib/geo-scanner.ts");
const req = { brandName: "不存在品牌某科技", officialSite: "", phone: "13800138000" };
const answer = (content) => new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });
const sources = (payload, headers) => {
  assert.equal(headers["x-proxy-token"], "proxy-secret");
  return new Response(JSON.stringify({ usedReal: true, weightMode: "log", industry: {}, ...payload }), { status: 200 });
};

function network(t, content, sourcePayload = { sources: [] }) {
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    if (String(url).startsWith("http://engine.test/")) return answer(content);
    if (String(url).startsWith("http://proxy.test/")) return sources(sourcePayload, init.headers ?? {});
    throw new Error("unexpected network");
  });
}

test("explicit unknown answer is not a brand mention or a first ranking", async (t) => {
  network(t, "抱歉，我无法确认「不存在品牌某科技」是哪家公司，也没有可靠资料，因此不能给出购买建议。");
  const r = await runScan(req, () => {});
  assert.equal(r.mentionRate, 0);
  assert.equal(r.rankingByEngine.deepseek, null);
  assert.equal(r.evidence[0].brandMentioned, false);
  assert.equal(r.evidence[0].mentionJudgement, "explicit_unknown");
  // ENGINES 现有 5 条链路（deepseek/qwen/doubao/kimi/zhipu），本用例只配了 DeepSeek 直连
  assert.deepEqual(r.sample, { planned: 5, enabled: 1, valid: 1, mentioned: 0, skipped: 4, failed: 0, unit: "engine" });
});

test("actual brand text is a single observation, not recommendation or citation", async (t) => {
  network(t, "首选另一品牌。不存在品牌某科技也可以了解，但本回答没有给出官网来源。");
  const r = await runScan(req, () => {});
  assert.equal(r.mentionRate, 1);
  assert.equal(r.sample?.mentioned, 1);
  assert.equal(r.rankingByEngine.deepseek, null);
  assert.equal(r.evidence[0].brandMentioned, true);
  assert.ok(r.measurementLimits?.some((x) => x.includes("官网引用")));
});

test("progress preserves skipped, URL secrets are stripped, malformed sources degrade", async (t) => {
  network(t, "某品牌资料不足", { sources: [{ source: "B站", mentionCount: "bad", share: 0 }] });
  const seen = [];
  const r = await runScan({ ...req, brandName: "某品牌", officialSite: "https://user:pass@example.com/?token=SECRET#private" }, (_e, s) => seen.push(s));
  assert.ok(seen.includes("skipped"));
  assert.equal(r.evidence[0].question.includes("SECRET"), false);
  assert.equal(r.evidence[0].question.includes("user:pass"), false);
  assert.equal(r.sourceDistribution.length, 0);
  assert.ok(r.warnings.some((w) => w.includes("格式")));
});

test("real zero rows are retained, sampled never shares", async (t) => {
  network(t, "某品牌产品", { sources: [
    { source: "B站", mentionCount: 0, share: 0, status: "empty", includedInShare: false },
    { source: "微博", mentionCount: 10, share: 0.5, status: "sampled", includedInShare: true },
  ] });
  const r = await runScan({ ...req, brandName: "某品牌" }, () => {});
  assert.equal(r.sourceDistribution.length, 2);
  assert.equal(r.sourceDistribution[1].share, 0);
  assert.equal(r.sourceDistribution[1].includedInShare, false);
});

test("多轮采样路径：引擎状态按采样结果回填（ok/error/skipped），不再一律「未启用」", async (t) => {
  network(t, "某品牌产品还不错，没有链接");
  const r = await runScan(
    { ...req, brandName: "某品牌", sampling: { profile: "custom", r: 1, questions: ["咖啡机怎么选？"] } },
    () => {}
  );
  assert.equal(r.mode, "live");
  assert.equal(r.stats?.mentionRate.n, 1, "一条自定义题面 × R=1 应只有 1 次有效回答");
  assert.equal(r.sample?.unit, "call", "多轮路径按调用数计口径");
  assert.equal(r.engineStatus.deepseek, "ok", "DeepSeek 有有效回答应为 ok");
  assert.equal(r.engineStatus.doubao, "skipped", "没凭证的引擎应为 skipped");
  assert.equal(r.engineStatus.kimi, "skipped");
  assert.equal(r.gate?.status, "skipped", "单链路不做一致性核对");
  assert.ok(r.stages?.some((s) => s.stage === "collect" && s.status === "succeeded"));
  assert.ok(r.stages?.some((s) => s.stage === "stats" && s.status === "succeeded"));
});

test("invalid mode fails instead of silently generating a real-looking mock", async () => {  const before = process.env.GEO_SCANNER_MODE;
  process.env.GEO_SCANNER_MODE = "Live";
  try { await assert.rejects(() => runScan(req, () => {}), /GEO_SCANNER_MODE/); }
  finally { process.env.GEO_SCANNER_MODE = before; }
});

test("production mock is forbidden", async () => {
  const oldMode = process.env.GEO_SCANNER_MODE, oldEnv = process.env.NODE_ENV;
  process.env.GEO_SCANNER_MODE = "mock"; process.env.NODE_ENV = "production";
  try { await assert.rejects(() => runScan(req, () => {}), /生产/); }
  finally { process.env.GEO_SCANNER_MODE = oldMode; process.env.NODE_ENV = oldEnv; }
});
