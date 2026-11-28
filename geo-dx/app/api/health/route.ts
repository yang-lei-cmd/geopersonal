// GET /api/health —— 给外部探针（cron / uptime 服务 / Docker HEALTHCHECK）打的真实健康检查。
//
// 与 /api/config 的区别：/api/config 只证明「Next 起来了」；这里证明「能接单、能读旧报告」。
// 对外只回 { ok, status, checkedAt, time }；细节（队列、作业 id、失败原因）只给管理员，
// 因为这些是运维信息，不该出现在公网可匿名访问的接口里。
//
// 两条自我保护：
//   1. 匿名请求按 IP 限流（120 次/分钟）——这是个公网可打的接口，每次都要全量读 jobs.json
//      再写一个临时文件，没人限流就是一个便宜的打点放大器。
//   2. 可写性探测结果缓存 30 秒——同一次探针风暴里不必重复写盘；代价是磁盘刚写满时
//      最多晚 30 秒才报出来（可接受：真要写满，提交作业会立刻 500，用户先知道）。
import { NextResponse } from "next/server";
import fs from "node:fs";
import path from "node:path";
import { listJobs, dataDir } from "@/lib/store";
import { queueState } from "@/lib/queue";
import { configuredEngines } from "@/lib/engines";
import { buildHealth, describeHealth } from "@/lib/health";
import { isAdminAuthorized } from "@/lib/admin-gate";
import { persistEnabled, lastPushResult } from "@/lib/persist";
import { infraEgressHost } from "@/lib/egress";
import { reportSecretConfigured } from "@/lib/report-token";
import { getVolumeState, readVolumeState } from "@/lib/storage-probe";
import { instanceGuardState } from "@/lib/instance-guard";
import { clientIp, hit } from "@/lib/rate-limit";
import type { DiagnosisJob } from "@/lib/types";

export const dynamic = "force-dynamic";

/** 匿名面每分钟允许的探测次数（外部 uptime 一般 1–5 次/分钟，够用三个数量级） */
const ANON_PER_MINUTE = 120;
/** 可写性探测缓存；测试里用 GEO_HEALTH_CACHE_MS=0 关掉，避免用例互相污染 */
const WRITABLE_CACHE_MS = Number(process.env.GEO_HEALTH_CACHE_MS ?? 30 * 1000) || 0;

/** 真写一个临时文件：只 fs.access(W_OK) 在只读挂载上用 root 也能过，写一次才算数 */
function probeWritable(): boolean {
  const dir = dataDir();
  const probe = path.join(dir, `.health-${process.pid}-${Date.now()}.tmp`);
  try {
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(probe, "ok");
    fs.rmSync(probe, { force: true });
    return true;
  } catch {
    return false;
  }
}

let writableCache: { at: number; value: boolean } = { at: 0, value: true };

function dataDirWritable(now: number = Date.now()): boolean {
  if (now - writableCache.at < WRITABLE_CACHE_MS) return writableCache.value;
  const value = probeWritable();
  writableCache = { at: now, value };
  return value;
}

export async function GET(request: Request): Promise<NextResponse> {
  const admin = isAdminAuthorized(request);
  const headers = { "Cache-Control": "no-store" };

  if (!admin) {
    const limit = hit(`health:${clientIp(request.headers)}`, 60 * 1000, ANON_PER_MINUTE);
    if (!limit.ok) {
      return NextResponse.json(
        { ok: false, status: "rate_limited", error: "探测太频繁，请降低频率" },
        {
          status: 429,
          headers: { ...headers, "Retry-After": String(Math.ceil(limit.retryAfterMs / 1000)) },
        },
      );
    }
  }

  let jobs: DiagnosisJob[] = [];
  let jobsReadable = true;
  try {
    jobs = listJobs();
  } catch {
    jobsReadable = false;
  }

  // boot 时探测过就用那份（含本次启动写入后的计数）；没有（例如 instrumentation 没跑）
  // 就只读标记兜底——有这个文件本身就说明盘在两次启动之间活下来了。
  const volume = getVolumeState() ?? readVolumeState();
  // 推送是否真的成功过：只看 env 存在会让健康检查撒谎
  // （地址写错/token 错/云函数挂 → 一条都写不上去，但 persistEnabled() 仍是 true）。
  const lastPush = lastPushResult();
  const cloudEnabled = persistEnabled();
  const cloudWorking = cloudEnabled && lastPush?.ok !== false;

  const snapshot = buildHealth({
    jobsReadable,
    jobs,
    queue: queueState(),
    enginesReady: configuredEngines().length,
    dataDirWritable: dataDirWritable(),
    ...(volume ? { storage: { durable: volume.durable, boots: volume.boots } } : {}),
    // 让 status 判定认「异地归档」这个事实：本地是临时盘但云端能回源时，
    // 不该报 degraded 让运维一直盯着一个修不好的红点。
    // 但前提是**最近一次推送没失败**——已启用却全推不上去，等于没有兜底。
    offsite: { enabled: cloudWorking },
    // 单实例保障：同 data 目录出现第二个存活进程 → 非 fatal 的 degraded
    instances: instanceGuardState(),
  });
  // 持久化是「能写 ≠ 留得住」，外部探针需要能看见它，所以两张脸都带这一格。
  // 不泄漏路径与作业，只给结论。
  const storage = volume ? { durable: volume.durable, boots: volume.boots } : null;

  // 本轮新增：报告与留资会写穿透到云端（PG）。只报「本地卷是否持久」是不完整的——
  // 容器没有卷时 durable 恒为 false，但换实例后数据其实还在云端。
  //
  // 注意分层：**匿名面只给 enabled 布尔**（公网不该看到我们的基础设施拓扑）；
  // host 只在管理员面给，便于排查。
  const dataSurvivesRestart = Boolean(storage?.durable) || cloudWorking;
  // 「重启后旧链接还能不能开」的另一半是签名密钥是否固定到 env：
  // 没固定时密钥落在临时盘，换实例即换密钥，云端归档完好也照样 404。
  const secretConfigured = reportSecretConfigured();

  // 严格模式：?strict=1 时 degraded 也返回 503。
  // 给「只会看状态码」的外部 uptime 服务用——它们分不清 200+degraded，
  // 而 degraded 意味着「客户能提交但必然失败」，那和挂了没区别。
  const strict = new URL(request.url).searchParams.get("strict") === "1";
  const unhealthy = strict ? snapshot.status !== "ok" : snapshot.status === "down";
  const status = unhealthy ? 503 : 200;

  // 公开面：只给结论（persist 只到 enabled，不含 host）
  if (!admin) {
    return NextResponse.json(
      {
        ...snapshot.summary,
        storage,
        persist: { enabled: cloudEnabled },
        dataSurvivesRestart,
        secretConfigured,
        time: snapshot.checkedAt,
      },
      { status, headers },
    );
  }

  // 管理员面：全量明细，便于一眼定位（这里才带 host）
  // secretConfigured 两面都要有：它不是秘密（只是个布尔），
  // 而运维判断「重启后旧链接会不会全废」正是靠它——管理员面缺了这一格反而更奇怪。
  return NextResponse.json(
    {
      ...snapshot.summary,
      storage,
      persist: { enabled: cloudEnabled, host: infraEgressHost() },
      dataSurvivesRestart,
      secretConfigured,
      time: snapshot.checkedAt,
      headline: describeHealth(snapshot),
      checks: snapshot.checks,
    },
    { status, headers },
  );
}
