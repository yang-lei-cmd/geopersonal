import test from "node:test";
import assert from "node:assert/strict";
import { buildSampleSpec, describeSpec, estimateQuestionCount, gateGroupForSlot, MAX_CUSTOM_QUESTIONS } from "../lib/sampling.ts";
import type { EngineId } from "../lib/types.ts";

const ENGINES: EngineId[] = ["deepseek", "qwen"];

test("standard 档：4 题 × 2 轮 × 2 家 = 16 次计划调用", () => {
  const spec = buildSampleSpec({ brandName: "某某科技", categoryTerm: "护肤品" }, ENGINES);
  assert.equal(spec.profile, "standard");
  assert.equal(spec.questions.length, 4);
  assert.equal(spec.rounds, 2);
  assert.equal(spec.plannedCalls, 16);
});

test("测试期口径钉死：standard 跑满后闸口 A/B 各 4 条（改这个档位会立刻失败）", () => {
  const spec = buildSampleSpec({ brandName: "某某科技", categoryTerm: "护肤品" }, ENGINES);
  // 分组规则必须与 collect 用同一个纯函数（gateGroupForSlot），
  // 不要在这里自己按"奇数轮 = A"复算：采集侧已经改成"每轮对半分给两组"，
  // 自己复算会让这条测试守着一个已经不存在的规则（rounds=2 下两者恰好都是 4:4，测不出漂移）。
  const groups: Record<"A" | "B", number> = { A: 0, B: 0 };
  spec.questions.forEach((_question, questionIndex) => {
    for (let round = 1; round <= spec.rounds; round += 1) {
      groups[gateGroupForSlot(questionIndex, round)] += 1;
    }
  });
  assert.deepEqual(
    groups,
    { A: 4, B: 4 },
    "测试期口径是 4 题 × 2 轮：A/B 各 4 条。改轮次或题数前先看 README 档位表的升级条件",
  );
  // 每组都要 ≥ 2 条，否则 gate 会判 skipped
  assert.ok(groups.A >= 2 && groups.B >= 2);
});

test("quick 档只问三题，baseline 用满模板", () => {
  const quick = buildSampleSpec({ brandName: "A", categoryTerm: "护肤品", sampling: { profile: "quick" } }, ENGINES);
  assert.equal(quick.profile, "quick");
  assert.equal(quick.questions.length, 3);
  assert.equal(quick.rounds, 1);

  const baseline = buildSampleSpec(
    { brandName: "A", categoryTerm: "护肤品", competitors: ["甲品牌"], sampling: { profile: "baseline" } },
    ENGINES,
  );
  assert.equal(baseline.profile, "baseline");
  assert.equal(baseline.rounds, 3);
  assert.equal(baseline.questions.length, 8);
});

test("题面必须自含主语：认知题里出现品牌名，品类题里出现品类词", () => {
  const spec = buildSampleSpec({ brandName: "某某科技", categoryTerm: "护肤品" }, ENGINES);
  const texts = spec.questions.map((question) => question.text);
  assert.ok(texts.some((text) => text.includes("某某科技")));
  assert.ok(texts.some((text) => text.includes("护肤品")));
});

test("没填品类词时用行业名兜底；都没有就用通用说法，不编造「这个品类」", () => {
  const byIndustry = buildSampleSpec({ brandName: "A", industry: "美妆护肤" }, ENGINES);
  assert.ok(byIndustry.questions.some((question) => question.text.includes("美妆护肤")));

  const noCategory = buildSampleSpec({ brandName: "A", sampling: { profile: "baseline" } }, ENGINES);
  assert.equal(noCategory.questions.some((question) => question.text.includes("这个品类")), false);
  // 品牌防御题必须点名品牌，否则测不出「别人搜你时看到什么」
  assert.ok(noCategory.questions.some((question) => question.id === "defense" && question.text.includes("A")));
  // 测候选率的题面不能出现品牌名（出现就测不出采购场景下能否入选）
  const listQuestions = noCategory.questions.filter((question) => question.expectsList === true);
  assert.ok(listQuestions.length >= 3, "至少要有 3 条候选语义的题");
  assert.ok(listQuestions.every((question) => !question.text.includes("A")));
  // 没有品类词也要能生成需求题（通用说法兜底，不靠「这个品类」凑数）
  assert.ok(noCategory.questions.some((question) => question.layer === "demand"));
});

