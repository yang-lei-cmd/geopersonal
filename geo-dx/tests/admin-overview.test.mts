// ============================================================
// 后台概览（admin-overview）
//
// 这是一层**只读聚合**，所以测试只关心两件事：
//   1. 数字能对回去（按状态计数、报告数、线索数不能互相串）；
//   2. 展示口径固定（提及率统一乘 100、没报告不签链接、列表按时间倒序并截断）。
// 任何一条漂了，后台就敢给人「共 3 条、列表里 5 行」这种自相矛盾的画面。
// ============================================================
import assert from "node:assert/strict";
import test from "node:test";

import { buildAdminOverview, overviewHeadline } from "../lib/admin-overview.ts";
import type { DiagnosisJob, DiagnosisReport } from "../lib/types.ts";
import type { Lead } from "../lib/leads.ts";

function job(overrides: Partial<DiagnosisJob> = {}): DiagnosisJob {
  return {
    id: "dx_20260101000000_aaaaaa",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    status: "queued",
    request: { brandName: "蔚来汽车" },
    stages: {
      collect: { status: "pending" },
      stats: { status: "pending" },
      gate: { status: "pending" },
    },
    report: null,
    error: null,
    ...overrides,
  } as DiagnosisJob;
}

function report(brandName: string, p: number, valid: number): DiagnosisReport {
  return {
    brandName,
    mentionRate: { p, n: valid, ci95: [0, 1] },
    sample: { planned: valid, executed: valid, valid, mentioned: 0, skipped: 0, failed: 0, unit: "call" },
  } as unknown as DiagnosisReport;
}

function lead(overrides: Partial<Lead> = {}): Lead {
  return {
    id: "lead_1",
    jobId: "dx_20260101000000_aaaaaa",
    name: "张三",
    email: "a@b.com",
    question: "想了解 30 万预算",
    createdAt: "2026-01-02T00:00:00.000Z",
    ...overrides,
  } as Lead;
}

const HREF = (id: string, hasReport: boolean) => (hasReport ? `/result/${id}?t=sig` : "");

test("按状态计数、报告数、线索数各自独立", () => {
  const overview = buildAdminOverview({
    jobs: [
      job({ id: "j1", status: "succeeded", report: report("蔚来汽车", 0.625, 16) }),
      job({ id: "j2", status: "failed" }),
      job({ id: "j3", status: "running" }),
      job({ id: "j4", status: "queued" }),
      job({ id: "j5", status: "succeeded", report: report("理想", 0, 8) }),
    ],
    leads: [lead({ id: "l1" }), lead({ id: "l2" })],
    queue: { running: "j3", waiting: ["j4"] },
    dataDir: "E:/tmp/data",
    href: HREF,
  });

  assert.deepEqual(overview.totals.byStatus, { queued: 1, running: 1, succeeded: 2, failed: 1 });
  assert.equal(overview.totals.jobs, 5);
  assert.equal(overview.totals.reports, 2);
  assert.equal(overview.totals.leads, 2);
  assert.equal(overview.dataDir, "E:/tmp/data");
  assert.deepEqual(overview.queue, { running: "j3", waiting: ["j4"] });
});

test("最近作业：按创建时间倒序、默认截 20 条、提及率乘 100", () => {
  const jobs = Array.from({ length: 25 }, (_, index) =>
    job({
      id: `j${String(index).padStart(2, "0")}`,
      createdAt: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(),
      report: index === 24 ? report("蔚来汽车", 0.625, 16) : null,
    }),
  );
  const overview = buildAdminOverview({ jobs, leads: [], queue: { running: null, waiting: [] }, dataDir: "", href: HREF });

  assert.equal(overview.recent.length, 20);
  assert.equal(overview.recent[0]?.id, "j24");
  assert.equal(overview.recent[19]?.id, "j05");
  assert.equal(overview.recent[0]?.mentionRate, 62.5);
  assert.equal(overview.recent[0]?.valid, 16);
  assert.equal(overview.recent[0]?.href, "/result/j24?t=sig");
  // 没有报告的行：不签链接、提及率为 null（不是 0——0 是「测了但没提到」）
  assert.equal(overview.recent[1]?.mentionRate, null);
  assert.equal(overview.recent[1]?.href, "");
  assert.equal(overview.recent[1]?.hasReport, false);
});

test("队列数组是拷贝：页面改不动 store 里的状态", () => {
  const waiting = ["a", "b"];
  const overview = buildAdminOverview({
    jobs: [],
    leads: [],
    queue: { running: null, waiting },
    dataDir: "",
    href: HREF,
  });
  overview.queue.waiting.push("c");
  assert.deepEqual(waiting, ["a", "b"]);
});

test("线索按时间倒序、默认截 10 条，字段原样透出", () => {
  const leads = Array.from({ length: 12 }, (_, index) =>
    lead({ id: `l${index}`, createdAt: new Date(Date.UTC(2026, 0, 1, 0, index)).toISOString(), name: `客户${index}` }),
  );
  const overview = buildAdminOverview({ jobs: [], leads, queue: { running: null, waiting: [] }, dataDir: "", href: HREF });
  assert.equal(overview.leads.length, 10);
  assert.equal(overview.leads[0]?.id, "l11");
  assert.equal(overview.leads[0]?.name, "客户11");
  assert.equal(overview.totals.leads, 12);
});

test("TTL 默认取配置常量，可注入覆盖", () => {
  const base = { jobs: [], leads: [], queue: { running: null, waiting: [] }, dataDir: "", href: HREF };
  const defaults = buildAdminOverview(base);
  assert.ok(defaults.ttl.reportTtlDays > 0);
  assert.ok(defaults.ttl.leadTtlDays > 0);
  const custom = buildAdminOverview({ ...base, reportTtlDays: 7, leadTtlDays: 30 });
  assert.deepEqual(custom.ttl, { reportTtlDays: 7, leadTtlDays: 30 });
});

test("头部一句话：空库给下一步动作，有数据时把关键数字串起来", () => {
  const empty = buildAdminOverview({ jobs: [], leads: [], queue: { running: null, waiting: [] }, dataDir: "", href: HREF });
  assert.match(overviewHeadline(empty), /还没有任何作业/);

  const busy = buildAdminOverview({
    jobs: [
      job({ id: "j1", status: "failed" }),
      job({ id: "j2", status: "queued" }),
      job({ id: "j3", status: "succeeded", report: report("蔚来汽车", 0.5, 8) }),
    ],
    leads: [lead({ id: "l1" })],
    queue: { running: null, waiting: ["j2"] },
    dataDir: "",
    href: HREF,
  });
  const text = overviewHeadline(busy);
  assert.match(text, /共 3 条作业/);
  assert.match(text, /1 份报告/);
  assert.match(text, /1 条在队列里/);
  assert.match(text, /1 条失败/);
  assert.match(text, /1 条留资/);
});
