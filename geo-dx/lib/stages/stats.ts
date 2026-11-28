// ============================================================
// 统计阶段：把格子变成可交付的数字
//
// 全系统**唯一**产出比率的地方。之所以集中在一处，是为了让「分母是谁」只在这个文件里决定，
// 报告与页面都不许自己再算一遍——GEО 报告最容易出的事故就是三个页面三套分母。
//
// 分母约定：
//   - 主品牌提及率、竞品提及率：**有效回答数**（status=ok），一家一票、公平；
//   - 引用域名占比：**有引用的回答数**（citedAnswers）；
//   - 按引擎的提及率：该引擎自己的有效回答数。
// ============================================================
import { engineName } from "../engines";
import { aggregateCitationDomains } from "../stats/citations";
import { buildMentionComparison } from "../stats/mentions";
import { rateStat } from "../stats/wilson";
import type {
  CandidateStat,
  CitationDomainMeta,
  CitationDomainRow,
  CompetitorMention,
  EngineRate,
  EngineId,
  RateStat,
  SampleCell,
  SampleTally,
} from "../types";

export interface StatsInput {
  cells: readonly SampleCell[];
  spec: { engines: EngineId[]; plannedCalls: number };
  brandName: string;
  competitors?: readonly string[];
}

export interface StatsResult {
  tally: SampleTally;
  mentionRate: RateStat;
  /** 候选命中率：只在 expectsList=true 的有效回答上算（没有这类题时 n=0、p=null） */
  candidate: CandidateStat;
  byEngine: EngineRate[];
  citationDomains: CitationDomainRow[];
  citationDomainMeta: CitationDomainMeta;
  competitorMentions: CompetitorMention[];
}

const isOk = (cell: SampleCell): boolean => cell.status === "ok";

export function computeStats(input: StatsInput): StatsResult {
  const { cells, spec, brandName } = input;
  const okCells = cells.filter(isOk);
  const failed = cells.filter((cell) => cell.status === "error").length;
  const skipped = cells.filter((cell) => cell.status === "skipped").length;

  const tally: SampleTally = {
    planned: spec.plannedCalls,
    executed: okCells.length + failed,
    valid: okCells.length,
    mentioned: okCells.filter((cell) => cell.brandMentioned).length,
    skipped,
    failed,
    unit: "call",
  };

  const mentionRate = rateStat(tally.mentioned, tally.valid);

  // 候选命中率：分母只算「应该给候选名单」的题（expectsList=true）。
  // 命中优先用 candidateMention（清单型答案要求出现在枚举项内），没有该字段时回退 brandMentioned
  // ——旧数据没有 candidateMention，全部按提及回退，不改变历史口径。
  const listCells = okCells.filter((cell) => cell.expectsList === true);
  const isCandidate = (cell: SampleCell): boolean => cell.candidateMention ?? cell.brandMentioned;
  const candidate: CandidateStat = {
    rate: rateStat(listCells.filter(isCandidate).length, listCells.length),
    cells: listCells.length,
    mentions: listCells.filter(isCandidate).length,
    // 分平台候选率：平台来源生态差异极大，合算会掩盖"某个平台根本不推荐你"
    byEngine: spec.engines
      .map((engineId) => {
        const engineList = listCells.filter((cell) => cell.engine === engineId);
        return {
          engine: engineId,
          name: engineName(engineId),
          rate: rateStat(engineList.filter(isCandidate).length, engineList.length),
          cells: engineList.length,
        };
      })
      .filter((row) => row.cells > 0),
  };

  const byEngine: EngineRate[] = spec.engines.map((engineId) => {
    const engineCells = cells.filter((cell) => cell.engine === engineId);
    const engineOk = engineCells.filter(isOk);
    const firstError = engineCells.find((cell) => cell.status === "error");
    // 「没跑」和「跑挂了」必须分开：引擎排进了计划但格子全被跳过（中止/预算耗尽）时，
    // 既没有成功样本也没有错误码，标成 error 就是给客户一张「故障但说不出错在哪」的表。
    const status: EngineRate["status"] =
      engineCells.length === 0
        ? "unconfigured"
        : engineOk.length > 0
          ? "ok"
          : firstError !== undefined
            ? "error"
            : "skipped";
    return {
      engine: engineId,
      name: engineName(engineId),
      status,
      rate: rateStat(engineOk.filter((cell) => cell.brandMentioned).length, engineOk.length),
      errorCode: firstError?.errorCode ?? null,
    };
  });

  const citation = aggregateCitationDomains(
    okCells.map((cell) => ({ answer: cell.answer, sources: cell.sources })),
    20,
  );

  const competitorMentions = buildMentionComparison(
    brandName,
    input.competitors ?? [],
    okCells.map((cell) => ({ question: cell.question, answer: cell.answer })),
  );

  return {
    tally,
    mentionRate,
    candidate,
    byEngine,
    citationDomains: citation.rows,
    citationDomainMeta: citation.meta,
    competitorMentions,
  };
}
