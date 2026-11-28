// ============================================================
// 作业存储（单机 JSON）
//
// 取舍：单机部署下，一个 JSON 文件比数据库更不容易出事——没有连接池、没有迁移、
// 客户现场拷走就是全部数据。代价是不能多实例，这一点写进文档（limits），
// 不假装它能水平扩展。
//
// 两件必须做对的事：
//   1) **原子写**：先写 tmp 再 rename。中途断电不会留下半个 JSON 把整库读挂；
//   2) **损坏隔离**：读不动就改名 quarantine 再从空库恢复，不让一个坏文件拖死整个服务。
// ============================================================
import fs from "node:fs";
import path from "node:path";
import { REPORT_TTL_DAYS } from "./config";
import type { DiagnosisJob, DiagnosisRequest, JobStatus, StageName } from "./types";

const DATA_DIR = process.env.GEO_DATA_DIR?.trim() || path.join(process.cwd(), "data");
const JOBS_FILE = path.join(DATA_DIR, "jobs.json");
/** 只保留最近多少条作业，避免单文件无限长 */
const MAX_JOBS = 200;

/**
 * 隔离后多久内不允许删任何工件目录（毫秒）。
 *
 * 库被隔离的那一刻，readAll 返回空数组；只要之后再提交一条作业，库就变成
 * 「1 条记录」，隔离前那批 runs 目录立刻变成「孤儿」。此时删掉的是 evidence.md
 * 与 samples.jsonl —— 记录能从 jobs.corrupt-*.json 找回，工件找不回。
 * 给一周的静默期：够人发现异常、也够把数据捞回来。
 */
const RECENT_QUARANTINE_GUARD_MS = 7 * 24 * 60 * 60 * 1000;

/**
 * 少于这么多条记录时，不用「记录里没有」来判断目录是孤儿。
 * 判断力不足时宁可留垃圾，也不误删交付物。
 */
const MIN_TRUSTED_JOBS_FOR_DELETE = 3;

/** 找出近期产生的隔离文件（jobs.corrupt-<ts>.json），没有就返回 null */
function recentQuarantineFile(now: number): string | null {
  let names: string[];
  try {
    names = fs.readdirSync(DATA_DIR);
  } catch {
    return null;
  }
  for (const name of names) {
    if (!name.startsWith("jobs.corrupt-")) continue;
    try {
      const stat = fs.statSync(path.join(DATA_DIR, name));
      if (now - stat.mtimeMs < RECENT_QUARANTINE_GUARD_MS) return name;
    } catch {
      // 文件刚被别处删掉：不算证据，继续看下一个
    }
  }
  return null;
}

/**
 * 作业 id 的唯一定义。
 * 凡是「把 id 拼进文件路径」的地方（删工件目录、对账扫描）都必须先过这个正则，
 * 否则一个 `../..` 就能删到 data 目录外面去。
 */
export const RUN_ID_RE = /^dx_[0-9]{14}_[a-z0-9]{6}$/;

function ensureDir(): void {
  fs.mkdirSync(DATA_DIR, { recursive: true });
}

/** jobs.json 读不动时抛这个：调用方该让本次请求失败，而不是把库隔离或清空 */
export class StoreReadError extends Error {
  constructor(
    message: string,
    readonly cause?: unknown,
  ) {
    super(message);
    this.name = "StoreReadError";
  }
}

/**
 * 本次进程里是否发生过「内容坏 → 隔离」。
 *
 * 隔离本身是对的（留证、不丢数据），但它是**异常信号**：清扫如果刚好撞上
 * 一个坏库，readAll 会隔离后返回空数组，清扫就会报「删了 0 条、一切正常」——
 * 实际上库已经被搬走了。让清扫能看见这个信号，才不会把事故记成成功。
 */
let quarantineHappened = false;

/** 读取并清零「隔离发生过」标记（消费式，避免一次隔离影响后续所有调用） */
export function consumeQuarantineFlag(): boolean {
  const happened = quarantineHappened;
  quarantineHappened = false;
  return happened;
}

