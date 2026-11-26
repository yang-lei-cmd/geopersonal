import { test, mock } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

// 指向临时数据目录，避免污染真实 data/
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "geo-api-submit-"));
process.env.GEO_DATA_DIR = tmp;
process.env.GEO_PROJECT_ROOT = "E:/geo/geo-app";
process.env.GEO_SUBMIT_RATE_MAX = "5";
process.env.GEO_TRUST_PROXY = "true";
process.env.NODE_ENV = "development";
// 阻止队列实际扫描（避免 live 模式下调用真实模型 API）
process.env.REDIS_URL = "redis://localhost:6379";

test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** 构造最小化的请求对象，只暴露 route handler 用到的接口 */
function makeRequest(
  body: unknown,
  extraHeaders: Record<string, string> = {}
): { headers: { get: (name: string) => string | null }; json: () => Promise<unknown> } {
  const bodyStr = typeof body === "string" ? body : JSON.stringify(body ?? {});
  const headers: Record<string, string> = { ...extraHeaders };
  return {
    headers: {
      get: (name: string) => {
        const l = name.toLowerCase();
        if (l === "content-length") return String(Buffer.byteLength(bodyStr));
        if (l === "content-type") return headers["content-type"] ?? "application/json";
        return headers[l] ?? null;
      },
    } as unknown as { get: (name: string) => string | null },
    json: async () => {
      if (typeof body === "string") throw new Error("invalid json");
      return body;
    },
  };
}

const { POST } = await import("../app/api/submit/route.ts");

const validBody = { brandName: "测试品牌", officialSite: "https://example.com", phone: "13800138000" };

test("合法请求返回 200 + 16 位 hex jobId", async () => {
  const req = makeRequest(validBody, { "x-real-ip": "1.1.1.1" });
  const res = await POST(req as never);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.match(data.jobId, /^[a-f0-9]{16}$/);
});

test("缺少 brandName 返回 400", async () => {
  const req = makeRequest({ officialSite: "https://example.com", phone: "13800138000" }, { "x-real-ip": "1.1.1.2" });
  const res = await POST(req as never);
  assert.equal(res.status, 400);
});

test("缺少 phone 返回 400", async () => {
  const req = makeRequest({ brandName: "测试品牌", officialSite: "https://example.com" }, { "x-real-ip": "1.1.1.3" });
  const res = await POST(req as never);
  assert.equal(res.status, 400);
});

test("phone 非 11 位数字返回 400", async () => {
  for (const phone of ["1380013800", "138001380000", "abc123defgh", "138-001-380-00", ""]) {
    const req = makeRequest({ ...validBody, phone }, { "x-real-ip": "1.1.1.4" });
    const res = await POST(req as never);
    assert.equal(res.status, 400, `phone=${phone}`);
  }
});

test("officialSite 非 http(s) 返回 400", async () => {
  for (const site of ["ftp://example.com", "javascript:alert(1)", "not-a-url", "//host"]) {
    const req = makeRequest({ ...validBody, officialSite: site }, { "x-real-ip": "1.1.1.5" });
    const res = await POST(req as never);
    assert.equal(res.status, 400, `site=${site}`);
  }
});

test("content-type 非 application/json 返回 415", async () => {
  const req = makeRequest(validBody, { "x-real-ip": "1.1.1.6", "content-type": "text/plain" });
  const res = await POST(req as never);
  assert.equal(res.status, 415);
});

test("body > 16KB 返回 413", async () => {
  const big = { brandName: "a".repeat(200), officialSite: "", phone: "13800138000" };
  const req = makeRequest(big, { "x-real-ip": "1.1.1.7" });
  // 覆写 content-length 为 >16KB
  const { headers, json } = req;
  const fakeReq = {
    headers: {
      get: (name: string) => {
        if (name.toLowerCase() === "content-length") return "200000";
        return headers.get(name);
      },
    } as never,
    json,
  };
  const res = await POST(fakeReq as never);
  assert.equal(res.status, 413);
});

test("短时间内超过限流次数返回 429", async () => {
  const ip = "1.1.1.9";
  // RATE_MAX=5，先连续成功 5 次
  for (let i = 0; i < 5; i++) {
    const req = makeRequest({ ...validBody, brandName: `品牌${i}` }, { "x-real-ip": ip });
    const res = await POST(req as never);
    assert.equal(res.status, 200, `第${i + 1}次提交应成功`);
  }
  // 第 6 次应被限流
  const req = makeRequest(validBody, { "x-real-ip": ip });
  const res = await POST(req as never);
  assert.equal(res.status, 429);
  assert.equal(res.headers.get("Retry-After"), "600");
});

test("非法 JSON 体返回 400", async () => {
  const req = {
    headers: {
      get: (name: string) => {
        if (name.toLowerCase() === "content-length") return "10";
        if (name.toLowerCase() === "content-type") return "application/json";
        return null;
      },
    } as never,
    json: async () => { throw new Error("invalid json"); },
  };
  const res = await POST(req as never);
  assert.equal(res.status, 400);
});
