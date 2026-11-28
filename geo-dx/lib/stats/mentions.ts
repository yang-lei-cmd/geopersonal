// ============================================================
// 竞品提及对比（AI 回答口径）
//
// 旧口径问的是「小红书上谁内容多」，那是内容量不是可见度：客户要的是
// 「我问 AI 的时候，它会不会把我和竞品一起说出来」。
// 所以这里的分母是**同一批有效回答**，主品牌与竞品用完全相同的判定规则，
// 谁都不能占便宜——这是这份报告唯一能让竞品方也认可的地方。
//
// 去重：NFKC + 小写后同名视为同一主体（「小米」与「小米科技」不合并，
// 合并就变成替客户猜主体了，属于越权）；与主品牌同名的竞品直接跳过。
// ============================================================
import { judgeBrandText, normalizeText } from "../judge";
import type { CompetitorMention } from "../types";
import { rateStat } from "./wilson";

/** 每条主体最多展示几道命中的题面（再多读者也不会看） */
export const HIT_QUESTION_CAP = 5;

export interface MentionEntry {
  question: string;
  answer: string;
}

function uniqueNames(brandName: string, competitors: readonly string[]): string[] {
  const seen = new Set<string>([normalizeText(brandName)]);
  const out: string[] = [];
  for (const raw of competitors) {
    const name = raw.trim();
    if (!name) continue;
    const key = normalizeText(name);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(name);
  }
  return out;
}

/**
 * @param entries 已是「有效回答」的集合（调用方负责先滤掉失败/拒答样本）
 */
export function buildMentionComparison(
  brandName: string,
  competitors: readonly string[],
  entries: Iterable<MentionEntry>,
): CompetitorMention[] {
  const list = [...entries];
  const total = list.length;
  const brand = brandName.trim();

  const targets: { name: string; role: "brand" | "competitor" }[] = [
    { name: brand, role: "brand" },
    ...uniqueNames(brand, competitors).map((name) => ({ name, role: "competitor" as const })),
  ];

  return targets.map(({ name, role }) => {
    let hits = 0;
    const questions: string[] = [];
    for (const entry of list) {
      const judged = judgeBrandText(entry.answer, name);
      if (!judged.brandMentioned) continue;
      hits += 1;
      if (!questions.includes(entry.question)) questions.push(entry.question);
    }
    return {
      name,
      role,
      answers: total,
      hits,
      rate: rateStat(hits, total),
      hitQuestions: questions.slice(0, HIT_QUESTION_CAP),
    };
  });
}
