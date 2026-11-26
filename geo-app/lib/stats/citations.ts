// ============================================================
// AI 回答的引用域名分布（纯函数，零外部依赖）
//
// 为什么要有它：产品口径改成「只用 AI 平台数据」后，原来的「各平台内容量」
// 那条轴（8 个内容平台）整条下线；但「AI 到底引了谁的信源」这件事本身属于
// AI 回答层数据 —— 引用来自回答自带（或正文里的链接），不需要任何外部检索。
//
// 口径（写死，不交给模型）：
//   - 分母 citedAnswers = 至少给出一个可解析域名的有效回答数；它为 0 时 share = null（不是 0）
//   - 同一回答里同一域名出现多次，只算 hits 一次（回答级命中），链接数另记 urls
//   - 同一条回答可引用多个域名 ⇒ 各行 share 之和可能大于 1，这是多标签占比，不是错误
//   - 域名归一化一律走 lib/stats/jaccard.ts 的 hostOf（小写、去 www.、去结尾点、去端口）
// ============================================================
import type { CitationDomainMeta, CitationDomainRow } from "../types";
import { hostOf } from "./jaccard";

const URL_RE = /https?:\/\/[^\s<>"'()（）【】[\]，。；、]+/gi;

/** 从回答正文里抽 URL；只认 http(s)，尾部标点剥掉（与 SOP 采样统计同一口径） */
export function extractUrls(text: string): string[] {
  if (typeof text !== "string" || text.length === 0) return [];
  const found = text.match(URL_RE) ?? [];
  return found.map((u) => u.replace(/[.,;:!?]+$/, ""));
}

/** 参与引用统计的一条回答 */
export interface CitationEntry {
  answer: string;
  /** 采集层单独回传的引用来源（带检索的通道正文里只有 [citation:n]）；优先于正文抽 URL */
  sources?: string[];
  /** false = 采集失败/空回答，不进分母 */
  valid?: boolean;
}

export interface CitationAggregate {
  rows: CitationDomainRow[];
  meta: CitationDomainMeta;
}

/** 四舍五入到 4 位小数并消除 -0 */
function round4(value: number): number {
  const rounded = Math.round(value * 1e4) / 1e4;
  return rounded === 0 ? 0 : rounded;
}

/**
 * 聚合「AI 回答引用了哪些域名」。
 *
 * @param entries 逐条回答（顺序不影响结果）
 * @param cap 返回行数上限（默认 20，按 answers 降序截断；distinctDomains 始终是真实总数）
 */
export function aggregateCitationDomains(
  entries: Iterable<CitationEntry>,
  cap = 20
): CitationAggregate {
  const perDomain = new Map<string, { answers: number; urls: Set<string> }>();
  let totalAnswers = 0;
  let citedAnswers = 0;

  for (const entry of entries) {
    if (!entry || entry.valid === false) continue;
    totalAnswers += 1;

    // 优先用采集层回传的来源（正文里可能只有 [citation:n]，抽不出链接）
    const urls = entry.sources && entry.sources.length > 0 ? entry.sources : extractUrls(entry.answer ?? "");

    // 先按回答聚合一遍：同一回答里同一域名的多条链接，只算一次回答命中
    const hitsPerAnswer = new Map<string, Set<string>>();
    for (const url of urls) {
      const host = hostOf(url);
      if (!host) continue;
      let bucket = hitsPerAnswer.get(host);
      if (!bucket) {
        bucket = new Set<string>();
        hitsPerAnswer.set(host, bucket);
      }
      bucket.add(url);
    }
    if (hitsPerAnswer.size === 0) continue;

    citedAnswers += 1;
    for (const [host, links] of hitsPerAnswer) {
      const row = perDomain.get(host) ?? { answers: 0, urls: new Set<string>() };
      row.answers += 1;
      for (const link of links) row.urls.add(link);
      perDomain.set(host, row);
    }
  }

  const distinctDomains = perDomain.size;
  const rows: CitationDomainRow[] = [...perDomain.entries()]
    .map(([domain, value]) => ({
      domain,
      answers: value.answers,
      urls: value.urls.size,
      share: citedAnswers === 0 ? null : round4(value.answers / citedAnswers),
    }))
    .sort((a, b) => b.answers - a.answers || a.domain.localeCompare(b.domain))
    .slice(0, Math.max(0, cap));

  return { rows, meta: { citedAnswers, totalAnswers, distinctDomains } };
}
