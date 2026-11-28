import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// 数据目录必须在 import 之前定好（store 在模块加载时读 env）
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "geo-dx-store-"));
process.env.GEO_DATA_DIR = TMP;

const { createJob, deleteJob, getJob, listJobs, reconcileRunDirs, recoverInterruptedJobs } = await import("../lib/store");

const RUNS = path.join(TMP, "runs");

function makeRunDir(id: string): string {
  const dir = path.join(RUNS, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "report.json"), "{}", "utf8");
  return dir;
}

test("对账：删掉 jobs.json 里没有记录的工件目录，有记录的与不认识的都不动", () => {
  // 库里要有「足够多的记录」才配判断目录是不是孤儿（少于 3 条时对账会主动放弃删，
  // 见下面的弱库保护用例），所以这里铺 3 条。
  const jobs = [createJob({ brandName: "有记录的品牌 A" }), createJob({ brandName: "有记录的品牌 B" }), createJob({ brandName: "有记录的品牌 C" })];
  const keptDir = makeRunDir(jobs[0].id);
  const orphanDir = makeRunDir("dx_20200101000000_aaaaaa");
  const stranger = path.join(RUNS, "not-a-job-id");
  fs.mkdirSync(stranger, { recursive: true });

  const result = reconcileRunDirs();

  assert.equal(fs.existsSync(keptDir), true, "还有记录的作业，工件要留着");
  assert.equal(fs.existsSync(orphanDir), false, "没有记录的孤儿目录必须删掉");
  assert.equal(fs.existsSync(stranger), true, "不像作业 id 的目录一律不碰（不扩散删除范围）");
  assert.deepEqual(result.removed, ["dx_20200101000000_aaaaaa"]);
});