function readAll(): DiagnosisJob[] {
  ensureDir();
  let raw: string;
  try {
    raw = fs.readFileSync(JOBS_FILE, "utf8");
  } catch (error) {
    // 文件不存在 = 空库（首次运行），这不是故障
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    // 其它读失败（被占用 / 无权限 / 磁盘异常 / 路径是目录）一律上抛。
    // 旧实现把「读失败」和「解析失败」塞进同一个 catch，后果是：一次临时读失败
    // 就会把正常库改名隔离，改名再失败还会用 "[]" 覆盖主文件——一次抖动清空全部作业。
    throw new StoreReadError(`jobs.json 读取失败：${(error as Error).message}`, error);
  }
  try {
    // 剥 BOM：Windows 记事本/PowerShell 5 的 utf8 会带 BOM，JSON.parse 直接报错。
    // 这种「看起来坏、其实只是多个不可见字符」的情况不该触发隔离。
    const parsed = JSON.parse(raw.replace(/^\uFEFF/, "")) as unknown;
    if (!Array.isArray(parsed)) throw new Error("jobs.json 不是数组");
    return parsed as DiagnosisJob[];
  } catch (error) {
    // 只有「读到了但内容坏了」才隔离；改名失败就上抛，绝不用空数组覆盖
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    const quarantine = path.join(DATA_DIR, `jobs.corrupt-${stamp}.json`);
    try {
      fs.renameSync(JOBS_FILE, quarantine);
    } catch (renameError) {
      throw new StoreReadError(`jobs.json 已损坏且无法隔离：${(renameError as Error).message}`, renameError);
    }
    console.error(`[store] jobs.json 无法解析，已隔离到 ${quarantine}：`, error);
    quarantineHappened = true;
    return [];
  }
}

function writeAll(jobs: DiagnosisJob[]): void {
  ensureDir();
  const kept = jobs.slice(-MAX_JOBS);
  const dropped = jobs.slice(0, Math.max(0, jobs.length - MAX_JOBS));
  const tmp = path.join(DATA_DIR, `.jobs.${process.pid}.${Date.now()}.tmp`);
  fs.writeFileSync(tmp, JSON.stringify(kept, null, 2), "utf8");
  fs.renameSync(tmp, JOBS_FILE);
  // 记录被截断的作业，工件目录必须同步删掉。
  // 否则 data/runs/<被丢的 id>/ 会成为孤儿：jobs.json 里已经没有它，
  // TTL 清理也就再也定位不到——「30 天后真删除」当场失效。
  for (const job of dropped) removeRunDir(job.id);
}

const STAGES: StageName[] = ["collect", "stats", "gate"];

function blankStages(): DiagnosisJob["stages"] {
  return {
    collect: { status: "pending", startedAt: null, finishedAt: null, attempt: 0, error: null, note: null },
    stats: { status: "pending", startedAt: null, finishedAt: null, attempt: 0, error: null, note: null },
    gate: { status: "pending", startedAt: null, finishedAt: null, attempt: 0, error: null, note: null },
  };
}

function newId(): string {
  const stamp = new Date().toISOString().replace(/[-:TZ.]/g, "").slice(0, 14);
  const rand = Math.random().toString(36).slice(2, 8);
  return `dx_${stamp}_${rand}`;
}

