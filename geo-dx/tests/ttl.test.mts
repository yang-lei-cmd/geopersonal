// ============================================================
// 保留期清扫（lib/ttl.ts）
//
// 这条测试守的是**两个对外承诺**：
//   1) 隐私说明写「报告保留 30 天、线索保留 90 天」，且到期是**连同工件目录一起真删**；
//   2) 删除是按时间发生的，不能只靠「有人提交新诊断」。
//
// 之前只有 POST /api/submit 会顺手清一次，没人提交就永远不清。
// 这里同时锁住「删索引也删目录」「90 天边界」两件最容易在重构里被悄悄破坏的事。
// ============================================================

import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "geo-ttl-"));
process.env.GEO_DATA_DIR = DATA_DIR;
process.env.GEO_REPORT_TTL_DAYS = "1"; // 报告保留 1 天，方便造过期数据

const DAY = 24 * 60 * 60 * 1000;
const RUNS = path.join(DATA_DIR, "runs");

function seedJobs(jobs: unknown[]) {
  fs.writeFileSync(path.join(DATA_DIR, "jobs.json"), JSON.stringify(jobs), "utf8");
}
function seedLeads(leads: unknown[]) {
  fs.writeFileSync(path.join(DATA_DIR, "leads.json"), JSON.stringify(leads), "utf8");
}
function readJson<T>(name: string): T {
  return JSON.parse(fs.readFileSync(path.join(DATA_DIR, name), "utf8")) as T;
}
function corruptFiles(): string[] {
  return fs.readdirSync(DATA_DIR).filter((name) => name.includes(".corrupt-"));
}

const OLD = new Date(Date.now() - 3 * DAY).toISOString();
const FRESH = new Date().toISOString();
const OLD_ID = "dx_20200101000000_aaaaaa";
const FRESH_ID = "dx_20200101000000_bbbbbb";

function job(id: string, createdAt: string, status = "succeeded") {
  return { id, brandName: "甲", status, createdAt, updatedAt: createdAt, stages: {}, report: null, request: null };
}
function lead(id: string, createdAt: string) {
  return { id, jobId: OLD_ID, name: "乙", email: "b@example.com", question: "?", createdAt };
}
/** 造一个「真实存在的工件目录」，用于验证删除确实落到 data/runs/<id>/ */
function seedRunDir(id: string): string {
  const dir = path.join(RUNS, id);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, "report.json"), '{"ok":true}', "utf8");
  fs.writeFileSync(path.join(dir, "evidence.md"), "# 证据", "utf8");
  return dir;
}

test("sweepNow 按保留期删作业与线索，并给出计数", async () => {
  const ttl = await import("../lib/ttl");
  const { LEAD_TTL_DAYS } = await import("../lib/config");

  const oldLead = new Date(Date.now() - (LEAD_TTL_DAYS + 5) * DAY).toISOString();
  seedJobs([job(OLD_ID, OLD), job(FRESH_ID, FRESH)]);
  seedLeads([lead("l-old", oldLead), lead("l-fresh", FRESH)]);

  const result = ttl.sweepNow();
  assert.equal(result.jobs, 1, "应删掉 1 个过期作业");
  assert.equal(result.leads, 1, "应删掉 1 条过期线索");
  assert.equal(result.failed, false);

  const jobs = readJson<{ id: string }[]>("jobs.json");
  assert.deepEqual(jobs.map((j) => j.id), [FRESH_ID]);
  const leads = readJson<{ id: string }[]>("leads.json");
  assert.deepEqual(leads.map((l) => l.id), ["l-fresh"]);
});

test("到期是「连同 data/runs/<id>/ 一起删」，不是只删索引", async () => {
  const ttl = await import("../lib/ttl");
  seedJobs([job(OLD_ID, OLD), job(FRESH_ID, FRESH)]);
  const oldDir = seedRunDir(OLD_ID);
  const freshDir = seedRunDir(FRESH_ID);
  assert.ok(fs.existsSync(oldDir) && fs.existsSync(freshDir), "前置：两个工件目录都存在");

  ttl.sweepNow();

  assert.equal(fs.existsSync(oldDir), false, "过期作业的工件目录必须一起删掉（README 的对外承诺）");
  assert.equal(fs.existsSync(freshDir), true, "未过期作业的工件目录不能被误删");
  fs.rmSync(freshDir, { recursive: true, force: true });
});

test("线索保留期边界按 LEAD_TTL_DAYS 走：差一天留下、超一天消失", async () => {
  const ttl = await import("../lib/ttl");
  const { LEAD_TTL_DAYS } = await import("../lib/config");
  seedJobs([]);
  seedLeads([
    lead("lead_inside", new Date(Date.now() - (LEAD_TTL_DAYS - 1) * DAY).toISOString()),
    lead("lead_outside", new Date(Date.now() - (LEAD_TTL_DAYS + 1) * DAY).toISOString()),
  ]);

  const result = ttl.sweepNow();
  assert.equal(result.leads, 1, "只该删掉超期那一条");
  const kept = readJson<{ id: string }[]>("leads.json").map((l) => l.id);
  assert.deepEqual(kept, ["lead_inside"], "保留期内的线索不能被删（隐私承诺不能缩水）");
});

