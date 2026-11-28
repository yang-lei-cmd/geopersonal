// /api/health 的判定逻辑：进程活着 ≠ 能接单。
// 这里只测纯函数（buildHealth / describeHealth），IO 由路由负责。
import test from "node:test";
import assert from "node:assert/strict";
import { buildHealth, describeHealth, STALE_RUNNING_MS } from "../lib/health";
import type { DiagnosisJob } from "../lib/types";

const NOW = Date.parse("2026-11-27T08:00:00.000Z");

function job(over: Partial<DiagnosisJob> & { id: string }): DiagnosisJob {
  // 先建默认值再合并 over：不能让 `id` 既在字面量里、又被 `...over` 覆盖
  // （TS 的 object-literal 重复键检查会报 TS2783，且语义上也没必要写两遍）。
  // stages 这里是空对象（本文件只测聚合，不关心阶段细节），与完整 DiagnosisJob
  // 的 Record<StageName, StageState> 不重叠，所以必须经 unknown 转一次。
  const base = {
    id: over.id,
    request: { brandName: "蔚来", officialSite: null, industry: null, categoryTerm: null, competitors: [], sampling: { profile: "standard", rounds: 2 } },
    status: "succeeded",
    stages: {},
    report: null,
    error: null,
    createdAt: new Date(NOW - 3600_000).toISOString(),
    updatedAt: new Date(NOW - 60_000).toISOString(),
  } as unknown as DiagnosisJob;
  return { ...base, ...over };
}

function base(over: Partial<Parameters<typeof buildHealth>[0]> = {}) {
  return buildHealth({
    jobsReadable: true,
    jobs: [job({ id: "dx_20261127070000_aaaaaa" })],
    queue: { running: null, waiting: [] },
    enginesReady: 2,
    dataDirWritable: true,
    now: NOW,
    ...over,
  });
}

test("全绿：status=ok，summary.ok=true，五项检查都在", () => {
  const snap = base();
  assert.equal(snap.status, "ok");
  assert.equal(snap.summary.ok, true);
  assert.deepEqual(snap.checks.map((c) => c.key), ["data", "store", "queue", "engines", "recent"]);
  assert.match(describeHealth(snap), /全部正常/);
});

test("数据目录不可写 → down（新作业与报告全废）", () => {
  const snap = base({ dataDirWritable: false });
  assert.equal(snap.status, "down");
  assert.equal(snap.summary.ok, false);
  const check = snap.checks.find((c) => c.key === "data");
  assert.equal(check?.ok, false);
  assert.match(check?.detail ?? "", /uid 1001/);
  assert.match(describeHealth(snap), /DOWN/);
});

test("作业库读不出来 → down", () => {
  const snap = base({ jobsReadable: false, jobs: [] });
  assert.equal(snap.status, "down");
  assert.match(snap.checks.find((c) => c.key === "store")?.detail ?? "", /jobs\.corrupt/);
});

test("运行中的作业超时没进展 → degraded，且带出作业 id 与分钟数", () => {
  const runningId = "dx_20261127073000_bbbbbb";
  const stale = job({ id: runningId, status: "running", updatedAt: new Date(NOW - STALE_RUNNING_MS - 120_000).toISOString() });
  const snap = base({ jobs: [stale], queue: { running: runningId, waiting: [] } });
  assert.equal(snap.status, "degraded");
  const check = snap.checks.find((c) => c.key === "queue");
  assert.equal(check?.ok, false);
  assert.match(check?.detail ?? "", new RegExp(runningId));
  assert.match(check?.detail ?? "", /卡死/);
});

test("运行中的作业刚更新过 → 队列算正常，并说明在跑哪个", () => {
  const runningId = "dx_20261127073000_cccccc";
  const fresh = job({ id: runningId, status: "running", updatedAt: new Date(NOW - 30_000).toISOString() });
  const snap = base({ jobs: [fresh], queue: { running: runningId, waiting: ["dx_1", "dx_2"] } });
  assert.equal(snap.status, "ok");
  const check = snap.checks.find((c) => c.key === "queue");
  assert.equal(check?.ok, true);
  assert.match(check?.detail ?? "", /正在跑/);
  assert.match(check?.detail ?? "", /排队 2 个/);
});

test("队列持有某 id 但库里没这条 → degraded（重启残留）", () => {
  const snap = base({ queue: { running: "dx_20260101000000_zzzzzz", waiting: [] } });
  assert.equal(snap.status, "degraded");
  assert.match(snap.checks.find((c) => c.key === "queue")?.detail ?? "", /重启残留/);
});

