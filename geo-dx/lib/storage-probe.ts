// ============================================================
// 数据目录「是不是持久的」探测（卷标记）
//
// 为什么需要它：CloudBase / 多数托管的容器盘是临时的，重新部署就把整个
// /app/data 换成一块空盘——jobs.json、runs/<id>/、leads.json 全没，
// 客户手里的报告链接集体 404。这个故障**不会报错**：服务健康、提交正常、
// 只是历史的报告悄悄消失。所以它必须变成一个能被告警的信号，而不是靠人记得。
//
// 判定方法（比「打一下盘」更狠，也更便宜）：
//   启动时读 data/.volume-marker.json —— 文件在，说明上次启动写的东西活到了现在，
//   这块盘在两次启动之间是持久的；文件不在，说明这是块新盘（或第一次部署）。
//   读到了就把 boots + 1 写回去，于是「第几次冷启动」也可被观测。
//
// 边界（写清楚，免得过度承诺）：
//   - 只能证明「两次进程启动之间」盘还在。容器内进程被 kill 重启时盘本来就在，
//     所以它探测到的主要是「容器重建 / 重新部署」，恰好是最伤人的那种。
//   - 标记存在但内容坏 → 当成首次启动，并把原因带在 state.error 里，
//     不因此拦住服务（健康检查会把它显示成「无标记」，本来就是可疑状态）。
// ============================================================
import fs from "node:fs";
import path from "node:path";
import { dataDir } from "./store";

export const VOLUME_MARKER_NAME = ".volume-marker.json";

/** 标记文件的形态；version 用来给以后的迁移留口子 */
export interface VolumeMarker {
  version: 1;
  /** 第一次被看到的时间（ISO）；同一块盘上不会变 */
  firstSeenAt: string;
  /** 见过的启动次数（含本次） */
  boots: number;
  /** 本次启动时间（ISO） */
  lastBootAt: string;
}

export interface VolumeState {
  /** true = 本次启动前标记就在；false = 冷启动，盘可能是临时的 */
  durable: boolean;
  boots: number;
  firstSeenAt: string | null;
  markerPath: string;
  /** 读/写标记时遇到的可疑情况（坏文件、权限），只用于展示，不影响服务 */
  error?: string;
}

/** 宽松解析：坏数据一律回 null，由调用方当「首次启动」处理 */
export function parseVolumeMarker(raw: string): VolumeMarker | null {
  try {
    const value: unknown = JSON.parse(raw);
    if (!value || typeof value !== "object") return null;
    const marker = value as Record<string, unknown>;
    if (marker.version !== 1) return null;
    if (typeof marker.firstSeenAt !== "string" || !Number.isFinite(Date.parse(marker.firstSeenAt))) return null;
    const boots = Number(marker.boots);
    if (!Number.isFinite(boots) || boots < 0) return null;
    const lastBootAt =
      typeof marker.lastBootAt === "string" && Number.isFinite(Date.parse(marker.lastBootAt))
        ? marker.lastBootAt
        : marker.firstSeenAt;
    return { version: 1, firstSeenAt: marker.firstSeenAt, boots, lastBootAt };
  } catch {
    return null;
  }
}

/**
 * 纯判定：给上一次的标记（没有就是 null）和当前时间，算出这次的状态和要写回的内容。
 * 单独抽出来是为了能被单测穷举——真正容易错的是「没有标记时算不算持久」这类语义。
 */
export function classifyVolume(
  previous: VolumeMarker | null,
  now: number,
): { state: Omit<VolumeState, "markerPath">; next: VolumeMarker } {
  const iso = new Date(now).toISOString();
  if (previous) {
    const boots = previous.boots + 1;
    return {
      state: { durable: true, boots, firstSeenAt: previous.firstSeenAt },
      next: { version: 1, firstSeenAt: previous.firstSeenAt, boots, lastBootAt: iso },
    };
  }
  return {
    state: { durable: false, boots: 1, firstSeenAt: iso },
    next: { version: 1, firstSeenAt: iso, boots: 1, lastBootAt: iso },
  };
}

