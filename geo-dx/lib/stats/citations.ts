// ============================================================
// AI 回答引用域名分布
//
// 这是「来源分布」在只用 AI 平台数据之后的替代口径：不再统计小红书/抖音有多少条内容，
// 而是统计 **AI 在回答里实际引用了谁** —— 对 GEO 来说这才是那个「信源」的意思，
// 因为 AI 下一次生成时读到的就是这些域名。
//
// 分母写死：citedAnswers = 至少给出一个可解析域名的有效回答数。
// 不拿总回答数当分母——绝大多数回答压根不给链接，用总数当分母会把占比压到 5% 以下，
// 看起来像「没人引用」，而真相是「多数回答没有引用行为」。
// 同一回答里同域名出现多次只算 1 次命中；链接数另记 urls，
// 且同一 URL 在 sources 与正文重复出现时只计 1 次，避免 urls 虚高。
// ============================================================
import type { CitationDomainMeta, CitationDomainRow } from "../types";

const URL_RE = /https?:\/\/[^\s<>"'()（）【】[\]，。；、]+/gi;

/** 从自由文本里抠出 URL（去掉中英文尾标点） */
export function extractUrls(text: string): string[] {
  const found = text.match(URL_RE) ?? [];
  const cleaned = found.map((url) => url.replace(/[.,;:!?、。；：！？)\]}」』]+$/, ""));
  return Array.from(new Set(cleaned));
}

/** 取主机名：小写、去 www.；非法 URL 返回 null（不猜） */
export function domainOf(url: string): string | null {
  try {
    const host = new URL(url).hostname.toLowerCase().replace(/^www\./, "");
    return host || null;
  } catch {
    return null;
  }
}

export interface CitationEntry {
  /** 回答正文（里面可能夹着链接） */
  answer: string;
  /** 引擎结构化返回的引用列表（多数直连不给，给了就一起算） */
  sources?: readonly string[];
}

export interface CitationAggregate {
  rows: CitationDomainRow[];
  meta: CitationDomainMeta;
}

function tallyFor(entry: CitationEntry): Map<string, number> {
  // sources 与正文常常是同一批链接的两个副本（引擎把引用同时放两处），
  // 直接拼接会把同一 URL 计两次、让 urls 虚高并与 answers 口径打架。
  // 先合并、再按 URL 字符串去重（trim 后比较），最后按域名计数。
  // 只按 URL 去重、不按域名去重：同一回答里两个不同 URL 指向同一域名，
  // 是真实的两次引用，仍应计 2 次。
  const merged = [...(entry.sources ?? []), ...extractUrls(entry.answer)].map((url) => url.trim());
  const urls = Array.from(new Set(merged.filter((url) => url.length > 0)));
  const perDomain = new Map<string, number>();
  for (const url of urls) {
    const domain = domainOf(url);
    if (!domain) continue;
    perDomain.set(domain, (perDomain.get(domain) ?? 0) + 1);
  }
  return perDomain;
}

/**
 * @param cap 报告最多展示多少个域名（其余截断，但 distinctDomains 仍是真实总数）
 */
export function aggregateCitationDomains(entries: Iterable<CitationEntry>, cap = 20): CitationAggregate {
  const answers = new Map<string, number>();
  const urls = new Map<string, number>();
  let totalAnswers = 0;
  let citedAnswers = 0;

  for (const entry of entries) {
    totalAnswers += 1;
    const perDomain = tallyFor(entry);
    if (perDomain.size === 0) continue;
    citedAnswers += 1;
    for (const [domain, count] of perDomain) {
      answers.set(domain, (answers.get(domain) ?? 0) + 1);
      urls.set(domain, (urls.get(domain) ?? 0) + count);
    }
  }

  const rows: CitationDomainRow[] = [...answers.entries()]
    .map(([domain, count]) => ({
      domain,
      answers: count,
      urls: urls.get(domain) ?? count,
      share: citedAnswers === 0 ? null : Math.round((count / citedAnswers) * 1e4) / 1e4,
    }))
    .sort((a, b) => b.answers - a.answers || a.domain.localeCompare(b.domain))
    .slice(0, cap);

  return {
    rows,
    meta: { citedAnswers, totalAnswers, distinctDomains: answers.size },
  };
}
