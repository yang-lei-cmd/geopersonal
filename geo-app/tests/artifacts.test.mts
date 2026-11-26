// ============================================================
// lib/artifacts.ts 单测：路径白名单 / 原子写 / JSONL 坏行容错
//
// 用 mkdtemp 建临时 runs 根目录，并在 before 里把 GEO_RUNS_ROOT 指过去：
// runsRoot() 是运行时读 env，所以模块顶层不能缓存路径（这也是本测试要
// 一起守住的行为——若哪天有人加了缓存，这里的用例会直接红）。
// ============================================================
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { appendFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import type { ArtifactName } from "../lib/artifacts.ts";

// tsx 把 lib/*.ts 按 CJS 转译，静态具名导入在 ESM 里解析不到导出；
// 与项目内其它测试（如 db-queue.test.mts）一致，走动态 import 取运行时导出。
const { appendJSONL, artifactPath, readJSON, readJSONL, runDir, runsRoot, writeJSON, writeText } =
  await import("../lib/artifacts.ts");

/** 每次一个全新 runId，用例之间不共享落盘状态 */
function newRunId(): string {
  return randomBytes(8).toString("hex");
}

let tmp = "";

before(async () => {
  tmp = await mkdtemp(path.join(os.tmpdir(), "geo-artifacts-"));
  process.env.GEO_RUNS_ROOT = tmp;
});

after(async () => {
  delete process.env.GEO_RUNS_ROOT;
  await rm(tmp, { recursive: true, force: true });
});

test("runsRoot 运行时读 env，runDir 落在其下", () => {
  assert.equal(runsRoot(), tmp);
  const id = newRunId();
  assert.equal(runDir(id), path.join(tmp, id));
});

test("JSON 往返：写对象后读回深相等", async () => {
  const id = newRunId();
  const data = {
    brand: "成都问石",
    site: "https://example.com",
    spec: { r: 10, engines: ["deepseek", "kimi"], temperature: 0.2 },
    nested: { list: [1, 2, 3], empty: null, flag: true },
  };
  const abs = await writeJSON(id, "scope", data);
  assert.equal(abs, artifactPath(id, "scope"));
  assert.deepEqual(await readJSON<typeof data>(id, "scope"), data);
});

test("readJSON 文件不存在返回 null", async () => {
  assert.equal(await readJSON(newRunId(), "stats"), null);
});

test("readJSON 内容非法时抛错，消息含文件名", async () => {
  const id = newRunId();
  const file = artifactPath(id, "stats");
  await mkdir(runDir(id), { recursive: true });
  await writeFile(file, "{bad", "utf8");

  await assert.rejects(readJSON(id, "stats"), (err: unknown) => {
    assert.ok(err instanceof Error, "应当抛 Error");
    assert.ok(err.message.includes("stats.json"), `消息应含文件名，实际：${err.message}`);
    return true;
  });
});

test("appendJSONL 两批追加：行数、顺序正确，无坏行", async () => {
  const id = newRunId();
  await appendJSONL(id, "samples", [{ attempt: 1 }, { attempt: 2 }]);
  await appendJSONL(id, "samples", [{ attempt: 3 }]);

  const { rows, badLines } = await readJSONL<{ attempt: number }>(id, "samples");
  assert.deepEqual(
    rows.map((r) => r.attempt),
    [1, 2, 3],
  );
  assert.equal(badLines, 0);
});

test("appendJSONL 一行一记录：行内换行被转义，不会撑断记录", async () => {
  const id = newRunId();
  const rows = [{ text: "第一行\n第二行\r\n第三行" }, { text: "emoji 🎉 中文" }];
  await appendJSONL(id, "samples", rows);

  const raw = await readFile(artifactPath(id, "samples"), "utf8");
  assert.equal(raw.split(/\r?\n/).filter((line) => line !== "").length, 2);

  const { rows: parsed, badLines } = await readJSONL<{ text: string }>(id, "samples");
  assert.equal(badLines, 0);
  assert.deepEqual(parsed, rows);
});

test("readJSONL 坏行只计数，好行不丢", async () => {
  const id = newRunId();
  await appendJSONL(id, "samples", [{ keep: 1 }, { keep: 2 }]);
  await appendFile(artifactPath(id, "samples"), "{oops\n", "utf8");

  const { rows, badLines } = await readJSONL<{ keep: number }>(id, "samples");
  assert.equal(badLines, 1);
  assert.deepEqual(
    rows.map((r) => r.keep),
    [1, 2],
  );
});

test("readJSONL 空行与纯空白行不计入 badLines", async () => {
  const id = newRunId();
  const file = artifactPath(id, "samples");
  await mkdir(runDir(id), { recursive: true });
  const payload = [JSON.stringify({ i: 1 }), "", "   ", JSON.stringify({ i: 2 }), ""].join("\n");
  await writeFile(file, payload, "utf8");

  const { rows, badLines } = await readJSONL<{ i: number }>(id, "samples");
  assert.deepEqual(
    rows.map((r) => r.i),
    [1, 2],
  );
  assert.equal(badLines, 0);
});

test("readJSONL 文件不存在 → 空数组 + 0 坏行", async () => {
  assert.deepEqual(await readJSONL(newRunId(), "samples"), { rows: [], badLines: 0 });
});

test("非法 runId 一律抛 invalid runId（四种越界输入）", async () => {
  const invalid = ["../etc", "..\\x", "abc", "0123456789ABCDEF"];
  for (const bad of invalid) {
    assert.throws(() => runDir(bad), /invalid runId/, `runDir 应拒绝 ${bad}`);
    assert.throws(() => artifactPath(bad, "stats"), /invalid runId/, `artifactPath 应拒绝 ${bad}`);
    await assert.rejects(
      writeJSON(bad, "stats", { a: 1 }),
      /invalid runId/,
      `writeJSON 应拒绝 ${bad}`,
    );
  }
});

test("并发写同一个 JSON：最终可解析，且无 .tmp 残留", async () => {
  const id = newRunId();
  await Promise.all(Array.from({ length: 10 }, (_, i) => writeJSON(id, "stats", { i })));

  const parsed = await readJSON<{ i: number }>(id, "stats");
  assert.ok(parsed !== null, "并发写后文件应可解析");
  assert.ok(Number.isInteger(parsed.i) && parsed.i >= 0 && parsed.i < 10);

  const entries = await readdir(runDir(id));
  assert.deepEqual(
    entries.filter((name) => name.endsWith(".tmp")),
    [],
  );
});

test("writeText 写入中文与 emoji，读回 UTF-8 一致", async () => {
  const id = newRunId();
  const text = "<h1>成都问石 · GEO 诊断报告</h1>\n<p>提及率 0.5 ✅ 🎉 第一行\n第二行</p>\n";
  const abs = await writeText(id, "report", text);

  assert.equal(abs, artifactPath(id, "report"));
  assert.equal(await readFile(abs, "utf8"), text);
});

test("artifactPath 对每个 ArtifactName 返回预期文件名", () => {
  const id = newRunId();
  const expected: Record<ArtifactName, string> = {
    scope: "scope.json",
    samples: "samples.jsonl",
    stats: "stats.json",
    issues: "issues.json",
    gate: "gate.json",
    clearList: "clearList.json",
    report: "report.html",
    baseline: "baseline.json",
  };

  for (const [name, filename] of Object.entries(expected)) {
    const abs = artifactPath(id, name as ArtifactName);
    assert.equal(path.basename(abs), filename, `工件 ${name} 文件名不符`);
    assert.equal(path.dirname(abs), runDir(id));
  }
});