test("题面分层：standard 前 4 题必须是采购意图，候选语义只给 demand/select/budget/compare/rival", () => {
  const standard = buildSampleSpec({ brandName: "A", categoryTerm: "护肤品" }, ENGINES);
  assert.deepEqual(
    standard.questions.map((question) => question.id),
    ["demand", "select", "budget", "defense"],
    "standard 是本项目的免费档题集：前 3 题必须能在采购场景里测到候选",
  );

  const baseline = buildSampleSpec(
    { brandName: "A", categoryTerm: "护肤品", competitors: ["甲品牌"], sampling: { profile: "baseline" } },
    ENGINES,
  );
  assert.deepEqual(
    baseline.questions.filter((question) => question.expectsList).map((question) => question.id).sort(),
    ["budget", "compare", "demand", "rival", "select"],
  );
  assert.deepEqual(
    baseline.questions.filter((question) => !question.expectsList).map((question) => question.id).sort(),
    ["awareness", "defense", "scenario"],
  );
});

test("对比题：有竞品就点名，没有竞品用通用说法（不再跳过，保证各档分母稳定）", () => {
  const without = buildSampleSpec({ brandName: "A", sampling: { profile: "baseline" } }, ENGINES);
  const genericCompare = without.questions.find((question) => question.id === "compare");
  assert.ok(genericCompare, "没有竞品也要生成对比题（通用说法）");
  assert.equal(genericCompare.text.includes("甲品牌"), false);

  const withCompetitor = buildSampleSpec(
    { brandName: "A", competitors: ["甲品牌"], sampling: { profile: "baseline" } },
    ENGINES,
  );
  const compare = withCompetitor.questions.find((question) => question.id === "compare");
  assert.ok(compare);
  assert.ok(compare.text.includes("甲品牌"));
});

test("自定义题面优先，档位切 custom，超量按上限截断", () => {
  const texts = Array.from({ length: 20 }, (_, index) => `第 ${index + 1} 题：怎么选？`);
  const spec = buildSampleSpec({ brandName: "A", sampling: { profile: "quick", questions: texts } }, ENGINES);
  assert.equal(spec.profile, "custom");
  assert.equal(spec.questions.length, MAX_CUSTOM_QUESTIONS);
  assert.equal(spec.plannedCalls, MAX_CUSTOM_QUESTIONS * 2 * 2);
});

test("重复题面被去重（空白差异也算重复）", () => {
  const spec = buildSampleSpec(
    { brandName: "A", sampling: { questions: ["怎么选？", "怎么 选？", "还有呢？"] } },
    ENGINES,
  );
  assert.equal(spec.questions.length, 2);
});

test("轮次被夹到 1–5", () => {
  assert.equal(buildSampleSpec({ brandName: "A", sampling: { rounds: 0 } }, ENGINES).rounds, 1);
  assert.equal(buildSampleSpec({ brandName: "A", sampling: { rounds: 99 } }, ENGINES).rounds, 5);
});

test("没有引擎 / 空品牌名都明确报错", () => {
  assert.throws(() => buildSampleSpec({ brandName: "A" }, []), /没有已配置的引擎/);
  assert.throws(() => buildSampleSpec({ brandName: "   " }, ENGINES), /品牌名不能为空/);
});

