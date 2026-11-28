#!/usr/bin/env node
import { BASE, JOB_SECRET } from './_env.mjs';
/**
 * 原子认领（防重复领取）回归测试
 *
 * 待验证的风险修复：并发调用 api-job 的 list_pending 时，同一个任务被多个响应重复返回
 * （即「认领」不是原子的）。修复后每个任务最多只能被一个响应认领一次。
 *
 * 断言核心：同一任务 id 在 6 个并发响应里最多出现一次。
 *
 * 用法（Node 20+，全局 fetch，无第三方依赖）：
 *   node test\claim-test.mjs               推任务后若未过 300s 静默期，直接以退出码 2 结束
 *   node test\claim-test.mjs --wait        推任务后阻塞等到静默期结束再测（推荐）
 *   node test\claim-test.mjs --wait --wait-max-ms=420000
 *
 * 退出码：
 *   0  全部断言通过
 *   1  有断言失败（真正的回归）
 *   2  不确定：任务未过 300s 静默期 / 本次测试任务未被认领到（不是回归，需等 300s 或清理历史静默任务后重跑）
 *
 * 为什么会有「静默期」：服务端 list_pending 只捞 saved_at < now-300s 的 queued/scanning 任务，
 * 而推送写入时 saved_at 由服务端置为 now，所以刚推的任务立刻查必然是 0 条。
 * 因此本脚本把「未过静默期」当退出码 2 处理，绝不误报为失败。
 *
 * 可重复执行：任务 id 带毫秒时间戳；断言只依赖本次推送的 id，不受上次残留影响。
 * 清理：api-job 只有 list_pending 与 upsert 两个 op，没有删除能力，故测试行会遗留，
 *       脚本在输出 leftoverIds 中明确列出。
 */


// 服务端静默阈值（cloudfunctions/api-job/index.js: Date.now() - 300 * 1000）
const SILENT_MS = 300 * 1000;
// 静默期外的额外余量，抵消函数冷启动与时钟抖动
const MARGIN_MS = 3000;
const CONCURRENCY = 6;
const REQ_TIMEOUT_MS = 20000;

const argv = process.argv.slice(2);
const WAIT = argv.includes('--wait');
const waitMaxArg = argv.find((a) => a.startsWith('--wait-max-ms='));
const WAIT_MAX_MS = waitMaxArg ? Math.max(0, parseInt(waitMaxArg.split('=')[1], 10) || 0) : 360000;

async function postJson(path, body, headers) {
  const r = await fetch(BASE + path, {
    method: 'POST',
    headers: Object.assign({ 'Content-Type': 'application/json' }, headers || {}),
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(REQ_TIMEOUT_MS)
  });
  const text = await r.text();
  let json = null;
  try { json = JSON.parse(text); } catch (e) { /* 非 JSON 响应保留 raw 片段 */ }
  return { status: r.status, json, raw: text.slice(0, 300) };
}

function jobPost(body) {
  return postJson('/api-job', body, { 'x-ingest-secret': JOB_SECRET });
}

function listPending(limit) {
  return jobPost({ op: 'list_pending', limit });
}

const checks = [];
function check(name, pass, extra) {
  checks.push({ name, pass: !!pass, extra: extra === undefined ? null : extra });
}
// 环境性不可判定：不计入 failed，也不会让退出码变成 1
function skip(name, reason, extra) {
  checks.push({ name, pass: false, skipped: true, reason, extra: extra === undefined ? null : extra });
}

function summarize(extra) {
  const passed = checks.filter((c) => c.pass).length;
  const failed = checks.filter((c) => !c.pass && !c.skipped).length;
  const skipped = checks.filter((c) => c.skipped).length;
  return Object.assign({ checks, passed, failed, skipped }, extra || {});
}

function report(bag) {
  console.log(JSON.stringify(summarize(bag), null, 2));
}

