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
// 竞品查询依赖内容平台来源分布；本文件测的就是这条链路，显式打开到 full（默认 off=省钱）
process.env.GEO_SOURCES_MODE = "full";
// 内容平台代理（红狐）产品上默认停用，只保留代码；本文件覆盖的正是这段保留代码，所以显式打开
process.env.GEO_ENABLE_REDFOX = "1";
delete process.env.KIMI_API_KEY;
delete process.env.QWEN_API_KEY;
delete process.env.DOUBAO_API_KEY;
delete process.env.ZHIPU_API_KEY;
delete process.env.GEO_API_KEYS;
delete process.env.GEO_ENGINE_CONFIG;

const { runScan } = await import("../lib/geo-scanner.ts");

const answer = (content: string) =>
  new Response(JSON.stringify({ choices: [{ message: { content } }] }), { status: 200 });

/** 拦截 fetch：engine.test 走引擎回答，proxy.test 走 /sources，其它抛异常。 */
function installNetwork(t, engineContent: string, proxyHandler: (url: string, headers: Headers) => Response) {
  t.mock.method(globalThis, "fetch", async (url, init = {}) => {
    const u = String(url);
    if (u.startsWith("http://engine.test/")) return answer(engineContent);
    if (u.startsWith("http://proxy.test/")) return proxyHandler(u, init.headers ?? {});
    throw new Error("unexpected network: " + u);
  });
}

const baseReq = { brandName: "主品牌某科技", officialSite: "", phone: "13800138000" };

test("竞品查询成功：条目构造与 share 归一，主品牌不受影响", async (t) => {
  installNetwork(t, "主品牌某科技表现不错", (u, headers) => {
    assert.equal(headers["x-proxy-token"], "proxy-secret");
    assert.ok(u.includes("/sources?"), "应请求 /sources");
    assert.ok(u.includes("brand="), "应携带 brand 参数");
    return new Response(
      JSON.stringify({
        usedReal: true,
        weightMode: "log",
        sources: [
          { source: "B站", mentionCount: 10, share: 0.2, status: "ok", includedInShare: true },
          { source: "抖音", mentionCount: 20, share: 0.3, status: "ok", includedInShare: true },
          { source: "小红书", mentionCount: 0, share: 0, status: "empty", includedInShare: false },
        ],
      }),
      { status: 200 }
    );
  });

  const r = await runScan({ ...baseReq, competitors: ["竞品A"] }, () => {});

  assert.equal(r.mentionRate, 1, "主品牌 mentionRate 应为 1");
  assert.equal(r.competitors.length, 1);
  const c = r.competitors[0];
  assert.equal(c.name, "竞品A");
  assert.equal(c.status, "ok");
  assert.equal(c.totalMentions, 30, "总提及数应为 10 + 20 + 0");
  const bySource = Object.fromEntries(c.rows.map((s) => [s.source, s]));
  assert.equal(bySource["B站"].share, 0.4, "B站 share 归一后应为 0.4 (0.2 / 0.5)");
  assert.equal(bySource["抖音"].share, 0.6, "抖音 share 归一后应为 0.6 (0.3 / 0.5)");
  assert.equal(bySource["小红书"].share, 0, "empty 平台 share 应保持 0");
  assert.ok(!r.warnings.some((w) => w.includes("竞品")), "竞品成功时不应有竞品失败警告");
});

test("竞品查询 HTTP 失败：降级为 error，不中断主品牌，记入 warnings", async (t) => {
  installNetwork(t, "主品牌某科技", () => {
    return new Response(JSON.stringify({ usedReal: false, sources: [] }), { status: 503 });
  });

  const r = await runScan({ ...baseReq, competitors: ["竞品B"] }, () => {});

  assert.equal(r.mentionRate, 1, "主品牌 mentionRate 应仍为 1（未被竞品失败中断）");
  assert.equal(r.competitors.length, 1);
  const c = r.competitors[0];
  assert.equal(c.name, "竞品B");
  assert.equal(c.status, "error");
  assert.ok(c.error, "应有失败原因");
  assert.equal(c.rows.length, 0);
  assert.ok(r.warnings.some((w) => w.includes("竞品「竞品B」")), "应记入竞品失败警告");
});

test("竞品代理抛异常（不可达）：降级为 error，主品牌正常", async (t) => {
  installNetwork(t, "主品牌某科技", () => {
    throw new Error("ECONNREFUSED");
  });

  const r = await runScan({ ...baseReq, competitors: ["竞品C"] }, () => {});

  assert.equal(r.mentionRate, 1);
  const c = r.competitors[0];
  assert.equal(c.status, "error");
  assert.ok(c.error);
  assert.equal(c.totalMentions, 0);
});

test("多个竞品并发：各自 share 归一，单个失败不影响其它竞品与主品牌", async (t) => {
  const compCalls: string[] = [];
  installNetwork(t, "主品牌某科技", (u) => {
    const m = u.match(/[?&]brand=([^&]*)/);
    const brand = m ? decodeURIComponent(m[1]) : "";
    if (brand === "竞品D" || brand === "竞品E") compCalls.push(brand);
    if (brand === "竞品D") {
      return new Response(
        JSON.stringify({
          usedReal: true,
          sources: [
            { source: "B站", mentionCount: 5, share: 0.1, status: "ok", includedInShare: true },
            { source: "微博", mentionCount: 5, share: 0.1, status: "ok", includedInShare: true },
          ],
        }),
        { status: 200 }
      );
    }
    // 竞品E 返回 500
    return new Response(JSON.stringify({ usedReal: false, sources: [] }), { status: 500 });
  });

  const r = await runScan({ ...baseReq, competitors: ["竞品D", "竞品E"] }, () => {});

  assert.deepEqual(compCalls.sort(), ["竞品D", "竞品E"], "两个竞品均应被查询（主品牌不算）");
  assert.equal(r.mentionRate, 1, "主品牌不应受影响");

  const okComp = r.competitors.find((c) => c.name === "竞品D");
  assert.ok(okComp, "竞品D 应存在");
  assert.equal(okComp.status, "ok");
  const bySource = Object.fromEntries(okComp.rows.map((s) => [s.source, s]));
  // okSum = 0.2，归一后 B站=0.5, 微博=0.5
  assert.equal(bySource["B站"].share, 0.5);
  assert.equal(bySource["微博"].share, 0.5);

  const errComp = r.competitors.find((c) => c.name === "竞品E");
  assert.ok(errComp, "竞品E 应存在（降级条目）");
  assert.equal(errComp.status, "error");
  assert.ok(errComp.error);
});

test("未提交竞品时：competitors 为空数组，主品牌正常", async (t) => {
  installNetwork(t, "主品牌某科技", () => {
    throw new Error("不应被调用");
  });

  const r = await runScan(baseReq, () => {});

  assert.equal(r.mentionRate, 1);
  assert.deepEqual(r.competitors, []);
});