test("sweepNow 遇到读不动的库不抛（GET 路径不能因为打扫失败而 500）", async () => {
  const ttl = await import("../lib/ttl");
  const jobsFile = path.join(DATA_DIR, "jobs.json");
  const backup = fs.readFileSync(jobsFile, "utf8");
  // 把一个目录放在 jobs.json 的位置：readFileSync 抛 EISDIR，正是「读不动但不是内容坏」的场景
  fs.rmSync(jobsFile, { force: true });
  fs.mkdirSync(jobsFile);
  try {
    const result = ttl.sweepNow();
    assert.equal(result.failed, true, "读不动应如实报 failed，而不是抛异常");
    assert.equal(result.jobs, 0);
    assert.ok(fs.statSync(jobsFile).isDirectory(), "读失败时不能碰现场（更不能写空数组覆盖）");
  } finally {
    fs.rmSync(jobsFile, { recursive: true, force: true });
    fs.writeFileSync(jobsFile, backup, "utf8");
  }
});

test("库内容真的坏了要被隔离，且清扫不能报「一切正常」", async () => {
  const ttl = await import("../lib/ttl");
  const jobsFile = path.join(DATA_DIR, "jobs.json");
  const backup = fs.readFileSync(jobsFile, "utf8");
  try {
    fs.writeFileSync(jobsFile, "{ 这不是 json", "utf8");
    const result = ttl.sweepNow();
    assert.equal(result.jobs, 0, "坏库读出来是空数组，自然删不掉东西");
    assert.equal(result.failed, true, "隔离是异常信号：清扫必须报 failed，不能把事故记成成功");
    assert.ok(corruptFiles().some((name) => name.startsWith("jobs.corrupt-")), "坏文件应被隔离留证");
  } finally {
    for (const name of corruptFiles()) fs.rmSync(path.join(DATA_DIR, name), { force: true });
    fs.writeFileSync(jobsFile, backup, "utf8");
  }
});

test("maybeSweep 按最小间隔节流，边界值也要钉住", async () => {
  const ttl = await import("../lib/ttl");
  ttl.resetSweepClock();

  // now 必须是真实时间：清扫按 now - TTL 算截止点，传个 1970 的时间戳什么都不会过期
  const base = Date.now();
  seedJobs([job(OLD_ID, OLD)]);

  const first = ttl.maybeSweep(base, 600_000);
  assert.ok(first, "第一次应真的扫");
  assert.equal(first.jobs, 1);

  assert.equal(ttl.maybeSweep(base + 599_999, 600_000), null, "差 1ms 仍在窗口内，应跳过");
  assert.ok(ttl.maybeSweep(base + 600_000, 600_000), "正好等于间隔时窗口已过，应放行清扫");
  assert.ok(ttl.maybeSweep(base + 1_200_001, 600_000), "再过一整个间隔仍然放行");
});

test("系统时钟回拨不会把节流锁死", async () => {
  const ttl = await import("../lib/ttl");
  ttl.resetSweepClock();
  const base = Date.now();
  seedJobs([]);

  ttl.maybeSweep(base, 600_000);
  // 回拨 1 小时后 now - lastSweepAt 是负数：不能当成「窗口内」，否则节流一直放行不了
  const rolledBack = ttl.maybeSweep(base - 60 * 60 * 1000, 600_000);
  assert.ok(rolledBack, "时钟回拨后应照常清扫一次，并把自己拉回当前时间");
  assert.equal(ttl.maybeSweep(base - 60 * 60 * 1000 + 1000, 600_000), null, "拉回之后节流应恢复正常");
});

test("startTtlSweeper 周期执行、可停、重复启动不叠加、tick 真的扫地", async () => {
  const ttl = await import("../lib/ttl");
  ttl.resetSweepClock();

  let sweeps = 0;
  const stop = ttl.startTtlSweeper({
    intervalMs: 10,
    onSweep: () => {
      sweeps += 1;
    },
  });
  assert.equal(typeof stop.stop, "function");
  assert.equal(typeof stop.tick, "function");

  const again = ttl.startTtlSweeper({ intervalMs: 10, onSweep: () => {} });
  assert.equal(again, stop, "重复启动应返回同一个句柄，不能叠两个定时器");

  // 不赌真实时钟：手动 tick 一次，且必须真的删掉东西（否则「定时器在跑」只是空转）
  seedJobs([job(OLD_ID, OLD)]);
  const manual = stop.tick();
  assert.equal(manual.jobs, 1, "tick 必须真的执行一次清扫，而不是只回调一下");

  // 周期确实在跑：轮询到 2 次即返回，最多等 1s（固定 sleep 的写法容易 flaky）
  const deadline = Date.now() + 1000;
  while (sweeps < 2 && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 5));
  }
  assert.ok(sweeps >= 2, `定时器应至少跑 2 次，实际 ${sweeps}`);

  stop.stop();
  const after = sweeps;
  await new Promise((r) => setTimeout(r, 40));
  assert.equal(sweeps, after, "stop 之后不应再有扫描");

  // 停掉后允许重新启动（生产里不会，但测试要能复位）
  const restart = ttl.startTtlSweeper({ intervalMs: 1000, onSweep: () => {} });
  assert.notEqual(restart, stop);
  restart.stop();
});
