// ============================================================
// 填写页的纯逻辑：分步校验、提交体、草稿存取
//
// 守的是三件事：
//   1. 前端拦截的口径必须与 lib/submission.ts 一致——否则「下一步能点、
//      提交被 400」是最让人恼火的体验；
//   2. 免费档的显示数就是提交数（standard × 2 轮、丢弃题面），不能显示一个会被改掉的计划；
//   3. 草稿只存结构，坏数据一律读不出来（宁可重填，不可污染）。
// ============================================================
import assert from "node:assert/strict";
import test from "node:test";

import {
  DRAFT_STORAGE_KEY,
  MAX_QUESTIONS,
  buildSubmitPayload,
  canAdvance,
  effectiveProfile,
  emptyDraft,
  nextStep,
  normalizeDraft,
  parseDraft,
  prevStep,
  questionsOf,
  serializeDraft,
  validateStep,
  type IntakeDraft,
} from "../lib/intake.ts";
import { validateSubmission } from "../lib/submission.ts";

function draft(overrides: Partial<IntakeDraft> = {}): IntakeDraft {
  return { ...emptyDraft(), ...overrides };
}

test("空草稿：只有轮次和档位有默认值，其余全空", () => {
  const value = emptyDraft();
  assert.equal(value.brandName, "");
  assert.deepEqual(value.competitors, ["", "", ""]);
  assert.equal(value.profile, "standard");
  assert.equal(value.rounds, 2);
  assert.equal(DRAFT_STORAGE_KEY, "geo-dx.intake.draft.v1");
});

test("第 1 步：品牌名必填、限长、官网必须带协议", () => {
  assert.deepEqual(validateStep(1, draft()), ["品牌名必填"]);
  assert.deepEqual(validateStep(1, draft({ brandName: "x".repeat(41) })), ["品牌名最多 40 个字"]);
  assert.deepEqual(validateStep(1, draft({ brandName: "蔚来", officialSite: "example.com" })), [
    "官网地址需以 http:// 或 https:// 开头",
  ]);
  assert.deepEqual(validateStep(1, draft({ brandName: "  蔚来  ", officialSite: "https://www.nio.com" })), []);
});

test("第 2 步：竞品限长、不能与主品牌同名（核心名相同也算）、不能重复", () => {
  assert.deepEqual(validateStep(2, draft({ brandName: "蔚来", competitors: ["x".repeat(31), "", ""] })), [
    "竞品名最多 30 个字：" + "x".repeat(31),
  ]);
  assert.deepEqual(validateStep(2, draft({ brandName: "蔚来汽车", competitors: ["蔚来", "", ""] })), [
    "竞品不能与主品牌同名：蔚来",
  ]);
  assert.deepEqual(validateStep(2, draft({ brandName: "蔚来", competitors: ["理想", "理想", ""] })), [
    "竞品名重复：理想",
  ]);
  assert.deepEqual(validateStep(2, draft({ brandName: "蔚来", competitors: ["理想", "小鹏", ""] })), []);
});

test("第 3 步：轮次 1–5、题面限条数与单条长度；免费档不拿题面拦人", () => {
  assert.deepEqual(validateStep(3, draft({ rounds: 0 })), ["每题的重复轮次需在 1–5 之间"]);
  assert.deepEqual(validateStep(3, draft({ rounds: 6 })), ["每题的重复轮次需在 1–5 之间"]);
  const tooMany = Array.from({ length: MAX_QUESTIONS + 1 }, (_item, index) => `问题 ${index + 1}`).join("\n");
  assert.deepEqual(validateStep(3, draft({ questionsText: tooMany })), [
    `自定义题面最多 ${MAX_QUESTIONS} 条`,
  ]);
  assert.deepEqual(validateStep(3, draft({ questionsText: "x".repeat(121) })), [
    "单条题面最多 120 个字",
  ]);
  // 免费档：题面不进提交体，输入框都不该出现，校验也不能因此拦住
  assert.deepEqual(validateStep(3, draft({ questionsText: "x".repeat(121) }), { freeMode: true }), []);
});

test("第 4 步汇总前三步的问题；canAdvance 与它同源", () => {
  const errors = validateStep(4, draft({ officialSite: "bad", competitors: ["", "", ""] }));
  assert.ok(errors.includes("品牌名必填"));
  assert.ok(errors.includes("官网地址需以 http:// 或 https:// 开头"));
  assert.equal(canAdvance(1, draft()), false);
  assert.equal(canAdvance(1, draft({ brandName: "蔚来" })), true);
  assert.equal(canAdvance(2, draft({ brandName: "蔚来", competitors: ["蔚来", "", ""] })), false);
  assert.equal(canAdvance(3, draft({ brandName: "蔚来", rounds: 2 })), true);
});

test("步进：1↔4 两端夹住，不越界", () => {
  assert.equal(nextStep(1), 2);
  assert.equal(nextStep(4), 4);
  assert.equal(prevStep(1), 1);
  assert.equal(prevStep(4), 3);
});

