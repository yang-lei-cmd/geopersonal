// ============================================================
// 健康检查的判定逻辑（纯函数，不碰 IO）
//
// 为什么要它：进程「活着」不等于「能接单」。Docker 的 restart 只管进程退出，
// 管不了「队列卡死」「数据目录写不进去」「一家引擎都没配」这三种活着的废人状态。
// 外部探针打的是这里算出来的结论，而不是「端口有没有人 listen」。
//
// 分级：
//   ok       —— 能接新单、能看旧报告
//   degraded —— 还能看旧报告，但接新单会出问题（引擎缺失 / 队列卡住 / 近期连续失败）
//   down     —— 连旧报告都读不出来（库读失败 / 数据目录不可写）
// ============================================================
import type { DiagnosisJob } from "./types";

export type HealthStatus = "ok" | "degraded" | "down";

export interface HealthCheck {
  key: string;
  /** 给人看的名字，出现在告警正文里 */
  label: string;
  ok: boolean;
  /** false 时这句会进告警，所以要写成「人能据此动手」的话 */
  detail: string;
  /** true = 这一项失败直接判 down，而不是 degraded */
  fatal?: boolean;
}

export interface HealthSnapshot {
  status: HealthStatus;
  checkedAt: string;
  checks: HealthCheck[];
  /** 给探针用的最短结论：只有 status / ok / checkedAt */
  summary: { ok: boolean; status: HealthStatus; checkedAt: string };
}

export interface HealthInput {
  /** false = 库读不出来（隔离/权限/损坏） */
  jobsReadable: boolean;
  jobs: readonly DiagnosisJob[];
  queue: { running: string | null; waiting: readonly string[] };
  /** 已配置的引擎数量 */
  enginesReady: number;
  /** 数据目录能否写入（探针真写一个临时文件） */
  dataDirWritable: boolean;
  /**
   * 数据目录是否持久（启动时由 lib/storage-probe.ts 写卷标记探测）。
   * 不传就不检查——单测和「只想看队列」的调用方不必关心它。
   */
  storage?: { durable: boolean; boots: number };
  /**
   * 是否启用了异地归档（写穿透到云端 PG）。
   *
   * 为什么需要：`storage.durable` 只描述本地卷。容器没有卷时它恒为 false，
   * 但报告与留资其实已经写进云端、发版后能回源——此时仍判 degraded 就是在误报，
   * 运维会一直盯着一个"永远修不好的红点"。
   * 两者都不满足才是真的留不住。
   */
  offsite?: { enabled: boolean };
  /**
   * 实例租约状态（lib/instance-guard.ts）。
   * 不传就不检查——单测与「只想看队列」的调用方不必关心它。
   */
  instances?: { solo: boolean; others: readonly string[] };
  /** 运行中的作业超过这个时长没更新就判为卡住，默认 20 分钟（单作业预算 10 分钟 + 余量） */
  staleRunningMs?: number;
  now?: number;
}

export const STALE_RUNNING_MS = 20 * 60 * 1000;
/** 最近这么多条作业全失败 → 说明上游或配置整体坏了，不只是偶发 */
const RECENT_WINDOW = 5;
/**
 * 只有「最近 24 小时内」的作业参与上面那条判断。
 *
 * 不加时间窗会有一个不能自愈的误报：key 失效 → 两条作业失败 → 运维修好 key →
 * 但此后没人再提交作业，那两条失败记录会永远排在 recent 里，`/api/health`
 * 一直 degraded，带 `?strict=1` 的外部 uptime 就永远 503——只能靠人工跑一次才解除。
 */
const RECENT_ACTIVE_MS = 24 * 60 * 60 * 1000;

function recentlyFailed(jobs: readonly DiagnosisJob[], now: number): { total: number; failed: number } {
  const cutoff = now - RECENT_ACTIVE_MS;
  const finished = jobs
    .filter((job) => job.status === "succeeded" || job.status === "failed")
    .filter((job) => {
      const at = Date.parse(job.updatedAt);
      return Number.isFinite(at) && at >= cutoff;
    })
    .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
    .slice(0, RECENT_WINDOW);
  return { total: finished.length, failed: finished.filter((job) => job.status === "failed").length };
}