/** 读标记 → 判定 → 写回。任何 IO 异常都不抛，降级成「没有标记」并记 error */
export function probeVolume(dir: string = dataDir(), now: number = Date.now()): VolumeState {
  const markerPath = path.join(dir, VOLUME_MARKER_NAME);
  let raw: string | null = null;
  let error: string | undefined;

  try {
    raw = fs.readFileSync(markerPath, "utf8");
  } catch (cause) {
    const code = (cause as NodeJS.ErrnoException).code;
    // ENOENT 是「第一次部署」的正常情况，不当异常
    if (code !== "ENOENT") error = `读不到卷标记（${code ?? "未知错误"}）`;
  }

  const previous = raw === null ? null : parseVolumeMarker(raw);
  if (raw !== null && previous === null) error = error ?? "卷标记内容无法解析，当成首次启动";

  const { state, next } = classifyVolume(previous, now);

  try {
    fs.mkdirSync(dir, { recursive: true });
    const tmp = `${markerPath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(next, null, 2), "utf8");
    fs.renameSync(tmp, markerPath);
  } catch (cause) {
    const code = (cause as NodeJS.ErrnoException).code;
    error = error ?? `卷标记写不进去（${code ?? "未知错误"}）`;
  }

  return { ...state, markerPath, ...(error ? { error } : {}) };
}

// ---- 进程内缓存 ----------------------------------------------------------
// 只在启动时探测一次：标记代表的是「这次进程启动」的事实，每次请求重算既没意义，
// 还会在只读盘上反复写盘失败。健康检查直接读这里的结果。
//
// 注意：Next 会把 instrumentation 与每个 route 分别打包，模块级变量在两个包里是
// 两份实例——用 globalThis 挂载才能让 route 读到 boot 时写下的那份（同一进程内共享）。
const CACHE_KEY = Symbol.for("geo-dx.volume-state.v1");

interface VolumeCache {
  current: VolumeState | null;
}

function cache(): VolumeCache {
  const holder = globalThis as typeof globalThis & { [CACHE_KEY]?: VolumeCache };
  if (!holder[CACHE_KEY]) holder[CACHE_KEY] = { current: null };
  return holder[CACHE_KEY];
}

export function setVolumeState(state: VolumeState): void {
  cache().current = state;
}

export function getVolumeState(): VolumeState | null {
  return cache().current;
}

/** 测试用：清掉缓存，避免用例之间互相污染 */
export function resetVolumeState(): void {
  cache().current = null;
}

/**
 * 只读版本：不写标记、不加计数，用来在「没跑过 instrumentatiton」的上下文里兜底
 * （例如某个 route 被单独调用、或启动钩子失败）。有标记就算持久——这正是标记的含义。
 */
export function readVolumeState(dir: string = dataDir()): VolumeState | null {
  const markerPath = path.join(dir, VOLUME_MARKER_NAME);
  let raw: string;
  try {
    raw = fs.readFileSync(markerPath, "utf8");
  } catch {
    return null;
  }
  const marker = parseVolumeMarker(raw);
  if (!marker) {
    return { durable: false, boots: 0, firstSeenAt: null, markerPath, error: "卷标记内容无法解析" };
  }
  return { durable: true, boots: marker.boots, firstSeenAt: marker.firstSeenAt, markerPath };
}

/** 给人看的一句话（启动日志 / 健康检查明细共用） */
export function describeVolume(state: VolumeState): string {
  if (state.durable) {
    return `本次是第 ${state.boots} 次启动，上次的标记还在：数据目录是持久的`;
  }
  return `本次启动没看到上次的标记（第 ${state.boots} 次冷启动）：数据目录是临时的，重新部署会清空报告与线索；把持久卷挂到该目录后此项才会转正常`;
}
