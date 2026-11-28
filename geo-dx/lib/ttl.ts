// ============================================================
// 保留期清扫（TTL sweeper）
//
// 隐私说明对外的承诺是「报告保留 30 天、线索保留 90 天」。在 lib/ttl.ts 出现之前，
// purgeExpiredJobs / purgeExpiredLeads 只有 POST /api/submit 会顺手调一次——
// 也就是说「没人再提交诊断」时，过期报告与线索会一直留着，承诺从未被时间触发。
//
// 这里提供三个入口，对应三种触发时机：
//   sweepNow()      立刻扫一次，返回计数（可注入 now，便于测试）
//   maybeSweep()    带最小间隔的懒清扫：挂在「有人来看结果/状态」的读路径上，
//                   不额外起进程、不额外写盘，但来人就会顺手打扫
//   startTtlSweeper() 进程内的周期清扫：长驻服务（next start）用这个兜底，
//                   定时器 unref，不拖着进程不退出
//
// 失败语义：清扫失败**绝不影响**调用方。读路径挂清扫是为了打扫，不是为了报错；
// 库读不动时如实返回 failed=true，让调用方（和日志）知道这次没扫干净。
// ============================================================

import { consumeQuarantineFlag, purgeExpiredJobs } from "./store";
import { purgeExpiredLeads } from "./leads";
import { LEAD_TTL_DAYS, REPORT_TTL_DAYS } from "./config";
import { purgeCloud } from "./persist";

/** 读路径懒清扫的最小间隔：10 分钟扫一次足够，别让每次 GET 都去写盘 */
export const LAZY_SWEEP_INTERVAL_MS = 10 * 60 * 1000;

/** 周期清扫的默认间隔：6 小时。30 天/90 天的保留期不需要更密 */
export const PERIODIC_SWEEP_INTERVAL_MS = 6 * 60 * 60 * 1000;

export interface SweepResult {
  /** 本次删掉的过期作业数 */
  jobs: number;
  /** 本次删掉的过期线索数 */
  leads: number;
  /** 是否有某一侧因为库读不动/写不动而没扫成 */
  failed: boolean;
}

let lastSweepAt: number | null = null;
let sweeper: TtlSweeperHandle | null = null;

function emptyResult(): SweepResult {
  return { jobs: 0, leads: 0, failed: false };
}

/**
 * 立刻清扫一次。任何一侧失败都只影响计数，不向调用方抛。
 * @param now 注入当前时间（测试用；生产不传）
 */
export function sweepNow(now: number = Date.now()): SweepResult {
  const result = emptyResult();

  // 先清标记：本次是否发生「内容坏 → 隔离」由本次读决定
  consumeQuarantineFlag();

  try {
    result.jobs = purgeExpiredJobs(now);
    // 坏库被隔离时 readAll 会返回空数组，purge 只会报「删了 0 条」。
    // 必须把这个异常信号带出去，否则一次事故会被记成一次成功的清扫。
    if (consumeQuarantineFlag()) {
      result.failed = true;
      console.error("[ttl] 清扫时发现 jobs.json 无法解析，已隔离（本次清扫不算成功）");
    }
  } catch (error) {
    result.failed = true;
    consumeQuarantineFlag();
    console.error("[ttl] 作业清扫失败（本次跳过）：", error);
  }

  try {
    result.leads = purgeExpiredLeads(now);
  } catch (error) {
    result.failed = true;
    console.error("[ttl] 线索清扫失败（本次跳过）：", error);
  }

  return result;
}

/**
 * 懒清扫：距上次清扫不足 minIntervalMs 就跳过（返回 null）。
 * 同步实现，readAll→filter→writeAll 全程同步，不会与其它写操作交错。
 *
 * 系统时钟回拨时 `now - lastSweepAt` 为负，不能按「窗口内」处理：
 * 否则 lastSweepAt 落在未来，节流会一直放行不了（最长要等到定时器复位）。
 * 回拨就当作「窗口已过」照常清扫，并把时钟拉回当前时间。
 */
