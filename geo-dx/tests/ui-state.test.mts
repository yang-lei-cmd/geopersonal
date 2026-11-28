// 进度轮询的决策逻辑：什么时候继续等、什么时候跳转、什么时候该停下来允许重试。
// 抽成纯函数是因为「失败后还在无限轮询、按钮永远灰着」这种 bug 只能靠状态机断言拦住。
import test from "node:test";
import assert from "node:assert/strict";

import { canSubmit, pollAction } from "../lib/ui-state.ts";

test("排队/运行中：继续等", () => {
  assert.equal(pollAction({ status: "queued" }), "wait");
  assert.equal(pollAction({ status: "running" }), "wait");
});

test("成功且拿到签名链接：跳转", () => {
  assert.equal(pollAction({ status: "succeeded", resultUrl: "/result/dx_1?t=abc" }), "redirect");
});

test("成功但链接还没出来：继续等，不自己拼 URL", () => {
  assert.equal(pollAction({ status: "succeeded", resultUrl: null }), "wait");
  assert.equal(pollAction({ status: "succeeded" }), "wait");
  assert.equal(pollAction({ status: "succeeded", resultUrl: 123 }), "wait");
});

test("失败：停止轮询（否则会一直打服务端，且按钮永久禁用）", () => {
  assert.equal(pollAction({ status: "failed", resultUrl: null }), "stop");
});

test("未知状态：宁可继续等，也不要误判成失败打断用户", () => {
  assert.equal(pollAction({ status: "weird" }), "wait");
  assert.equal(pollAction({}), "wait");
});

test("提交按钮：作业失败后可以重新提交", () => {
  const base = { busy: false, brandName: "蔚来", readyEngines: 2 };
  assert.equal(canSubmit({ ...base, jobId: null, jobStatus: null }), true);
  // 进行中：锁住，避免重复提交占配额
  assert.equal(canSubmit({ ...base, jobId: "dx_1", jobStatus: "running" }), false);
  assert.equal(canSubmit({ ...base, jobId: "dx_1", jobStatus: null }), false);
  // 失败是终态：必须放行
  assert.equal(canSubmit({ ...base, jobId: "dx_1", jobStatus: "failed" }), true);
});

test("提交按钮：忙碌/空品牌/无引擎 一律不可用", () => {
  assert.equal(canSubmit({ busy: true, brandName: "蔚来", readyEngines: 2, jobId: null, jobStatus: null }), false);
  assert.equal(canSubmit({ busy: false, brandName: "   ", readyEngines: 2, jobId: null, jobStatus: null }), false);
  assert.equal(canSubmit({ busy: false, brandName: "蔚来", readyEngines: 0, jobId: null, jobStatus: null }), false);
});
