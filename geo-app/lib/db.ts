// ============================================================
// 数据访问层
// 默认：本地 JSON 文件存储（零依赖、可运行）
// 预留：Supabase（配置 SUPABASE_URL + SUPABASE_ANON_KEY 后启用）
//
// 2026-11 修复轮：
//  - 写入改为 tmp + rename 原子替换，避免崩溃留下截断 JSON
//  - 解析失败不再静默返回空库（否则下一次写入会把历史清空），先尝试 .bak 恢复，
//    仍失败则隔离损坏文件并抛错，让问题可见
//  - 根目录与 env.ts 共用 resolveProjectRoot()
// ============================================================
import fs from "fs";
import path from "path";
import crypto from "node:crypto";
import { DiagnosisJob } from "./types";
import { resolveProjectRoot } from "./env";
import { persistJobNow, schedulePersist } from "./persist";

export const DATA_DIR = process.env.GEO_DATA_DIR ? path.resolve(process.env.GEO_DATA_DIR) : path.join(resolveProjectRoot(), "data");
export const JOBS_FILE = path.join(DATA_DIR, "jobs.json");
export const BAK_FILE = JOBS_FILE + ".bak";
const LOCK_FILE = JOBS_FILE + ".lock";
// 结果单独成文件：jobs.json 只留索引，避免每次进度更新都把几十 KB 的 result 全量重写
const RESULTS_DIR = path.join(DATA_DIR, "results");

function resultFile(id: string): string {
  return path.join(RESULTS_DIR, `${id}.json`);
}

function writeResultFile(id: string, serialized: string) {
  fs.mkdirSync(RESULTS_DIR, { recursive: true });
  const target = resultFile(id);
  const tmp = `${target}.tmp-${process.pid}-${crypto.randomUUID()}`;
  fs.writeFileSync(tmp, serialized);
  fs.renameSync(tmp, target);
}

function readResultFile(id: string): unknown {
  try {
    const target = resultFile(id);
    if (!fs.existsSync(target)) return undefined;
    return JSON.parse(fs.readFileSync(target, "utf8"));
  } catch (err) {
    console.warn(`[db] 读取结果文件失败 ${id}:`, err instanceof Error ? err.message : err);
    return undefined;
  }
}

// 索引文件按 mtime+size 缓存：轮询 2s 一次时不必反复 parse 整个 JSON
let storeCacheKey = "";
let storeCache: Map<string, DiagnosisJob> | null = null;
// 已落盘的结果内容哈希：缓存命中时 map 里带着 result，避免每次写索引都把全部结果重写一遍
const resultWritten = new Map<string, string>();

function withWriteLock<T>(operation: () => T): T {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const started = Date.now();
  while (true) {
    try {
      const fd = fs.openSync(LOCK_FILE, "wx");
      try { return operation(); } finally { fs.closeSync(fd); fs.rmSync(LOCK_FILE, { force: true }); }
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== "EEXIST") throw err;
      try {
        // 进程崩溃可能遗留锁；保守超时后才隔离，不直接删除活跃锁。
        if (Date.now() - fs.statSync(LOCK_FILE).mtimeMs > 30_000) {
          fs.renameSync(LOCK_FILE, `${LOCK_FILE}.stale-${process.pid}-${crypto.randomUUID()}`);
          continue;
        }
      } catch { /* 另一进程刚释放 */ }
      if (Date.now() - started > 10_000) throw new Error("任务存储锁等待超时");
      const until = Date.now() + 20;
      while (Date.now() < until) { /* 本地短临界区；队列及磁盘 I/O 原本就是同步的 */ }
    }
  }
}

class StoreCorruptError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StoreCorruptError";
  }
}

function parseJobs(raw: string): Map<string, DiagnosisJob> {
  if (!raw.trim()) throw new StoreCorruptError("任务存储为空");
  const obj = JSON.parse(raw) as unknown;
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) throw new StoreCorruptError("任务存储根节点必须是对象");
  const entries = Object.entries(obj as Record<string, unknown>);
  for (const [id, value] of entries) {
    const job = value as DiagnosisJob;
    if (!job || typeof job !== "object" || job.id !== id || !job.request || !Array.isArray(job.progress) || !["queued", "scanning", "completed", "failed"].includes(job.status)) {
      throw new StoreCorruptError(`任务记录 ${id} 结构无效`);
    }
  }
  return new Map(entries as [string, DiagnosisJob][]);
}