test("题面：按行切分、去空行、超量截断；有题面即 custom", () => {
  const value = draft({ questionsText: "  问题一 \n\n 问题二\n" });
  assert.deepEqual(questionsOf(value), ["问题一", "问题二"]);
  assert.equal(effectiveProfile(value), "custom");
  assert.equal(effectiveProfile(draft({ profile: "quick" })), "quick");
});

test("提交体：免费档强制 standard × 2 轮且不带题面；付费档按 custom 走", () => {
  const free = buildSubmitPayload(
    draft({ brandName: " 蔚来 ", competitors: ["理想", "", "小鹏"], questionsText: "问题一" }),
    { freeMode: true },
  );
  assert.deepEqual(free, {
    brandName: "蔚来",
    aliases: [],
    facts: [],
    officialSite: "",
    industry: "",
    categoryTerm: "",
    competitors: ["理想", "小鹏"],
    sampling: { profile: "standard", rounds: 2 },
  });

  const withMeta = buildSubmitPayload(
    draft({ brandName: "问石传媒", aliasesText: "问石, Stone Media", factsText: "价格 2-5 万、ISO9001" }),
    { freeMode: true },
  );
  assert.deepEqual(withMeta.aliases, ["问石", "Stone Media"]);
  assert.deepEqual(withMeta.facts, ["价格 2-5 万", "ISO9001"]);

  const paid = buildSubmitPayload(draft({ brandName: "蔚来", questionsText: "问题一\n问题二" }));
  assert.equal(paid.sampling.profile, "custom");
  assert.deepEqual(paid.sampling.questions, ["问题一", "问题二"]);
  assert.equal(paid.sampling.rounds, 2);

  const plain = buildSubmitPayload(draft({ brandName: "蔚来", profile: "baseline", rounds: 3 }));
  assert.deepEqual(plain.sampling, { profile: "baseline", rounds: 3 });
});

test("归一化：trim、轮次取整夹紧、档位非法回落 standard、竞品补齐 3 槽", () => {
  const value = normalizeDraft(
    draft({
      brandName: "  蔚来  ",
      competitors: [" 理想 "],
      rounds: 9.7,
      profile: "nope" as IntakeDraft["profile"],
    }),
  );
  assert.equal(value.brandName, "蔚来");
  assert.deepEqual(value.competitors, ["理想", "", ""]);
  assert.equal(value.rounds, 5);
  assert.equal(value.profile, "standard");
});

test("草稿存取：往返一致；坏 JSON / 版本不符 / 字段缺失一律 null", () => {
  const value = draft({ brandName: "蔚来", competitors: ["理想", "", ""], questionsText: "问题一" });
  const restored = parseDraft(serializeDraft(value));
  assert.deepEqual(restored, normalizeDraft(value));
  assert.equal(parseDraft(null), null);
  assert.equal(parseDraft("{oops"), null);
  assert.equal(parseDraft(JSON.stringify({ v: 99, draft: value })), null);
  assert.equal(parseDraft(JSON.stringify({ v: 1, draft: { officialSite: "x" } })), null);
  assert.equal(parseDraft(JSON.stringify({ v: 1, draft: { brandName: 42 } })), null);
});

// 跨层对拍：向导产出的提交体必须原地通过服务端校验。
// 这条守住的是「页面能点下一步，提交却被 400 打回」——两边限额一旦漂移就会在这里红。
test("提交体与服务端校验同源：付费 custom / 免费 standard 都能通过 validateSubmission", () => {
  const paid = buildSubmitPayload(
    draft({
      brandName: "蔚来汽车",
      officialSite: "https://www.nio.com",
      industry: "auto",
      categoryTerm: "新能源 SUV",
      competitors: ["理想", "小鹏", ""],
      profile: "standard",
      rounds: 3,
      questionsText: "蔚来汽车这个品牌怎么样？\n30 万预算买什么新能源 SUV？",
    }),
    { freeMode: false },
  );
  const paidResult = validateSubmission(paid);
  assert.equal(paidResult.ok, true, paidResult.ok ? "" : paidResult.errors.join(" / "));
  assert.equal(paidResult.ok && paidResult.request.sampling?.profile, "custom");
  assert.equal(paidResult.ok && paidResult.request.sampling?.rounds, 3);

  const free = buildSubmitPayload(
    draft({
      brandName: "蔚来汽车",
      categoryTerm: "新能源 SUV",
      competitors: ["理想", "", ""],
      profile: "baseline",
      rounds: 5,
      questionsText: "这条题面在免费档必须被丢掉",
    }),
    { freeMode: true },
  );
  const freeResult = validateSubmission(free);
  assert.equal(freeResult.ok, true, freeResult.ok ? "" : freeResult.errors.join(" / "));
  assert.equal(freeResult.ok && freeResult.request.sampling?.profile, "standard");
  assert.equal(freeResult.ok && freeResult.request.sampling?.rounds, 2);
  assert.equal(freeResult.ok && freeResult.request.sampling?.questions, undefined);
});
