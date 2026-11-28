import test from "node:test";
import assert from "node:assert/strict";
import { callChat, pickAnswer } from "../lib/engine-client.ts";
import type { ResolvedEngine } from "../lib/engines.ts";

/**
 * 白名单内的地址：assertEgressAllowed 会放行。
 * 但 fetchImpl 是假的，测试不会真的发请求（也不会联网）。
 */
const ENGINE: ResolvedEngine = {
  id: "wenxin",
  name: "文心一言",
  defaultBase: "https://qianfan.baidubce.com/v2",
  defaultModel: "ernie-4.0-8k",
  keyEnv: "WENXIN_API_KEY",
  baseEnv: "WENXIN_API_BASE",
  modelEnv: "WENXIN_MODEL",
  base: "https://qianfan.baidubce.com/v2",
  model: "ernie-4.0-8k",
  key: "test-key",
  configured: true,
};

function jsonResponse(body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
  });
}

test("上游 3xx 不跟随：init 必须带 redirect=manual，结果记成 egress", async () => {
  let captured: RequestInit | undefined;
  const fakeFetch: typeof fetch = async (_input, init) => {
    captured = init;
    return new Response("", { status: 302, headers: { location: "https://evil.example.com/" } });
  };

  const result = await callChat({ engine: ENGINE, question: "蔚来怎么样？" }, { fetchImpl: fakeFetch });

  assert.equal(captured?.redirect, "manual");
  assert.equal(result.ok, false);
  if (result.ok) return;
  assert.equal(result.errorCode, "egress");
  assert.match(result.reason, /302/);
  assert.match(result.reason, /重定向/);
});

test("content 是多模态数组时只取文本，不产出 [object Object]", async () => {
  const fakeFetch: typeof fetch = async () =>
    jsonResponse({
      choices: [
        {
          message: {
            content: [
              { type: "text", text: "蔚来不错" },
              { type: "image_url", image_url: { url: "https://img.example.com/a.png" } },
            ],
          },
        },
      ],
    });

  const result = await callChat({ engine: ENGINE, question: "蔚来怎么样？" }, { fetchImpl: fakeFetch });

  assert.equal(result.ok, true);
  if (!result.ok) return;
  assert.equal(result.answer, "蔚来不错");
  assert.ok(!result.answer.includes("[object Object]"), result.answer);
});

test("citations 与 references 合并，按原顺序去重", () => {
  const { sources } = pickAnswer({
    choices: [{ message: { content: "蔚来不错" } }],
    citations: [
      "https://a.example.com/x",
      { url: "https://b.example.com/y" },
      "https://a.example.com/x",
    ],
  });

  assert.deepEqual(sources, ["https://a.example.com/x", "https://b.example.com/y"]);
});

test("content 为普通字符串时原样 trim 返回（回归保护）", () => {
  const { answer } = pickAnswer({ choices: [{ message: { content: "  蔚来不错  " } }] });
  assert.equal(answer, "蔚来不错");
});

test("非 http(s) 的 citation 被丢弃", () => {
  const { sources } = pickAnswer({
    choices: [{ message: { content: "蔚来不错" } }],
    references: [{ url: "file:///c:/secret.txt" }],
    citations: ["javascript:alert(1)", "https://ok.example.com/z"],
  });

  assert.deepEqual(sources, ["https://ok.example.com/z"]);
});
