import test from "node:test";
import assert from "node:assert/strict";
import { evaluateGate, DEFAULT_THRESHOLDS } from "../lib/stages/gate";
import { gateGroupForSlot } from "../lib/sampling";
import type { EngineRate, RateStat, SampleCell } from "../lib/types";

const stat = (p: number | null, n: number): RateStat => ({ p, n, ci95: p === null ? null : [0, 1] });

/**
 * 手搓格子：默认按轮次奇偶给 group —— 这是**旧采集口径**（也是旧工件落盘时的形态），
 * 下面的兼容用例仍需要它。按真实采集规则分组请用 `collectedCells`。
 */
function cell(
  engine: SampleCell["engine"],
  answer: string,
  mentioned: boolean,
  index: number,
  round = index + 1,
): SampleCell {
  return {
    index,
    engine,
    question: `q${index}`,
    round,
    group: round % 2 === 1 ? "A" : "B",
    status: "ok",
    answer,
    sources: [],
    brandMentioned: mentioned,
    judged: "observed",
    errorCode: null,
    durationMs: 100,
  };
}

/** 旧口径：奇数轮 = A、偶数轮 = B（4 题 × 3 轮时 A 8 条 / B 4 条） */
const legacyParity = (round: number): "A" | "B" => (round % 2 === 1 ? "A" : "B");

/**
 * 按**采集侧真实分组规则**造一批格子（等价于 collect 跑完 N 题 × R 轮的一家电）。
 * 分组只由 (题序, 轮次) 决定，所以直接用 gateGroupForSlot，和线上落盘同一条规则。
 */
function collectedCells(
  answer: (questionIndex: number, round: number) => string,
  questions: number,
  rounds: number,
  rule: (questionIndex: number, round: number) => "A" | "B" = gateGroupForSlot,
): SampleCell[] {
  const cells: SampleCell[] = [];
  let index = 0;
  for (let questionIndex = 0; questionIndex < questions; questionIndex += 1) {
    for (let round = 1; round <= rounds; round += 1) {
      cells.push({
        index,
        engine: "deepseek",
        question: `q${questionIndex}`,
        round,
        group: rule(questionIndex, round),
        status: "ok",
        answer: answer(questionIndex, round),
        sources: [],
        brandMentioned: true,
        judged: "observed",
        errorCode: null,
        durationMs: 100,
      });
      index += 1;
    }
  }
  return cells;
}

/** 4 道题的稳定回答：每轮复述基本同一段（模拟「重跑稳定」） */
const STABLE = [
  "某某科技的护肤品配方温和。",
  "某某科技的口碑不错。",
  "某某科技偏向修护。",
  "推荐某某科技。",
];

/**
 * 第 3 轮撞上限流/拒答模板：4 个题面都回同一段话术。
 * 这就是旧分组下「A 组多出来的那批内容」——B 组（只有第 2 轮）从没见过它，
 * 并集被撑大、交集不变，Jaccard 被机械压低（实测 0.4565，与评审复现的 0.4928 同一量级）。
 */
const BOILER = "抱歉，当前请求过多，请稍后再试，建议稍后重试或更换网络环境后再来询问。";

/** 第 3 轮每题都给出互不相同的新答案：这是真实的内容漂移，等量后也应继续被看到 */
const DRIFT = [
  "某某科技的护肤品我用过，保湿一般，但包装好看。",
  "某某科技最近出了新品，客服响应有点慢。",
  "某某科技在敏感肌人群里讨论挺多，比同类价格偏高。",
  "对比几个牌子后，我最后还是选了某某科技。",
];

function rate(engine: EngineRate["engine"], p: number | null, n: number): EngineRate {
  return { engine, name: engine, status: n > 0 ? "ok" : "error", rate: stat(p, n), errorCode: null };
}

/** 同一家引擎的两批样本：内容高度重合（模拟「重跑稳定」） */
const stableSameEngine = [
  cell("deepseek", "某某科技的护肤品配方温和，适合敏感肌。", true, 0, 1),
  cell("deepseek", "这个品类里某某科技口碑不错，主打温和。", true, 1, 3),
  cell("deepseek", "某某科技的配方偏温和，敏感肌可以考虑。", true, 2, 2),
  cell("deepseek", "推荐某某科技，温和不刺激。", true, 3, 4),
];

