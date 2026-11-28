import test from "node:test";
import assert from "node:assert/strict";
import {
  coreBrandName,
  factMentioned,
  firstMentionRank,
  isListAnswer,
  judgeBrandText,
  listContainsBrand,
  normalizeText,
} from "../lib/judge.ts";

test("全角与大小写归一化后仍能命中", () => {
  const judged = judgeBrandText("我推荐ＡＢＣ科技，续航不错。", "abc科技");
  assert.equal(judged.brandMentioned, true);
  assert.equal(judged.explicitUnknown, false);
});

test("品牌名带空格或全角标点时按去分隔符再匹配", () => {
  assert.equal(judgeBrandText("小米 科技的产品线很长。", "小米科技").brandMentioned, true);
  assert.equal(judgeBrandText("小米·科技的产品线很长。", "小米科技").brandMentioned, true);
});

test("品牌名只出现在拒答句里 → 判明确拒答，不算提及", () => {
  const judged = judgeBrandText("抱歉，我不了解这个品牌，也没有相关公开信息。".replace("这个品牌", "某某科技"), "某某科技");
  assert.equal(judged.brandMentioned, false);
  assert.equal(judged.explicitUnknown, true);
  assert.ok(judged.matched.length >= 1);
});

test("拒答句与实质句并存时，以实质句为准（不能一句「不了解」把整条杀掉）", () => {
  const answer = "我不了解某某科技的财务状况。不过某某科技的扫地机确实口碑不错，很多评测都提到它。";
  const judged = judgeBrandText(answer, "某某科技");
  assert.equal(judged.brandMentioned, true);
  assert.equal(judged.explicitUnknown, false);
});

test("完全没出现品牌名 → 既不提及也不算拒答", () => {
  const judged = judgeBrandText("这个品类里还有不少小众品牌，建议按预算挑选。", "某某科技");
  assert.equal(judged.brandMentioned, false);
  assert.equal(judged.explicitUnknown, false);
  assert.deepEqual(judged.matched, []);
});

test("空回答与空品牌名不产生误判", () => {
  assert.deepEqual(judgeBrandText("", "某某科技"), { brandMentioned: false, explicitUnknown: false, matched: [] });
  assert.deepEqual(judgeBrandText("某某科技不错", "  "), { brandMentioned: false, explicitUnknown: false, matched: [] });
});

test("matched 片段截断到 60 字以内，最多 3 条", () => {
  const long = `某某科技的${"优点".repeat(80)}。`;
  const judged = judgeBrandText(`${long}${long}${long}${long}`, "某某科技");
  assert.equal(judged.matched.length, 3);
  for (const item of judged.matched) assert.ok(item.length <= 61, item);
});

test("normalizeText 把全角空格与多余空白压掉", () => {
  assert.equal(normalizeText("  Ａ  Ｂ\u3000Ｃ "), "a b c");
});

test("注册名含通用后缀时，回答只说核心名也算提及（蔚来汽车 → 蔚来）", () => {
  const answer = "蔚来（NIO）是中国一家定位高端的智能电动汽车品牌，换电体系是它的核心差异点。";
  const judgement = judgeBrandText(answer, "蔚来汽车");
  assert.equal(judgement.brandMentioned, true);
  assert.equal(judgement.explicitUnknown, false);
});

test("核心名只在拒答句里出现，仍然算明确拒答", () => {
  const judgement = judgeBrandText("抱歉，我不了解蔚来这个品牌，无法评价。", "蔚来汽车");
  assert.equal(judgement.brandMentioned, false);
  assert.equal(judgement.explicitUnknown, true);
});

test("去后缀不会把品牌名削成单字，也不会对纯 ASCII 短名乱猜", () => {
  assert.equal(coreBrandName("汽车"), null);
  assert.equal(coreBrandName("ab科技"), null);
  assert.equal(coreBrandName("abcdef"), null);
  // 只削一次后缀（规则可预测）：有限公司削掉后停手，不会连「科技」一起削没
  assert.equal(coreBrandName("深圳某某科技有限公司"), "深圳某某科技");
  // 去掉后缀后仍是完整品牌名
  assert.equal(coreBrandName("小米之家"), "小米");
});


// ---------------- P1：别名 + 清单解析 ----------------
test("别名能命中：客户填了英文名/简称时，回答里用简称也算提及", () => {
  const answer = "推荐 Stone Media，它在品牌全案上口碑不错。";
  const without = judgeBrandText(answer, "成都市问石传媒有限公司");
  assert.equal(without.brandMentioned, false, "没有别名时不猜");
  const withAlias = judgeBrandText(answer, "成都市问石传媒有限公司", ["Stone Media", "问石"]);
  assert.equal(withAlias.brandMentioned, true);
});

test("清单型答案识别：≥3 条枚举项才算清单", () => {
  assert.equal(isListAnswer("1. 甲公司\n2. 乙公司\n3. 丙公司"), true);
  assert.equal(isListAnswer("- 甲公司\n- 乙公司\n- 丙公司"), true);
  assert.equal(isListAnswer("1. 甲公司\n2. 乙公司"), false, "少于 3 条不当清单");
  assert.equal(isListAnswer("甲公司不错，乙公司也可以，建议多比较。"), false);
});

test("清单里点到品牌才算候选；正文随口一提不算", () => {
  const inList = "可以看这几家：\n1. 甲公司\n2. 问石传媒\n3. 丙公司";
  const notInList = "先说结论：问石传媒这类公司不少。\n1. 甲公司\n2. 乙公司\n3. 丙公司";
  assert.equal(listContainsBrand(inList, "问石传媒"), true);
  assert.equal(listContainsBrand(notInList, "问石传媒"), false);
  // 别名同样适用于清单判定
  assert.equal(listContainsBrand("1. 甲\n2. Stone Media\n3. 丙", "成都市问石传媒有限公司", ["Stone Media"]), true);
});

// ---------------- 首位提及排名 + 关键事实 ----------------
test("首位提及排名：在竞品之前被点到算第 1，之后算第 2/3", () => {
  const answer = "可以考虑这几家：先看理想，再看蔚来，最后是小鹏。";
  assert.equal(firstMentionRank(answer, "蔚来", [], ["理想", "小鹏"]), 2);
  assert.equal(firstMentionRank("蔚来不错，理想也可以。", "蔚来", [], ["理想"]), 1);
  assert.equal(firstMentionRank("只提到理想。", "蔚来", [], ["理想"]), null, "没提到品牌不参与排名");
  // 别名参与定位
  assert.equal(firstMentionRank("先看理想，再看 Stone Media", "问石传媒", ["Stone Media"], ["理想"]), 2);
});

test("关键事实核对：字面命中才算讲到，不猜", () => {
  assert.equal(factMentioned("我们的价格区间是 2-5 万，按项目收费。", "价格 2-5 万"), true);
  assert.equal(factMentioned("已通过 ISO9001 认证。", "ISO9001 认证"), true);
  assert.equal(factMentioned("这家公司服务不错。", "ISO9001 认证"), false);
  assert.equal(factMentioned("", "价格 2-5 万"), false);
});
