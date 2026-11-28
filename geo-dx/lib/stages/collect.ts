// ============================================================
// 采集阶段：照计划把问题发给每一家引擎
//
// 三条硬规矩：
//   1) **只照计划跑**：题面、轮次、引擎都来自 SampleSpec，执行中不改分母；
//   2) **串行**：同一时刻只打一家。并发是被上游限流（429）与返回空的最常见原因，
//      而 GEO 诊断的数据量本来就小（几十次调用），串行换来的是可解释，不是省时间；
//   3) **失败也要落格**：每一次调用都产生一个 cell（ok/error/skipped），
//      统计层才能把「未测」和「没声量」分开。
// ============================================================
import { callChat } from "../engine-client";
import type { ResolvedEngine } from "../engines";
import { factMentioned, firstMentionRank, isListAnswer, judgeBrandText, listContainsBrand } from "../judge";
import { gateGroupForSlot } from "../sampling";
import type {
  CostEstimate,
  EngineErrorCode,
  EngineId,
  EngineRuntimeStatus,
  SampleCell,
  SampleSpec,
  SampleTally,
} from "../types";

export interface CollectResult {
  cells: SampleCell[];
  tally: SampleTally;
  engineStatus: EngineRuntimeStatus[];
  cost: CostEstimate;
}

export interface CollectOptions {
  brandName: string;
  /** 品牌别名（可选）：回答里常用简称/英文名，交给 judge 一起匹配 */
  aliases?: readonly string[];
  /** 竞品（可选）：用于算首位提及排名 */
  competitors?: readonly string[];
  /** 关键事实（可选）：只用于 defense 层题目的核对 */
  facts?: readonly string[];
  timeoutMs?: number;
  /** 每次调用之间的间隔（毫秒），给上游一点喘息 */
  gapMs?: number;
  /** 外部中止（整体预算耗尽） */
  signal?: AbortSignal;
  /** 每落一格回调一次，便于上层更新进度 */
  onCell?: (cell: SampleCell) => void;
}

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

function emptyCell(base: Omit<SampleCell, "status" | "answer" | "sources" | "brandMentioned" | "judged" | "errorCode" | "durationMs">): SampleCell {
  return {
    ...base,
    status: "skipped",
    answer: "",
    sources: [],
    brandMentioned: false,
    judged: "missing",
    errorCode: null,
    durationMs: 0,
  };
}