test("有效回答不足 → skipped，并说清样本太薄", () => {
  const verdict = evaluateGate({
    cells: stableSameEngine.slice(0, 2),
    byEngine: [rate("deepseek", 1, 2)],
    mentionRate: stat(1, 2),
  });
  assert.equal(verdict.status, "skipped");
  assert.match(verdict.reason, /低于闸口要求/);
  assert.equal(verdict.jaccard, null);
  assert.equal(verdict.mode, "same_engine");
});

test("只跑了一轮（没有 B 组）→ skipped，理由指向轮次不够而不是「只有一条链路」", () => {
  const cells = [
    cell("deepseek", "某某科技配方温和。", true, 0, 1),
    cell("deepseek", "某某科技口碑不错。", true, 1, 1),
    cell("deepseek", "某某科技值得买。", true, 2, 1),
    cell("deepseek", "某某科技性价比高。", true, 3, 1),
  ];
  const verdict = evaluateGate({
    cells,
    byEngine: [rate("deepseek", 1, 4)],
    mentionRate: stat(1, 4),
  });
  assert.equal(verdict.status, "skipped");
  assert.match(verdict.reason, /两组各/);
  assert.match(verdict.reason, /至少跑 2 轮/);
});

test("同一家引擎 A/B 两批说法一致 → passed，并给出主引擎与两组样本量", () => {
  const verdict = evaluateGate({
    cells: stableSameEngine,
    byEngine: [rate("deepseek", 1, 4)],
    mentionRate: stat(1, 4),
  });
  assert.equal(verdict.status, "passed");
  assert.equal(verdict.primaryEngine, "deepseek");
  assert.deepEqual(verdict.groups, { a: 2, b: 2 });
  assert.deepEqual(verdict.chains, ["deepseek", "deepseek"]);
  assert.ok((verdict.jaccard ?? 0) >= DEFAULT_THRESHOLDS.minJaccard);
  assert.equal(verdict.mentionDelta, 0);
});

test("同一家引擎 A/B 两批各说各的 → rejected，理由指向 Jaccard", () => {
  const cells = [
    cell("deepseek", "配方温和，敏感肌友好，成分干净。", true, 0, 1),
    cell("deepseek", "主打修护屏障，适合换季使用。", true, 1, 3),
    cell("deepseek", "完全无关的回答：今天天气不错，适合出门散步。", false, 2, 2),
    cell("deepseek", "另一段无关内容：股票市场今天震荡上行。", false, 3, 4),
  ];
  const verdict = evaluateGate({
    cells,
    byEngine: [rate("deepseek", 0.5, 4)],
    mentionRate: stat(0.5, 4),
  });
  assert.equal(verdict.status, "rejected");
  assert.match(verdict.reason, /几乎不重合|Jaccard/);
  assert.match(verdict.reason, /同一家引擎重跑/);
});

test("同一家引擎两批提及率差距过大 → rejected，理由指向差值", () => {
  // 文本高度重合（Jaccard 能过），但一组提了品牌、一组没提 → 差值触顶
  const cells = [
    cell("deepseek", "某某科技的护肤品配方温和，适合敏感肌。", true, 0, 1),
    cell("deepseek", "这个品类里某某科技口碑不错，主打温和。", true, 1, 3),
    cell("deepseek", "某品牌的护肤品配方温和，适合敏感肌。", false, 2, 2),
    cell("deepseek", "这个品类里某品牌口碑不错，主打温和。", false, 3, 4),
  ];
  const verdict = evaluateGate({
    cells,
    byEngine: [rate("deepseek", 0.5, 4)],
    mentionRate: stat(0.5, 4),
  });
  assert.equal(verdict.status, "rejected");
  assert.match(verdict.reason, /相差|强依赖采样时刻/);
  assert.ok((verdict.mentionDelta ?? 0) > DEFAULT_THRESHOLDS.maxDelta);
  assert.ok((verdict.jaccard ?? 0) >= DEFAULT_THRESHOLDS.minJaccard, "应是通过 Jaccard 但栽在差值上");
});

