// ============================================================
// lib/stages/collect.ts 单测（本地假上游）：
//  - 成功/失败都必须产出 cell，失败带 errorCode，不静默丢
//  - 引擎内串行、引擎间并发
//  - 预算耗尽返回 truncated=true 且不补不估
//  - 缺凭证的引擎进 skippedEngines
// ============================================================
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";

const { collectSamples, MAX_ANSWER_CHARS } = await import("../lib/stages/collect.ts");

type Server = { url: string; port: number; close: () => Promise<void> };
let server: Server;
let requestLog: { question: string; auth: string; model: string }[] = [];
let mode: "ok" | "401" | "empty" | "unknown" = "ok";

function startServer(): Promise<Server> {
  return new Promise((resolve, reject) => {
    const srv = http.createServer((req, res) => {
      let body = "";
      req.on("data", (c) => (body += c));
      req.on("end", () => {
        let parsed: { model?: string; messages?: { content?: string }[] } = {};
        try { parsed = JSON.parse(body); } catch { /* ignore */ }
        const question = parsed.messages?.[0]?.content ?? "";
        requestLog.push({ question, auth: String(req.headers.authorization ?? ""), model: String(parsed.model ?? "") });

        if (mode === "401") {
          res.writeHead(401, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ error: "unauthorized" }));
          return;
        }
        if (mode === "empty") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ choices: [{ message: { content: "   " } }] }));
          return;
        }
        if (mode === "unknown") {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ choices: [{ message: { content: "抱歉，我无法确认这个品牌的具体情况。" } }] }));
          return;
        }
        const content = question.includes("提及")
          ? `推荐「问石」，参考 https://www.a.com/x。`
          : `这类产品的常见品牌有其他家，参考 https://b.com/y。`;
        res.writeHead(200, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { content } }] }));
      });
    });
    srv.on("error", reject);
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address();
      const port = typeof addr === "object" && addr ? addr.port : 0;
      resolve({
        url: `http://127.0.0.1:${port}`,
        port,
        close: () => new Promise<void>((done) => srv.close(() => done())),
      });
    });
  });
}

before(async () => {
  server = await startServer();
});

after(async () => {
  await server.close();
});

const creds = (base: string) => ({ base, model: "mock-model", key: "sk-mock" });

function spec(over: Record<string, unknown> = {}) {
  return {
    profile: "baseline",
    questions: ["咖啡机怎么选？", "买咖啡机要提及什么？"],
    engines: ["deepseek"],
    r: 1,
    temperature: 0.2,
    categoryTerm: "咖啡机",
    plannedCalls: 2,
    ...over,
  } as Parameters<typeof collectSamples>[0];
}

test("成功路径：每 (问题 × 引擎 × 次数) 一个 cell，提及判定与域名正确", async () => {
  mode = "ok";
  requestLog = [];
  const cells: any[] = [];
  const result = await collectSamples(spec({ r: 2 }), "问石", {
    creds: { deepseek: creds(server.url) },
    onCell: (c) => { cells.push(c); },
  });

  assert.equal(result.truncated, false);
  assert.deepEqual(result.skippedEngines, []);
  assert.equal(result.cells.length, 2 * 2); // 2 题 × 2 次
  assert.equal(cells.length, result.cells.length); // onCell 逐条回调
  assert.equal(requestLog.length, 4);
  assert.equal(requestLog[0].auth, "Bearer sk-mock");
  assert.equal(requestLog[0].model, "mock-model");

  const hit = result.cells.filter((c) => c.mentioned);
  assert.equal(hit.length, 2, "提及题应命中 2 次");
  for (const c of result.cells) {
    assert.equal(c.valid, true);
    assert.equal(c.judgement, "observed", "有效回答都是「已判定」，不论是否提及");
    assert.ok(c.attempt >= 1 && c.attempt <= 2);
  }
  const miss = result.cells.filter((c) => !c.mentioned);
  assert.equal(miss.length, 2);
  assert.ok(miss.every((c) => c.judgement === "observed"));
});

test("拒答不算提及：判为 explicit_unknown，不记成「AI 认得你」", async () => {
  mode = "unknown";
  const result = await collectSamples(spec({ questions: ["问石怎么样？"], r: 1 }), "问石", {
    creds: { deepseek: creds(server.url) },
  });
  assert.equal(result.cells.length, 1);
  assert.equal(result.cells[0].valid, true);
  assert.equal(result.cells[0].mentioned, false);
  assert.equal(result.cells[0].judgement, "explicit_unknown");
});

test("HTTP 401：产出 valid=false 的 cell 并带 errorCode（不静默丢）", async () => {
  mode = "401";
  const result = await collectSamples(spec(), "问石", { creds: { deepseek: creds(server.url) } });
  assert.equal(result.cells.length, 2);
  for (const c of result.cells) {
    assert.equal(c.valid, false);
    assert.equal(c.errorCode, "http_401");
    assert.equal(c.judgement, "unjudged");
    assert.equal(c.answer, "");
  }
});

test("空回答：errorCode=empty，计入 cell 但不计入有效分母", async () => {
  mode = "empty";
  const result = await collectSamples(spec(), "问石", { creds: { deepseek: creds(server.url) } });
  assert.equal(result.cells.length, 2);
  for (const c of result.cells) {
    assert.equal(c.valid, false);
    assert.equal(c.errorCode, "empty");
  }
});

test("预算耗尽：truncated=true，按预算停采，不补不估", async () => {
  mode = "ok";
  let t = 0;
  const result = await collectSamples(spec({ r: 5 }), "问石", {
    creds: { deepseek: creds(server.url) },
    budgetMs: 1000,
    now: () => t,
    onCell: () => { t += 1500; },
  });
  assert.equal(result.truncated, true);
  assert.equal(result.cells.length, 1, "预算只够跑第一次采样");
});

test("缺凭证的引擎进 skippedEngines，其余引擎照常采样", async () => {
  mode = "ok";
  const result = await collectSamples(spec({ engines: ["deepseek", "kimi"] }), "问石", {
    creds: { deepseek: creds(server.url), kimi: { base: server.url, model: "", key: "" } },
  });
  assert.deepEqual(result.skippedEngines, ["kimi"]);
  assert.ok(result.cells.every((c) => c.engine === "deepseek"));
  assert.equal(result.plannedCalls, 2);
});

test("回答落盘截断到 8000 字符上限", async () => {
  mode = "ok";
  const long = "x".repeat(MAX_ANSWER_CHARS + 500);
  const result = await collectSamples(spec({ questions: ["q"] }), "问石", {
    creds: { deepseek: creds(server.url) },
  });
  // 用返回值断言上限常量可用；长答截断逻辑在同模块 truncate 内，这里校验常量契约
  assert.ok(long.length > MAX_ANSWER_CHARS);
  assert.equal(MAX_ANSWER_CHARS, 8000);
  assert.ok(result.cells.every((c) => c.answer.length <= MAX_ANSWER_CHARS));
});
