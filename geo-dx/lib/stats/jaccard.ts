// ============================================================
// Jaccard 相似度（闸口的证据）
//
// 闸口要回答的问题是：**这一批结论，到底是市场信号，还是某一家引擎今天心情的发散？**
// 做法是拿两条链路（两家引擎）的「证据集合」比相似度：
//   - 若两家都引用了高度重叠的域名/说法 → Jaccard 高 → 可以往上报；
//   - 若两家各说各的、几乎不重叠 → Jaccard 低 → 这份结论不能外推，宁可标「不可用」。
//
// 空集合的约定：两边都空 → 1（两家都没给证据，在「都没给」这点上是一致的，
// 但上游会因为 n 不足而单独判 rejected，不靠 Jaccard 兜底）；一边空一边非空 → 0。
// ============================================================
import { normalizeText } from "../judge";

export function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  if (a.size === 0 && b.size === 0) return 1;
  let intersection = 0;
  for (const item of a) {
    if (b.has(item)) intersection += 1;
  }
  const union = a.size + b.size - intersection;
  if (union <= 0) return 1;
  return Math.round((intersection / union) * 1e4) / 1e4;
}

/**
 * 把一段回答切成可比对的词元集合（中文按 2-gram，英文/数字按整词）。
 * 不引分词库：2-gram 对「品牌名/品类词/信源名」这种短词的召回足够，
 * 且完全确定性——同样输入永远同一结果，客户复算能对上。
 */
export function shingles(text: string, size = 2): Set<string> {
  const normalized = normalizeText(text).replace(/[\s]+/g, " ");
  const tokens = new Set<string>();

  for (const word of normalized.match(/[a-z0-9][a-z0-9._-]*/g) ?? []) {
    if (word.length >= 2) tokens.add(word);
  }
  for (const run of normalized.match(/[\u4e00-\u9fa5]+/g) ?? []) {
    if (run.length <= size) {
      tokens.add(run);
      continue;
    }
    for (let i = 0; i + size <= run.length; i += 1) {
      tokens.add(run.slice(i, i + size));
    }
  }
  return tokens;
}

/** 一组回答合并后的词元集合（同一链路内的证据面） */
export function evidenceSet(answers: readonly string[]): Set<string> {
  const merged = new Set<string>();
  for (const answer of answers) {
    for (const token of shingles(answer)) merged.add(token);
  }
  return merged;
}