test("新口径的关键用例：跨厂商完全不重合，但同引擎 A/B 稳定 → 仍然 passed", () => {
  const cells = [
    // DeepSeek 两批高度一致
    ...stableSameEngine,
    // GLM 说的是另一套东西（跨厂商本来就该不同）
    cell("zhipu", "量子计算需要极低温环境。", false, 10, 1),
    cell("zhipu", "超导材料是另一个话题。", false, 11, 3),
    cell("zhipu", "半导体工艺节点在持续缩小。", false, 12, 2),
    cell("zhipu", "光刻机是关键设备之一。", false, 13, 4),
  ];
  const verdict = evaluateGate({
    cells,
    byEngine: [rate("deepseek", 1, 4), rate("zhipu", 0, 4)],
    mentionRate: stat(0.5, 8),
  });
  assert.equal(verdict.status, "passed", "旧口径会因为跨厂商标记 rejected，新口径不该误伤");
  assert.equal(verdict.primaryEngine, "deepseek");
  // 跨厂商重合度作为探索指标保留，且应该很低
  const pair = verdict.exploratory?.pairs.find((item) => item.a === "deepseek" && item.b === "zhipu");
  assert.ok(pair, "exploratory 里应记录跨厂商对");
  assert.ok(pair!.jaccard < DEFAULT_THRESHOLDS.minJaccard, "跨厂商重合度低是预期内的，不应参与判定");
});

test("失败与跳过不参与闸口分母", () => {
  const failed: SampleCell = {
    ...cell("deepseek", "", false, 9, 2),
    status: "error",
    errorCode: "timeout",
    judged: "missing",
  };
  const verdict = evaluateGate({
    cells: [...stableSameEngine, failed],
    byEngine: [rate("deepseek", 1, 4)],
    mentionRate: stat(1, 4),
  });
  assert.equal(verdict.status, "passed");
  assert.equal(verdict.thresholds.minJaccard, DEFAULT_THRESHOLDS.minJaccard);
  assert.deepEqual(verdict.groups, { a: 2, b: 2 });
});

// ============================================================
// 2026-11-28 口径修正：A/B 两组必须等量
//
// 旧分组是「奇数轮 = A / 偶数轮 = B」，轮次为奇数时两组样本量会差一倍：
// 实测 4 题 × 3 轮 = A 8 条 / B 4 条（4 题 × 2 轮才是 4/4）。Jaccard 比的是集合，
// 成员多的一组多带进「只有它见过」的内容，交集不变、并集被撑大 —— 同一份内容也会被
// 算成「两批不一致」。下面几条守的就是这个：等量、可复算、不静默、不洗白真实漂移。
// ============================================================

test("rounds=3（4 题）→ A/B 等量 6:6，且 A + B 等于有效样本数", () => {
  const cells = collectedCells((questionIndex) => STABLE[questionIndex], 4, 3);
  assert.equal(cells.length, 12);

  // 机制：每一轮的样本都被对半分给两组（不是「前几轮全给 A」）
  for (let round = 1; round <= 3; round += 1) {
    const inRound = cells.filter((item) => item.round === round);
    assert.equal(inRound.filter((item) => item.group === "A").length, 2, `第 ${round} 轮应对半分给两组`);
    assert.equal(inRound.filter((item) => item.group === "B").length, 2, `第 ${round} 轮应对半分给两组`);
  }

  const verdict = evaluateGate({ cells, byEngine: [], mentionRate: stat(1, 12) });
  assert.equal(verdict.status, "passed");
  assert.ok(verdict.groups, "闸口应给出两组样本量");
  assert.equal(verdict.groups!.a, verdict.groups!.b, "A/B 必须等量，否则 Jaccard 会被机械压低");
  assert.equal(verdict.groups!.a, 6);
  assert.equal(verdict.groups!.a + verdict.groups!.b, cells.filter((item) => item.status === "ok").length);
  assert.doesNotMatch(verdict.reason, /两组样本量不等/, "等量时不该出现不等量警告");
});

test("rounds=2（4 题）→ 仍是 {a:4,b:4}（不回归）", () => {
  const verdict = evaluateGate({
    cells: collectedCells((questionIndex) => STABLE[questionIndex], 4, 2),
    byEngine: [],
    mentionRate: stat(1, 8),
  });
  assert.equal(verdict.status, "passed");
  assert.deepEqual(verdict.groups, { a: 4, b: 4 });
});

