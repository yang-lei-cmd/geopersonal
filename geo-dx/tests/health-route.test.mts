// /api/health 的对外契约：匿名只能看到结论，strict=1 时 degraded 必须变成 503。
// 这条是给「只认状态码」的外部 uptime 服务用的——它们看不懂 200 + degraded。
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const ENGINE_KEYS = [
  "DEEPSEEK_API_KEY",
  "QWEN_API_KEY",
  "DOUBAO_API_KEY",
  "KIMI_API_KEY",
  "ZHIPU_API_KEY",
  "WENXIN_API_KEY",
  "YUANBAO_API_KEY",
];

async function withEnv(vars: Record<string, string | undefined>, fn: () => Promise<void>) {
  const saved: Record<string, string | undefined> = {};
  for (const key of Object.keys(vars)) saved[key] = process.env[key];
  try {
    for (const [key, value] of Object.entries(vars)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await fn();
  } finally {
    for (const [key, value] of Object.entries(saved)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

/** 每个用例独立的数据目录，避免互相读对方的 jobs.json */
function freshDataDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "geo-health-"));
  process.env.GEO_DATA_DIR = dir;
  return dir;
}

test("匿名访问：只回 ok/status/checkedAt/time，不回 checks", async () => {
  freshDataDir();
  const { GET } = await import("../app/api/health/route");
  process.env.DEEPSEEK_API_KEY = "sk-test-not-a-real-key";
  process.env.DEEPSEEK_API_BASE = "https://api.deepseek.com";
  process.env.DEEPSEEK_MODEL = "deepseek-chat";

  const res = await GET(new Request("http://localhost/api/health"));
  assert.equal(res.status, 200);
  const body = (await res.json()) as Record<string, unknown>;
  assert.deepEqual(Object.keys(body).sort(), [
    "checkedAt",
    "dataSurvivesRestart",
    "ok",
    "persist",
    "secretConfigured",
    "status",
    "storage",
    "time",
  ]);
  // persist 在匿名面只到 enabled：基础设施 host 属于内部拓扑，不给公网
  assert.deepEqual(Object.keys(body.persist as object).sort(), ["enabled"]);
  // 签名密钥是否固定：运维一眼可见的布尔，不泄漏密钥本身
  assert.equal(typeof body.secretConfigured, "boolean");
  assert.equal(body.status, "ok");
  assert.equal(body.ok, true);
  // 单测里没跑 instrumentation，所以「持久化」这一格是 null（未探测），不是 false（临时盘）
  assert.equal(body.storage, null);
  assert.ok(!("checks" in body), "匿名面不能带检查明细（会泄漏队列与作业 id）");
});

test("一家引擎都没配 → degraded，默认仍 200（还能看旧报告）", async () => {
  freshDataDir();
  const { GET } = await import("../app/api/health/route");
  const cleared = Object.fromEntries(ENGINE_KEYS.map((key) => [key, undefined]));
  await withEnv(cleared, async () => {
    const res = await GET(new Request("http://localhost/api/health"));
    assert.equal(res.status, 200);
    const body = (await res.json()) as { status: string; ok: boolean };
    assert.equal(body.status, "degraded");
    assert.equal(body.ok, false);
  });
});

test("strict=1：degraded 必须变成 503（给只会看状态码的 uptime 服务用）", async () => {
  freshDataDir();
  const { GET } = await import("../app/api/health/route");
  const cleared = Object.fromEntries(ENGINE_KEYS.map((key) => [key, undefined]));
  await withEnv(cleared, async () => {
    const res = await GET(new Request("http://localhost/api/health?strict=1"));
    assert.equal(res.status, 503);
    const body = (await res.json()) as { status: string };
    assert.equal(body.status, "degraded");
    assert.equal(res.headers.get("cache-control"), "no-store");
  });
});

test("strict=1 且全绿时仍是 200（别把正常服务判死）", async () => {
  freshDataDir();
  const { GET } = await import("../app/api/health/route");
  process.env.DEEPSEEK_API_KEY = "sk-test-not-a-real-key";
  process.env.DEEPSEEK_API_BASE = "https://api.deepseek.com";
  process.env.DEEPSEEK_MODEL = "deepseek-chat";

  const res = await GET(new Request("http://localhost/api/health?strict=1"));
  assert.equal(res.status, 200);
  const body = (await res.json()) as { status: string };
  assert.equal(body.status, "ok");
});
