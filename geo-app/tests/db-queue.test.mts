import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { fork } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "geo-db-test-"));
process.env.GEO_DATA_DIR = tmp;
process.env.GEO_PROJECT_ROOT = root;
const { db, JOBS_FILE, BAK_FILE } = await import("../lib/db.ts");
const job = (id) => ({ id, request: { brandName: "测试", officialSite: "", phone: "13800138000" }, status: "queued", progress: [], createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
test.after(() => fs.rmSync(tmp, { recursive: true, force: true }));

test("blank store recovers last valid snapshot and remains writable", () => {
  db.createJob(job("backup"));
  db.createJob(job("newer-snapshot")); // 生成一份包含 backup 的有效备份
  fs.writeFileSync(JOBS_FILE, "\n");
  assert.equal(db.getJob("backup")?.id, "backup");
  assert.equal(db.recentJobs().length, 1);
  db.createJob(job("after-recovery"));
  assert.equal(db.getJob("after-recovery")?.id, "after-recovery");
});

test("invalid object roots cannot masquerade as empty store", () => {
  fs.rmSync(BAK_FILE, { force: true });
  fs.writeFileSync(JOBS_FILE, "null");
  assert.throws(() => db.getJob("backup"));
  for (const raw of ["[]", '"text"']) {
    fs.writeFileSync(JOBS_FILE, raw);
    assert.throws(() => db.getJob("backup"));
  }
});

test("active lease survives recovery, expired lease fails explicitly", () => {
  const active = { ...job("active"), status: "scanning", leaseUntil: new Date(Date.now() + 60000).toISOString() };
  const stale = { ...job("stale"), status: "scanning", leaseUntil: new Date(Date.now() - 60000).toISOString() };
  db.createJob(active); db.createJob(stale);
  assert.equal(db.failStaleJobs("expired"), 1);
  assert.equal(db.getJob("active").status, "scanning");
  assert.equal(db.getJob("stale").status, "failed");
});

test("40 real child processes retain every job through locked read-merge-write", async () => {
  const fixture = path.join(tmp, "writer.mts");
  fs.writeFileSync(fixture, `const { db } = await import(${JSON.stringify(pathToFileURL(path.join(root, "lib/db.ts")).href)});\nconst id = process.argv[2];\ndb.createJob({ id, request: {brandName:'x',officialSite:'',phone:'13800138000'},status:'queued',progress:[],createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()});\nconsole.log(id);`);
  const tsx = path.join(root, "node_modules/tsx/dist/cli.mjs");
  const children = Array.from({ length: 40 }, (_, i) => new Promise((resolve, reject) => {
    const child = fork(tsx, [fixture, `concurrent-${i}`], { env: { ...process.env }, stdio: ["ignore", "pipe", "pipe", "ipc"] });
    let stderr = ""; child.stderr.on("data", (d) => { stderr += d; });
    child.on("error", reject); child.on("exit", (code) => code === 0 ? resolve(null) : reject(new Error(stderr)));
  }));
  await Promise.all(children);
  const all = db.recentJobs(100);
  for (let i = 0; i < 40; i++) assert.ok(all.some((j) => j.id === `concurrent-${i}`), `missing concurrent-${i}`);
  assert.ok(!fs.existsSync(JOBS_FILE + ".lock"));
});
