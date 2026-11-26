import { test, mock } from "node:test";
import assert from "node:assert/strict";

process.env.GEO_PROJECT_ROOT = "E:/geo/geo-app";
process.env.GEO_INDUSTRIES_CACHE_MS = "0"; // 关闭模块级缓存，保证每个用例独立命中自己的 mock
// 行业表默认走内置表、不出网；本文件测的正是「代理可用 / 不可达 / 脏数据」这条保留链路，显式打开
process.env.GEO_ENABLE_REDFOX = "1";

/** 最小化 NextRequest：route handler 只读取 res.ok / res.json */
function makeRequest(
  body: unknown,
  extraHeaders: Record<string, string> = {}
): { headers: { get: (name: string) => string | null }; json: () => Promise<unknown> } {
  const bodyStr = JSON.stringify(body ?? {});
  const headers: Record<string, string> = { ...extraHeaders };
  return {
    headers: {
      get: (name: string) => headers[name.toLowerCase()] ?? null,
    } as unknown as { get: (name: string) => string | null },
    json: async () => body,
  };
}

/** 代理 mock：redfoxFetch 被拦截，返回指定的 Response */
function proxyMock(status: number, jsonBody: unknown, headers: Record<string, string> = {}) {
  mock.method(globalThis, "fetch", async (_url: string | URL, _init: RequestInit = {}) => {
    return new Response(JSON.stringify(jsonBody), {
      status,
      headers: { "content-type": "application/json", ...headers },
    });
  });
}

const { GET } = await import("../app/api/industries/route.ts");

function isIndustryOption(it: unknown): it is { id: string; name: string; baselineTerm: string | null } {
  return (
    !!it &&
    typeof it === "object" &&
    typeof (it as Record<string, unknown>).id === "string" &&
    typeof (it as Record<string, unknown>).name === "string" &&
    (it as Record<string, unknown>).baselineTerm !== undefined
  );
}

test("返回 200，包含 defaultIndustry 与 industries 数组，每条含 id/name/baselineTerm", async () => {
  proxyMock(200, {
    defaultIndustry: "auto-mobile",
    industries: [
      { id: "auto-mobile", name: "汽车 / 新能源车", baselineTerm: "汽车", description: null, keywordCount: 2 },
      { id: "beauty", name: "美妆 / 护肤", baselineTerm: "护肤", description: null, keywordCount: 3 },
    ],
  });
  const res = await GET();
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.source, "proxy");
  assert.equal(data.defaultIndustry, "auto-mobile");
  assert.ok(Array.isArray(data.industries) && data.industries.length > 0);
  for (const it of data.industries) {
    assert.ok(isIndustryOption(it), `条目不完整: ${JSON.stringify(it)}`);
  }
});

test("代理不可达时回退 fallback 列表（返回 200 + allowIndustry id/name/baselineTerm）", async () => {
  mock.method(globalThis, "fetch", async () => {
    throw new Error("proxy unreachable");
  });
  const res = await GET();
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.source, "fallback");
  assert.equal(data.defaultIndustry, "auto");
  assert.ok(Array.isArray(data.industries) && data.industries.length > 0);
  for (const it of data.industries) {
    assert.ok(isIndustryOption(it));
    assert.ok(typeof it.id === "string" && it.id.length > 0);
    assert.ok(typeof it.name === "string" && it.name.trim().length > 0);
    assert.ok(it.baselineTerm === null || typeof it.baselineTerm === "string");
  }
});

test("代理返回空 industries 时回退 fallback（不信任代理脏数据）", async () => {
  proxyMock(200, { defaultIndustry: "bad", industries: [] });
  const res = await GET();
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.source, "fallback");
  assert.ok(data.industries.length > 0);
});

test("代理返回 4xx/5xx 时回退 fallback", async () => {
  proxyMock(502, { error: "bad gateway" });
  const res = await GET();
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.source, "fallback");
});