export function buildHealth(input: HealthInput): HealthSnapshot {
  const now = input.now ?? Date.now();
  const checks: HealthCheck[] = [];

  checks.push({
    key: "data",
    label: "数据目录可写",
    ok: input.dataDirWritable,
    fatal: true,
    detail: input.dataDirWritable
      ? "可以写 jobs.json / runs/ / leads.json"
      : "写不进去：检查 data/ 属主（容器里是 uid 1001）与磁盘空间，此时新作业与报告全部会失败",
  });

  checks.push({
    key: "store",
    label: "作业库可读",
    ok: input.jobsReadable,
    fatal: true,
    detail: input.jobsReadable
      ? `已读到 ${input.jobs.length} 条作业`
      : "jobs.json 读不出来：看 data/ 下有没有 jobs.corrupt-*.json，按 ARCHITECTURE §8.2 处理",
  });

  // 数据能不能跨发版留住：本地卷持久 **或** 已启用异地归档，任一成立就不算问题。
  // 非 fatal（不影响当下接单），但两者都不成立时必须让状态变 degraded——
  // 否则「每次发版清库」永远无声无息。
  if (input.storage) {
    const { durable, boots } = input.storage;
    const offsite = input.offsite?.enabled ?? false;
    const survives = durable || offsite;
    checks.push({
      key: "volume",
      label: "数据能跨发版留存",
      ok: survives,
      detail: durable
        ? `第 ${boots} 次启动仍看到上次的卷标记：报告与线索能跨发版留存`
        : offsite
          ? `第 ${boots} 次冷启动：数据目录是容器临时盘，但异地归档已启用——报告与留资会写穿透到云端，发版后仍能回源；没归档成功的那几条会在重启后失效`
          : `第 ${boots} 次冷启动没看到上次的卷标记：数据目录是容器临时盘，重新部署会清空报告与线索（已发出去的链接会 404）；把 CFS/持久卷挂到该目录、或启用异地归档后此项才会转正常`,
    });
  }

  // 实例数：本系统的内存队列/限流/写盘/签名密钥都假设「只有一个进程」。
  // 两实例不会报错——它会**静默**丢作业（全量读改写互相覆盖）、把限流额度翻倍、
  // 让 A 签的链接在 B 上校验失败。这是唯一一类「改了副本数就悄悄坏」的故障，
  // 所以必须让它在 health 上可见（非 fatal：当下还能接单，但数据在丢）。
  if (input.instances) {
    const { solo, others } = input.instances;
    checks.push({
      key: "instance",
      label: "只有一个实例在跑",
      ok: solo,
      detail: solo
        ? "本进程是 data 目录上唯一存活的实例"
        : `检测到 ${others.length} 个其它存活实例（${others.join(", ")}）：内存队列/限流/签名密钥各一份，并发写盘会静默覆盖彼此的作业记录。请把副本数改回 1`,
    });
  }

  // 队列卡死：running 的作业超过预算还没更新
  const running = input.queue.running;
  const runningJob = running ? (input.jobs.find((job) => job.id === running) ?? null) : null;
  const staleMs = input.staleRunningMs ?? STALE_RUNNING_MS;
  let queueOk = true;
  let queueDetail = input.queue.waiting.length > 0
    ? `运行 ${running ?? "无"}，排队 ${input.queue.waiting.length} 个`
    : "空闲";
  if (runningJob) {
    const age = now - Date.parse(runningJob.updatedAt);
    if (Number.isFinite(age) && age > staleMs) {
      queueOk = false;
      queueDetail = `作业 ${runningJob.id} 已 ${Math.round(age / 60000)} 分钟没有进展（上限 ${Math.round(staleMs / 60000)} 分钟），队列可能卡死`;
    } else {
      queueDetail = `正在跑 ${runningJob.id}（${Math.round(age / 60000)} 分钟），排队 ${input.queue.waiting.length} 个`;
    }
  } else if (running) {
    queueDetail = `队列持有 ${running}，但库里查不到这条作业（重启残留？）`;
    queueOk = false;
  }
  checks.push({ key: "queue", label: "队列未卡死", ok: queueOk, detail: queueDetail });

  checks.push({
    key: "engines",
    label: "有可用 AI 平台",
    ok: input.enginesReady > 0,
    detail:
      input.enginesReady > 0
        ? `${input.enginesReady} 家已配置`
        : "一家都没配：客户能填表但提交必然失败，检查 .env.local 里的 *_API_KEY",
  });

  const recent = recentlyFailed(input.jobs, now);
  const allRecentFailed = recent.total >= 2 && recent.failed === recent.total;
  checks.push({
    key: "recent",
    label: "最近作业没有全灭",
    ok: !allRecentFailed,
    detail:
      recent.total === 0
        ? "最近 24 小时没有已完成的作业（不计入判断）"
        : allRecentFailed
          ? `最近 24 小时内的 ${recent.total} 条作业全部失败：先看 /admin 的失败原因，多半是 key 失效或上游 429`
          : `最近 24 小时内的 ${recent.total} 条里失败 ${recent.failed} 条`,
  });

  const fatalFailed = checks.some((check) => check.fatal && !check.ok);
  const anyFailed = checks.some((check) => !check.ok);
  const status: HealthStatus = fatalFailed ? "down" : anyFailed ? "degraded" : "ok";
  const checkedAt = new Date(now).toISOString();

  return {
    status,
    checkedAt,
    checks,
    summary: { ok: status === "ok", status, checkedAt },
  };
}

/** 把快照压成一句能进告警正文的话（只列失败项，全绿就报绿） */
export function describeHealth(snapshot: HealthSnapshot): string {
  if (snapshot.status === "ok") return `全部正常（${snapshot.checks.length} 项检查通过）`;
  const broken = snapshot.checks.filter((check) => !check.ok);
  return `${snapshot.status.toUpperCase()}：${broken.map((check) => `${check.label}——${check.detail}`).join("；")}`;
}
