import test from "node:test";
import assert from "node:assert/strict";
import { clientIp, hit, peek, resetLimits } from "../lib/rate-limit.ts";

const W = 60_000;

test("窗口内前 N 次放行，第 N+1 次被拦", () => {
  resetLimits();
  const t0 = 1_000_000;
  assert.equal(hit("ip:a", W, 2, t0).ok, true);
  assert.equal(hit("ip:a", W, 2, t0 + 1).ok, true);
  const blocked = hit("ip:a", W, 2, t0 + 2);
  assert.equal(blocked.ok, false);
  assert.equal(blocked.remaining, 0);
});

test("滑出窗口后额度恢复（滑动窗口，不是固定窗口）", () => {
  resetLimits();
  const t0 = 1_000_000;
  hit("ip:b", W, 1, t0);
  assert.equal(hit("ip:b", W, 1, t0 + 30_000).ok, false);
  assert.equal(hit("ip:b", W, 1, t0 + W + 1).ok, true);
});

test("peek 只看不记账（提交前预检不能消耗额度）", () => {
  resetLimits();
  const t0 = 1_000_000;
  assert.equal(peek("ip:c", W, 1, t0).remaining, 1);
  assert.equal(peek("ip:c", W, 1, t0).remaining, 1);
  hit("ip:c", W, 1, t0);
  assert.equal(peek("ip:c", W, 1, t0).remaining, 0);
});

test("不同 key 之间互不影响", () => {
  resetLimits();
  const t0 = 1_000_000;
  hit("ip:d", W, 1, t0);
  assert.equal(hit("ip:d", W, 1, t0).ok, false);
  assert.equal(hit("ip:e", W, 1, t0).ok, true);
});

test("retryAfterMs 指向最早一次过期时刻", () => {
  resetLimits();
  const t0 = 1_000_000;
  hit("ip:f", W, 1, t0 + 10_000);
  const blocked = hit("ip:f", W, 1, t0 + 20_000);
  assert.equal(blocked.ok, false);
  // 最早命中在 t0+10000，窗口 W 后过期 → 距 t0+20000 还剩 50000
  assert.equal(blocked.retryAfterMs, 50_000);
});

test("clientIp：优先平台注入的 x-real-ip；退化到 XFF 时取最后一段（不是第一段）", () => {
  // 为什么是「最后一段」：XFF 的标准语义是「client, proxy1, proxy2」，
  // 代理把真实来源**追加在末尾**；第一段恰是客户端自己填的。
  // 实测过：取第一段时，换一个伪造 XFF 就能重置单 IP 限流桶。
  assert.equal(clientIp(new Headers({ "x-forwarded-for": "1.2.3.4, 5.6.7.8" })), "5.6.7.8");

  // 平台注入的 x-real-ip 优先于 XFF（客户端改不动它）
  assert.equal(
    clientIp(new Headers({ "x-real-ip": "9.9.9.9", "x-forwarded-for": "1.2.3.4, 5.6.7.8" })),
    "9.9.9.9",
  );

  // 单值 XFF 仍取自己；空段要跳过
  assert.equal(clientIp(new Headers({ "x-forwarded-for": "1.2.3.4" })), "1.2.3.4");
  assert.equal(clientIp(new Headers({ "x-forwarded-for": "1.2.3.4, " })), "1.2.3.4");

  // 取不到时归到一个桶：宁可误伤，也不让「无 IP」变成无限额度
  assert.equal(clientIp(new Headers()), "unknown");
});
