// 反例回归：云端返回「坏数据」时，持久化层必须降级而不是让上游崩。
//
// 这些用例来自一次真实评审的 FAIL 清单：
//   1) 残缺 job 被当成有效作业 → 报告页 500、/api/result 返回半包 200；
//   2) 留资不按 jobId 过滤 → 把别的作业客户的姓名邮箱显示出来（PII 串单）；
//   3) push 只看状态码 → 网关 200 text/html 也被当成功，作业静默没落云端；
//   4) 计数/limit 不做归一 → 负数、NaN 一路穿到界面。
//
// 用真实 http server 而不是 mock fetch：闸门（assertInfraEgressAllowed）与
// AbortSignal 都在真实请求路径上，桩掉 fetch 就测不到它们。
import { test } from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";

const TOKEN = "t".repeat(48);
const RUN = "dx_20261128143000_aaaaaa";

/** 起一个一次性 HTTP server，把它的地址交给用例 */
async function withServer(
  handler: (req: import("node:http").IncomingMessage, res: import("node:http").ServerResponse, body: string) => void,
  run: (url: string) => Promise<void>,
): Promise<void> {
  const server = createServer((req, res) => {
    let body = "";
    req.on("data", (chunk) => {
      body += String(chunk);
    });
    req.on("end", () => handler(req, res, body));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${port}/persist`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

/** env 在 import 时读取，必须"先设再 import"；用查询串制造独立模块实例 */
async function load(url: string, tag: string) {
  process.env.GEO_PERSIST_URL = url;
  process.env.GEO_PERSIST_TOKEN = TOKEN;
  return await import(`../lib/persist.ts?tag=${encodeURIComponent(tag)}`);
}

function completeJob(id: string) {
  const stage = { status: "succeeded", startedAt: null, finishedAt: null, attempt: 1, error: null, note: null };
  return {
    id,
    createdAt: "2026-11-28T14:30:00.000Z",
    updatedAt: "2026-11-28T14:31:00.000Z",
    status: "succeeded",
    request: { brandName: "结构完整" },
    stages: { collect: stage, stats: stage, gate: stage },
    report: null,
    error: null,
  };
}

test("残缺 job 必须降级：只有 id / 缺 stages / report 半包都不算有效", async () => {
  const bodies = [
    JSON.stringify({ job: { id: RUN } }),
    JSON.stringify({ job: { ...completeJob(RUN), stages: undefined } }),
    JSON.stringify({ job: { ...completeJob(RUN), report: { runId: RUN } } }),
  ];
  let index = 0;
  await withServer(
    (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(bodies[Math.min(index, bodies.length - 1)]);
      index += 1;
    },
    async (url) => {
      for (let i = 0; i < bodies.length; i += 1) {
        const m = await load(url, `truncated-${i}`);
        const result = await m.fetchJobResult(RUN);
        assert.notEqual(result.kind, "ok", `第 ${i + 1} 个残缺响应不能被当成有效作业`);
        assert.equal(await m.fetchJob(RUN), null);
      }
    },
  );
});

test("结构完整的 job 正常回源", async () => {
  await withServer(
    (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ job: completeJob(RUN) }));
    },
    async (url) => {
      const m = await load(url, "complete");
      const result = await m.fetchJobResult(RUN);
      assert.equal(result.kind, "ok");
      assert.equal(result.kind === "ok" ? result.job.id : null, RUN);
    },
  );
});

test("留资必须按 jobId 过滤：别的作业的姓名邮箱不能出现在这份报告上", async () => {
  await withServer(
    (_req, res) => {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          leads: [
            { id: "lead_20261128140000_aaaaaa", jobId: RUN, name: "本作业客户", email: "a@example.com", question: "", createdAt: "2026-11-28T14:00:00Z" },
            { id: "lead_20261128140000_bbbbbb", jobId: "dx_20261128000000_zzzzzz", name: "别人家客户", email: "b@example.com", question: "", createdAt: "2026-11-28T14:00:00Z" },
          ],
        }),
      );
    },
    async (url) => {
      const m = await load(url, "leads-filter");
      const leads = await m.fetchLeadsForJob(RUN);
      assert.ok(leads);
      assert.equal(leads.length, 1, "只能返回本作业的留资");
      assert.equal(leads[0].jobId, RUN);
      assert.equal(leads[0].name, "本作业客户");
    },
  );
});

test("push 必须是「JSON 且 ok:true」才算成功：200 text/html 要被判失败", async () => {
  await withServer(
    (_req, res) => {
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html>gateway ok</html>");
    },
    async (url) => {
      const m = await load(url, "push-html");
      const pushed = await m.pushJob(completeJob(RUN) as never);
      assert.equal(pushed.ok, false, "HTML 响应不能算写成功");
      assert.match(String(pushed.error), /成功载荷|HTTP/);
    },
  );
});

test("计数与 limit 归一：负数、字符串、NaN 都不能原样穿透", async () => {  await withServer(
    (req, res) => {
      const url = String(req.url ?? "");
      res.writeHead(200, { "content-type": "application/json" });
      if (url.includes("kind=purge") || req.method === "POST") {
        res.end(JSON.stringify({ ok: true, jobs: -5, leads: "abc" }));
        return;
      }
      if (url.includes("kind=list")) {
        res.end(JSON.stringify({ ok: true, jobs: [] }));
        return;
      }
      res.end(JSON.stringify({ ok: true }));
    },
    async (url) => {
      const m = await load(url, "normalize");
      const purged = await m.purgeCloud(30, 90);
      assert.deepEqual(purged, { jobs: 0, leads: 0 }, "负数/非数字一律归 0");

      // NaN 不能让区间限制失效：能返回（null 或数组）即可，重点是不抛、不发畸形请求
      const listed = await m.listCloudJobs(Number.NaN);
      assert.ok(listed === null || Array.isArray(listed));
    },
  );
});

test("deleteCloudJob：200 text/html 必须判失败，不能「假装删掉了」", async () => {
  await withServer(
    (_req, res) => {
      // 网关错误页的典型形态：状态码 200，内容是 HTML
      res.writeHead(200, { "content-type": "text/html" });
      res.end("<html>gateway ok</html>");
    },
    async (url) => {
      const m = await load(url, "delete-html");
      const result = await m.deleteCloudJob(RUN);
      assert.equal(result.ok, false, "HTML 响应不能算删除成功");
      assert.equal(result.deleted, 0);
      assert.match(String(result.error), /成功载荷/);
    },
  );
});
