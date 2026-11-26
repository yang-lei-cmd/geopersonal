// ============================================================
// SOP 第 2 步：重复采样
//
// 采样单元 = (问题 × 引擎 × 第几次)，一行一个 cell。
// 三条硬规矩：
//  1. 失败一定要产出一个 valid=false 的 cell（带 errorCode）——静默丢弃会让
//     分母悄悄变小，提及率凭空变好看。
//  2. 同引擎内串行、引擎之间有限并发（默认 2）——同一把 key 并发打满会触发限流，
//     限流错误会被计成「未提及」，比慢更糟。
//  3. 预算耗尽就停，返回 truncated=true 并由调用方在交付件里明说，不补、不估。
// ============================================================
import { callChat } from "../engine-client";
import { judgeBrandText } from "../judge";
import { creditBudget } from "../pricing";
import { EngineId, SampleCell, SamplingSpec } from "../types";

export interface EngineCredsLike {
  base: string;
  model: string;
  key: string;
  /** 传输方式：只保留 direct（直连引擎 /chat/completions） */
  transport?: "direct";
}

export interface CollectOptions {
  creds: Record<string, EngineCredsLike>;
  timeoutMs?: number;
  /** 引擎间并发上限；同引擎内部始终串行 */
  concurrency?: number;
  /** 时间预算（毫秒）；到点停止采样 */
  budgetMs?: number;
  /** 积分预算；undefined = 读 env GEO_RUN_CREDIT_BUDGET，null = 不限制 */
  creditBudget?: number | null;
  onProgress?: (engine: EngineId, status: "running" | "done" | "skipped" | "error") => void;
  onCell?: (cell: SampleCell) => void | Promise<void>;
  now?: () => number;
}

export interface CollectResult {
  cells: SampleCell[];
  /** 是否因预算耗尽提前停止 */
  truncated: boolean;
  /** 没有凭证/模型而完全不参与采样的引擎 */
  skippedEngines: EngineId[];
  plannedCalls: number;
  /** 本次实际花掉的计费积分（直连自有 key 记 0） */
  spentCredits: number;
}

/** 回答落盘上限：够回溯判断，又不至于把 jobs.json 撑爆 */
export const MAX_ANSWER_CHARS = 8000;

function truncate(answer: string): string {
  return answer.length > MAX_ANSWER_CHARS ? answer.slice(0, MAX_ANSWER_CHARS) : answer;
}

export async function collectSamples(spec: SamplingSpec, brandName: string, opts: CollectOptions): Promise<CollectResult> {
  const now = opts.now ?? (() => Date.now());
  const startedAt = now();
  const budgetMs = opts.budgetMs ?? Number.POSITIVE_INFINITY;
  const concurrency = Math.max(1, opts.concurrency ?? 2);
  const timeoutMs = opts.timeoutMs;

  const skippedEngines: EngineId[] = [];
  const runnable: EngineId[] = [];
  for (const id of spec.engines) {
    const c = opts.creds[id];
    // 必须有 model：直连按 model 名路由，缺了只能算没配好
    const usable = Boolean(c && c.key && c.model);
    if (!usable) skippedEngines.push(id);
    else runnable.push(id);
  }

  const cells: SampleCell[] = [];
  let truncated = false;
  /** 已花掉的积分（只统计计费通道的调用；直连自有 key 记 0，边际成本按 token 另计） */
  let spentCredits = 0;
  const budgetCredits = opts.creditBudget === undefined ? creditBudget() : opts.creditBudget;

  const budgetLeft = () => budgetMs - (now() - startedAt);
  /** 下一次调用是否还付得起：预算为 null 表示不限 */
  const canAfford = (cost: number) => budgetCredits === null || spentCredits + cost <= budgetCredits;

  async function runEngine(engine: EngineId, creds: EngineCredsEngine): Promise<void> {
    opts.onProgress?.(engine, "running");
    let hadError = false;
    let hadOk = false;

    for (const question of spec.questions) {
      for (let attempt = 1; attempt <= spec.r; attempt++) {
        if (budgetLeft() <= 0) {
          truncated = true;
          break;
        }
        // 直连自有 key 按 token 计费，不产生代理积分；预算口子保留，将来接回计费通道时直接生效
        const callCost = 0;
        if (!canAfford(callCost)) {
          truncated = true;
          opts.onProgress?.(engine, "skipped");
          break;
        }
        const res = await callChat({
          base: creds.base,
          model: creds.model,
          key: creds.key,
          question,
          temperature: spec.temperature,
          timeoutMs,
          signal: AbortSignal.timeout(Math.max(1000, Math.min(timeoutMs ?? 30_000, budgetLeft()))),
        });

        let cell: SampleCell;
        if (res.ok) {
          hadOk = true;
          const verdict = judgeBrandText(res.answer, brandName);
          cell = {
            question,
            engine,
            attempt,
            answer: truncate(res.answer),
            valid: true,
            mentioned: verdict.brandMentioned,
            judgement: verdict.mentionJudgement,
            durationMs: res.durationMs,
            ...(res.sources && res.sources.length ? { sources: res.sources.slice(0, 50) } : {}),
          };
        } else {
          hadError = true;
          cell = {
            question,
            engine,
            attempt,
            answer: "",
            valid: false,
            mentioned: false,
            judgement: "unjudged",
            durationMs: res.durationMs,
            errorCode: res.errorCode ?? "unknown",
          };
        }
        cells.push(cell);
        if (callCost > 0) spentCredits += callCost;
        await opts.onCell?.(cell);
      }
      if (truncated) break;
    }

    opts.onProgress?.(engine, hadOk ? "done" : hadError ? "error" : "skipped");
  }

  type EngineCredsEngine = EngineCredsLike;

  // 引擎间有限并发（每个引擎内部串行）
  for (let i = 0; i < runnable.length; i += concurrency) {
    const batch = runnable.slice(i, i + concurrency);
    await Promise.all(batch.map((id) => runEngine(id, opts.creds[id])));
    if (truncated) break;
  }

  return {
    cells,
    truncated,
    skippedEngines,
    plannedCalls: spec.plannedCalls,
    spentCredits,
  };
}
