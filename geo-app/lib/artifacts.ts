// ============================================================
// 工件读写唯一入口：路径解析 / 文件名白名单 / 原子写 / 读时容错
//
// 设计依据：sop-pipeline-design.md §5（各阶段工件契约）与 §9（存储与并发）。
// 目录约定：data/runs/<runId>/ 下按阶段落盘，读写在别处一律禁止直连 fs。
//
// 为什么采样用 jsonl 而不是单个 JSON：
//   collect 阶段按 (question, engine, attempt) 逐 cell 追加写，R=10 的长采样
//   中途被打断（超时、进程被杀、租约切换）时，已落盘的行必须能继续用。
//   一个整体 JSON 数组写一半就整体损坏，只能从头重采；jsonl 一行一记录，
//   天然支持断点续采与追加。代价是可能有半行残留（进程在 write 中途死掉），
//   所以读取时逐行容错：坏行只计数不抛错，好行照常返回——「丢一行」远好于
//   「整批作废」。空行（含只有空白的行）是排版噪声，直接跳过，不计入坏行。
//
// 为什么 runId 必须白名单校验：
//   runId 是唯一会被外部（API 入参、jobs.json 字段、URL 参数）影响、又直接
//   拼进文件系统路径的变量。若不校验，`../etc`、`..\x`、绝对路径、盘符前缀
//   都能让写操作逃出 data/runs 落到任意目录，甚至覆盖仓库里的源文件；Windows
//   还会把 `CON`、`NUL` 之类的设备名当特殊设备。这里用「16 位小写十六进制」
//   全等匹配把不合规输入挡在路径拼接之前，配合下面 name -> 文件名 的固定映射
//   （外部无法传入任意文件名），构成路径穿越的唯一关口。
// ============================================================
import { randomUUID } from "node:crypto";
import { appendFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import path from "node:path";

/** 工件逻辑名（外部只能用这些名字，不能传文件名） */
export type ArtifactName =
  | "scope" // scope.json——题面/品牌/竞品固化
  | "samples" // samples.jsonl——一行一个 SampleCell
  | "stats" // stats.json——提及率/CI/Jaccard
  | "issues" // issues.json——污染探针、无源断言等
  | "gate" // gate.json——一致性闸口判据
  | "clearList" // clearList.json——待清洗清单
  | "report" // report.html——交付报告
  | "baseline"; // baseline.json——基线归档

/** 逻辑名 -> 落盘文件名。白名单：外部无法构造任意路径。 */
const FILE_NAMES: Record<ArtifactName, string> = {
  scope: "scope.json",
  samples: "samples.jsonl",
  stats: "stats.json",
  issues: "issues.json",
  gate: "gate.json",
  clearList: "clearList.json",
  report: "report.html",
  baseline: "baseline.json",
};

/** runId 唯一合法形态：16 位小写十六进制（防路径穿越的唯一关口） */
const RUN_ID_PATTERN = /^[a-f0-9]{16}$/;

/**
 * 工件根目录。每次调用都重新读 env —— 不允许在模块顶层缓存，
 * 否则测试里 before 设置的 GEO_RUNS_ROOT 会失效。
 */
export function runsRoot(): string {
  const fromEnv = process.env.GEO_RUNS_ROOT;
  return fromEnv && fromEnv.length > 0 ? fromEnv : path.join(process.cwd(), "data", "runs");
}

/** 校验 runId 并返回该 run 的绝对目录路径 */
export function runDir(runId: string): string {
  if (!RUN_ID_PATTERN.test(runId)) {
    throw new Error("invalid runId");
  }
  return path.resolve(runsRoot(), runId);
}

/** 校验 runId 并返回某工件的绝对路径 */
export function artifactPath(runId: string, name: ArtifactName): string {
  const fileName = FILE_NAMES[name];
  // 类型层已限定 name，但 JS 调用方（或反序列化回来的字符串）可能绕过；
  // 白名单命中不到就明确报错，绝不把 undefined 或外部字符串拼进路径。
  if (typeof fileName !== "string") {
    throw new Error(`unknown artifact name: ${String(name)}`);
  }
  return path.join(runDir(runId), fileName);
}

/** 判断是否 ENOENT（文件不存在），不吞其它错误 */
function isNotFoundError(err: unknown): boolean {
  return typeof err === "object" && err !== null && "code" in err && err.code === "ENOENT";
}

/** 取错误码（没有 code 时返回空串），避免用 any */
function errorCodeOf(err: unknown): string {
  return typeof err === "object" && err !== null && "code" in err ? String(err.code) : "";
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

/** Windows 上并发替换同名目标可能偶发 EPERM/EACCES/EBUSY（共享冲突），退避重试即可收敛 */
const RENAME_RETRY_LIMIT = 5;

async function renameWithRetry(from: string, to: string): Promise<void> {
  for (let attempt = 0; attempt < RENAME_RETRY_LIMIT; attempt += 1) {
    try {
      await rename(from, to);
      return;
    } catch (err) {
      const code = errorCodeOf(err);
      const retryable = code === "EPERM" || code === "EACCES" || code === "EBUSY";
      if (!retryable || attempt === RENAME_RETRY_LIMIT - 1) throw err;
      await delay(5 * (attempt + 1));
    }
  }
}

/**
 * 同一目标文件的进程内写队列：把并发写串成一条链，避免同一进程里的多次
 * rename 互相打断（Windows 上并发替换同名目标会报 EPERM）。
 * 队列只关心「前一个写完了没」，前一个写失败不应阻塞后一个。
 */
const writeQueues = new Map<string, Promise<void>>();

async function withFileLock<T>(file: string, task: () => Promise<T>): Promise<T> {
  const previous = writeQueues.get(file) ?? Promise.resolve();
  const current = previous.then(task, task);
  const tail = current.then(
    () => undefined,
    () => undefined,
  );
  writeQueues.set(file, tail);
  try {
    return await current;
  } finally {
    // 只有在自己是队尾时才清理，避免把后来者的链尾误删
    if (writeQueues.get(file) === tail) writeQueues.delete(file);
  }
}

/**
 * 原子写：先建目录，写 `<target>.<uuid>.tmp` 再 rename 覆盖目标。
 * 同目录 rename 在 Windows/NTFS 与 POSIX 上都是原子替换，读者永远不会看到半截文件；
 * 失败时清掉临时文件，避免目录里堆垃圾。
 */
async function writeFileAtomic(file: string, payload: string): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  await withFileLock(file, async () => {
    const tmpFile = `${file}.${randomUUID()}.tmp`;
    try {
      await writeFile(tmpFile, payload, "utf8");
      await renameWithRetry(tmpFile, file);
    } catch (err) {
      await rm(tmpFile, { force: true }).catch(() => undefined);
      throw err;
    }
  });
}

/** 写 JSON 工件，返回绝对路径 */
export async function writeJSON(runId: string, name: ArtifactName, data: unknown): Promise<string> {
  const file = artifactPath(runId, name);
  const payload = JSON.stringify(data, null, 2);
  if (payload === undefined) {
    // JSON.stringify 对 undefined / 函数 / Symbol 返回 undefined，落盘会变成空文件
    throw new Error(`artifact ${name} cannot be serialized to JSON`);
  }
  await writeFileAtomic(file, `${payload}\n`);
  return file;
}

/** 读 JSON 工件：不存在返回 null；解析失败抛错（消息带文件路径） */
export async function readJSON<T>(runId: string, name: ArtifactName): Promise<T | null> {
  const file = artifactPath(runId, name);
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (err) {
    if (isNotFoundError(err)) return null;
    throw err;
  }
  try {
    return JSON.parse(text) as T;
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new Error(`failed to parse JSON artifact ${file}: ${detail}`);
  }
}

/**
 * 追加 JSONL：一次 appendFile 写完整批，保证同一批不会交错插入别的批次；
 * 序列化结果里的裸换行替换成 \n 转义，确保「一行一记录」。
 */
export async function appendJSONL(
  runId: string,
  name: ArtifactName,
  rows: unknown[],
): Promise<void> {
  const file = artifactPath(runId, name);
  await mkdir(path.dirname(file), { recursive: true });
  if (rows.length === 0) return;

  const payload = rows
    .map((row) => {
      const line = JSON.stringify(row);
      if (line === undefined) {
        throw new Error(`artifact ${name} has a row that cannot be serialized to JSON`);
      }
      // 正常 JSON.stringify 不会产出裸换行；这里做兜底，保证一行一记录不被撑断
      return `${line.replace(/\r?\n/g, "\\n")}\n`;
    })
    .join("");

  await appendFile(file, payload, "utf8");
}

/**
 * 读 JSONL：文件不存在 → 空结果；坏行只计数不抛错（采样被打断会留半行）；
 * 空行与纯空白行跳过且不计入 badLines。
 */
export async function readJSONL<T>(
  runId: string,
  name: ArtifactName,
): Promise<{ rows: T[]; badLines: number }> {
  const file = artifactPath(runId, name);
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (err) {
    if (isNotFoundError(err)) return { rows: [], badLines: 0 };
    throw err;
  }

  // 去掉可能的 BOM，否则第一行 JSON.parse 会失败并被误计为坏行
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);

  const rows: T[] = [];
  let badLines = 0;
  for (const line of text.split(/\r?\n/)) {
    if (line.trim() === "") continue;
    try {
      rows.push(JSON.parse(line) as T);
    } catch {
      badLines += 1;
    }
  }
  return { rows, badLines };
}

/** 写文本工件（report.html 等），原子写，返回绝对路径 */
export async function writeText(runId: string, name: ArtifactName, text: string): Promise<string> {
  const file = artifactPath(runId, name);
  await writeFileAtomic(file, text);
  return file;
}