export function readStore(): Map<string, DiagnosisJob> {
  if (!fs.existsSync(JOBS_FILE)) return new Map();

  const stat = fs.statSync(JOBS_FILE);
  const cacheKey = `${stat.mtimeMs}:${stat.size}`;
  if (storeCache && storeCacheKey === cacheKey) return storeCache;

  const raw = fs.readFileSync(JOBS_FILE, "utf8");
  try {
    const map = parseJobs(raw);
    storeCache = map;
    storeCacheKey = cacheKey;
    return map;
  } catch (err) {
    console.error("[db] jobs.json 无法读取有效任务，尝试从 .bak 恢复:", err instanceof Error ? err.message : "invalid");
    if (fs.existsSync(BAK_FILE)) {
      try {
        const map = parseJobs(fs.readFileSync(BAK_FILE, "utf8"));
        withWriteLock(() => {
          // 备份恢复要真正修复主文件；否则下一次写入仍会读到损坏内容。
          const restored = `${JOBS_FILE}.restore-${process.pid}-${crypto.randomUUID()}`;
          fs.copyFileSync(BAK_FILE, restored);
          fs.renameSync(restored, JOBS_FILE);
        });
        console.warn(`[db] 已从 .bak 恢复 ${map.size} 条记录`);
        return map;
      } catch (bakErr) {
        console.error("[db] .bak 恢复失败:", bakErr instanceof Error ? bakErr.message : "invalid");
        // 根节点损坏的备份不能继续充当可恢复快照；隔离它并明确失败，绝不返回空库。
        try { if (fs.existsSync(BAK_FILE)) fs.renameSync(BAK_FILE, `${BAK_FILE}.corrupt-${Date.now()}`); } catch { /* 保留原备份供人工检查 */ }
      }
    }
    // 隔离损坏文件，避免后续写入把它覆盖掉后再也查不出原因
    const quarantine = `${JOBS_FILE}.corrupt-${Date.now()}`;
    try {
      fs.renameSync(JOBS_FILE, quarantine);
      console.error(`[db] 损坏文件已隔离到 ${quarantine}`);
    } catch (renameErr) {
      console.error("[db] 隔离损坏文件失败:", renameErr);
    }
    throw new StoreCorruptError(
      `任务存储损坏（已隔离到 ${path.basename(quarantine)}），请检查服务端日志`
    );
  }
}

function writeStore(map: Map<string, DiagnosisJob>) {
  // 索引只留轻量字段；result 单独落文件（写入频率低、体积大）
  const slim: Record<string, DiagnosisJob> = {};
  for (const [id, job] of map) {
    if (job.result !== undefined) {
      const serialized = JSON.stringify(job.result);
      if (resultWritten.get(id) !== serialized) {
        writeResultFile(id, serialized);
        resultWritten.set(id, serialized);
      }
    }
    const { result: _result, ...rest } = job;
    slim[id] = rest as DiagnosisJob;
  }
  const payload = JSON.stringify(slim, null, 2);
  const tmp = `${JOBS_FILE}.tmp-${process.pid}-${crypto.randomUUID()}`;
  const bakTmp = `${BAK_FILE}.tmp-${process.pid}-${crypto.randomUUID()}`;
  try {
    fs.writeFileSync(tmp, payload);
    if (fs.existsSync(JOBS_FILE)) {
      const current = fs.readFileSync(JOBS_FILE, "utf8");
      parseJobs(current); // 不拿损坏文件覆盖最后一份有效备份
      fs.writeFileSync(bakTmp, current);
      fs.renameSync(bakTmp, BAK_FILE);
    }
    fs.renameSync(tmp, JOBS_FILE);
    try {
      const st = fs.statSync(JOBS_FILE);
      storeCacheKey = `${st.mtimeMs}:${st.size}`;
      storeCache = map;
    } catch { /* 缓存失效不影响正确性 */ }
  } catch (err) {
    // 写失败时缓存里已是「改过但没落盘」的 map，必须失效，否则后续读取会绕过损坏检测
    storeCache = null;
    storeCacheKey = "";
    throw err;
  } finally {
    fs.rmSync(tmp, { force: true }); fs.rmSync(bakTmp, { force: true });
  }
}

