// 持久化中转的边界测试：
//   1) 未配置 → 整体禁用，不抛错（本地开发零依赖）；
//   2) 配置了但云端不可达 → 只返回失败/ null，绝不抛；
//   3) runId 格式不对 → 不发请求（防串号/防被当路径使用）。
import { test } from "node:test";
import assert from "node:assert/strict";
import type { DiagnosisJob } from "../lib/types.ts";

/** 每次用独立的模块实例：env 在 import 时读取，必须「先设 env 再 import」 */
async function freshImport(env: Record<string, string | undefined>) {
  for (const [k, v] of Object.entries(env)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  return await import(`../lib/persist.ts?case=${encodeURIComponent(JSON.stringify(env))}`);
}

const JOB = {
  id: "dx_20261127143030_s4icc5",
  request: { brandName: "测试品牌", phone: "13800000000" },
  status: "succeeded",
  progress: [],
  createdAt: "2026-11-27T14:30:30Z",
  updatedAt: "2026-11-27T14:31:00Z",
} as unknown as DiagnosisJob;

test("未配置 URL/TOKEN 时：persistEnabled=false，push 返回 disabled，fetch 返回 null", async () => {
  const m = await freshImport({ GEO_PERSIST_URL: undefined, GEO_PERSIST_TOKEN: undefined });
  assert.equal(m.persistEnabled(), false);
  const pushed = await m.pushJob(JOB);
  assert.equal(pushed.ok, false);
  assert.match(String(pushed.error), /disabled/);
  assert.equal(await m.fetchJob(JOB.id), null);
});

test("只配一半（缺 TOKEN）也视为禁用", async () => {
  const m = await freshImport({ GEO_PERSIST_URL: "https://example.invalid/persist", GEO_PERSIST_TOKEN: undefined });
  assert.equal(m.persistEnabled(), false);
  assert.equal(await m.fetchJob(JOB.id), null);
});

test("配置了但域名不可达：push 不抛、返回 ok=false；fetch 返回 null", async () => {
  const m = await freshImport({
    GEO_PERSIST_URL: "https://127.0.0.1:1/persist",
    GEO_PERSIST_TOKEN: "t".repeat(48),
  });
  assert.equal(m.persistEnabled(), true);
  const pushed = await m.pushJob(JOB);
  assert.equal(pushed.ok, false);
  assert.ok(typeof pushed.error === "string" && pushed.error.length > 0);
  assert.equal(await m.fetchJob(JOB.id), null);
});

test("非法 runId 不发请求：fetch 直接 null", async () => {
  const m = await freshImport({
    GEO_PERSIST_URL: "https://127.0.0.1:1/persist",
    GEO_PERSIST_TOKEN: "t".repeat(48),
  });
  for (const bad of ["", "dx_123", "../../etc/passwd", "dx_20261127143030_S4ICC5"]) {
    assert.equal(await m.fetchJob(bad), null, `应拒绝 ${JSON.stringify(bad)}`);
  }
});

test("job 缺 id 时 push 不抛，返回 invalid job", async () => {
  const m = await freshImport({
    GEO_PERSIST_URL: "https://127.0.0.1:1/persist",
    GEO_PERSIST_TOKEN: "t".repeat(48),
  });
  const pushed = await m.pushJob({} as unknown as DiagnosisJob);
  assert.equal(pushed.ok, false);
  assert.match(String(pushed.error), /invalid job/);
});

// ── 留资：比报告更要紧，失败同样不能抛 ─────────────────────

const LEAD = {
  id: "lead_20261127152300_abc123",
  jobId: "dx_20261127143030_s4icc5",
  name: "张三",
  email: "zhangsan@example.com",
  question: "想了解深度诊断",
  createdAt: "2026-11-27T15:24:59Z",
};

test("留资：未配置时 pushLead 返回 disabled，fetchLeadsForJob 返回 null", async () => {
  const m = await freshImport({ GEO_PERSIST_URL: undefined, GEO_PERSIST_TOKEN: undefined });
  const pushed = await m.pushLead(LEAD);
  assert.equal(pushed.ok, false);
  assert.match(String(pushed.error), /disabled/);
  assert.equal(await m.fetchLeadsForJob(LEAD.jobId), null);
});

test("留资：id 格式不对不发请求", async () => {
  const m = await freshImport({
    GEO_PERSIST_URL: "https://127.0.0.1:1/persist",
    GEO_PERSIST_TOKEN: "t".repeat(48),
  });
  for (const badId of ["", "lead_123", "../etc", "lead_20261127152300_AB"]) {
    const pushed = await m.pushLead({ ...LEAD, id: badId });
    assert.equal(pushed.ok, false, `应拒绝 ${JSON.stringify(badId)}`);
    assert.match(String(pushed.error), /invalid lead id/);
  }
});

test("留资：云端不可达时 pushLead 不抛、fetchLeadsForJob 返回 null", async () => {
  const m = await freshImport({
    GEO_PERSIST_URL: "https://127.0.0.1:1/persist",
    GEO_PERSIST_TOKEN: "t".repeat(48),
  });
  const pushed = await m.pushLead(LEAD);
  assert.equal(pushed.ok, false);
  assert.ok(typeof pushed.error === "string" && pushed.error.length > 0);
  assert.equal(await m.fetchLeadsForJob(LEAD.jobId), null);
  // 非法 jobId 不应发请求
  assert.equal(await m.fetchLeadsForJob("not-a-job"), null);
});

// ── 历史列表 / 云端清扫 ───────────────────────────────────

test("未配置时：listCloudJobs 与 purgeCloud 都返回 null（不抛）", async () => {
  const m = await freshImport({ GEO_PERSIST_URL: undefined, GEO_PERSIST_TOKEN: undefined });
  assert.equal(await m.listCloudJobs(50), null);
  assert.equal(await m.purgeCloud(30, 90), null);
});

test("云端不可达时：listCloudJobs 与 purgeCloud 都返回 null（不抛）", async () => {
  const m = await freshImport({
    GEO_PERSIST_URL: "https://127.0.0.1:1/persist",
    GEO_PERSIST_TOKEN: "t".repeat(48),
  });
  assert.equal(await m.listCloudJobs(50), null);
  assert.equal(await m.purgeCloud(30, 90), null);
  // 极端 limit 也不该抛
  assert.equal(await m.listCloudJobs(0), null);
  assert.equal(await m.listCloudJobs(99999), null);
});

test("deleteCloudJob：未配置时明确报 disabled，非法 id 不发请求", async () => {
  const disabled = await freshImport({ GEO_PERSIST_URL: undefined, GEO_PERSIST_TOKEN: undefined });
  const r1 = await disabled.deleteCloudJob(JOB.id);
  assert.equal(r1.ok, false);
  assert.match(String(r1.error), /disabled/);

  const m = await freshImport({
    GEO_PERSIST_URL: "https://127.0.0.1:1/persist",
    GEO_PERSIST_TOKEN: "t".repeat(48),
  });
  for (const bad of ["", "dx_1", "../etc/passwd", "dx_20261127143030_S4ICC5"]) {
    const r = await m.deleteCloudJob(bad);
    assert.equal(r.ok, false, `应拒绝 ${JSON.stringify(bad)}`);
    assert.match(String(r.error), /invalid runId/);
  }
});

test("deleteCloudJob：云端不可达时 ok=false 且带原因（隐私删除失败必须可感知）", async () => {
  const m = await freshImport({
    GEO_PERSIST_URL: "https://127.0.0.1:1/persist",
    GEO_PERSIST_TOKEN: "t".repeat(48),
  });
  const r = await m.deleteCloudJob(JOB.id);
  assert.equal(r.ok, false);
  assert.equal(r.deleted, 0);
  assert.ok(typeof r.error === "string" && r.error.length > 0);
});