export function listJobs(): DiagnosisJob[] {
  return readAll().sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

export function getJob(id: string): DiagnosisJob | null {
  return readAll().find((job) => job.id === id) ?? null;
}

export function createJob(request: DiagnosisRequest, status: JobStatus = "queued"): DiagnosisJob {
  ensureReconciled();
  const now = new Date().toISOString();
  const job: DiagnosisJob = {
    id: newId(),
    createdAt: now,
    updatedAt: now,
    status,
    request,
    stages: blankStages(),
    report: null,
    error: null,
  };
  const jobs = readAll();
  jobs.push(job);
  writeAll(jobs);
  return job;
}

/**
 * 删除一条作业，连同它的工件目录。
 * 只做「记录 + 目录」两件事；能不能删（比如正在跑）由调用方判断——
 * store 不知道队列状态，硬拦反而会让后台误以为记录丢了。
 */
export function deleteJob(id: string): boolean {
  const jobs = readAll();
  const next = jobs.filter((job) => job.id !== id);
  if (next.length === jobs.length) return false;
  writeAll(next);
  removeRunDir(id);
  return true;
}

/** 读-改-写。调用方都在串行队列里，因此没有并发覆盖问题。 */
export function updateJob(id: string, patch: Partial<DiagnosisJob>): DiagnosisJob | null {
  const jobs = readAll();
  const index = jobs.findIndex((job) => job.id === id);
  if (index < 0) return null;
  const next: DiagnosisJob = { ...jobs[index], ...patch, updatedAt: new Date().toISOString() };
  jobs[index] = next;
  writeAll(jobs);
  return next;
}

export function markStage(
  id: string,
  stage: StageName,
  patch: Partial<DiagnosisJob["stages"][StageName]>,
): DiagnosisJob | null {
  const job = getJob(id);
  if (!job) return null;
  const current = job.stages[stage];
  const merged = { ...current, ...patch };
  if (patch.status === "running") merged.attempt = current.attempt + 1;
  return updateJob(id, { stages: { ...job.stages, [stage]: merged } });
}

export function stageOrder(): readonly StageName[] {
  return STAGES;
}

export function dataDir(): string {
  return DATA_DIR;
}

/** 删掉某个作业的工件目录（只认 dx_ 前缀的作业 id，防止路径穿越） */
function removeRunDir(id: string): void {
  if (!RUN_ID_RE.test(id)) return;
  try {
    fs.rmSync(path.join(DATA_DIR, "runs", id), { recursive: true, force: true });
  } catch (error) {
    console.error(`[store] 删除工件目录失败 ${id}：`, error);
  }
}

export interface ReconcileResult {
  /** runs/ 下扫到的目录数 */
  scanned: number;
  /** 因 jobs.json 里没有对应记录而被删除的目录 */
  removed: string[];
}

/**
 * 工件目录对账：把 data/runs/ 下「jobs.json 里已经没有记录」的目录删掉。
 *
 * 补的是两条历史漏洞：
 *   1) 200 条截断曾经只丢记录不删目录 → 孤儿目录永远没人回收；
 *   2) TTL 清理只在下次提交时顺带跑 → 长期没人提交就一直留着。
 *
 * 只处理长得像作业 id 的目录，别的文件/目录一概不碰（不猜、不扩散删除范围）。
 */
export function reconcileRunDirs(now: number = Date.now()): ReconcileResult {
  const runs = path.join(DATA_DIR, "runs");
  if (!fs.existsSync(runs)) return { scanned: 0, removed: [] };
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(runs, { withFileTypes: true });
  } catch (error) {
    console.error("[store] 读取 runs 目录失败，本轮对账跳过：", error);
    return { scanned: 0, removed: [] };
  }
  const known = readAll().map((job) => job.id);
  // 空库保护：真有孤儿目录却没有一条作业记录，更可能是库被隔离/刚清空，
  // 而不是「200 个作业刚好全被删了」。此时一律不删，宁可留垃圾也不误删交付物。
  if (known.length === 0) {
    console.error("[store] jobs.json 没有任何记录，跳过孤儿目录清理（防止库异常时误删工件）");
    return { scanned: entries.length, removed: [] };
  }

  // 隔离保护（审计 P1-9）：库被隔离时 readAll 返回的是**空数组**，但隔离之后
  // 只要再提交一次作业，库就变成「1 条记录」，而隔离前那批 runs 目录全都成了
  // 「没人认领的孤儿」——下次重启对账会把它们连同 evidence.md / samples.jsonl 一起删掉。
  // 记录还能从 jobs.corrupt-*.json 捞回来，工件捞不回来。所以：近期发生过隔离，
  // 本轮一根手指都不动。
  const recentQuarantine = recentQuarantineFile(now);
  if (recentQuarantine) {
    console.error(
      `[store] ${RECENT_QUARANTINE_GUARD_MS / 86400000} 天内发生过库隔离（${recentQuarantine}），` +
        "本轮跳过孤儿目录清理（隔离后的记录数不可信，删了工件无法恢复）",
    );
    return { scanned: entries.length, removed: [] };
  }

  const knownIds = new Set(known);
  const candidateNames: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    if (!RUN_ID_RE.test(entry.name)) continue; // 不认识的目录不动
    if (knownIds.has(entry.name)) continue; // 还有记录，留着
    candidateNames.push(entry.name);
  }

  // 弱库保护：库里只剩一两条记录、却有一堆孤立目录，更像「库出过事」而不是
  // 「用户刚清空了历史」。这种时候判断力不足，就不删。
  if (known.length < MIN_TRUSTED_JOBS_FOR_DELETE && candidateNames.length > 0) {
    console.error(
      `[store] 库里只有 ${known.length} 条记录、却有 ${candidateNames.length} 个孤立工件目录，` +
        "记录数太少不足以判断，本轮跳过删除（人工确认后再清）",
    );
    return { scanned: entries.length, removed: [] };
  }

  const removed: string[] = [];
  for (const name of candidateNames) {
    try {
      fs.rmSync(path.join(runs, name), { recursive: true, force: true });
      removed.push(name);
    } catch (error) {
      console.error(`[store] 删除孤儿工件目录失败 ${name}：`, error);
    }
  }
  if (removed.length > 0) {
    console.error(`[store] 对账清理孤儿工件目录 ${removed.length} 个：${removed.slice(0, 5).join(", ")}${removed.length > 5 ? " …" : ""}`);
  }
  return { scanned: entries.length, removed };
}

