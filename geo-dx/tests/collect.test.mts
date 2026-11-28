import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// collect 本身不落盘，但按仓库惯例先隔离数据目录，避免误触 store/工件目录
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "geo-dx-collect-"));
process.env.GEO_DATA_DIR = TMP;

import type { ResolvedEngine } from "../lib/engines";
import type { SampleSpec } from "../lib/types";

const { buildSampleSpec } = await import("../lib/sampling");
const { collect } = await import("../lib/stages/collect");

const BRAND = "某某科技";

/** 手搓一个「已配置」的引擎：key 非空，但因为信号已中止，请求在 fetch 之前就被短路 */
function configuredEngine(id: "deepseek" | "qwen", name: string, base: string, model: string): ResolvedEngine {
  return {
    id,
    name,
    defaultBase: base,
    defaultModel: model,
    keyEnv: `${id.toUpperCase()}_API_KEY`,
    baseEnv: `${id.toUpperCase()}_API_BASE`,
    modelEnv: `${id.toUpperCase()}_MODEL`,
    base,
    model,
    key: `test-key-${id}`,
    configured: true,
  };
}

const DEEPSEEK = configuredEngine("deepseek", "DeepSeek", "https://api.deepseek.com", "deepseek-chat");
const QWEN = configuredEngine("qwen", "通义千问", "https://dashscope.aliyuncs.com/compatible-mode/v1", "qwen-plus");

/** 统计 per-engine 的 ok + failed + skipped，用于断言与 calls 的自洽 */
function perEngineSkipped(cells: { engine: string; status: string }[], engine: string): number {
  return cells.filter((cell) => cell.engine === engine && cell.status === "skipped").length;
}

test("红例：信号一开始就中止 → 全部 skipped，引擎状态是 skipped 而不是 error", async () => {
  const realFetch = globalThis.fetch;
  let fetched = 0;
  globalThis.fetch = (async () => {
    fetched += 1;
    throw new Error("信号已中止，不该发起网络请求");
  }) as typeof fetch;

  try {
    const spec = buildSampleSpec({ brandName: BRAND, sampling: { profile: "quick", rounds: 1 } }, ["deepseek"]);
    const result = await collect(spec, [DEEPSEEK], {
      brandName: BRAND,
      gapMs: 0,
      signal: AbortSignal.abort(),
    });

    // 前置确认：abort 短路发生在 fetch 之前，全程零网络
    assert.equal(fetched, 0, "signal 已中止时必须短路在 fetch 之前");
    assert.equal(result.cells.length, spec.plannedCalls, "每个计划槽位都要落一格");
    assert.ok(
      result.cells.every((cell) => cell.status === "skipped"),
      `全部应为 skipped，实际：${result.cells.map((cell) => cell.status).join(",")}`,
    );

    const status = result.engineStatus[0];
    assert.equal(status.status, "skipped", "有调用但全被跳过 → skipped；修复前会被误判成 error");
    assert.equal(status.calls, spec.plannedCalls);
    assert.equal(status.ok, 0);
    assert.equal(status.failed, 0);
    assert.equal(status.errorCode, null, "一次都没跑过，就不该出现错误码");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("按引擎区分：前一家跑完后中止 → 前者 ok、后者 skipped（同一次运行两种状态）", async () => {
  const realFetch = globalThis.fetch;
  const controller = new AbortController();
  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({ choices: [{ message: { content: "某某科技的口碑不错，复购率高。" } }] }),
      { status: 200, headers: { "content-type": "application/json" } },
    )) as typeof fetch;

  try {
    const spec = buildSampleSpec(
      { brandName: BRAND, sampling: { profile: "quick", rounds: 1 } },
      ["deepseek", "qwen"],
    );
    const deepseekSlots = spec.questions.length * spec.rounds;

    let deepseekCells = 0;
    const result = await collect(spec, [DEEPSEEK, QWEN], {
      brandName: BRAND,
      gapMs: 0,
      signal: controller.signal,
      onCell: (cell) => {
        // 第一家引擎的格子落完，立刻中止，模拟「预算在切换引擎时耗尽」
        if (cell.engine === "deepseek") {
          deepseekCells += 1;
          if (deepseekCells === deepseekSlots) controller.abort();
        }
      },
    });

    const ds = result.engineStatus.find((item) => item.engine === "deepseek")!;
    const qw = result.engineStatus.find((item) => item.engine === "qwen")!;

    assert.equal(ds.status, "ok", "有成功调用就是 ok，哪怕后面被中止");
    assert.equal(ds.calls, deepseekSlots);
    assert.equal(ds.ok, deepseekSlots);
    assert.equal(ds.failed, 0);

    assert.equal(qw.status, "skipped", "一次都没跑成的引擎是 skipped，不是 error");
    assert.equal(qw.calls, deepseekSlots, "被短路的槽位也计入 calls");
    assert.equal(qw.ok, 0);
    assert.equal(qw.failed, 0);
    assert.equal(qw.errorCode, null);

    // tally 自洽：planned = executed + skipped，且每家引擎的 ok + failed + skipped === calls
    assert.equal(result.tally.planned, spec.plannedCalls);
    assert.equal(result.tally.executed, deepseekSlots);
    assert.equal(result.tally.valid, deepseekSlots);
    assert.equal(result.tally.failed, 0);
    assert.equal(result.tally.skipped, perEngineSkipped(result.cells, "qwen"));
    assert.equal(result.tally.executed + result.tally.skipped, result.tally.planned);

    for (const status of result.engineStatus) {
      const skipped = perEngineSkipped(result.cells, status.engine);
      assert.equal(status.ok + status.failed + skipped, status.calls, `${status.engine} 的计数不守恒`);
    }
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("全部调用失败 → error，且错误码来自真实失败（不能和有调用但没跑混为一谈）", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    throw new TypeError("fetch failed");
  }) as typeof fetch;

  try {
    const spec = buildSampleSpec({ brandName: BRAND, sampling: { profile: "quick", rounds: 1 } }, ["deepseek"]);
    const result = await collect(spec, [DEEPSEEK], {
      brandName: BRAND,
      gapMs: 0,
      signal: new AbortController().signal,
    });

    const status = result.engineStatus[0];
    assert.equal(status.status, "error");
    assert.equal(status.calls, spec.plannedCalls);
    assert.equal(status.ok, 0);
    assert.equal(status.failed, spec.plannedCalls);
    assert.equal(status.errorCode, "network", "真正的失败要带错误码");
    assert.equal(result.tally.executed, spec.plannedCalls);
    assert.equal(result.tally.failed, spec.plannedCalls);
    assert.equal(result.tally.skipped, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("防御分支：一次都没被调用 → unconfigured（没问过不等于跑挂了）", async () => {
  let fetched = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async () => {
    fetched += 1;
    throw new Error("不该被调用");
  }) as typeof fetch;

  try {
    // 空题面的 spec 走不到真实计划生成，只能手搓，专门覆盖 calls === 0 的分支
    const emptySpec: SampleSpec = {
      profile: "custom",
      rounds: 1,
      questions: [],
      engines: ["deepseek"],
      plannedCalls: 0,
    };
    const result = await collect(emptySpec, [DEEPSEEK], { brandName: BRAND, gapMs: 0 });

    assert.equal(fetched, 0);
    assert.equal(result.cells.length, 0);
    assert.equal(result.engineStatus[0].status, "unconfigured");
    assert.equal(result.engineStatus[0].calls, 0);
    assert.equal(result.tally.planned, 0);
    assert.equal(result.tally.executed, 0);
    assert.equal(result.tally.skipped, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});
