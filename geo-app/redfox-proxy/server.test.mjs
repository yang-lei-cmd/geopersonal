import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { spawn } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const listen = (handler) => new Promise((resolve) => { const s = http.createServer(handler); s.listen(0, "127.0.0.1", () => resolve({ server: s, port: s.address().port })); });
const close = (s) => new Promise((r) => s.close(r));
const startProxy = (env) => new Promise((resolve, reject) => {
  const child = spawn(process.execPath, [path.join(root, "redfox-proxy/server.mjs")], { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
  let output = "";
  const ready = (data) => { output += data; if (output.includes("listening")) { child.stdout.off("data", ready); resolve(child); } };
  child.stdout.on("data", ready); child.stderr.on("data", (d) => { output += d; });
  child.once("error", reject); child.once("exit", (code) => { if (!output.includes("listening")) reject(new Error(output)); });
  setTimeout(() => reject(new Error("proxy startup timeout: " + output)), 15000).unref();
});

test("proxy honors auth, removes query token and aborts body reads on disconnect", async (t) => {
  let requests = 0, aborted = 0;
  const events = [];
  const { server, port } = await listen((req, res) => {
    requests++; events.push(`request:${req.url}`);
    req.on("aborted", () => { aborted++; events.push("aborted"); });
    req.on("close", () => events.push("req-close"));
    res.on("close", () => events.push("res-close"));
    // req.aborted is the request-level signal; response close may fire as a separate event.
    res.writeHead(200, { "Content-Type": "application/json", "Content-Length": "100" });
    res.write('{"code":2000,"data":{"total":');
    setTimeout(() => { if (!res.destroyed) res.end("100}}"); }, 30000).unref();
    // Body intentionally never completes during test: must be bounded by caller disconnect.
  });
  const proxyPort = 39292;
  const child = await startProxy({ PORT: String(proxyPort), REDFOX_BASE_URL: `http://127.0.0.1:${port}`, REDFOX_API_KEY: "test", PROXY_TOKEN: "secret", REDFOX_PLATFORM_TIMEOUT_MS: "30000", REDFOX_PLATFORM_GAP_MS: "0" });
  t.after(async () => { child.kill(); server.closeAllConnections(); await close(server); });
  const bad = await fetch(`http://127.0.0.1:${proxyPort}/sources?brand=AB&token=secret`);
  assert.equal(bad.status, 401);
  assert.equal(requests, 0);
  const controller = new AbortController();
  const pending = fetch(`http://127.0.0.1:${proxyPort}/sources?brand=AB`, { headers: { "x-proxy-token": "secret" }, signal: controller.signal });
  for (let i = 0; i < 100 && requests < 1; i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(requests >= 1 && requests <= 2, JSON.stringify(events));
  controller.abort();
  await assert.rejects(pending);
  for (let i = 0; i < 100 && aborted < 1; i++) await new Promise((r) => setTimeout(r, 20));
  assert.ok(aborted >= 1, JSON.stringify(events));
});

test("invalid concurrency and non-loopback HTTP fail before outbound calls", async () => {
  for (const env of [{ REDFOX_CONCURRENCY: "NaN" }, { REDFOX_BASE_URL: "http://169.254.169.254" }]) {
    const child = spawn(process.execPath, [path.join(root, "redfox-proxy/server.mjs")], { env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "pipe"] });
    let out = ""; child.stderr.on("data", (d) => { out += d; });
    const code = await new Promise((r) => child.once("exit", r));
    assert.notEqual(code, 0, out);
  }
});
