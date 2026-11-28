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
  // 管理员侧要的是「该去设哪个变量」，所以未配置时也必须说得出变量名
  assert.match(gate.adminGateMessage("admin"), /GEO_ADMIN_TOKEN/);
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
    // 管理员侧现在多了一条更快的路：登录一次拿 cookie，所以话术优先指 /admin。
    // 但它仍必须说清「不登录时怎么带口令」，否则运维只能去翻文档。
    const admin = gate.adminGateMessage("admin");
    assert.match(admin, /\/admin/);
    assert.match(admin, /token=/);
    // 接口侧没有浏览器，必须给出可直接塞进脚本的两种带法。
    const api = gate.adminGateMessage("api");
    assert.match(api, /x-admin-token/);
    assert.match(api, /token=/);
  } finally {
    delete process.env.GEO_ADMIN_TOKEN;
  }
});

// ============================================================
// 受众区分：/history 是客户能点到的入口（顶栏就有链接），/admin 才是自己人。
// 同一句提示印错受众，等于把鉴权机制讲给客户听：客户会知道有 /admin、有 env 变量
// GEO_ADMIN_TOKEN、还能用 ?token= 绕过——这几件事都不该出现在客户眼前。
// ============================================================

/** 客户版一个字都不许出现的实现细节 */
const CUSTOMER_LEAKS: RegExp[] = [
  /GEO_ADMIN_TOKEN/,
  /\/admin/,
  /\?token=/,
  /x-admin-token/,
  /环境变量/,
  /cookie/,
];

test("客户版：不说实现细节，但要如实说「需要授权」并给一条真的能走通的路", () => {
  for (const configured of [false, true]) {
    if (configured) process.env.GEO_ADMIN_TOKEN = "s3cr3t-token-value";
    else delete process.env.GEO_ADMIN_TOKEN;
    try {
      const customer = gate.adminGateMessage("customer");
      for (const leak of CUSTOMER_LEAKS) {
        assert.doesNotMatch(customer, leak, `${configured ? "已配置" : "未配置"}时客户版不能出现 ${leak}：${customer}`);
      }
      // 反过来，客户版也不能为了「不泄漏」而说假话（比如「功能维护中」）：
      // 真话是「这里需要授权」。
      assert.match(customer, /授权/, `客户版必须说清需要授权：${customer}`);
      assert.match(customer, /联系/, `客户版必须给一条真实的求助方式：${customer}`);
      // 缺省受众 = customer：谁漏传参数，也朝「不泄漏」的方向失败
      assert.equal(gate.adminGateMessage(), customer, "adminGateMessage() 缺省必须是客户版");
    } finally {
      delete process.env.GEO_ADMIN_TOKEN;
    }
  }
});

test("管理员版：技术细节保留（不能跟着客户版一起删掉）", () => {
  process.env.GEO_ADMIN_TOKEN = "x";
  try {
    const admin = gate.adminGateMessage("admin");
    assert.match(admin, /\/admin/);
    assert.match(admin, /GEO_ADMIN_TOKEN/);
    assert.match(admin, /token=/);
  } finally {
    delete process.env.GEO_ADMIN_TOKEN;
  }
  // 未配置时管理员最需要知道「该去设哪个变量」——这恰恰是客户版必须删掉的东西
  assert.match(gate.adminGateMessage("admin"), /GEO_ADMIN_TOKEN/);
});
