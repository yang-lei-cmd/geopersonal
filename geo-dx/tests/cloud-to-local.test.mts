// 云端摘要 → 本地形态的转换与合并。
// 这里钉住三条真实踩过的坑：
//   1) 云端时间带 `+08:00`、本地带 `Z`，字符串比较会排错；
//   2) 云端 status 是文本列，强转会让 byStatus 变 NaN、四类之和 ≠ 总数；
//   3) 「云端取不到(null)」与「云端为空([])」不能混为一谈。
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  cloudRowToAdminJob,
  cloudRowToSummary,
  isJobStatus,
  mergeSummaries,
  normalizeStatus,
  timeKey,
} from "../lib/cloud-to-local.ts";
import { buildAdminOverview } from "../lib/admin-overview.ts";
import type { CloudJobRow } from "../lib/persist.ts";
import type { JobSummary } from "../lib/types.ts";

function cloud(overrides: Partial<CloudJobRow> = {}): CloudJobRow {
  return {
    id: "dx_20261128120000_aaaaaa",
    brand_name: "云端品牌",
    industry: "b2b",
    category_term: null,
    status: "succeeded",
    mention_rate: 0.5,
    valid: 12,
    has_report: true,
    created_at: "2026-11-28T12:00:00.000000+08:00",
    ...overrides,
  };
}

function local(overrides: Partial<JobSummary> = {}): JobSummary {
  return {
    id: "dx_20261128130000_bbbbbb",
    brandName: "本地品牌",
    industry: null,
    categoryTerm: null,
    status: "succeeded",
    mentionRate: 0.4,
    valid: 8,
    hasReport: true,
    createdAt: "2026-11-28T05:00:00.000Z",
    updatedAt: "2026-11-28T05:10:00.000Z",
    href: "/result/dx_20261128130000_bbbbbb?t=x",
    ...overrides,
  };
}

test("timeKey：两种时间写法都归一成同一时间轴；非法值给 0", () => {
  const withOffset = timeKey("2026-11-28T08:00:00.000000+08:00"); // = 00:00Z
  const withZ = timeKey("2026-11-28T00:00:00.000Z");
  assert.equal(withOffset, withZ);
  assert.equal(timeKey(""), 0);
  assert.equal(timeKey(null), 0);
  assert.equal(timeKey("not-a-date"), 0);
});

test("合并排序按真实时间而不是字符串：本地 01:00Z 应排在云端 08:00+08:00（=00:00Z）之前", () => {
  const l = local({ id: "dx_20261128010000_aaaaaa", createdAt: "2026-11-28T01:00:00.000Z" });
  const c = cloud({ id: "dx_20261128000000_bbbbbb", created_at: "2026-11-28T08:00:00.123456+08:00" });
  const { rows } = mergeSummaries([l], [c]);
  assert.equal(rows.length, 2);
  assert.equal(rows[0].id, l.id, "本地那条更晚，必须排第一（字符串比较会排反）");
  assert.equal(rows[1].id, c.id);
});

test("同一 id 以本地为准：状态用本地的、href 由本地决定", () => {
  const id = "dx_20261128120000_aaaaaa";
  const l = local({ id, status: "failed", hasReport: false, href: "" });
  const c = cloud({ id, status: "succeeded", has_report: true });
  const { rows } = mergeSummaries([l], [c]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, "failed");
  assert.equal(rows[0].hasReport, false);
  assert.equal(rows[0].href, "");
});

test("isJobStatus / normalizeStatus：未知状态按 failed 计，并回报原文", () => {
  assert.equal(isJobStatus("succeeded"), true);
  assert.equal(isJobStatus("cancelled"), false);
  assert.equal(isJobStatus(null), false);

  assert.deepEqual(normalizeStatus("running"), { status: "running", unknown: null });
  assert.deepEqual(normalizeStatus("cancelled"), { status: "failed", unknown: "cancelled" });
  assert.deepEqual(normalizeStatus(""), { status: "failed", unknown: "(空)" });
});

test("含未知状态时，byStatus 各键之和仍等于作业总数（不出现 NaN）", () => {
  const rows = [
    cloud({ id: "dx_20261128000000_aaaaaa", status: "cancelled" }),
    cloud({ id: "dx_20261128000001_aaaaaa", status: "succeeded" }),
  ].map(cloudRowToAdminJob);

  const overview = buildAdminOverview({
    jobs: rows,
    leads: [],
    queue: { running: null, waiting: [] },
    dataDir: "/tmp",
  });

  const { queued, running, succeeded, failed } = overview.totals.byStatus;
  for (const value of [queued, running, succeeded, failed]) {
    assert.ok(Number.isFinite(value), "状态计数不能是 NaN");
  }
  assert.equal(queued + running + succeeded + failed, overview.totals.jobs);
  assert.equal(overview.totals.jobs, 2);
  assert.equal(failed, 1, "未知状态归入 failed");
});

test("云端行 → 列表行：没有报告就不签链接；mention_rate 为 null 时保持 null", () => {
  const noReport = cloudRowToSummary(cloud({ has_report: false, mention_rate: null }));
  assert.equal(noReport.hasReport, false);
  assert.equal(noReport.href, "");
  assert.equal(noReport.mentionRate, null);

  const withReport = cloudRowToSummary(cloud());
  assert.ok(withReport.href.includes("?t="), "有报告才签发签名链接");
});

test("云端 null 与 [] 必须可区分", () => {
  const unavailable = mergeSummaries([], null);
  assert.equal(unavailable.cloudUnavailable, true);
  assert.equal(unavailable.rows.length, 0);

  const empty = mergeSummaries([], []);
  assert.equal(empty.cloudUnavailable, false);
});