export function maybeSweep(
  now: number = Date.now(),
  minIntervalMs: number = LAZY_SWEEP_INTERVAL_MS,
): SweepResult | null {
  if (lastSweepAt !== null) {
    const elapsed = now - lastSweepAt;
    if (elapsed >= 0 && elapsed < minIntervalMs) return null;
  }
  lastSweepAt = now;
  const result = sweepNow(now);
  // 本地扫完顺手踢一脚云端（不等待：读路径不该等网络）
  kickCloudSweep();
  return result;
}

/** 复位节流时钟（测试用） */
export function resetSweepClock(): void {
  lastSweepAt = null;
}

// ── 云端清扫 ────────────────────────────────────────────────
// 报告与留资都归档到了 PG（geo_dx_jobs / geo_dx_leads）。
// 对外的「30 天 / 90 天删除」必须同时覆盖云端，否则这句承诺只对本地文件成立。
// 云端清扫走 HTTP，不能塞进同步路径：读路径只「踢一脚」，不等人。

export interface CloudSweepResult {
  jobs: number;
  leads: number;
  /** true = 云端不可用或未配置，本次没扫 */
  skipped: boolean;
}

/** 立刻清一次云端（异步）；失败只记日志，绝不抛 */
export async function sweepCloudNow(): Promise<CloudSweepResult> {
  try {
    const result = await purgeCloud(REPORT_TTL_DAYS, LEAD_TTL_DAYS);
    if (!result) return { jobs: 0, leads: 0, skipped: true };
    if (result.jobs > 0 || result.leads > 0) {
      console.error(
        `[ttl] 云端清理过期数据：作业 ${result.jobs} 条、线索 ${result.leads} 条`,
      );
    }
    return { ...result, skipped: false };
  } catch (error) {
    console.error("[ttl] 云端清扫异常（本地清扫不受影响）：", error);
    return { jobs: 0, leads: 0, skipped: true };
  }
}

/** 踢一脚云端清扫但不等待：读路径不该等网络 */
export function kickCloudSweep(): void {
  void sweepCloudNow().catch(() => {});
}

export interface TtlSweeperOptions {
  intervalMs?: number;
  /** 每次清扫后的回调（测试计数用；生产可不传） */
  onSweep?: (result: SweepResult) => void;
}

export interface TtlSweeperHandle {
  /** 停止定时器（幂等） */
  stop: () => void;
  /**
   * 手动跑一次「定时器里那一趟」。
   * 存在的意义：让测试不必赌真实时钟——sleep 出来的 flaky 测试比没有测试更糟。
   */
  tick: () => SweepResult;
}

/**
 * 启动进程内周期清扫。重复调用返回同一个句柄，不会叠定时器。
 * 定时器 unref()：清扫任务不该成为进程退不出去的理由。
 */
export function startTtlSweeper(options: TtlSweeperOptions = {}): TtlSweeperHandle {
  if (sweeper) return sweeper;

  const intervalMs = options.intervalMs ?? PERIODIC_SWEEP_INTERVAL_MS;
  const run = (): SweepResult => {
    // 先记时间再扫：否则启动那一刻 lastSweepAt 还是 null，
    // 启动后第一次 GET / 提交会紧接着再全量扫一遍（无害但白读盘）
    lastSweepAt = Date.now();
    const result = sweepNow();
    // 周期清扫也覆盖云端；不 await，避免一个慢请求拖住定时器
    kickCloudSweep();
    if (result.jobs > 0 || result.leads > 0) {
      console.error(`[ttl] 清理过期数据：作业 ${result.jobs} 条、线索 ${result.leads} 条`);
    }
    options.onSweep?.(result);
    return result;
  };

  // 启动即扫一次：重启后的第一件事就是把欠下的清扫补上
  run();

  const timer = setInterval(run, intervalMs);
  // 别让定时器把进程钉住（Node 的 Timer 才有 unref；跑在浏览器/edge 时不存在）
  if (typeof timer === "object" && timer !== null && "unref" in timer) {
    (timer as { unref: () => void }).unref();
  }

  const handle: TtlSweeperHandle = {
    stop: () => {},
    tick: run,
  };
  handle.stop = () => {
    clearInterval(timer);
    if (sweeper === handle) sweeper = null;
  };
  sweeper = handle;
  return handle;
}
