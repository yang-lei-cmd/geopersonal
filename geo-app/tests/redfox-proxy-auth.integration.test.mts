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

test("/sources 带正确 x-proxy-token 能访问；不带/错误 token 返回 401；query 里的 token 不会被发送", async (t) => {
  const { server, port } = await listen((req, res) => {
    res.writeHead(200, { "Content-Type": "application/json" });
    res.end(JSON.stringify({ code: 2000, data: { total: 5 } }));
  });
  const proxyPort = 39393;
  const child = await startProxy({ PORT: String(proxyPort), REDFOX_BASE_URL: `http://127.0.0.1:${port}`, REDFOX_API_KEY: "test", PROXY_TOKEN: "secret", REDFOX_PLATFORM_TIMEOUT_MS: "5000", REDFOX_PLATFORM_GAP_MS: "0" });
  t.after(async () => { child.kill(); server.closeAllConnections(); await close(server); });

  // 1. 不带 token → 401
  const noToken = await fetch(`http://127.0.0.1:${proxyPort}/sources?brand=测试品牌`);
  assert.equal(noToken.status, 401, "不带 token 应返回 401");

  // 2. 错误 token → 401
  const badToken = await fetch(`http://127.0.0.1:${proxyPort}/sources?brand=测试品牌`, { headers: { "x-proxy-token": "wrong" } });
  assert.equal(badToken.status, 401, "错误 token 应返回 401");

  // 3. 正确 token → 200（代理收到请求并转发到 mock 后端）
  const ok = await fetch(`http://127.0.0.1:${proxyPort}/sources?brand=测试品牌`, { headers: { "x-proxy-token": "secret" } });
  assert.equal(ok.status, 200, "正确 token 应返回 200");

  // 4. query 里的 token 不会被当作鉴权（不带 header 但 query 有 token → 401）
  const queryToken = await fetch(`http://127.0.0.1:${proxyPort}/sources?brand=测试品牌&token=secret`);
  assert.equal(queryToken.status, 401, "query 里的 token 不应被用于鉴权");

  // 5. Bearer 格式的 authorization 头也可用
  const bearer = await fetch(`http://127.0.0.1:${proxyPort}/sources?brand=测试品牌`, { headers: { authorization: "Bearer secret" } });
  assert.equal(bearer.status, 200, "Bearer token 应可用于鉴权");
});
