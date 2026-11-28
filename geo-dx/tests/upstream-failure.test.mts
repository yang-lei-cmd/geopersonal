// 「云端取不到」的三态分派。
//
// 这是本轮最容易被写歪的一处：把任何失败都标成 retryable:true 是假承诺——
// 结构坏了、配置错了，重试一万次也不会好；而网络抖动又确实该重试。
// 三个路由（result/status/lead）共用同一个函数，所以这里钉死它。
import { test } from "node:test";
import assert from "node:assert/strict";
import { describeUpstreamFailure } from "../lib/upstream-failure.ts";

test("transport → 503 可重试，带 Retry-After，且不缓存", () => {
  const failure = describeUpstreamFailure("transport", "报告");
  assert.equal(failure.status, 503);
  assert.equal(failure.body.retryable, true);
  assert.equal(failure.body.code, "UPSTREAM_UNAVAILABLE");
  assert.equal(failure.headers["Retry-After"], "5");
  assert.match(String(failure.headers["Cache-Control"]), /no-store/);
  assert.match(String(failure.body.error), /稍后重试/);
});

test("shape → 502 不可重试，且不带 Retry-After（重试不会好）", () => {
  const failure = describeUpstreamFailure("shape", "报告");
  assert.equal(failure.status, 502);
  assert.equal(failure.body.retryable, false);
  assert.equal(failure.body.code, "UPSTREAM_BAD_PAYLOAD");
  assert.equal(failure.headers["Retry-After"], undefined);
  assert.match(String(failure.body.error), /顾问/);
});

test("config → 500 不可重试（服务端配置错误，不是客户能重试的）", () => {
  const failure = describeUpstreamFailure("config", "作业状态");
  assert.equal(failure.status, 500);
  assert.equal(failure.body.retryable, false);
  assert.equal(failure.body.code, "UPSTREAM_MISCONFIGURED");
  assert.equal(failure.headers["Retry-After"], undefined);
  assert.match(String(failure.body.error), /配置/);
});

test("subject 会出现在文案里（三处路由共用，不能写死成「报告」）", () => {
  for (const subject of ["报告", "作业状态", "这份报告"]) {
    for (const reason of ["transport", "shape", "config"] as const) {
      const failure = describeUpstreamFailure(reason, subject);
      assert.ok(
        String(failure.body.error).includes(subject),
        `${reason} 的文案应包含 ${subject}`,
      );
    }
  }
});

test("三种原因的 code 互不相同（客户端按 code 分流才不会撞车）", () => {
  const codes = (["transport", "shape", "config"] as const).map(
    (reason) => describeUpstreamFailure(reason, "报告").body.code,
  );
  assert.equal(new Set(codes).size, 3, `code 应各不相同，实际：${codes.join(", ")}`);
});