test("一家引擎都没配 → degraded（能看旧报告，但接新单必失败）", () => {
  const snap = base({ enginesReady: 0 });
  assert.equal(snap.status, "degraded");
  assert.match(snap.checks.find((c) => c.key === "engines")?.detail ?? "", /\*_API_KEY/);
});

test("最近作业全灭 → degraded，并指向 /admin", () => {
  const jobs = [1, 2, 3].map((n) =>
    job({ id: `dx_2026112707000${n}_dddddd`, status: "failed", error: { code: "UPSTREAM", message: "429" } }),
  );
  const snap = base({ jobs });
  assert.equal(snap.status, "degraded");
  const check = snap.checks.find((c) => c.key === "recent");
  assert.equal(check?.ok, false);
  assert.match(check?.detail ?? "", /\/admin/);
});

test("近期失败里有一条成功就不算全灭（偶发失败不告警）", () => {
  const jobs = [
    job({ id: "dx_20261127070001_eeeeee", status: "failed", error: { code: "UPSTREAM", message: "429" } }),
    job({ id: "dx_20261127070002_ffffff", status: "succeeded" }),
  ];
  const snap = base({ jobs });
  assert.equal(snap.status, "ok");
  assert.match(snap.checks.find((c) => c.key === "recent")?.detail ?? "", /失败 1 条/);
});

test("还没有任何完成的作业时不算失败（新装环境不能一上来就报警）", () => {
  const snap = base({ jobs: [] });
  assert.equal(snap.status, "ok");
  assert.equal(snap.checks.find((c) => c.key === "recent")?.ok, true);
  assert.match(snap.checks.find((c) => c.key === "recent")?.detail ?? "", /最近 24 小时没有已完成的作业/);
});

test("超过 24 小时的旧失败不算数（否则修好之后没人提交就永远 degraded）", () => {
  const old = (id: string) =>
    job({
      id,
      status: "failed",
      error: { code: "UPSTREAM", message: "429" },
      updatedAt: new Date(NOW - 25 * 3600_000).toISOString(),
    });
  const snap = base({ jobs: [old("dx_20261126060001_111111"), old("dx_20261126060002_222222")] });
  assert.equal(snap.status, "ok", "旧失败必须落在时间窗之外，不能把服务钉死在 degraded");
  assert.match(snap.checks.find((c) => c.key === "recent")?.detail ?? "", /24 小时没有已完成的作业/);
});

test("时间窗内的两条失败仍然算全灭（窗口只排除旧账，不放过新故障）", () => {
  const recentFail = (id: string) =>
    job({ id, status: "failed", error: { code: "UPSTREAM", message: "429" } });
  const snap = base({ jobs: [recentFail("dx_20261127070001_333333"), recentFail("dx_20261127070002_444444")] });
  assert.equal(snap.status, "degraded");
  assert.equal(snap.checks.find((c) => c.key === "recent")?.ok, false);
});

test("summary 只含 ok/status/checkedAt —— 这是唯一可公开的部分", () => {
  const snap = base();
  assert.deepEqual(Object.keys(snap.summary).sort(), ["checkedAt", "ok", "status"]);
  assert.equal(snap.summary.checkedAt, snap.checkedAt);
});

// ── 异地归档：本地临时盘 + 云端兜底 = 数据仍留得住 ────────────
// 这条钉住一个真实误报：容器没有卷时 durable 恒为 false，
// 但报告与留资已经写进云端、发版后能回源——此时再报 degraded 会让运维一直追一个修不好的红点。

test("本地不持久但已启用异地归档：volume 检查通过，status 不降级", () => {
  const snap = base({ storage: { durable: false, boots: 1 }, offsite: { enabled: true } });
  assert.equal(snap.status, "ok");
  const volume = snap.checks.find((c) => c.key === "volume");
  assert.equal(volume?.ok, true);
  // 仍要说清「本地是临时盘」，别让人误以为挂了持久卷
  assert.match(String(volume?.detail), /临时盘/);
  assert.match(String(volume?.detail), /云端|回源/);
});

test("本地不持久且没有异地归档：必须 degraded（上面那条不能把它改坏）", () => {
  const snap = base({ storage: { durable: false, boots: 1 }, offsite: { enabled: false } });
  assert.equal(snap.status, "degraded");
  assert.equal(snap.checks.find((c) => c.key === "volume")?.ok, false);
});

test("本地持久时不必依赖异地归档", () => {
  const snap = base({ storage: { durable: true, boots: 3 }, offsite: { enabled: false } });
  assert.equal(snap.status, "ok");
  assert.equal(snap.checks.find((c) => c.key === "volume")?.ok, true);
});
