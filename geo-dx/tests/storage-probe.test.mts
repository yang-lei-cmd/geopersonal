// 持久化探测：把「数据目录是不是容器临时盘」变成可测的信号。
//
// 为什么值得单测：这个模块错一次，要么把「发版即清库」继续藏起来（假绿），
// 要么把正常环境误报成临时盘（狼来了）。所以把「没标记算不算持久」这类语义钉死。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { buildHealth, describeHealth } from "../lib/health";
import {
  VOLUME_MARKER_NAME,
  classifyVolume,
  describeVolume,
  getVolumeState,
  parseVolumeMarker,
  probeVolume,
  readVolumeState,
  resetVolumeState,
  setVolumeState,
} from "../lib/storage-probe";

function freshDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "geo-volume-"));
}

const T0 = Date.parse("2026-11-27T14:00:00.000Z");

test("首次启动：没有标记就是临时盘，并写下第一份标记", () => {
  const dir = freshDir();
  try {
    const state = probeVolume(dir, T0);
    assert.equal(state.durable, false, "没有上次的标记时不能声称盘是持久的");
    assert.equal(state.boots, 1);
    assert.equal(state.firstSeenAt, new Date(T0).toISOString());
    assert.equal(state.error, undefined, "ENOENT 是正常情况，不该记成错误");

    const raw = fs.readFileSync(path.join(dir, VOLUME_MARKER_NAME), "utf8");
    const marker = parseVolumeMarker(raw);
    assert.ok(marker, "标记必须写出且能被自己解析");
    assert.equal(marker?.boots, 1);
    assert.match(describeVolume(state), /临时/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("同一块盘再启动：标记还在 → durable，boots 递增，firstSeenAt 不变", () => {
  const dir = freshDir();
  try {
    const first = probeVolume(dir, T0);
    const second = probeVolume(dir, T0 + 60_000);
    assert.equal(second.durable, true);
    assert.equal(second.boots, 2);
    assert.equal(second.firstSeenAt, first.firstSeenAt, "首次见到的时间不能被后面覆盖");
    assert.equal(second.error, undefined);

    const third = probeVolume(dir, T0 + 120_000);
    assert.equal(third.boots, 3);
    assert.match(describeVolume(third), /持久/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("标记坏了：当成首次启动，并把原因带出来（不抛、不拦服务）", () => {
  const dir = freshDir();
  try {
    fs.writeFileSync(path.join(dir, VOLUME_MARKER_NAME), "{ not json", "utf8");
    const state = probeVolume(dir, T0);
    assert.equal(state.durable, false);
    assert.equal(state.boots, 1);
    assert.match(String(state.error), /无法解析/);
    // 坏标记会被这次启动覆盖成合法标记，下次就正常了
    assert.ok(parseVolumeMarker(fs.readFileSync(path.join(dir, VOLUME_MARKER_NAME), "utf8")));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("标记解析：版本不对/字段缺失/时间非法一律回 null", () => {
  assert.equal(parseVolumeMarker("null"), null);
  assert.equal(parseVolumeMarker('{"version":2,"firstSeenAt":"2026-01-01T00:00:00.000Z","boots":1}'), null);
  assert.equal(parseVolumeMarker('{"version":1,"boots":1}'), null);
  assert.equal(parseVolumeMarker('{"version":1,"firstSeenAt":"not-a-date","boots":1}'), null);
  assert.equal(parseVolumeMarker('{"version":1,"firstSeenAt":"2026-01-01T00:00:00.000Z","boots":-1}'), null);
  // lastBootAt 缺失时退回 firstSeenAt，不因此判坏
  const ok = parseVolumeMarker('{"version":1,"firstSeenAt":"2026-01-01T00:00:00.000Z","boots":2}');
  assert.equal(ok?.boots, 2);
  assert.equal(ok?.lastBootAt, "2026-01-01T00:00:00.000Z");
});

test("classifyVolume：没有标记不持久，有标记持久且计数+1", () => {
  const cold = classifyVolume(null, T0);
  assert.equal(cold.state.durable, false);
  assert.equal(cold.next.boots, 1);

  const warm = classifyVolume(
    { version: 1, firstSeenAt: new Date(T0).toISOString(), boots: 4, lastBootAt: new Date(T0).toISOString() },
    T0 + 1,
  );
  assert.equal(warm.state.durable, true);
  assert.equal(warm.state.boots, 5);
  assert.equal(warm.next.boots, 5);
});

test("健康检查：临时盘必须让状态变 degraded，且告警正文说人话", () => {
  const snapshot = buildHealth({
    jobsReadable: true,
    jobs: [],
    queue: { running: null, waiting: [] },
    enginesReady: 2,
    dataDirWritable: true,
    storage: { durable: false, boots: 1 },
  });
  assert.equal(snapshot.status, "degraded", "能写但留不住，不能报 ok");
  const volume = snapshot.checks.find((check) => check.key === "volume");
  assert.ok(volume, "必须出现 volume 这一项");
  assert.equal(volume?.ok, false);
  assert.equal(volume?.fatal, undefined, "不持久不影响当下接单，不该判 down");
  assert.match(String(volume?.detail), /临时盘/);
  assert.match(String(volume?.detail), /404/);

  const described = describeHealth(snapshot);
  // 标签在本轮改成「数据能跨发版留存」（因为除了本地卷，异地归档也能留住数据）
  assert.match(described, /数据能跨发版留存/);
  assert.match(described, /临时盘/);
});

test("健康检查：持久盘不新增失败项；不传 storage 时不出现 volume（老调用方不受影响）", () => {
  const durable = buildHealth({
    jobsReadable: true,
    jobs: [],
    queue: { running: null, waiting: [] },
    enginesReady: 2,
    dataDirWritable: true,
    storage: { durable: true, boots: 7 },
  });
  assert.equal(durable.status, "ok");
  assert.equal(durable.checks.length, 6);
  assert.match(String(durable.checks.find((c) => c.key === "volume")?.detail), /第 7 次启动/);

  const legacy = buildHealth({
    jobsReadable: true,
    jobs: [],
    queue: { running: null, waiting: [] },
    enginesReady: 2,
    dataDirWritable: true,
  });
  assert.equal(legacy.checks.length, 5);
  assert.equal(legacy.checks.some((c) => c.key === "volume"), false);
});

test("进程内缓存：set/get 只读到启动时那一次结果，reset 后清空", () => {
  resetVolumeState();
  assert.equal(getVolumeState(), null);
  setVolumeState({ durable: true, boots: 3, firstSeenAt: null, markerPath: "x" });
  assert.equal(getVolumeState()?.boots, 3);
  resetVolumeState();
  assert.equal(getVolumeState(), null);
});

test("只读兜底：没有标记回 null；有标记回持久且不加计数", () => {
  const dir = freshDir();
  try {
    assert.equal(readVolumeState(dir), null, "没有标记时不能被当成持久盘");

    const probed = probeVolume(dir, T0);
    const read = readVolumeState(dir);
    assert.ok(read);
    assert.equal(read?.durable, true);
    assert.equal(read?.boots, probed.boots, "只读不能顺手把 boots 加一");
    assert.equal(read?.firstSeenAt, probed.firstSeenAt);

    // 再读一次仍然不加计数（否则健康检查每次请求都在改盘）
    assert.equal(readVolumeState(dir)?.boots, 1);
    // 坏标记：明说「无法解析」，仍然是不可持久
    fs.writeFileSync(path.join(dir, VOLUME_MARKER_NAME), "{oops", "utf8");
    const broken = readVolumeState(dir);
    assert.equal(broken?.durable, false);
    assert.match(String(broken?.error), /无法解析/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
