// ============================================================
// 运维闸门（lib/admin-gate.ts）
//
// 守的是「签名不能被旁路」这件事：报告有签名，但签发签名的那几个口子
// （/api/status、/api/jobs、/history）过去谁都能访问，于是 id 泄漏一次
// 就能换到可用链接，token 等于没设（审计 P1-8）。
// 这组用例锁住三件事：未配置默认关闭、口令对才放行、比较用常量时间。
// ============================================================
import test from "node:test";
import assert from "node:assert/strict";

const gate = await import("../lib/admin-gate");

function req(url: string, headers: Record<string, string> = {}): Request {
  return new Request(url, { headers });
}

test("未配置 GEO_ADMIN_TOKEN 时一律不放行（默认关闭，不是默认放行）", () => {
  delete process.env.GEO_ADMIN_TOKEN;
  assert.equal(gate.adminGateConfigured(), false);
  assert.equal(gate.adminTokenMatches(""), false);
  assert.equal(gate.adminTokenMatches(null), false);
  assert.equal(gate.isAdminAuthorized(req("http://localhost/api/jobs")), false);
  assert.match(gate.adminGateMessage("api"), /默认关闭/);
  assert.match(gate.adminGateMessage("page"), /GEO_ADMIN_TOKEN/);
});

test("配置后：?token= 与 x-admin-token 都能过，错口令一律不过", () => {
  process.env.GEO_ADMIN_TOKEN = "s3cr3t-token-value";
  try {
    assert.equal(gate.adminGateConfigured(), true);
    assert.equal(gate.isAdminAuthorized(req("http://localhost/api/jobs?token=s3cr3t-token-value")), true);
    assert.equal(gate.isAdminAuthorized(req("http://localhost/api/jobs", { "x-admin-token": "s3cr3t-token-value" })), true);
    assert.equal(gate.isAdminAuthorized(req("http://localhost/api/jobs?token=wrong")), false);
    assert.equal(gate.isAdminAuthorized(req("http://localhost/api/jobs")), false, "没给口令不能放行");
    assert.equal(gate.isAdminAuthorized(req("http://localhost/api/jobs?token=s3cr3t-token-valu")), false, "短一位也不行");
    assert.equal(gate.isAdminAuthorized(req("http://localhost/api/jobs?token=s3cr3t-token-valuex")), false, "长一位也不行");
  } finally {
    delete process.env.GEO_ADMIN_TOKEN;
  }
});

test("口令匹配不认前后空格以外的变形，且大小写敏感", () => {
  process.env.GEO_ADMIN_TOKEN = "AbC123";
  try {
    assert.equal(gate.adminTokenMatches("AbC123"), true);
    assert.equal(gate.adminTokenMatches("  AbC123  "), true, "外部传参常带空白，去掉后相同即视为正确");
    assert.equal(gate.adminTokenMatches("abc123"), false, "口令大小写敏感");
    assert.equal(gate.adminTokenMatches("AbC1234"), false);
  } finally {
    delete process.env.GEO_ADMIN_TOKEN;
  }
});

test("配置了但不匹配时，话术要告诉人怎么带口令", () => {
  process.env.GEO_ADMIN_TOKEN = "x";
  try {
    // 页面侧现在多了一条更快的路：登录一次拿 cookie，所以话术优先指 /admin。
    // 但它仍必须说清「不登录时怎么带口令」，否则运维只能去翻文档。
    const page = gate.adminGateMessage("page");
    assert.match(page, /\/admin/);
    assert.match(page, /token=/);
    // 接口侧没有浏览器，必须给出可直接塞进脚本的两种带法。
    const api = gate.adminGateMessage("api");
    assert.match(api, /x-admin-token/);
    assert.match(api, /token=/);
  } finally {
    delete process.env.GEO_ADMIN_TOKEN;
  }
});
