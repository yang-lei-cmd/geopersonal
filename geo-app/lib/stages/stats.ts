// ============================================================
// SOP 第 3 步：统计口径组装
//
// 只做算术，不做判断：输入 cells，输出可直接进交付件的 StatsArtifact。
// 口径要点（与 sop-pipeline-design.md §6 一致）：
//  - 分母只含 valid=true 的采样；全失败时 p=null（不是 0）
//  - 两条链路的引用域名集合算 Jaccard；任一侧为空集 → null（不是 0）
//  - 域名归一化交给 lib/stats/jaccard.ts，这里不自己写正则
// ============================================================
import { extractUrls } from "../stats/citations";
import { hostOf, jaccard } from "../stats/jaccard";
import { rateStat } from "../stats/wilson";
import { EngineId, RateStat, SampleCell, SamplingSpec, StatsArtifact } from "../types";

// extractUrls 已移到 lib/stats/citations.ts（引用域名分布与采样统计共用同一实现）；
// 这里继续对外导出，保持既有调用方与测试的导入路径不变。
export { extractUrls };

/** 单条链路的引用域名（去重保序） */
export function domainsOf(cells: SampleCell[]): string[] {
  const seen = new Set<string>();
  for (const cell of cells) {
    if (!cell.valid) continue;
    // 优先用采集层单独回传的来源（带检索的通道正文里只有 [citation:n]，抽不出链接），
    // 没有再退回从正文抽 URL——否则 Jaccard 会因「抽不到链接」而恒为 null。
    const urls = cell.sources && cell.sources.length > 0 ? cell.sources : extractUrls(cell.answer);
    for (const url of urls) {
      const host = hostOf(url);
      if (host) seen.add(host);
    }
  }
  return [...seen];
}

/** 一组采样的提及率（分母 = valid 数） */
function summarize(cells: SampleCell[]): RateStat {
  const valid = cells.filter((c) => c.valid);
  const mentioned = valid.filter((c) => c.mentioned).length;
  return rateStat(mentioned, valid.length);
}

export function buildStats(spec: SamplingSpec, cells: SampleCell[]): StatsArtifact {
  const byEngine: Record<string, RateStat> = {};
  const sourceDomains: Record<string, string[]> = {};

  for (const engine of spec.engines) {
    const rows = cells.filter((c) => c.engine === engine);
    if (rows.length === 0) continue;
    byEngine[engine] = summarize(rows);
    sourceDomains[engine] = domainsOf(rows);
  }

  const validAll = cells.filter((c) => c.valid);
  const mentionedAll = validAll.filter((c) => c.mentioned).length;
  const mentionRate = rateStat(mentionedAll, validAll.length);

  const chains = Object.keys(sourceDomains) as EngineId[];
  let jaccardValue: number | null = null;
  let jaccardInput: StatsArtifact["jaccardInput"] = null;
  if (chains.length >= 2) {
    const a = sourceDomains[chains[0]];
    const b = sourceDomains[chains[1]];
    jaccardValue = jaccard(a, b);
    const setA = new Set(a);
    const setB = new Set(b);
    const inter = [...setA].filter((x) => setB.has(x)).length;
    const union = new Set([...setA, ...setB]).size;
    jaccardInput = { aCount: setA.size, bCount: setB.size, inter, union };
  }

  return { mentionRate, byEngine, jaccard: jaccardValue, jaccardInput, sourceDomains, chains };
}

/** 供测试复算用（纯函数，同输入必同输出） */
export const __statsInternals = { summarize, domainsOf, extractUrls };
