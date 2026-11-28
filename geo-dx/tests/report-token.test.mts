import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// 数据目录必须在 import 之前定好（模块加载时会读 env）
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "geo-dx-token-"));
process.env.GEO_DATA_DIR = TMP;
delete process.env.GEO_RESULT_SECRET;
delete process.env.GEO_RESULT_GUARD;

const { signReportToken, verifyReportToken, reportHref, statusHref, resultGuardEnabled, resetReportTokenCache } =
  await import("../lib/report-token");

const RUN_ID = "dx_20261127103000_a1b2c3";

test("同一 id 的签名稳定，且能验回来", () => {
  const token = signReportToken(RUN_ID);
  assert.equal(token, signReportToken(RUN_ID), "无状态签名：同 secret 同 id 必得同一 token");
  assert.equal(token.length, 22);
  assert.equal(verifyReportToken(RUN_ID, token), true);
});

test("没有 t、长度不对、改一个字符、换个 id 都验不过", () => {
  const token = signReportToken(RUN_ID);
  assert.equal(verifyReportToken(RUN_ID, null), false);
  assert.equal(verifyReportToken(RUN_ID, ""), false);
  assert.equal(verifyReportToken(RUN_ID, token.slice(0, -1)), false, "长度不同直接拒，不进 timingSafeEqual");
  const flipped = token.slice(0, -1) + (token.endsWith("A") ? "B" : "A");
  assert.equal(verifyReportToken(RUN_ID, flipped), false, "改一个字符即失效");
  assert.equal(verifyReportToken("dx_20260101000000_zzzzzz", token), false, "token 只对签它的那个 id 有效");
});

test("secret 落在数据目录，长度 64 hex", () => {
  signReportToken(RUN_ID); // 触发首次写盘
  const file = path.join(TMP, "result-secret");
  assert.equal(fs.existsSync(file), true);
  assert.match(fs.readFileSync(file, "utf8").trim(), /^[0-9a-f]{64}$/);
  if (process.platform !== "win32") {
    assert.equal(fs.statSync(file).mode & 0o777, 0o600, "secret 文件只允许属主读写");
  }
});

test("换 secret → 旧链接立刻失效（凭据不是 id）", () => {
  const token = signReportToken(RUN_ID);
  process.env.GEO_RESULT_SECRET = "another-secret-for-test";
  resetReportTokenCache();
  try {
    assert.equal(verifyReportToken(RUN_ID, token), false);
    assert.notEqual(signReportToken(RUN_ID), token);
  } finally {
    delete process.env.GEO_RESULT_SECRET;
    resetReportTokenCache();
  }
  assert.equal(verifyReportToken(RUN_ID, token), true, "回到原 secret 后原链接仍有效");
});

test("reportHref 带 ?t=；GEO_RESULT_GUARD=0 时退回裸 id（仅调试）", () => {
  assert.equal(reportHref(RUN_ID), `/result/${RUN_ID}?t=${signReportToken(RUN_ID)}`);

  process.env.GEO_RESULT_GUARD = "0";
  try {
    assert.equal(resultGuardEnabled(), false);
    assert.equal(reportHref(RUN_ID), `/result/${RUN_ID}`);
    assert.equal(verifyReportToken(RUN_ID, "whatever"), true);
    assert.equal(verifyReportToken(RUN_ID, null), true);
  } finally {
    delete process.env.GEO_RESULT_GUARD;
  }
  assert.equal(resultGuardEnabled(), true);
  assert.equal(verifyReportToken(RUN_ID, "whatever"), false, "关掉再打开后校验要恢复");
});

test("statusHref 也带签名：状态接口返回的 resultUrl 本身就是凭据，不能裸奔", () => {
  assert.equal(statusHref(RUN_ID), `/api/status/${RUN_ID}?t=${signReportToken(RUN_ID)}`);
  assert.equal(verifyReportToken(RUN_ID, statusHref(RUN_ID).split("t=")[1]), true, "链接里的 token 必须能验过");
  assert.equal(verifyReportToken(RUN_ID, "x"), false, "乱给 token 不能过");

  process.env.GEO_RESULT_GUARD = "0";
  try {
    assert.equal(statusHref(RUN_ID), `/api/status/${RUN_ID}`, "调试模式关掉校验时退回裸地址");
  } finally {
    delete process.env.GEO_RESULT_GUARD;
  }
});