/** 每个进程只对账一次：对账要扫目录，不能挂在每个请求上 */
let reconciled = false;

function ensureReconciled(): void {
  if (reconciled) return;
  try {
    reconcileRunDirs();
    // 只有真的跑完才置位：否则一次瞬时失败（目录被占用之类）会让这个进程
    // 在剩下的一生里都不再对账（审计 P2）。
    reconciled = true;
  } catch (error) {
    console.error("[store] 启动对账失败（不影响本次提交，下次写库时会重试）：", error);
  }
}

export interface RecoveryResult {
  /** 扫到的作业总数 */
  scanned: number;
  /** 被标成 failed(PROCESS_RESTART) 的作业 id */
  recovered: string[];
}

export interface RecoveryOptions {
  /** 本进程正在推进的作业 id：这些无论如何都不能动（默认空集 = 纯启动场景） */
  inFlight?: ReadonlySet<string>;
  /** 只动 updatedAt 早于该毫秒时间戳的作业；不传表示不看时间（启动场景） */
  staleBefore?: number;
  now?: Date;
}

/**
 * 进程重启后的状态调谐。
 *
 * 队列只在内存里（`lib/queue.ts`），重启后 `queued`/`running` 的作业既不会续跑，
 * 也没人把它标失败——前端会一直转圈，用户以为「还在跑」。这里把它们如实标成
 * `failed(PROCESS_RESTART)`：状态可以难看，但不能撒谎。
 *
 * 两个防误杀开关：
 *   - `inFlight`：本进程队列里正在跑/排队的 id 一律跳过；
 *   - `staleBefore`：非启动场景（提交前兜底）只动「超过一个预算周期没动静」的作业，
 *     避免把「刚 createJob、还没 enqueue」的几毫秒窗口里的作业误杀。
 */
export function recoverInterruptedJobs(options: RecoveryOptions = {}): RecoveryResult {
  const inFlight = options.inFlight ?? new Set<string>();
  const iso = (options.now ?? new Date()).toISOString();
  const jobs = readAll();
  const recovered: string[] = [];
  const next = jobs.map((job) => {
    if (job.status !== "queued" && job.status !== "running") return job;
    if (inFlight.has(job.id)) return job;
    if (options.staleBefore !== undefined) {
      const ts = Date.parse(job.updatedAt);
      if (!Number.isFinite(ts) || ts > options.staleBefore) return job;
    }
    recovered.push(job.id);
    const stages = { ...job.stages };
    for (const name of STAGES) {
      const stage = stages[name];
      if (stage.status === "running" || stage.status === "pending") {
        stages[name] = {
          ...stage,
          status: "failed",
          finishedAt: stage.finishedAt ?? iso,
          error: stage.error ?? "PROCESS_RESTART",
          note: stage.note ?? "服务进程重启，本阶段未完成",
        };
      }
    }
    return {
      ...job,
      status: "failed" as JobStatus,
      stages,
      updatedAt: iso,
      error: { code: "PROCESS_RESTART", message: "服务进程重启，作业未能继续执行；请重新提交。" },
    };
  });
  if (recovered.length === 0) return { scanned: jobs.length, recovered };
  writeAll(next);
  console.error(
    `[store] 重启调谐：${recovered.length} 个作业标为 failed(PROCESS_RESTART)：${recovered.slice(0, 5).join(", ")}${recovered.length > 5 ? " …" : ""}`,
  );
  return { scanned: jobs.length, recovered };
}

/**
 * 清掉超过保留期（REPORT_TTL_DAYS）的作业，连同工件目录一起删。
 *
 * 对外免费模式下的合规要求：报告 30 天后删除，不是「标记删除」。
 * 同时删 jobs.json 里的记录和 data/runs/<id>/ 下的 report.json / evidence.md，
 * 否则「删了记录但磁盘上还留着完整回答」就是假删除。
 */
export function purgeExpiredJobs(now: number = Date.now()): number {
  const jobs = readAll();
  const cutoff = now - REPORT_TTL_DAYS * 24 * 60 * 60 * 1000;
  const kept: DiagnosisJob[] = [];
  const expired: DiagnosisJob[] = [];
  for (const job of jobs) {
    const ts = Date.parse(job.createdAt);
    if (Number.isFinite(ts) && ts >= cutoff) kept.push(job);
    else expired.push(job);
  }
  if (expired.length === 0) return 0;
  writeAll(kept);
  for (const job of expired) removeRunDir(job.id);
  return expired.length;
}