test("隔离保护：近期发生过库隔离时，对账一根手指都不动", () => {
  // 这是审计发现的 P1-9 场景：库坏了 → 被隔离成 jobs.corrupt-*.json → 再提交一条作业
  // → 库变成「1 条记录」→ 下次重启对账把隔离前所有 runs 目录当孤儿删光。
  // 记录能从隔离文件捞回来，evidence.md / samples.jsonl 捞不回来。
  const job = createJob({ brandName: "隔离后新建的品牌" });
  const survivor = makeRunDir("dx_20200103000000_cccccc");
  const quarantine = path.join(TMP, `jobs.corrupt-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  fs.writeFileSync(quarantine, "[]", "utf8");
  try {
    const result = reconcileRunDirs();
    assert.deepEqual(result.removed, [], "7 天内有隔离文件在手，就不能删任何工件目录");
    assert.equal(fs.existsSync(survivor), true, "隔离前的工件必须留着（人工确认后才清）");
    assert.ok(fs.existsSync(makeRunDir(job.id)), "当前记录的目录当然也不能动");
  } finally {
    fs.rmSync(quarantine, { force: true });
    // 这条「孤儿」只是本用例的布景：清掉，免得下一个用例的对账把它算进 removed
    fs.rmSync(survivor, { recursive: true, force: true });
  }
});

test("隔离保护有期限：隔离文件超过 7 天后不再挡路", () => {
  const jobs = [createJob({ brandName: "甲" }), createJob({ brandName: "乙" }), createJob({ brandName: "丙" })];
  const orphan = makeRunDir("dx_20200104000000_dddddd");
  const quarantine = path.join(TMP, "jobs.corrupt-2020-01-01T00-00-00-000Z.json");
  fs.writeFileSync(quarantine, "[]", "utf8");
  const old = new Date(Date.now() - 8 * 24 * 60 * 60 * 1000);
  fs.utimesSync(quarantine, old, old);
  try {
    const result = reconcileRunDirs();
    assert.deepEqual(result.removed, ["dx_20200104000000_dddddd"], "隔离保护过期后应恢复正常对账");
    assert.equal(fs.existsSync(orphan), false);
    assert.ok(jobs.length === 3);
  } finally {
    fs.rmSync(quarantine, { force: true });
  }
});

test("弱库保护：库里只剩一两条记录时，不靠「记录里没有」删目录", () => {
  const job = createJob({ brandName: "唯一一条" });
  writeJobs([{ ...seedJob(job.id, "succeeded", new Date().toISOString(), "succeeded") }]);
  const suspicious = makeRunDir("dx_20200105000000_eeeeee");

  const result = reconcileRunDirs();

  assert.deepEqual(result.removed, [], "记录数太少不足以判断，宁可留垃圾也不删证据");
  assert.equal(fs.existsSync(suspicious), true);
});

test("截断：超过 200 条时，被丢掉的老作业工件目录同步删除", () => {
  const stage = { status: "pending", startedAt: null, finishedAt: null, attempt: 0, error: null, note: null };
  const seeded = Array.from({ length: 200 }, (_, i) => ({
    id: `dx_2020010100${String(i).padStart(4, "0")}_abcde${i % 10}`,
    createdAt: new Date(Date.UTC(2020, 0, 1, 0, 0, i)).toISOString(),
    updatedAt: new Date(Date.UTC(2020, 0, 1, 0, 0, i)).toISOString(),
    status: "succeeded",
    request: { brandName: `历史品牌 ${i}` },
    stages: { collect: stage, stats: stage, gate: stage },
    report: null,
    error: null,
  }));

  fs.mkdirSync(TMP, { recursive: true });
  fs.writeFileSync(path.join(TMP, "jobs.json"), JSON.stringify(seeded), "utf8");

  const oldest = seeded[0].id;
  const oldestDir = makeRunDir(oldest);
  assert.equal(fs.existsSync(oldestDir), true);

  const created = createJob({ brandName: "第 201 条" });

  assert.equal(listJobs().length, 200, "写回后仍只保留 200 条");
  assert.equal(getJob(oldest), null, "最老的记录已被截断");
  assert.equal(fs.existsSync(oldestDir), false, "被截断的作业不能再留孤儿工件目录（否则 TTL 永远找不到它）");
  assert.ok(getJob(created.id), "新作业本身要写进去");
});

// ---------- 以下用例共用同一个临时库，顺序有意义 ----------

const JOBS_FILE = path.join(TMP, "jobs.json");

function seedJob(
  id: string,
  status: string,
  updatedAt: string,
  stageStatus: string,
): Record<string, unknown> {
  const stage = { status: stageStatus, startedAt: null, finishedAt: null, attempt: 0, error: null, note: null };
  return {
    id,
    createdAt: updatedAt,
    updatedAt,
    status,
    request: { brandName: `品牌 ${id}` },
    stages: { collect: { ...stage }, stats: { ...stage }, gate: { ...stage } },
    report: null,
    error: null,
  };
}

function writeJobs(jobs: unknown[]): void {
  fs.writeFileSync(JOBS_FILE, JSON.stringify(jobs), "utf8");
}

test("空库保护：jobs.json 一条记录都没有时，对账不删任何工件目录", () => {
  const orphanDir = makeRunDir("dx_20200102000000_bbbbbb");
  writeJobs([]);

  const result = reconcileRunDirs();

  assert.deepEqual(result.removed, [], "库是空的更可能是刚被隔离，不能把交付物当孤儿删");
  assert.equal(fs.existsSync(orphanDir), true);
});

test("重启调谐：queued/running 标成 failed(PROCESS_RESTART)，succeeded 不动", () => {
  const iso = "2026-11-27T04:00:00.000Z";
  const queued = "dx_20261127030000_aaaaa1";
  const running = "dx_20261127030000_bbbbb2";
  const done = "dx_20261127030000_ccccc3";
  writeJobs([
    seedJob(queued, "queued", iso, "pending"),
    seedJob(running, "running", iso, "running"),
    seedJob(done, "succeeded", iso, "succeeded"),
  ]);

  const result = recoverInterruptedJobs({ now: new Date(iso) });

  assert.deepEqual(result.recovered.sort(), [queued, running].sort());

  const afterQueued = getJob(queued);
  assert.equal(afterQueued?.status, "failed");
  assert.equal(afterQueued?.error?.code, "PROCESS_RESTART");
  assert.equal(afterQueued?.stages.collect.status, "failed", "没跑完的阶段也要标失败，不能留在 pending");

  const afterRunning = getJob(running);
  assert.equal(afterRunning?.status, "failed");
  assert.equal(afterRunning?.stages.collect.status, "failed");

  const afterDone = getJob(done);
  assert.equal(afterDone?.status, "succeeded", "已完成的作业一个字都不许改");
  assert.equal(afterDone?.error, null);
});

test("调谐不误杀本进程队列里的作业", () => {
  const iso = "2026-11-27T05:00:00.000Z";
  const id = "dx_20261127050000_ddddd4";
  writeJobs([seedJob(id, "running", iso, "running")]);

  const result = recoverInterruptedJobs({ inFlight: new Set([id]), now: new Date(iso) });

  assert.deepEqual(result.recovered, []);
  assert.equal(getJob(id)?.status, "running", "在队作业不能被调谐动");
});

test("提交前兜底只看「超过一个预算周期没动静」的作业", () => {
  const now = new Date("2026-11-27T06:00:00.000Z");
  const stale = "dx_20261127060000_eeeee5";
  const fresh = "dx_20261127060000_fffff6";
  writeJobs([
    seedJob(stale, "queued", "2026-11-27T04:00:00.000Z", "pending"), // 2 小时前
    seedJob(fresh, "queued", "2026-11-27T05:59:30.000Z", "pending"), // 30 秒前
  ]);

  const result = recoverInterruptedJobs({ inFlight: new Set(), staleBefore: now.getTime() - 60_000, now });

  assert.deepEqual(result.recovered, [stale], "只清理确实死掉的，新鲜的（可能刚 createJob）不碰");
  assert.equal(getJob(fresh)?.status, "queued");
});

test("带 BOM 的文件不该被当成损坏：剥掉后缀正常读", () => {
  const id = "dx_20261127070000_ggggg7";
  fs.writeFileSync(JOBS_FILE, "\uFEFF" + JSON.stringify([seedJob(id, "succeeded", "2026-11-27T07:00:00.000Z", "succeeded")]), "utf8");

  const jobs = listJobs();

  assert.equal(jobs.length, 1, "Windows 编辑器写的 BOM 不该触发隔离");
  assert.equal(jobs[0].id, id);
  const corrupts = fs.readdirSync(TMP).filter((name) => name.startsWith("jobs.corrupt-"));
  assert.deepEqual(corrupts, [], "一个隔离文件都不该产生");
});

test("内容损坏才隔离：坏 JSON → 改名留档，库回到空", () => {
  fs.writeFileSync(JOBS_FILE, "{ 这不是 JSON", "utf8");

  assert.deepEqual(listJobs(), []);

  assert.equal(fs.existsSync(JOBS_FILE), false, "坏文件被移走，不是被覆盖");
  const quarantined = fs.readdirSync(TMP).filter((name) => name.startsWith("jobs.corrupt-"));
  assert.equal(quarantined.length, 1, "坏文件要留档，便于事后捞数据");
  assert.equal(fs.readFileSync(path.join(TMP, quarantined[0]), "utf8"), "{ 这不是 JSON");
});

test("读失败不清库：jobs.json 读不动时抛错，既不隔离也不写空数组", () => {
  fs.rmSync(JOBS_FILE, { force: true });
  fs.mkdirSync(JOBS_FILE); // 用目录制造 EISDIR：文件存在但读不动

  try {
    assert.throws(() => listJobs(), /jobs\.json 读取失败/, "读失败必须上抛，让调用方知道这次查不到而不是真的没有");
    assert.equal(fs.statSync(JOBS_FILE).isDirectory(), true, "不能把它改名隔离掉");
    const corrupts = fs.readdirSync(TMP).filter((name) => name.startsWith("jobs.corrupt-"));
    assert.equal(corrupts.length, 1, "不应产生新的隔离文件（只有上一条用例留下的那一个）");
  } finally {
    fs.rmSync(JOBS_FILE, { recursive: true, force: true });
  }
});

test("删除作业：记录与工件目录一起消失，未知 id 返回 false 且不误删", () => {
  const keep = createJob({ brandName: "保留的品牌" });
  const gone = createJob({ brandName: "要删的品牌" });
  const goneDir = makeRunDir(gone.id);
  const keepDir = makeRunDir(keep.id);

  assert.equal(deleteJob(gone.id), true);
  assert.equal(getJob(gone.id), null, "记录必须从 jobs.json 消失");
  assert.equal(fs.existsSync(goneDir), false, "工件目录要跟着删，不能留孤儿");
  assert.equal(fs.existsSync(keepDir), true, "别人的目录一个字节都不能动");
  assert.notEqual(getJob(keep.id), null);

  assert.equal(deleteJob("dx_20200101000000_aaaaaa"), false, "不存在的 id 不报成功");
  assert.equal(fs.existsSync(keepDir), true);
});
