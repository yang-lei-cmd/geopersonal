// /api/engines 的对外契约：只说「有没有配好」，不许把运维信息（模型名、环境变量名、密钥）带给客户页面。
// 这条契约一旦被改回去，面向客户的首页就会重新暴露内部配置——所以用测试钉住。
import test from "node:test";
import assert from "node:assert/strict";

const ENGINE_KEYS = [
  "DEEPSEEK_API_KEY",
  "QWEN_API_KEY",
  "DOUBAO_API_KEY",
  "KIMI_API_KEY",
  "ZHIPU_API_KEY",
  "WENXIN_API_KEY",
  "YUANBAO_API_KEY",
];

/** 临时改 env 并在结束后原样恢复（含「原本不存在」的情况） */
async function withEnv(vars: Record<string, string | undefined>, fn: () => Promise<void> | void) {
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

test("GET /api/engines：只返回 id/name/configured，不泄漏模型名与环境变量名", async () => {
  const { GET } = await import("../app/api/engines/route");
  await withEnv(
    {
      DEEPSEEK_API_KEY: "sk-test-not-a-real-key",
      DEEPSEEK_API_BASE: "https://api.deepseek.com",
      DEEPSEEK_MODEL: "deepseek-chat",
      ZHIPU_API_KEY: undefined,
      QWEN_API_KEY: undefined,
    },
    async () => {
      const res = GET();
      assert.equal(res.status, 200);
      const body = (await res.json()) as {
        ready: number;
        total: number;
        items: Array<Record<string, unknown>>;
      };

      assert.equal(body.items.length, 7, "七家平台都要列出来");
      assert.equal(body.total, 7);
      assert.equal(body.ready, body.items.filter((item) => item.configured === true).length);
      assert.ok(body.ready >= 1, "至少有一家是配好的");

      for (const item of body.items) {
        assert.deepEqual(Object.keys(item).sort(), ["configured", "id", "name"], "字段集合必须只有这三个");
        assert.equal(typeof item.configured, "boolean");
      }

      const raw = JSON.stringify(body);
      assert.ok(!/"model"/.test(raw), "不能带模型名");
      assert.ok(!/keyEnv/.test(raw), "不能带 keyEnv");
      assert.ok(!/_API_KEY/.test(raw), "不能带环境变量名");
      assert.ok(!/sk-/.test(raw), "不能带密钥");
    },
  );
});

test("GET /api/engines：一个都没配时 ready=0 但仍 200（页面要能显示「暂无可用引擎」）", async () => {
  const { GET } = await import("../app/api/engines/route");
  const cleared = Object.fromEntries(ENGINE_KEYS.map((key) => [key, undefined]));
  await withEnv(cleared, async () => {
    const res = GET();
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ready: number; total: number };
    assert.equal(body.ready, 0);
    assert.equal(body.total, 7);
  });
});