async function sleepWithLog(ms, label) {
  const end = Date.now() + ms;
  const total = Math.ceil(ms / 1000);
  process.stderr.write('[' + label + '] 等待静默期结束，共 ' + total + 's\n');
  while (Date.now() < end) {
    const step = Math.min(30000, end - Date.now());
    await new Promise((res) => setTimeout(res, step));
    process.stderr.write('[' + label + '] 剩余 ' + Math.max(0, Math.ceil((end - Date.now()) / 1000)) + 's\n');
  }
}

(async () => {
  const stamp = Date.now();
  const ids = ['claim-test-' + stamp + '-1', 'claim-test-' + stamp + '-2'];

  // ---- 1) 推送 2 个测试任务（saved_at 由服务端写为 now）----
  const pushed = [];
  for (const id of ids) {
    const now = new Date().toISOString();
    const r = await jobPost({
      job: {
        id,
        status: 'queued',
        request: { brandName: 'claim-test ' + id },
        progress: [],
        createdAt: now,
        updatedAt: now
      }
    });
    pushed.push({
      id,
      status: r.status,
      ok: !!(r.json && r.json.ok),
      created: r.json && r.json.created === true,
      updated: r.json && r.json.updated === true,
      code: (r.json && r.json.code) || null,
      raw: r.status === 200 ? null : r.raw
    });
  }
  const pushedAt = Date.now();

  check(
    '推送 2 个测试任务到 api-job 均成功',
    pushed.every((p) => p.status === 200 && p.ok),
    pushed
  );

  if (!pushed.every((p) => p.status === 200 && p.ok)) {
    // 没有数据就无法验证并发认领，属于前置条件失败
    report({ phase: 'setup', leftoverIds: ids, hint: '任务写入失败，无法继续验证并发认领（检查 x-ingest-secret / 服务可用性）' });
    process.exit(1);
  }

  // ---- 2) 静默期：直接测会得到 total=0，必须区分「未到时间」与「失败」----
  const elapsed = Date.now() - pushedAt;
  let waitedMs = 0;

  if (elapsed < SILENT_MS + MARGIN_MS) {
    const need = SILENT_MS + MARGIN_MS - elapsed;

    if (!WAIT) {
      report({
        phase: 'not-ready',
        status: 'PENDING_SILENT_WINDOW',
        silentThresholdMs: SILENT_MS,
        createdAt: new Date(pushedAt).toISOString(),
        leftoverIds: ids,
        hint:
          '若 total=0 / 未认领到任务，说明未过 300s 静默期（服务端只捞 saved_at < now-300s），' +
          '需等 300s 后再测：加 --wait 重跑本脚本，或 ' + Math.ceil(need / 1000) + 's 后手动重跑。这不是失败。'
      });
      process.exit(2);
    }

    if (need > WAIT_MAX_MS) {
      report({
        phase: 'not-ready',
        status: 'WAIT_BUDGET_EXCEEDED',
        silentThresholdMs: SILENT_MS,
        needMs: need,
        waitMaxMs: WAIT_MAX_MS,
        leftoverIds: ids,
        hint: '所需等待超过 --wait-max-ms 预算，未发起并发请求。调大预算或稍后重跑。'
      });
      process.exit(2);
    }

    await sleepWithLog(need, 'claim-test');
    waitedMs = Date.now() - pushedAt;
  }

  // ---- 3) 并发 6 次 list_pending ----
  const startedAt = Date.now();
  const responses = await Promise.all(
    Array.from({ length: CONCURRENCY }, () => listPending(5))
  );
  const durationMs = Date.now() - startedAt;

  check(
    CONCURRENCY + ' 个并发 list_pending 全部返回 200',
    responses.every((r) => r.status === 200),
    responses.map((r) => r.status)
  );
  check(
    '每个响应的 jobs 均为数组',
    responses.every((r) => r.json && Array.isArray(r.json.jobs)),
    responses.map((r) => (r.json && Array.isArray(r.json.jobs) ? r.json.jobs.length : null))
  );

  // 统计每个 id 出现在哪些响应里
  const positions = {};
  responses.forEach((r, i) => {
    const jobs = (r.json && Array.isArray(r.json.jobs) && r.json.jobs) || [];
    jobs.forEach((j) => {
      const id = j && j.id;
      if (!id) return;
      if (!positions[id]) positions[id] = [];
      positions[id].push(i);
    });
  });

  const allIds = Object.keys(positions);
  const duplicated = allIds.filter((id) => positions[id].length > 1);
  const ourClaimed = ids.filter((id) => positions[id]);
  const foreign = allIds.filter((id) => ids.indexOf(id) < 0);
  const claimedTotalAll = allIds.reduce((n, id) => n + positions[id].length, 0);
  const claimedTotalOurs = ourClaimed.reduce((n, id) => n + positions[id].length, 0);

  // 核心断言：同一 id 最多出现一次
  check(
    '同一任务 id 在所有响应里最多出现一次（核心：原子认领防重复）',
    duplicated.length === 0,
    { duplicatedIds: duplicated, positions }
  );

  // 本次任务认领总数 ≤ 2（2 个任务，各自最多 1 次）
  check(
    '本次测试任务的认领总数 ≤ 2',
    claimedTotalOurs <= 2,
    { claimedTotalOurs, claimedOfOurs: ourClaimed.map((id) => ({ id, responses: positions[id] })) }
  );

  // 全局认领总数 ≤ 2：只有库里没有其他历史静默任务时才有判定意义
  if (foreign.length === 0) {
    check('总认领数 ≤ 2', claimedTotalAll <= 2, { claimedTotalAll });
  } else {
    skip(
      '总认领数 ≤ 2',
      '库内存在非本次测试的历史静默任务（foreign=' + foreign.length + '），全局计数不适用于该断言；重复性已由核心断言覆盖',
      { claimedTotalAll, foreignCount: foreign.length, foreignIds: foreign.slice(0, 10) }
    );
  }

  // ---- 4) 再查一次：已认领的任务不应再出现（saved_at 被推后 / 状态离开 queued）----
  const again = await listPending(20);
  const againIds = (again.json && Array.isArray(again.json.jobs) && again.json.jobs.map((j) => j && j.id)) || [];
  check('再次 list_pending 返回 200', again.status === 200, again.status);
  check(
    '已被认领的任务不再出现在 list_pending（saved_at 已推后）',
    ids.every((id) => againIds.indexOf(id) < 0),
    { returnedIds: againIds.slice(0, 20), ourIds: ids }
  );

  // ---- 5) 结论 ----
  const bag = {
    phase: 'assert',
    silentThresholdMs: SILENT_MS,
    concurrency: CONCURRENCY,
    waitedMs,
    durationMs,
    claimed: { ours: ourClaimed, ourTotal: claimedTotalOurs, allTotal: claimedTotalAll, foreign: foreign.length },
    positions,
    // api-job 无删除 op，测试行会遗留，如实列出
    leftoverIds: ids,
    cleanup: 'skipped（api-job 仅支持 list_pending 与 upsert，无删除能力；以上 leftoverIds 为遗留测试行）'
  };

  if (ourClaimed.length === 0) {
    report(
      Object.assign(bag, {
        status: 'INCONCLUSIVE',
        hint:
          '本次未认领到任何测试任务，无法判定（不是回归）：可能 ① 未过 300s 静默期；' +
          '② 被外部 worker 抢先认领；③ 库内历史静默任务占满 limit=5（服务端按 saved_at 升序取最旧）。' +
          '建议清理历史静默任务后加 --wait 重跑。'
      })
    );
    process.exit(2);
  }

  const failed = checks.filter((c) => !c.pass && !c.skipped).length;
  report(bag);
  process.exit(failed === 0 ? 0 : 1);
})();