test("同一份 evidence 重复调用 → 分组与 Jaccard 完全一致（确定性，和格子顺序无关）", () => {
  const cells = collectedCells((questionIndex, round) => (round === 3 ? BOILER : STABLE[questionIndex]), 4, 3);
  const first = evaluateGate({ cells, byEngine: [], mentionRate: stat(1, 12) });
  const second = evaluateGate({ cells: [...cells].reverse(), byEngine: [], mentionRate: stat(1, 12) });
  assert.deepEqual(first.groups, second.groups);
  assert.equal(first.jaccard, second.jaccard);
  assert.equal(first.status, second.status);
  assert.equal(first.reason, second.reason);
});

test("A 组多出一整轮内容 → 等量后不再从 1.0 掉到 ~0.49；真实漂移不被洗白", () => {
  const withBoiler = (questionIndex: number, round: number) =>
    round === 3 ? BOILER : STABLE[questionIndex];

  // 旧分组（奇偶轮）：A = 第 1、3 轮 = 8 条，B = 第 2 轮 = 4 条。
  // A 里多出的 4 条模板话术 B 组从没见过 → 复现评审报的「同一内容 J 掉到 ~0.49」。
  const legacy = evaluateGate({
    cells: collectedCells(withBoiler, 4, 3, (_questionIndex, round) => legacyParity(round)),
    byEngine: [],
    mentionRate: stat(1, 12),
  });
  assert.deepEqual(legacy.groups, { a: 8, b: 4 });
  assert.ok(
    (legacy.jaccard ?? 0) > 0.4 && (legacy.jaccard ?? 0) < 0.55,
    `旧分组应复现 ~0.49 的机械压低，实际 ${legacy.jaccard}`,
  );
  assert.match(legacy.reason, /两组样本量不等（A 8 条 \/ B 4 条），Jaccard 会被压低/, "不等量必须写进 reason");

  // 等量分组：两组都拿到 4 条共享内容 + 同一段模板 → 证据集相同，J 回到 1.0
  const balanced = evaluateGate({
    cells: collectedCells(withBoiler, 4, 3),
    byEngine: [],
    mentionRate: stat(1, 12),
  });
  assert.deepEqual(balanced.groups, { a: 6, b: 6 });
  assert.equal(balanced.jaccard, 1, "等量后同一份内容不应再被样本量差异压低");

  // 反向守一条：真实漂移（第 3 轮每题都是新答案）不能因为等量就被算成稳定。
  const drifted = evaluateGate({
    cells: collectedCells((questionIndex, round) => (round === 3 ? DRIFT[questionIndex] : STABLE[questionIndex]), 4, 3),
    byEngine: [],
    mentionRate: stat(1, 12),
  });
  assert.deepEqual(drifted.groups, { a: 6, b: 6 });
  assert.ok((drifted.jaccard ?? 1) < 0.5, `真实漂移应继续被看到，实际 ${drifted.jaccard}`);
  assert.notEqual(drifted.jaccard, 1);
});

test("题数 × 轮次为奇数（3 题 × 3 轮 = 9 条）→ 确实等不了量时，reason 必须写明", () => {
  const cells = collectedCells(
    (questionIndex, round) => (round === 3 ? DRIFT[questionIndex] : STABLE[questionIndex]),
    3,
    3,
  );
  const verdict = evaluateGate({ cells, byEngine: [], mentionRate: stat(1, 9) });
  assert.deepEqual(verdict.groups, { a: 5, b: 4 });
  assert.match(verdict.reason, /两组样本量不等（A 5 条 \/ B 4 条），Jaccard 会被压低/);
});

test("只跑 1 轮：等量分组后两组都非空，但那是不同题面 → 仍然 skipped", () => {
  const cells = collectedCells((questionIndex) => STABLE[questionIndex], 4, 1);
  // 分组等量后 A/B 各 2 条，会满足「两组各 ≥2 条」，所以闸口必须另守一道「≥2 轮」
  assert.equal(cells.filter((item) => item.group === "A").length, 2);
  assert.equal(cells.filter((item) => item.group === "B").length, 2);

  const verdict = evaluateGate({ cells, byEngine: [], mentionRate: stat(1, 4) });
  assert.equal(verdict.status, "skipped");
  assert.equal(verdict.jaccard, null);
  assert.match(verdict.reason, /同一轮/);
  assert.match(verdict.reason, /≥2/);
});
