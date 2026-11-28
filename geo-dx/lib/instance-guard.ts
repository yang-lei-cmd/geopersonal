// ============================================================
// 单实例保障（实例租约）
//
// 为什么需要：本系统的「单实例」一直是**文档约束**，不是代码约束——
//   · 内存队列（lib/queue.ts）：两实例各跑一个 → 全局并发翻倍、位次错乱、抢上游配额；
//   · 内存限流（lib/rate-limit.ts）：额度 = 实例数 × 配置 → 全站 30/天静默变 60/天；
//   · 全量写盘（lib/store.ts writeAll）：两实例并发「读→改→写」→ 后写者用陈旧快照
//     覆盖，先写者的作业记录**静默消失**（工件还在，随后被 reconcile 当孤儿删掉）；
//   · 启动调谐（recoverInterruptedJobs）：A 会把 B 正在跑的作业标 failed(PROCESS_RESTART)；
//   · 签名密钥（data/result-secret）：各写一把 → A 签的 ?t= 在 B 上校验失败，随机 404；
//   · 卷标记（.volume-marker.json）无锁 RMW → boots 互相覆盖、durable 判定抖动。
// 这些失效**都不会报错**，所以必须有一个能主动发现「同目录出现第二个进程」的机制。
//
// 做法：每个进程在 data 目录写一个心跳文件 `.instance-<instanceId>.json`，
// 定时（25s）刷新并扫描同目录：发现他人的心跳在 90s 内 → 判定多实例。
// 死实例的残留文件（心跳过期）会被顺手清掉，不会误报。
//
// 边界：它只能发现有**同一个 data 目录**的第二实例。两个实例各挂各的卷时看不见——
// 那种形态本来就无法共享任何状态，不是本模块能救的。
// ============================================================
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { randomUUID } from "node:crypto";

/** 心跳间隔：太密浪费 IO，太疏会让发现延迟变大 */
export const HEARTBEAT_MS = 25_000;
/** 超过这个时间没心跳就当作死实例（容忍丢 3 次心跳） */
export const STALE_MS = 90_000;

const FILE_PREFIX = ".instance-";

interface InstanceRecord {
  instanceId: string;
  pid: number;
  hostname: string;
  startedAt: string;
  heartbeatAt: string;
}

export interface InstanceGuardState {
  /** 本进程的实例 id（未启动时为 null） */
  instanceId: string | null;
  /** true = 这个 data 目录上只有本进程 */
  solo: boolean;
  /** 检测到的其他**存活**实例（id:pid），用于日志与 health 展示 */
  others: string[];
  /** 最近一次扫描时间（ISO）；null = 还没扫过 */
  checkedAt: string | null;
}

function dataDir(): string {
  return process.env.GEO_DATA_DIR?.trim() || path.join(process.cwd(), "data");
}

function fileFor(dir: string, instanceId: string): string {
  return path.join(dir, `${FILE_PREFIX}${instanceId}.json`);
}

let selfId: string | null = null;
let startedAt: string | null = null;
let timer: ReturnType<typeof setInterval> | null = null;
let state: InstanceGuardState = { instanceId: null, solo: true, others: [], checkedAt: null };

/** 只读：给 /api/health 与启动日志用 */
export function instanceGuardState(): InstanceGuardState {
  return { ...state, others: [...state.others] };
}

function writeRecord(dir: string, now: number): void {
  if (!selfId) return;
  const record: InstanceRecord = {
    instanceId: selfId,
    pid: process.pid,
    hostname: os.hostname(),
    startedAt: startedAt ?? new Date(now).toISOString(),
    heartbeatAt: new Date(now).toISOString(),
  };
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(fileFor(dir, selfId), JSON.stringify(record), "utf8");
  } catch {
    // 盘不可写时不能拦住启动：这一层是「尽早发现多实例」，不是可用性前提
  }
}

/** 扫一遍同目录的实例文件，返回存活的他实例 id */
function scan(dir: string, now: number): string[] {
  const alive: string[] = [];
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return alive; // 目录读不动 → 当作没有他人（宁可漏报，不要误报成 degraded）
  }

  for (const name of names) {
    if (!name.startsWith(FILE_PREFIX) || !name.endsWith(".json")) continue;
    const full = path.join(dir, name);
    let record: InstanceRecord;
    try {
      record = JSON.parse(fs.readFileSync(full, "utf8")) as InstanceRecord;
    } catch {
      continue; // 坏文件：留着不动，别在扫描里删别人的东西
    }
    if (!record?.instanceId || record.instanceId === selfId) continue;

    const beat = Date.parse(record.heartbeatAt ?? "");
    const fresh = Number.isFinite(beat) && now - beat < STALE_MS;
    if (fresh) {
      alive.push(`${record.instanceId}:${record.pid}`);
      continue;
    }
    // 心跳过期 = 上次进程没来得及清理：顺手收尸（失败也无所谓）
    try {
      fs.rmSync(full, { force: true });
    } catch {
      /* ignore */
    }
  }
  return alive;
}

function tick(): InstanceGuardState {
  const dir = dataDir();
  const now = Date.now();
  writeRecord(dir, now);
  const others = scan(dir, now);
  state = {
    instanceId: selfId,
    solo: others.length === 0,
    others,
    checkedAt: new Date(now).toISOString(),
  };
  return instanceGuardState();
}

/**
 * 启动租约：写自己的心跳文件、立刻扫一次，并起定时器。
 * 重复调用是幂等的（不会叠定时器）。
 */
export function startInstanceGuard(options: { intervalMs?: number } = {}): InstanceGuardState {
  if (timer) return instanceGuardState();
  selfId = randomUUID().slice(0, 8);
  startedAt = new Date().toISOString();
  const first = tick();

  timer = setInterval(tick, options.intervalMs ?? HEARTBEAT_MS);
  // 别让心跳把进程钉住（与 lib/ttl.ts 的处理一致）
  if (typeof timer === "object" && timer !== null && "unref" in timer) {
    (timer as { unref: () => void }).unref();
  }
  return first;
}

/** 停止并清理自己的文件（测试与优雅退出用） */
export function stopInstanceGuard(): void {
  if (timer) {
    clearInterval(timer);
    timer = null;
  }
  if (selfId) {
    try {
      fs.rmSync(fileFor(dataDir(), selfId), { force: true });
    } catch {
      /* ignore */
    }
  }
  selfId = null;
  startedAt = null;
  state = { instanceId: null, solo: true, others: [], checkedAt: null };
}

/** 测试用：立刻跑一次心跳+扫描 */
export function tickInstanceGuard(): InstanceGuardState {
  return tick();
}
