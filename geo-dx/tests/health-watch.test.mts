// ============================================================
// scripts/health-watch.mjs 的环境错误语义
//
// 这个探针在 cron 里是「一次性容器」跑的，cron 只看退出码。所以
// 「状态文件写不进去」不能只是一行日志：失败计数与去重全靠这个文件，
// 写不进去 → 每轮从 0 起算 → 阈值永远达不到 → 可能一条告警都不发
// （`--failures 1` 时才会退化成每轮一条）。
//
// 这里锁住这些事：
//   1) 状态不可写 → 退出码 2（0 健康 / 1 不健康 / 2 脚本或环境问题）；
//   2) 状态不可写但已到告警阈值 → 告警照发（宁可多发，不能因为写不了状态就不报）；
//   3) 状态可写时语义不变：failures 递增、alerted 时不重复告警；
//   4) 状态内容坏掉 → 当首轮，不崩；
//   5) webhook 发不出去 → 不记账（否则整次故障全程静默），下一轮重试；
//   6) 参数写错（--interval abc）→ 立刻退 2，绝不带 NaN 去调度；
//   7) 200 但不是 JSON（反代门户页）→ 判不健康且说清原因，不谎报「HTTP 200 / ok」。
//
// 默认全部用 `--url http://127.0.0.1:1`（必然拒连）；需要真响应的用例在
// 本进程起一个只监听 127.0.0.1 的临时 HTTP 服务，不连外网。
// ============================================================

import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import http from "node:http";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SCRIPT = path.resolve(HERE, "../scripts/health-watch.mjs");
/** 127.0.0.1:1 不监听任何服务，连接必然被拒——用来造「目标不可达」且不碰外网。 */
const UNREACHABLE = "http://127.0.0.1:1";

function tmpDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), "geo-health-watch-"));
}

/** 跑一次 `node scripts/health-watch.mjs --once ...`，返回退出码与合并后的日志。 */
function runOnce(args: string[]): { code: number | null; out: string } {
  const res = spawnSync(process.execPath, [SCRIPT, "--once", ...args], {
    encoding: "utf8",
    timeout: 20_000,
    // 清掉宿主机可能存在的偏好，保证用例只受显式参数影响
    env: { ...process.env, HEALTH_URL: "", HEALTH_STATE: "", HEALTH_WEBHOOK: "", HEALTH_FAILURES: "" },
  });
  return { code: res.status, out: `${res.stdout ?? ""}${res.stderr ?? ""}` };
}

function readState(file: string): Record<string, unknown> {
  return JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
}

/** 异步跑一次：需要本进程里的假服务真能应答时用（spawnSync 会把事件循环堵死）。 */
function runOnceAsync(args: string[]): Promise<{ code: number | null; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [SCRIPT, "--once", ...args], {
      env: { ...process.env, HEALTH_URL: "", HEALTH_STATE: "", HEALTH_WEBHOOK: "", HEALTH_FAILURES: "" },
    });
    let out = "";
    child.stdout.on("data", (chunk) => (out += chunk));
    child.stderr.on("data", (chunk) => (out += chunk));
    child.on("close", (code) => resolve({ code, out }));
  });
}