test("题面全是空白行时不报错，按该档位默认题面回落", () => {
  const spec = buildSampleSpec(
    { brandName: "A", categoryTerm: "护肤品", sampling: { questions: ["  ", "\t"] } },
    ENGINES,
  );
  assert.equal(spec.profile, "standard");
  assert.equal(spec.questions.length, 4);
  assert.ok(spec.questions.every((q) => q.text.trim().length > 0));
});

test("describeSpec 只给模式名，不暴露调用量（成本口径）", () => {
  const spec = buildSampleSpec({ brandName: "A", categoryTerm: "护肤品" }, ENGINES);
  assert.equal(describeSpec(spec), "标准模式");
  assert.equal(/次调用|题 ×|轮 ×/.test(describeSpec(spec)), false);
});

// ---------------- 前端「本次计划 N 题」必须与服务端分母同口径 ----------------
// 这条守的是一类 bug：首页自己写死「baseline = 6 题」，而模板实际有 8 条，
// 客户看到的计划数和报告里的分母对不上。下面直接拿 estimateQuestionCount
// 与 buildSampleSpec 的真实题数对拍，口径一漂就红。
test("estimateQuestionCount 与 buildSampleSpec 的实际题数逐一对拍", () => {
  const cases: Array<{ hasCategory: boolean; hasCompetitor: boolean }> = [
    { hasCategory: true, hasCompetitor: true },
    { hasCategory: true, hasCompetitor: false },
    { hasCategory: false, hasCompetitor: true },
    { hasCategory: false, hasCompetitor: false },
  ];
  const profiles = ["quick", "standard", "baseline"] as const;

  for (const profile of profiles) {
    for (const shape of cases) {
      const req = {
        brandName: "蔚来",
        ...(shape.hasCategory ? { categoryTerm: "新能源汽车" } : {}),
        ...(shape.hasCompetitor ? { competitors: ["理想"] } : {}),
        sampling: { profile },
      };
      const spec = buildSampleSpec(req, ENGINES);
      assert.equal(
        estimateQuestionCount(profile, shape),
        spec.questions.length,
        `${profile} / 品类:${shape.hasCategory} / 竞品:${shape.hasCompetitor} 的估算题数与实际不符`,
      );
    }
  }
});

test("estimateQuestionCount 的边界：模板总能生成，题数只由档位决定；custom 不参与估算", () => {
  assert.equal(estimateQuestionCount("baseline", { hasCategory: false, hasCompetitor: false }), 8);
  assert.equal(estimateQuestionCount("standard", { hasCategory: false, hasCompetitor: false }), 4);
  assert.equal(estimateQuestionCount("quick", { hasCategory: false, hasCompetitor: false }), 3);
  assert.equal(estimateQuestionCount("baseline", { hasCategory: true, hasCompetitor: true }), 8);
  // custom 的题数由客户填的条数决定，展示层另算
  assert.equal(estimateQuestionCount("custom", { hasCategory: true, hasCompetitor: true }), 0);
});

test("行业题包：本地/工业/专业服务问法不同，但题数与分层不变", () => {
  const local = buildSampleSpec({ brandName: "A", industry: "本地生活", categoryTerm: "家政" }, ENGINES);
  assert.match(local.questions.find((q) => q.id === "demand")!.text, /本地/);

  const industrial = buildSampleSpec({ brandName: "A", industry: "工业制造", categoryTerm: "除湿机" }, ENGINES);
  assert.match(industrial.questions.find((q) => q.id === "demand")!.text, /采购/);

  const pro = buildSampleSpec({ brandName: "A", industry: "专业服务", categoryTerm: "品牌策划" }, ENGINES);
  assert.match(pro.questions.find((q) => q.id === "demand")!.text, /服务商/);

  // 题包只改措辞，不改题数与分层：免费档分母必须稳定
  assert.deepEqual(local.questions.map((q) => q.id), pro.questions.map((q) => q.id));
  assert.deepEqual(industrial.questions.map((q) => q.id), pro.questions.map((q) => q.id));
});
