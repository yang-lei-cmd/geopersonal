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

export const DATA_DIR = process.env.GEO_DATA_DIR ? path.resolve(process.env.GEO_DATA_DIR) : path.join(resolveProjectRoot(), "data");
export const JOBS_FILE = path.join(DATA_DIR, "jobs.json");
export const BAK_FILE = JOBS_FILE + ".bak";
const LOCK_FILE = JOBS_FILE + ".lock";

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

  const raw = fs.readFileSync(JOBS_FILE, "utf8");
  try {
    return parseJobs(raw);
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
  const payload = JSON.stringify(Object.fromEntries(map), null, 2);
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
  },

  getJob(id: string): DiagnosisJob | undefined {
    return readStore().get(id);
  },

  updateJob(id: string, patch: Partial<DiagnosisJob>) {
    withWriteLock(() => {
      const map = readStore();
      const existing = map.get(id);
      if (!existing) return;
      map.set(id, { ...existing, ...patch, updatedAt: new Date().toISOString() });
      writeStore(map);
    });
  },

  /** 把上次进程遗留的 queued/scanning 任务标记为失败，返回处理条数 */
  failStaleJobs(reason: string, now = new Date()): number {
    return withWriteLock(() => {
      const map = readStore();
      let n = 0;
      for (const [id, job] of map) {
        if (!["queued", "scanning"].includes(job.status)) continue;
        const activeLease = job.leaseUntil && new Date(job.leaseUntil).getTime() > now.getTime();
        if (activeLease) continue;
        map.set(id, { ...job, status: "failed", error: reason, updatedAt: now.toISOString() });
        n++;
      }
      if (n > 0) writeStore(map);
      return n;
    });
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
