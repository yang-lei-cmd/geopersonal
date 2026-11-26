// ============================================================
// 「同批问题里，AI 回答提到了谁」——主品牌与竞品的同口径对比
//
// 为什么这么算：竞品对比原先吃的是内容平台语料（红狐 /sources），口径是
// 「各平台内容量对比」，与 AI 回答层不是同一件事。改用 AI 口径后：
//   - 分母相同：同一批问题 × 同一批引擎的有效回答（不是另跑一次、另换一套题）
//   - 判据相同：复用 lib/judge.ts 的唯一实现 judgeBrandText，主品牌与竞品逐字同规则
//   - 不猜：没有有效回答时 p = null（未测），绝不写成 0%
//
// 明确不做（写在这里是防止后来的人往里加）：
//   - 不判「推荐给谁」「谁更被推荐」：文本出现 ≠ 被推荐，更 ≠ 位次
//   - 不判情感与事实准确性
//   - 不做主体消歧：同名不同主体仍需人工复核
// ============================================================
import { judgeBrandText } from "../judge";
import type { CompetitorMention } from "../types";
import { rateStat } from "./wilson";

/** 参与对比的一条回答 */
export interface MentionEntry {
  question: string;
  answer: string;
  /** false = 采集失败/空回答，不进分母 */
  valid?: boolean;
}

/** 每个主体最多保留几个命中题面作为可追溯证据 */
const HIT_QUESTION_CAP = 5;

/**
 * 生成主品牌 + 各竞品的提及对比（主品牌恒在首位）。
 *
 * @param brandName 主品牌名
 * @param competitors 提交的竞品名（去重、去空、与主品牌同名者跳过）
 * @param entries 本次的有效回答集合
 */
export function buildMentionComparison(
  brandName: string,
  competitors: readonly string[],
  entries: Iterable<MentionEntry>
): CompetitorMention[] {
  const rows = [...entries].filter((e) => e && e.valid !== false);
  const total = rows.length;

  // 主体清单：主品牌在前；同名（NFKC + 小写后相同）只留第一次出现的那条
  const targets: { name: string; role: "brand" | "competitor" }[] = [];
  const seen = new Set<string>();
  const push = (raw: string, role: "brand" | "competitor"): void => {
    const name = (raw ?? "").trim();
    const key = name.normalize("NFKC").toLowerCase();
    if (!key || seen.has(key)) return;
    seen.add(key);
    targets.push({ name, role });
  };
  push(brandName, "brand");
  for (const competitor of competitors) push(competitor, "competitor");

  return targets.map((target) => {
    const hitQuestions: string[] = [];
    let hits = 0;
    for (const row of rows) {
      if (!judgeBrandText(row.answer ?? "", target.name).brandMentioned) continue;
      hits += 1;
      const question = row.question.trim();
      if (question && !hitQuestions.includes(question) && hitQuestions.length < HIT_QUESTION_CAP) {
        hitQuestions.push(question);
      }
    }
    return {
      name: target.name,
      role: target.role,
      answers: total,
      hits,
      rate: rateStat(hits, total),
      hitQuestions,
    };
  });
}
