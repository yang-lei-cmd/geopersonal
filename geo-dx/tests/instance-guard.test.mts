// 单实例保障（实例租约）。
//
// 这套系统所有「只有一份」的状态（内存队列、内存限流、签名密钥、全量读改写的
// jobs.json）都假设只有一个进程。多一个实例不会报错，而是**静默**：
//   · 两实例并发 writeAll → 后写者用陈旧快照覆盖 → 先写者的作业记录消失；
//   · 限流各算各的 → 全站 30/天 变 60/天；
//   · 各写一把 result-secret → A 签的 ?t= 在 B 上校验失败（随机 404）。
// 所以必须有机制主动发现「同一个 data 目录上出现了第二个存活进程」。
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "geodx-instance-"));
process.env.GEO_DATA_DIR = dir;

const guard = await import("../lib/instance-guard.ts");

function writeOther(instanceId: string, beatOffsetMs: number): string {
  const file = path.join(dir, `.instance-${instanceId}.json`);
  fs.writeFileSync(
    file,
    JSON.stringify({
      instanceId,
      pid: 99999,
      hostname: "other-host",
      startedAt: new Date().toISOString(),
      heartbeatAt: new Date(Date.now() + beatOffsetMs).toISOString(),
    }),
    "utf8",
  );
  return file;
}

test("单实例：自己写租约后 solo=true，且文件落在 data 目录", () => {
  const state = guard.startInstanceGuard({ intervalMs: 60_000 });
  assert.equal(state.solo, true);
  assert.deepEqual(state.others, []);
  assert.ok(state.instanceId);

  const own = path.join(dir, `.instance-${state.instanceId}.json`);
  assert.ok(fs.existsSync(own), "自己的租约文件应存在");
  const record = JSON.parse(fs.readFileSync(own, "utf8"));
  assert.equal(record.pid, process.pid);
});

test("发现第二个存活实例：solo=false 并报出 id:pid", () => {
  writeOther("deadbeef", 0); // 心跳就是现在 → 存活
  const state = guard.tickInstanceGuard();
  assert.equal(state.solo, false);
  assert.equal(state.others.length, 1);
  assert.match(state.others[0], /^deadbeef:99999$/);
});

test("心跳过期 = 上次进程没清理：不误报，并顺手收尸", () => {
  const staleFile = writeOther("cafebabe", -(guard.STALE_MS + 60_000));
  assert.ok(fs.existsSync(staleFile));

  const state = guard.tickInstanceGuard();
  // 只剩那个"存活"的 deadbeef；cafebabe 的心跳过期，不算他人
  assert.deepEqual(state.others, ["deadbeef:99999"]);
  assert.equal(fs.existsSync(staleFile), false, "过期租约文件应被清理");
});

test("坏文件不参与判定，也不被删（不在扫描里动别人的东西）", () => {
  const broken = path.join(dir, ".instance-broken.json");
  fs.writeFileSync(broken, "{ not json", "utf8");
  const state = guard.tickInstanceGuard();
  assert.deepEqual(state.others, ["deadbeef:99999"], "坏文件不该被当成实例");
  assert.ok(fs.existsSync(broken), "坏文件不该被扫描删除");
  fs.rmSync(broken, { force: true });
});

test("对方消失后恢复 solo=true", () => {
  fs.rmSync(path.join(dir, ".instance-deadbeef.json"), { force: true });
  const state = guard.tickInstanceGuard();
  assert.equal(state.solo, true);
  assert.deepEqual(state.others, []);
});

test("stopInstanceGuard 清理自己的租约文件并复位", () => {
  const id = guard.instanceGuardState().instanceId;
  assert.ok(id);
  guard.stopInstanceGuard();
  assert.equal(fs.existsSync(path.join(dir, `.instance-${id}.json`)), false);
  assert.equal(guard.instanceGuardState().instanceId, null);
  assert.equal(guard.instanceGuardState().solo, true);
});

test("目录不可读时不误报（宁可漏报，不要凭空 degraded）", () => {
  process.env.GEO_DATA_DIR = path.join(dir, "does-not-exist-yet");
  guard.startInstanceGuard({ intervalMs: 60_000 });
  const state = guard.tickInstanceGuard();
  assert.equal(state.solo, true);
  guard.stopInstanceGuard();
  process.env.GEO_DATA_DIR = dir;
});

test.after(() => {
  guard.stopInstanceGuard();
  fs.rmSync(dir, { recursive: true, force: true });
});
