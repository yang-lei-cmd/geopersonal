import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// 数据目录必须在使用 store 之前定好（store 在模块加载时读 env）
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "geo-dx-test-"));
process.env.GEO_DATA_DIR = TMP;
process.env.DEEPSEEK_API_KEY = "test-key-deepseek";
process.env.QWEN_API_KEY = "test-key-qwen";

const { submitDiagnosis } = await import("../lib/pipeline");
const { getJob } = await import("../lib/store");

interface JobLike {
  status: string;
  report: {
    mentionRate: { p: number | null; n: number };
    sample: { valid: number; planned: number; failed: number };
    citationDomains: { domain: string }[];
    citationDomainMeta: { citedAnswers: number };
    competitorMentions: { name: string; role: string }[];
    gate: { status: string; reason: string };
    warnings: string[];
    engineStatus: { name: string; status: string; failed: number }[];
    limits: string[];
  } | null;
  error: { code: string; message: string } | null;
}

async function waitFor(id: string, timeoutMs = 20_000): Promise<JobLike> {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    const job = getJob(id) as unknown as JobLike | null;
    if (job && job.status !== "queued" && job.status !== "running") return job;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`作业 ${id} 超时未完成`);
}

test("端到端：两家引擎都正常 → 有提及率、引用域名与竞品对比", async () => {
  const calls: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (input: string | URL | Request) => {
    const url = String(input);
    calls.push(url);
    const answer =
      "某某科技的护肤品配方温和，适合敏感肌。参考 https://www.zhihu.com/question/1 与 https://www.zhihu.com/question/2。";
    return new Response(
      JSON.stringify({ choices: [{ message: { content: answer } }] }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;

  try {
    const { jobId } = submitDiagnosis({
      brandName: "某某科技",
      categoryTerm: "护肤品",
      competitors: ["甲品牌"],
      sampling: { profile: "quick", rounds: 1 },
    });
    const job = await waitFor(jobId);

    assert.equal(job.status, "succeeded");
    assert.equal(job.error, null);
    assert.ok(job.report);
    const report = job.report!;

    assert.equal(report.sample.valid, 6, "3 题 × 1 轮 × 2 家 = 6 条有效回答");
    assert.equal(report.mentionRate.n, 6);
    assert.equal(report.mentionRate.p, 1);
    assert.equal(report.citationDomains[0].domain, "zhihu.com");
    assert.equal(report.citationDomainMeta.citedAnswers, 6);
    assert.deepEqual(
      report.competitorMentions.map((row) => row.role),
      ["brand", "competitor"],
    );
    assert.ok(report.limits.length >= 5);
    assert.ok(calls.every((url) => url.includes("api.deepseek.com") || url.includes("dashscope.aliyuncs.com")), calls.join(","));
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("端到端：引擎配置到白名单外 → 出网被拒，记为失败而不是 0%", async () => {
  const realFetch = globalThis.fetch;
  let called = 0;
  globalThis.fetch = (async () => {
    called += 1;
    throw new Error("不该被调用");
  }) as typeof fetch;

  process.env.QWEN_API_KEY = "";
  process.env.DEEPSEEK_API_BASE = "https://search.thirdparty.cn/openai";

  try {
    const { jobId } = submitDiagnosis({ brandName: "某某科技", sampling: { profile: "quick", rounds: 1 } });
    const job = await waitFor(jobId);

    assert.equal(job.status, "succeeded");
    assert.ok(job.report);
    const report = job.report!;

    assert.equal(called, 0, "被闸门拦下的调用不应真的发起 fetch");
    assert.equal(report.sample.valid, 0);
    assert.equal(report.sample.failed, 3);
    assert.equal(report.mentionRate.p, null, "未测就是未测，不能是 0%");
    assert.equal(report.engineStatus[0].failed, 3);
    assert.ok(report.warnings.some((warning) => warning.includes("失败")), report.warnings.join("|"));
    assert.equal(report.gate.status, "skipped");
  } finally {
    globalThis.fetch = realFetch;
    delete process.env.DEEPSEEK_API_BASE;
    process.env.QWEN_API_KEY = "test-key-qwen";
  }
});

test("一件都没配 → 作业 failed，错误码 NO_ENGINE", async () => {
  const saved = { d: process.env.DEEPSEEK_API_KEY, q: process.env.QWEN_API_KEY };
  process.env.DEEPSEEK_API_KEY = "";
  process.env.QWEN_API_KEY = "";

  try {
    const { jobId } = submitDiagnosis({ brandName: "某某科技" });
    const job = await waitFor(jobId);
    assert.equal(job.status, "failed");
    assert.equal(job.error?.code, "NO_ENGINE");
    assert.match(job.error?.message ?? "", /没有任何已配置的 AI 引擎/);
  } finally {
    process.env.DEEPSEEK_API_KEY = saved.d;
    process.env.QWEN_API_KEY = saved.q;
  }
});
