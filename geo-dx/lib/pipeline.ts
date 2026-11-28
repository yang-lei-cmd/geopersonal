// ============================================================
// 编排：submit → collect → stats → gate → report
//
// 每一段都写阶段状态（pending/running/succeeded/failed/skipped + 起止时间 + 尝试次数）。
// 这看起来啰嗦，但客户问「为什么这次是 0%」时，唯一能回答的就是这些时间戳与错误码：
// 是没配 key、是超时、还是真的没提到。
//
// 失败一律落成 job.error（code + message），不抛到上层：API 只负责返回作业 id，
// 报错必须能在结果页看到，而不是消失在服务端日志里。
// ============================================================
import crypto from "node:crypto";
import { writeArtifacts } from "./artifacts";
import { pushJob } from "./persist";
import { resolveEngine } from "./engines";
import { buildSampleSpec, describeSpec } from "./sampling";
import { collect } from "./stages/collect";
import { evaluateGate } from "./stages/gate";
import { computeStats } from "./stages/stats";
import { createJob, getJob, markStage, recoverInterruptedJobs, updateJob } from "./store";
import { enqueue, queueState } from "./queue";
import type {
  DiagnosisReport,
  DiagnosisRequest,
  Evidence,
  QuestionSetFingerprint,
  SampleCell,
  SampleSpec,
} from "./types";
import { ENGINE_IDS, REPORT_LIMITS } from "./types";

/**
 * 题集指纹：题面文本排序后拼 sha256。
 *
 * 用途：复测必须复用同一 hash；客户拿报告首屏的前 8 位就能核对"这次和上次问的是不是同一批问题"。
 * 改题不换 hash = 基线被偷换，所以指纹只由题面文本决定，不受轮次/引擎数影响。
 */
function buildQuestionSetFingerprint(spec: SampleSpec): QuestionSetFingerprint {
  const texts = spec.questions
    .map((question) => question.text)
    .slice()
    .sort()
    .join("\n");
  return {
    id: `${spec.profile}-v2`,
    version: 2,
    sha256: crypto.createHash("sha256").update(texts).digest("hex"),
  };
}

/** 一次诊断的整体预算：超过就中止，避免作业挂在 running 一整天 */
export const RUN_BUDGET_MS = 10 * 60 * 1000;

function warningsFor(
  cells: readonly SampleCell[],
  unconfigured: string[],
  citedAnswers: number,
  categoryKnown: boolean,
): string[] {
  const warnings: string[] = [];
  const failed = cells.filter((cell) => cell.status === "error").length;
  const unknown = cells.filter((cell) => cell.judged === "explicit_unknown").length;

  if (unconfigured.length > 0) {
    warnings.push(`以下引擎未配置 API Key，未纳入本次计划：${unconfigured.join("、")}。补齐后重跑会得到更稳的结论。`);
  }
  if (failed > 0) {
    warnings.push(`有 ${failed} 次调用失败（错误码见「引擎状态」），已从分母剔除——「没测到」不等于「没声量」。`);
  }
  if (unknown > 0) {
    warnings.push(`有 ${unknown} 条回答明确表示不了解该品牌，按未提及计入分母（原文可在证据清单复核）。`);
  }
  if (!categoryKnown) {
    warnings.push("没有填行业或品类词：品类推荐类问题被跳过，本次只测品牌直问——补上品类词后重跑，才能看到「客户在挑品类时会不会遇到你」。");
  }
  if (citedAnswers === 0) {
    warnings.push("本次回答都没有给出可解析的引用域名：这不等于「没有信源」，只说明这一批回答没有引用行为。");
  }
  return warnings;
}