/** 起一个只监听 127.0.0.1 的临时 HTTP 服务，跑完自动关。 */
async function withServer<T>(
  handler: http.RequestListener,
  fn: (base: string) => Promise<T>,
): Promise<T> {
  const server = http.createServer(handler);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  const address = server.address();
  const port = typeof address === "object" && address ? address.port : 0;
  try {
    return await fn(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test("状态文件写不进去 → 退出码 2，日志说清后果并给出 --state 提示", () => {
  const dir = tmpDir();
  try {
    // Windows 上没法 chmod：把 --state 指到一个「已存在的目录」，
    // 写文件必然失败（EISDIR / EPERM），是可移植的「不可写」造法。
    const stateAsDir = path.join(dir, "state-as-dir");
    fs.mkdirSync(stateAsDir);

    const r = runOnce(["--url", UNREACHABLE, "--state", stateAsDir]);

    assert.equal(r.code, 2, `状态不可写必须以环境错误（2）退出，实际 ${r.code}\n${r.out}`);
    assert.match(r.out, /状态文件写不了/, "日志必须点明是状态文件写不进去");
    // 因果必须写对：计数也活在这个文件里，写不进去 → 阈值永远达不到 → 可能一条都不发。
    // 早期版本的注释写成了「会每分钟重复告警」，那会把人带向错误的重试逻辑。
    assert.match(r.out, /失败计数无法累加、告警可能一条都发不出去/, "必须说清真实后果");
    assert.match(r.out, /install -d -o 1001 -g 1001/, "必须给出 --state 属主修复提示");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("状态不可写但已到告警阈值 → 告警仍要发，然后退出码 2", () => {
  const dir = tmpDir();
  try {
    const stateAsDir = path.join(dir, "state-as-dir");
    fs.mkdirSync(stateAsDir);

    const r = runOnce([
      "--url", UNREACHABLE,
      "--state", stateAsDir,
      "--failures", "1",
      // webhook 也指向必然拒连的地址：发送失败会留日志，同样不碰外网。
      "--webhook", UNREACHABLE,
    ]);

    assert.match(r.out, /\[告警发送异常/, "状态写不了不能吞掉告警：宁可多发一次");
    assert.equal(r.code, 2, `告警发完后仍应以环境错误（2）收场，实际 ${r.code}\n${r.out}`);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("状态可写 + 目标不可达 → 退出码 1，failures 连续两轮从 1 递增到 2", () => {
  const dir = tmpDir();
  try {
    const state = path.join(dir, "health-state.json");

    const first = runOnce(["--url", UNREACHABLE, "--state", state]);
    assert.equal(first.code, 1, `不健康应退出 1，实际 ${first.code}\n${first.out}`);
    assert.equal(readState(state).failures, 1, "首轮应记为第 1 次失败");

    const second = runOnce(["--url", UNREACHABLE, "--state", state]);
    assert.equal(second.code, 1, `不健康应退出 1，实际 ${second.code}\n${second.out}`);
    assert.equal(readState(state).failures, 2, "第二轮必须读到上一轮并递增到 2（去重依赖的就是这个）");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("状态里 alerted:true → 不重复告警（阈值早已越过也不发）", () => {
  const dir = tmpDir();
  try {
    const state = path.join(dir, "health-state.json");
    fs.writeFileSync(
      state,
      JSON.stringify({
        failures: 5,
        alerted: true,
        lastStatus: "down",
        since: new Date().toISOString(),
        lastCheckAt: new Date().toISOString(),
      }),
    );

    const r = runOnce([
      "--url", UNREACHABLE,
      "--state", state,
      "--failures", "1",
      "--webhook", UNREACHABLE,
    ]);

    assert.equal(r.code, 1, `仍然不健康，应退出 1，实际 ${r.code}\n${r.out}`);
    assert.doesNotMatch(r.out, /\[告警/, "已告警过就不能再发，否则一次故障会每分钟一条");
    const after = readState(state);
    assert.equal(after.failures, 6, "失败计数仍要继续累加");
    assert.equal(after.alerted, true, "alerted 标记不能被清掉");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("状态文件内容是 not json → 当首轮，不崩，退出码仍按健康判断", () => {
  const dir = tmpDir();
  try {
    const state = path.join(dir, "health-state.json");
    fs.writeFileSync(state, "not json");

    const r = runOnce(["--url", UNREACHABLE, "--state", state]);

    assert.equal(r.code, 1, `内容坏掉不能改变健康判断的退出码，实际 ${r.code}\n${r.out}`);
    assert.doesNotMatch(r.out, /探针自身出错/, "坏状态文件必须被吞掉，不能把探针自身搞崩");
    assert.match(r.out, /第 1 次/, "坏内容应被当成首轮（failures 从 0 起算）");
    assert.equal(readState(state).failures, 1, "随后应把状态重写成合法 JSON");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("webhook 发不出去 → 不记成已告警，下一轮继续重试（否则整次故障全程静默）", () => {
  const dir = tmpDir();
  try {
    const state = path.join(dir, "health-state.json");
    const args = [
      "--url", UNREACHABLE,
      "--state", state,
      "--failures", "1",
      // webhook 指向必然拒连的地址：发送失败会留日志，不碰外网。
      "--webhook", UNREACHABLE,
    ];

    const first = runOnce(args);
    assert.match(first.out, /\[告警发送异常/, "发送失败必须留痕");
    assert.equal(readState(state).alerted, false, "没送达就不能记账，否则这条故障此后一条都不发");

    const second = runOnce(args);
    assert.match(second.out, /\[告警发送异常/, "第二轮必须重试，而不是被 alerted:true 永久跳过");
    assert.equal(readState(state).alerted, false, "重试仍失败，继续留 false");
    assert.equal(readState(state).failures, 2, "计数照常累加");
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("参数写错 → 立刻退出 2，绝不带 NaN/0 去调度", () => {
  for (const bad of [["--interval", "abc"], ["--interval", "1"], ["--timeout", "0"], ["--timeout", "999"]]) {
    const r = runOnce(["--url", UNREACHABLE, ...bad]);
    assert.equal(r.code, 2, `${bad.join(" ")} 必须以用法错误退出 2，实际 ${r.code}\n${r.out}`);
    assert.match(r.out, /必须是 \d+–\d+ 之间的数字/, `${bad.join(" ")} 的报错要说清范围`);
    assert.doesNotMatch(r.out, /探针启动/, "参数不合法就不该开始探测");
  }
});

test("200 但不是 JSON（反代门户页）→ 判不健康，日志不许谎报「HTTP 200 / ok」", async () => {
  const dir = tmpDir();
  try {
    await withServer(
      (_req, res) => {
        res.writeHead(200, { "content-type": "text/html" });
        res.end("<html><body>login</body></html>");
      },
      async (base) => {
        const r = await runOnceAsync(["--url", base, "--state", path.join(dir, "s.json")]);
        assert.equal(r.code, 1, `不是 JSON 就不能算健康，实际 ${r.code}\n${r.out}`);
        assert.match(r.out, /不是 JSON/, "必须点明「响应不是 JSON」，而不是只说连不上");
        assert.doesNotMatch(r.out, /HTTP 200 \/ ok/, "不能一边判不健康一边打 ok");
      },
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test("--url 末尾带 /api/health 也不会拼成 /api/health/api/health", async () => {
  const dir = tmpDir();
  try {
    const seen: string[] = [];
    await withServer(
      (req, res) => {
        seen.push(req.url ?? "");
        if (req.url === "/api/health") {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: true, status: "ok", checkedAt: new Date().toISOString() }));
        } else {
          res.writeHead(404, { "content-type": "text/plain" });
          res.end("not found");
        }
      },
      async (base) => {
        const r = await runOnceAsync(["--url", `${base}/api/health`, "--state", path.join(dir, "s.json")]);
        assert.equal(r.code, 0, `应当健康，实际 ${r.code}\n${r.out}`);
        assert.deepEqual(seen, ["/api/health"], "只该请求一次 /api/health，不能双拼");
      },
    );
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
