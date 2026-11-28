// ============================================================
// 后台登录态（admin-session）
//
// 守的是：签名只能由持有口令的人生成、12 小时一定过期、篡改一位就失效、
// cookie 属性漏一个（HttpOnly/SameSite/Secure）就等于把凭证交给 JS 或中间人。
// 时间是参数，所以「过期」可以确定性地测，不用 sleep。
// ============================================================
import assert from "node:assert/strict";
import test from "node:test";

import {
  ADMIN_COOKIE,
  SESSION_MAX_AGE_SEC,
  SESSION_TTL_MS,
  buildClearCookie,
  buildSessionCookie,
  createSessionValue,
  readCookieValue,
  sessionSecret,
  verifySessionValue,
} from "../lib/admin-session.ts";

const SECRET = "test-admin-secret";
const NOW = 1_700_000_000_000;

test("签发与校验：自己签的自己能验，时间窗口内有效", () => {
  const value = createSessionValue(NOW, SECRET);
  assert.match(value, /^\d+\./);
  assert.equal(verifySessionValue(value, SECRET, NOW), true);
  assert.equal(verifySessionValue(value, SECRET, NOW + SESSION_TTL_MS), true);
  assert.equal(verifySessionValue(value, SECRET, NOW + SESSION_TTL_MS + 1), false);
});

test("换口令后旧 cookie 立即失效（轮换即踢人）", () => {
  const value = createSessionValue(NOW, SECRET);
  assert.equal(verifySessionValue(value, "another-secret", NOW), false);
});

test("篡改、截断、空值与畸形格式一律拒", () => {
  const value = createSessionValue(NOW, SECRET);
  const [stamp, signature] = value.split(".");
  const flipped = signature.slice(0, -1) + (signature.endsWith("A") ? "B" : "A");
  assert.equal(verifySessionValue(`${stamp}.${flipped}`, SECRET, NOW), false);
  assert.equal(verifySessionValue(stamp, SECRET, NOW), false);
  assert.equal(verifySessionValue("", SECRET, NOW), false);
  assert.equal(verifySessionValue(null, SECRET, NOW), false);
  assert.equal(verifySessionValue(".", SECRET, NOW), false);
  assert.equal(verifySessionValue("abc.def", SECRET, NOW), false);
  assert.equal(verifySessionValue(`${stamp}.`, SECRET, NOW), false);
});

test("未来时间只容忍 60 秒时钟漂移，超过就当伪造", () => {
  const value = createSessionValue(NOW, SECRET);
  assert.equal(verifySessionValue(value, SECRET, NOW - 30_000), true);
  assert.equal(verifySessionValue(value, SECRET, NOW - 61_000), false);
});

test("cookie 解析：多值、URL 编码、缺失与同名子串都不误判", () => {
  const header = `a=1; ${ADMIN_COOKIE}=12%2E34; b=2`;
  assert.equal(readCookieValue(header, ADMIN_COOKIE), "12.34");
  assert.equal(readCookieValue(`${ADMIN_COOKIE}x=1`, ADMIN_COOKIE), null);
  assert.equal(readCookieValue("geo_admin=", ADMIN_COOKIE), null);
  assert.equal(readCookieValue("", ADMIN_COOKIE), null);
  assert.equal(readCookieValue(null, ADMIN_COOKIE), null);
});

test("Set-Cookie：HttpOnly/SameSite/Path/Max-Age 必须齐；Secure 只在 https 下加", () => {
  const http = buildSessionCookie("v", false);
  const https = buildSessionCookie("v", true);
  for (const cookie of [http, https]) {
    assert.ok(cookie.startsWith(`${ADMIN_COOKIE}=`));
    assert.ok(cookie.includes("HttpOnly"));
    assert.ok(cookie.includes("SameSite=Lax"));
    assert.ok(cookie.includes("Path=/"));
    assert.ok(cookie.includes(`Max-Age=${SESSION_MAX_AGE_SEC}`));
  }
  assert.ok(!http.includes("Secure"));
  assert.ok(https.includes("Secure"));
});

test("清除 cookie：Max-Age=0 且不带有效期", () => {
  const cleared = buildClearCookie(true);
  assert.ok(cleared.includes("Max-Age=0"));
  assert.ok(cleared.includes("Secure"));
  assert.ok(cleared.includes("HttpOnly"));
});

test("口令来源：GEO_ADMIN_TOKEN 为空或只有空白 = 后台未启用", () => {
  const original = process.env.GEO_ADMIN_TOKEN;
  try {
    process.env.GEO_ADMIN_TOKEN = "  token-abc  ";
    assert.equal(sessionSecret(), "token-abc");
    process.env.GEO_ADMIN_TOKEN = "   ";
    assert.equal(sessionSecret(), null);
    delete process.env.GEO_ADMIN_TOKEN;
    assert.equal(sessionSecret(), null);
  } finally {
    if (original === undefined) delete process.env.GEO_ADMIN_TOKEN;
    else process.env.GEO_ADMIN_TOKEN = original;
  }
});
