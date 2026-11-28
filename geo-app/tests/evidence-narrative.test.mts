// 证据解读规则层测试：钉住"测到的"与"推断的"边界，防止文案越界。
import { test } from "node:test";
import assert from "node:assert/strict";
import type { DiagnosisResult } from "../lib/types.ts";

// 与项目其他测试一致：用动态 import 拿项目模块（静态 import 在 tsx 下会解析失败）
const { buildEvidenceNarrative } = await import("../lib/evidence-narrative.ts");

/** 造一份最小可用的 result，只覆盖解读层用到的字段 */
function makeResult(over: Partial<Record<string, unknown>> = {}): DiagnosisResult {
  const base = {
    mentionRate: null,
    sample: { planned: 2, enabled: 2, valid: 2, mentioned: 0, skipped: 0, failed: 0, unit: "engine" },
    mentionRateByEngine: {},
    rankingByEngine: {},
    engineStatus: { deepseek: "ok" },
    competitors: [],
    sourceDistribution: [],
    citationDomains: [],
    citationDomainMeta: { citedAnswers: 0, totalAnswers: 2, distinctDomains: 0 },
    evidence: [
      { engine: "deepseek", question: "「测试品牌」怎么样？", answer: "给出一套通用评估框架。", brandMentioned: false, ts: "2026-11-27T12:00:00Z" },
      { engine: "deepseek", question: "「测试品牌」怎么样？", answer: "仍是通用框架。", brandMentioned: false, ts: "2026-11-27T12:00:01Z" },
    ],
    semanticAlignment: null,
    intentCoverage: null,
    warnings: [],
    mode: "live",
  };
  return { ...base, ...over } as unknown as DiagnosisResult;
}

test("未提及 + 引用为空：事实段说没出现，推断段标 inferred 且带推断措辞", () => {
  const n = buildEvidenceNarrative(makeResult(), "测试品牌");
  assert.equal(n.observed.inferred, false);
  assert.equal(n.reading.inferred, true);
  assert.match(n.observed.body.join(""), /都没有出现「测试品牌」/);
  assert.match(n.observed.body.join(""), /没有给出可解析的引用/);
  assert.match(n.reading.body.join(""), /推断，不是测量结论/);
  // 不允许把"未回传"说成"没有信源"
  const all = [n.facts, n.observed, n.reading, n.next].flatMap((s) => s.body).join("");
  assert.doesNotMatch(all, /没有信源|无信源/);
});

test("提到名字但模型说没资料：解读落在「缺可引用材料」", () => {
  const r = makeResult({
    evidence: [
      { engine: "deepseek", question: "「测试品牌」怎么样？", answer: "我无法提供实时评价。", brandMentioned: true, mentionJudgement: "explicit_unknown", ts: "x" },
    ],
  });
  const n = buildEvidenceNarrative(r, "测试品牌");
  assert.match(n.observed.body.join(""), /提到了名字、没接下去讲/);
  assert.match(n.reading.body.join(""), /缺少关于「测试品牌」的可引用材料/);
});

test("有引用回传时：事实段报域名数，动作第一条指向域名来源", () => {
  const r = makeResult({
    citationDomainMeta: { citedAnswers: 2, totalAnswers: 2, distinctDomains: 3 },
    citationDomains: [{ domain: "example.com", answers: 2, urls: 2, share: 1 }],
    evidence: [
      { engine: "deepseek", question: "「测试品牌」怎么样？", answer: "提到了测试品牌。", brandMentioned: true, ts: "x" },
    ],
  });
  const n = buildEvidenceNarrative(r, "测试品牌");
  assert.match(n.observed.body.join(""), /涉及 3 个域名/);
  assert.match(n.next.body[0], /这次被引用的 3 个域名是谁/);
  // 有引用时不应再说"未回传"
  assert.doesNotMatch(n.observed.body.join(""), /没有给出可解析的引用/);
});

test("未参与引擎如实列出，不假装覆盖全部", () => {
  const r = makeResult({ engineStatus: { deepseek: "ok", qwen: "skipped", doubao: "error" } });
  const n = buildEvidenceNarrative(r, "测试品牌");
  assert.match(n.facts.body.join(""), /通义千问/);
  assert.match(n.facts.body.join(""), /豆包/);
});

test("有效回答为 0 时不崩，且摘要说明没有有效回答", () => {
  const r = makeResult({
    sample: { planned: 2, enabled: 2, valid: 0, mentioned: 0, skipped: 2, failed: 0, unit: "engine" },
    engineStatus: { deepseek: "skipped" },
    evidence: [],
    citationDomainMeta: { citedAnswers: 0, totalAnswers: 0, distinctDomains: 0 },
  });
  const n = buildEvidenceNarrative(r, "测试品牌");
  assert.match(n.headline, /没有出现「测试品牌」/);
  assert.equal(n.reading.inferred, true);
});

test("结尾能力边界必须包含「不判推荐位次」", () => {
  const n = buildEvidenceNarrative(makeResult(), "测试品牌");
  assert.match(n.caveat, /不判推荐位次/);
  assert.match(n.caveat, /文本出现不等于被推荐/);
});