export const db = {
  createJob(job: DiagnosisJob) {
    withWriteLock(() => {
      const map = readStore();
      map.set(job.id, job);
      writeStore(map);
    });
    // 创建即落 PG（geo_app_jobs）：后台/其他实例立刻能看到 queued，不必等去抖窗口
    // 进度更新才走 schedulePersist 的 1.5s 去抖；失败不影响本地写入
    persistJobNow(job);
  },

  getJob(id: string): DiagnosisJob | undefined {
    const job = readStore().get(id);
    if (!job) return undefined;
    // 结果按需从独立文件读，索引里没有 result 字段
    if (job.result === undefined) {
      const result = readResultFile(id) as DiagnosisJob["result"];
      if (result !== undefined) return { ...job, result };
    }
    return job;
  },

  updateJob(id: string, patch: Partial<DiagnosisJob>) {
    let updated: DiagnosisJob | undefined;
    withWriteLock(() => {
      const map = readStore();
      const existing = map.get(id);
      if (!existing) return;
      // 终态守卫：completed/failed 之后拒绝被进度回调改回 scanning（否则失败任务会"复活"）
      const terminal = existing.status === "completed" || existing.status === "failed";
      const safePatch =
        terminal && patch.status && patch.status !== existing.status
          ? { ...patch, status: existing.status }
          : patch;
      updated = { ...existing, ...safePatch, updatedAt: new Date().toISOString() };
      map.set(id, updated);
      writeStore(map);
    });
    if (updated) schedulePersist(updated);
  },

  /** 把上次进程遗留的 queued/scanning 任务标记为失败，返回处理条数 */
  /** Write a remote (PG) job copy back into local store; overwrite=false keeps existing local state. */
  adoptRemoteJob(job: DiagnosisJob, overwrite = false): boolean {
    let wrote = false;
    withWriteLock(() => {
      const map = readStore();
      if (map.has(job.id) && !overwrite) return;
      map.set(job.id, job);
      writeStore(map);
      wrote = true;
    });
    // 远端副本没有 result 时，清掉本地可能残留的旧结果，避免 getJob 把旧结果贴到新状态上
    if (wrote && job.result === undefined) {
      try { fs.rmSync(resultFile(job.id), { force: true }); } catch { /* ignore */ }
    }
    return wrote;
  },

  /** 清理旧任务：超过 days 天的终态任务连同结果文件一起删；最多保留 maxJobs 条 */
  pruneJobs(days = 30, maxJobs = 500): number {
    let removed = 0;
    withWriteLock(() => {
      const map = readStore();
      const cutoff = Date.now() - days * 24 * 3600 * 1000;
      for (const [id, job] of [...map]) {
        const terminal = job.status === "completed" || job.status === "failed";
        const ts = Date.parse(String(job.completedAt || job.updatedAt || job.createdAt || ""));
        if (terminal && Number.isFinite(ts) && ts < cutoff) {
          map.delete(id);
          resultWritten.delete(id);
          try { fs.rmSync(resultFile(id), { force: true }); } catch { /* ignore */ }
          removed += 1;
        }
      }
      if (map.size > maxJobs) {
        // 只淘汰终态任务：未终态的可能正在跑，删掉会让 updateJob 静默 no-op
        const sorted = [...map.entries()]
          .filter(([, j]) => j.status === "completed" || j.status === "failed")
          .sort((a, b) => Date.parse(String(a[1].updatedAt || "")) - Date.parse(String(b[1].updatedAt || "")));
        while (map.size > maxJobs && sorted.length) {
          const [id] = sorted.shift() as [string, DiagnosisJob];
          if (!map.has(id)) continue;
          map.delete(id);
          resultWritten.delete(id);
          try { fs.rmSync(resultFile(id), { force: true }); } catch { /* ignore */ }
          removed += 1;
        }
      }
      if (removed > 0) writeStore(map);
    });
    if (removed > 0) console.warn(`[db] 已清理 ${removed} 条过期任务`);
    return removed;
  },

  failStaleJobs(reason: string, now = new Date()): number {
    // 被改动的任务先收集，锁释放后再推送 PG：网络请求绝不落在 withWriteLock 临界区内
    const changed: DiagnosisJob[] = [];
    const n = withWriteLock(() => {
      const map = readStore();
      let count = 0;
      for (const [id, job] of map) {
        if (!["queued", "scanning"].includes(job.status)) continue;
        const activeLease = job.leaseUntil && new Date(job.leaseUntil).getTime() > now.getTime();
        if (activeLease) continue;
        const failed: DiagnosisJob = { ...job, status: "failed", error: reason, updatedAt: now.toISOString() };
        map.set(id, failed);
        changed.push(failed);
        count++;
      }
      if (count > 0) writeStore(map);
      return count;
    });

    // 锁外推送：终态会走 500/1000/2000ms 重试，不阻塞启动流程
    for (const job of changed) persistJobNow(job);
    return n;
  },

  recentJobs(limit = 20): DiagnosisJob[] {
    const map = readStore();
    return [...map.values()]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  },
};

/*
 * 预留 Supabase 适配（启用时替换上方实现）：
 * import { createClient } from "@supabase/supabase-js";
 * const supabase = createClient(process.env.SUPABASE_URL!, process.env.SUPABASE_ANON_KEY!);
 * export async function createJobRemote(job) {
 *   const { error } = await supabase.from("diagnosis_jobs").insert(job);
 *   if (error) throw error;
 * }
 */