export async function collect(
  spec: SampleSpec,
  engines: readonly ResolvedEngine[],
  options: CollectOptions,
): Promise<CollectResult> {
  const cells: SampleCell[] = [];
  const gapMs = options.gapMs ?? 250;

  const perEngine = new Map<
    EngineId,
    { calls: number; ok: number; failed: number; skipped: number; errorCode: EngineErrorCode | null }
  >();
  for (const engine of engines) {
    perEngine.set(engine.id, { calls: 0, ok: 0, failed: 0, skipped: 0, errorCode: null });
  }

  let index = 0;
  for (const engine of engines) {
    for (const [questionIndex, question] of spec.questions.entries()) {
      for (let round = 1; round <= spec.rounds; round += 1) {
        const slot = {
          index,
          engine: engine.id,
          question: question.text,
          round,
          // 冗余落盘题面语义：报告与复算都靠它，不回头依赖「当前模板」
          ...(question.layer ? { layer: question.layer } : {}),
          ...(question.expectsList === undefined ? {} : { expectsList: question.expectsList }),
          // 闸口要的是「同一家引擎的 A 组 vs B 组」，而分组决定了 Jaccard 公不公平：
          // 按轮次奇偶（奇数轮全给 A）在 3 轮时会变成 A 8 条 / B 4 条，成员多的一组
          // 多带进一批「只有它见过」的内容，Jaccard 就被机械压低。
          // 所以改用 gateGroupForSlot：题内按轮次交替、题序决定起手组，每一轮的样本
          // 都对半分给两组 —— 4 题 × 3 轮 = 6/6（旧规则 8/4），4 题 × 2 轮仍是 4/4。
          group: gateGroupForSlot(questionIndex, round),
        };
        index += 1;

        const counter = perEngine.get(engine.id)!;
        counter.calls += 1;

        if (options.signal?.aborted) {
          // 槽位算作「排过队但没跑」：calls 已计，ok/failed 都不计，单独记 skipped。
          // 否则统计层只能从「没成功」反推，会把中止误读成引擎故障。
          counter.skipped += 1;
          const cell = emptyCell({ ...slot });
          cells.push(cell);
          options.onCell?.(cell);
          continue;
        }

        const result = await callChat({
          engine,
          question: question.text,
          timeoutMs: options.timeoutMs,
          signal: options.signal,
        });

        if (!result.ok) {
          counter.failed += 1;
          if (!counter.errorCode) counter.errorCode = result.errorCode;
          const cell: SampleCell = {
            ...slot,
            status: "error",
            answer: "",
            sources: [],
            brandMentioned: false,
            judged: "missing",
            errorCode: result.errorCode,
            durationMs: result.durationMs,
          };
          cells.push(cell);
          options.onCell?.(cell);
          await sleep(gapMs);
          continue;
        }

        counter.ok += 1;
        const judged = judgeBrandText(result.answer, options.brandName, options.aliases ?? []);
        // 首位提及排名：客户最关心的不是"提没提"，而是"和竞品比，你先被说到还是后被说到"
        const rank = firstMentionRank(result.answer, options.brandName, options.aliases ?? [], options.competitors ?? []);
        // 品牌防御核对：只对 defense 层题目算，且客户填了关键事实才算
        const factHits =
          slot.layer === "defense" && (options.facts?.length ?? 0) > 0
            ? (options.facts ?? []).filter((fact) => factMentioned(result.answer, fact))
            : undefined;
        // 候选判定（只对「应该给候选名单」的题面算）：清单型答案要求出现在某一条枚举项内，
        // 非清单型退回 brandMentioned——避免"正文随口一提"被算成"进了候选名单"。
        const listMode = slot.expectsList === true && isListAnswer(result.answer);
        const candidateMention =
          slot.expectsList === true
            ? listMode
              ? listContainsBrand(result.answer, options.brandName, options.aliases ?? [])
              : judged.brandMentioned
            : undefined;
        const cell: SampleCell = {
          ...slot,
          status: "ok",
          answer: result.answer,
          sources: result.sources,
          brandMentioned: judged.brandMentioned,
          ...(candidateMention === undefined ? {} : { candidateMention }),
          ...(rank === null ? {} : { firstMentionRank: rank }),
          ...(factHits === undefined ? {} : { factHits }),
          judged: judged.brandMentioned ? "observed" : judged.explicitUnknown ? "explicit_unknown" : "observed",
          errorCode: null,
          durationMs: result.durationMs,
        };
        cells.push(cell);
        options.onCell?.(cell);
        await sleep(gapMs);
      }
    }
  }

  // 自洽口径：每个计划槽位恰好落一格，所以 executed(ok+error) + skipped === 落格数；
  // 引擎状态用 perEngine 的 calls/ok/failed/skipped 同口径推导，避免报告里出现两套账。
  const okCells = cells.filter((cell) => cell.status === "ok");
  const errorCells = cells.filter((cell) => cell.status === "error");
  const skipped = cells.filter((cell) => cell.status === "skipped").length;

  const tally: SampleTally = {
    planned: spec.plannedCalls,
    executed: okCells.length + errorCells.length,
    valid: okCells.length,
    mentioned: okCells.filter((cell) => cell.brandMentioned).length,
    skipped,
    failed: errorCells.length,
    unit: "call",
  };

  const engineStatus: EngineRuntimeStatus[] = engines.map((engine) => {
    const counter = perEngine.get(engine.id) ?? { calls: 0, ok: 0, failed: 0, skipped: 0, errorCode: null };
    // 四态必须互斥且穷尽，顺序不能换：
    //   没排到队（calls === 0）→ unconfigured；
    //   排到队且跑成过（ok > 0）→ ok，哪怕同时有失败；
    //   跑过但全失败（failed > 0）→ error，此时才允许带错误码；
    //   排到队却一次没跑（全是 skipped）→ skipped，这不是故障，是本次没跑。
    const status: EngineRuntimeStatus["status"] =
      counter.calls === 0 ? "unconfigured" : counter.ok > 0 ? "ok" : counter.failed > 0 ? "error" : "skipped";
    return {
      engine: engine.id,
      name: engine.name,
      status,
      calls: counter.calls,
      ok: counter.ok,
      failed: counter.failed,
      errorCode: counter.errorCode,
    };
  });

  const cost: CostEstimate = {
    aiCalls: tally.executed,
    chains: engines.length,
    note: `共完成 ${tally.executed} 次提问（计划 ${spec.plannedCalls} 次），全部为各家平台的直连 API，按各平台公开价格自行结算。`,
  };

  return { cells, tally, engineStatus, cost };
}
