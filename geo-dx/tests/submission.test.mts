import test from "node:test";
import assert from "node:assert/strict";
import { validateSubmission } from "../lib/submission.ts";

test("最小合法请求：只有品牌名", () => {
  const result = validateSubmission({ brandName: "某某科技" });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.request.brandName, "某某科技");
    assert.equal(result.request.sampling, undefined);
  }
});

test("品牌名必填、超长报错", () => {
  const empty = validateSubmission({});
  assert.equal(empty.ok, false);
  if (!empty.ok) assert.match(empty.errors.join(), /品牌名必填/);

  const tooLong = validateSubmission({ brandName: "字".repeat(41) });
  assert.equal(tooLong.ok, false);
});

test("官网必须是 http(s)，其它协议拒绝", () => {
  assert.equal(validateSubmission({ brandName: "A", officialSite: "ftp://x.com" }).ok, false);
  assert.equal(validateSubmission({ brandName: "A", officialSite: "https://x.com" }).ok, true);
});

test("竞品最多 3 个，且不能与主品牌同名", () => {
  const tooMany = validateSubmission({ brandName: "A", competitors: ["1", "2", "3", "4"] });
  assert.equal(tooMany.ok, false);

  const same = validateSubmission({ brandName: "某某科技", competitors: ["某某科技"] });
  assert.equal(same.ok, false);
  if (!same.ok) assert.match(same.errors.join(), /同名/);
});

test("自定义题面与轮次的边界被校验", () => {
  const tooManyQuestions = validateSubmission({
    brandName: "A",
    sampling: { questions: Array.from({ length: 13 }, (_, index) => `q${index}`) },
  });
  assert.equal(tooManyQuestions.ok, false);

  assert.equal(validateSubmission({ brandName: "A", sampling: { rounds: 0 } }).ok, false);
  assert.equal(validateSubmission({ brandName: "A", sampling: { rounds: 6 } }).ok, false);
  assert.equal(validateSubmission({ brandName: "A", sampling: { rounds: 3 } }).ok, true);
});

test("未知档位直接报错，不再静默忽略", () => {
  const result = validateSubmission({ brandName: "A", sampling: { profile: "whatever" } });
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.errors.join(), /未知的采样档位：whatever/);
});

test("多个错误一次性全返回", () => {
  const result = validateSubmission({ brandName: "", officialSite: "nope", competitors: ["1", "2", "3", "4"] });
  assert.equal(result.ok, false);
  if (!result.ok) assert.ok(result.errors.length >= 3, result.errors.join(" | "));
});

test("空字符串的竞品与题面被清掉，不产生空条目", () => {
  const result = validateSubmission({ brandName: "A", competitors: ["  ", "甲品牌"], sampling: { questions: ["  "] } });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.deepEqual(result.request.competitors, ["甲品牌"]);
    assert.equal(result.request.sampling?.questions, undefined);
  }
});

test("核心名相同也算同名：品牌「蔚来汽车」不能把竞品写成「蔚来」", () => {
  const result = validateSubmission({ brandName: "蔚来汽车", competitors: ["蔚来"] });
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.errors.join(), /同名/);

  const reverse = validateSubmission({ brandName: "蔚来", competitors: ["蔚来汽车"] });
  assert.equal(reverse.ok, false);

  // 只差后缀但不是同一家：仍然允许
  assert.equal(validateSubmission({ brandName: "蔚来汽车", competitors: ["理想汽车"] }).ok, true);
});

test("custom 档位没有题面：提交时就报错，而不是运行期变 PIPELINE_ERROR", () => {
  const result = validateSubmission({ brandName: "蔚来", sampling: { profile: "custom" } });
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.errors.join(), /至少需要 1 条题面/);

  // 空白题面会被清掉，等同于没给题面
  const blank = validateSubmission({ brandName: "蔚来", sampling: { profile: "custom", questions: ["  "] } });
  assert.equal(blank.ok, false);
  if (!blank.ok) assert.match(blank.errors.join(), /至少需要 1 条题面/);
});

test("非法档位字符串直接报错，不再悄悄回落到默认档", () => {
  const result = validateSubmission({ brandName: "蔚来", sampling: { profile: "Fast" } });
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.errors.join(), /未知的采样档位/);

  // 常见误写同样拦下，避免用户以为选了档
  const pro = validateSubmission({ brandName: "蔚来", sampling: { profile: "pro" } });
  assert.equal(pro.ok, false);
});

test("custom 档位带 1 条题面：通过，档位与题面都被保留", () => {
  const result = validateSubmission({ brandName: "蔚来", sampling: { profile: "custom", questions: ["问题一"] } });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.request.sampling?.profile, "custom");
    assert.deepEqual(result.request.sampling?.questions, ["问题一"]);
  }
});

test("完全不传 sampling：默认档位不受影响", () => {
  const result = validateSubmission({ brandName: "蔚来" });
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.request.sampling, undefined);
});

test("空字符串档位视同未提供：不报错", () => {
  const result = validateSubmission({ brandName: "蔚来", sampling: { profile: "" } });
  assert.equal(result.ok, true);
  if (result.ok) assert.equal(result.request.sampling?.profile, undefined);
});