/** 真正执行一次诊断（在队列里跑） */
export async function runJob(jobId: string): Promise<void> {
  const job = getJob(jobId);
  if (!job) return;

  const controller = new AbortController();
  const budget = setTimeout(() => controller.abort(), RUN_BUDGET_MS);

  try {
    updateJob(jobId, { status: "running", error: null });

    // ---------- 计划 ----------
    const all = ENGINE_IDS.map((id) => resolveEngine(id));
    const ready = all.filter((engine) => engine.configured);
    const unconfigured = all.filter((engine) => !engine.configured).map((engine) => engine.name);

    if (ready.length === 0) {
      const message =
        "没有任何已配置的 AI 引擎：请在 .env 里至少填写一家平台的 API Key（DEEPSEEK_API_KEY / QWEN_API_KEY / DOUBAO_API_KEY / KIMI_API_KEY / ZHIPU_API_KEY），否则无法采样。";
      updateJob(jobId, { status: "failed", error: { code: "NO_ENGINE", message } });
      markStage(jobId, "collect", { status: "failed", finishedAt: new Date().toISOString(), error: message });
      return;
    }

    const spec = buildSampleSpec(job.request, ready.map((engine) => engine.id));

    // ---------- 采集 ----------
    markStage(jobId, "collect", {
      status: "running",
      startedAt: new Date().toISOString(),
      finishedAt: null,
      error: null,
      note: describeSpec(spec),
    });

    const collected = await collect(spec, ready, {
      brandName: job.request.brandName,
      aliases: job.request.aliases ?? [],
      competitors: job.request.competitors ?? [],
      facts: job.request.facts ?? [],
      signal: controller.signal,
    });

    markStage(jobId, "collect", {
      status: "succeeded",
      finishedAt: new Date().toISOString(),
      note: `有效 ${collected.tally.valid} / 计划 ${spec.plannedCalls}，失败 ${collected.tally.failed}`,
    });

    // ---------- 统计 ----------
    markStage(jobId, "stats", { status: "running", startedAt: new Date().toISOString(), finishedAt: null });
    const stats = computeStats({
      cells: collected.cells,
      spec: { engines: spec.engines, plannedCalls: spec.plannedCalls },
      brandName: job.request.brandName,
      competitors: job.request.competitors,
      facts: job.request.facts,
    });
    markStage(jobId, "stats", {
      status: "succeeded",
      finishedAt: new Date().toISOString(),
      note: stats.mentionRate.p === null ? "无有效回答，比率未测" : `提及率 ${(stats.mentionRate.p * 100).toFixed(1)}%（n=${stats.mentionRate.n}）`,
    });

    // ---------- 闸口 ----------
    markStage(jobId, "gate", { status: "running", startedAt: new Date().toISOString(), finishedAt: null });
    const gate = evaluateGate({
      cells: collected.cells,
      byEngine: stats.byEngine,
      mentionRate: stats.mentionRate,
    });
    markStage(jobId, "gate", {
      status: "succeeded",
      finishedAt: new Date().toISOString(),
      note: `${gate.status}：${gate.reason}`,
    });

    // ---------- 报告 ----------
    const evidence: Evidence[] = collected.cells
      .filter((cell) => cell.status === "ok")
      .map((cell) => ({
        engine: cell.engine,
        question: cell.question,
        answer: cell.answer,
        brandMentioned: cell.brandMentioned,
        explicitUnknown: cell.judged === "explicit_unknown",
        judged: cell.judged,
        round: cell.round,
      }));

    const report: DiagnosisReport = {
      runId: job.id,
      createdAt: new Date().toISOString(),
      brandName: job.request.brandName,
      industry: job.request.industry ?? null,
      categoryTerm: job.request.categoryTerm ?? null,
      spec,
      sample: stats.tally,
      mentionRate: stats.mentionRate,
      candidate: stats.candidate,
      questionSet: buildQuestionSetFingerprint(spec),
      firstMention: stats.firstMention,
      factCoverage: stats.factCoverage,
      byEngine: stats.byEngine,
      citationDomains: stats.citationDomains,
      citationDomainMeta: stats.citationDomainMeta,
      competitorMentions: stats.competitorMentions,
      gate,
      evidence,
      engineStatus: collected.engineStatus,
      cost: collected.cost,
      warnings: warningsFor(
        collected.cells,
        unconfigured,
        stats.citationDomainMeta.citedAnswers,
        Boolean((job.request.categoryTerm ?? "").trim() || (job.request.industry ?? "").trim()),
      ),
      limits: [...REPORT_LIMITS],
    };

    try {
      writeArtifacts(report, collected.cells);
    } catch (error) {
      // 不要把原始 error.message 写进 warnings：warnings 会进**客户可见**的「本次提示」，
      // 而 message 里可能带服务端路径/文件名（如 ENOENT: ... /app/data/runs/...）。
      // 细节只进服务端日志，给客户的是"发生了什么 + 要不要处理"。
      console.error(`[pipeline] 工件落盘失败（报告仍可用）：${jobId}`, error);
      report.warnings.push(
        "本次的逐条工件（samples.jsonl / evidence.md）没能落盘：报告本身完整可用，但若需要逐格复核请重新跑一次。",
      );
    }

    updateJob(jobId, { status: "succeeded", report, error: null });

    // 云端兜底：把整包作业推一份到 PG（经云函数）。失败只记日志，不影响作业成功。
    // 容器重建后 /app/data 归零，靠这一份把报告捞回来。
    //
    // 推送结果要落到 job 上（cloudArchived）：报告页对客户说「重启也不影响访问」，
    // 这句话必须基于"这次真的推上去了"，而不是"配置里填了地址"。
    try {
      const finished = getJob(jobId);
      if (finished) {
        const pushed = await pushJob(finished);
        if (pushed.ok) {
          updateJob(jobId, { cloudArchived: true });
        } else if (pushed.error !== "persist disabled") {
          console.error(`[persist] 云端兜底写入失败 runId=${jobId}: ${pushed.error}`);
          updateJob(jobId, { cloudArchived: false });
        }
      }
    } catch (error) {
      console.error(`[persist] 云端兜底异常 runId=${jobId}: ${(error as Error).message}`);
    }
  } catch (error) {
    const message = (error as Error).message || String(error);
    updateJob(jobId, { status: "failed", error: { code: "PIPELINE_ERROR", message } });
    for (const stage of ["collect", "stats", "gate"] as const) {
      const current = getJob(jobId)?.stages[stage];
      if (current?.status === "running") {
        markStage(jobId, stage, { status: "failed", finishedAt: new Date().toISOString(), error: message });
      }
    }
  } finally {
    clearTimeout(budget);
  }
}

