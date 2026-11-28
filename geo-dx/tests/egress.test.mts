import test from "node:test";
import assert from "node:assert/strict";
import { assertEgressAllowed, EgressBlockedError, isAllowedEgressHost } from "../lib/egress.ts";
import {
  assertInfraEgressAllowed,
  InfraEgressBlockedError,
  infraEgressHost,
} from "../lib/egress.ts";

test("白名单内 5 家 AI 平台直连放行", () => {
  for (const host of [
    "api.deepseek.com",
    "dashscope.aliyuncs.com",
    "ark.cn-beijing.volces.com",
    "api.moonshot.cn",
    "open.bigmodel.cn",
  ]) {
    assert.equal(isAllowedEgressHost(host), true, host);
  }
});

test("本机回环与保留域放行（不出网 / 不可解析）", () => {
  assert.equal(isAllowedEgressHost("127.0.0.1"), true);
  assert.equal(isAllowedEgressHost("localhost"), true);
  assert.equal(isAllowedEgressHost("engine.test"), true);
  assert.equal(isAllowedEgressHost("example.com"), true);
});

test("近似域名必须被拒：子域拼接不能绕过白名单", () => {
  assert.equal(isAllowedEgressHost("api.deepseek.com.evil.cn"), false);
  assert.equal(isAllowedEgressHost("evil-deepseek.com"), false);
  assert.equal(isAllowedEgressHost("redfox.hk"), false);
  assert.equal(isAllowedEgressHost("llmention-geo.com"), false);
});

test("assertEgressAllowed 对非白名单抛 EGRESS_BLOCKED 并带上主机名", () => {
  assert.throws(
    () => assertEgressAllowed("https://search.thirdparty.cn/api?q=1", "测试"),
    (error: unknown) => {
      assert.ok(error instanceof EgressBlockedError);
      assert.equal(error.code, "EGRESS_BLOCKED");
      assert.equal(error.host, "search.thirdparty.cn");
      return true;
    },
  );
});

test("非法 URL 与非 http(s) 协议也走同一个错误码", () => {
  for (const target of ["not-a-url", "ftp://api.deepseek.com/x", "file:///c:/x"]) {
    assert.throws(() => assertEgressAllowed(target, "测试"), EgressBlockedError, target);
  }
});

test("放行时返回解析后的 URL（调用方直接用 origin/path）", () => {
  const url = assertEgressAllowed("https://api.deepseek.com/chat/completions", "测试");
  assert.equal(url.hostname, "api.deepseek.com");
  assert.equal(url.pathname, "/chat/completions");
});

// ── 基础设施出网（第二类白名单）────────────────────────────
// 关键点：它**不共享** AI 白名单，只认 GEO_PERSIST_URL 自己的 host；
// 未配置时默认拒绝（默认关闭，不是默认放行）。

function withPersistUrl<T>(value: string | undefined, run: () => T): T {
  const previous = process.env.GEO_PERSIST_URL;
  if (value === undefined) delete process.env.GEO_PERSIST_URL;
  else process.env.GEO_PERSIST_URL = value;
  try {
    return run();
  } finally {
    if (previous === undefined) delete process.env.GEO_PERSIST_URL;
    else process.env.GEO_PERSIST_URL = previous;
  }
}

test("未配置 GEO_PERSIST_URL：基础设施出网一律拒绝", () => {
  withPersistUrl(undefined, () => {
    assert.equal(infraEgressHost(), null);
    assert.throws(
      () => assertInfraEgressAllowed("https://anything.example/persist", "测试"),
      InfraEgressBlockedError,
    );
  });
});

test("只放行配置里的那个 host；AI 白名单不共享给它", () => {
  withPersistUrl("https://persist.example-app.cn/geo-persist", () => {
    assert.equal(infraEgressHost(), "persist.example-app.cn");
    // 正是配置的主机 → 放行
    assert.equal(
      assertInfraEgressAllowed("https://persist.example-app.cn/geo-persist", "测试").hostname,
      "persist.example-app.cn",
    );
    // 即便它在 AI 白名单里，也不是这里的基础设施主机 → 拒绝
    assert.throws(
      () => assertInfraEgressAllowed("https://api.deepseek.com/x", "测试"),
      InfraEgressBlockedError,
    );
    // 同域但不同子域 → 拒绝（不做后缀匹配，避免被拼接绕过）
    assert.throws(
      () => assertInfraEgressAllowed("https://evil.persist.example-app.cn/x", "测试"),
      InfraEgressBlockedError,
    );
  });
});

test("基础设施出网同样拒绝非 http(s) 与非法 URL", () => {
  withPersistUrl("https://persist.example-app.cn/geo-persist", () => {
    for (const target of ["not-a-url", "ftp://persist.example-app.cn/x", "file:///c:/x"]) {
      assert.throws(() => assertInfraEgressAllowed(target, "测试"), InfraEgressBlockedError, target);
    }
  });
});

test("GEO_PERSIST_URL 本身非法时，infraEgressHost 返回 null（不误放行）", () => {
  withPersistUrl("not-a-url", () => {
    assert.equal(infraEgressHost(), null);
    assert.throws(
      () => assertInfraEgressAllowed("https://persist.example-app.cn/x", "测试"),
      InfraEgressBlockedError,
    );
  });
});