export interface SubmitResult {
  jobId: string;
  position: number;
  queue: { running: string | null; waiting: string[] };
}

/** 提交：先落盘成 queued（保证 id 立刻可查），再入队 */
export function submitDiagnosis(request: DiagnosisRequest): SubmitResult {
  // 兜底调谐：万一宿主没执行 instrumentation 的启动钩子，重启后残留的 queued/running
  // 会永远转圈。这里只动「队列里没有 + 超过一个预算周期没动静」的作业：
  //   - 在队里的（含刚 createJob 还没 enqueue 的几毫秒窗口）一律不碰；
  //   - 一个作业最长可跑 RUN_BUDGET_MS，再加 5 分钟余量，超过它还没动静必然是死作业。
  try {
    const queue = queueState();
    const inFlight = new Set<string>(queue.waiting);
    if (queue.running) inFlight.add(queue.running);
    recoverInterruptedJobs({ inFlight, staleBefore: Date.now() - (RUN_BUDGET_MS + 5 * 60 * 1000) });
  } catch (error) {
    console.error("[pipeline] 提交前状态调谐失败（不影响本次提交）：", error);
  }
  const job = createJob(request, "queued");
  const position = enqueue(job.id, () => runJob(job.id));
  return { jobId: job.id, position, queue: queueState() };
}
