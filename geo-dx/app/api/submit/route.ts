// POST /api/submit —— 提交一次诊断（立刻返回作业 id，执行交给队列）
//
// 免费模式（默认开）下这个接口是**公网入口**，因此多了三道闸：
//   1) 参数校验不过 → 400，且**不消耗额度**（不让垃圾请求把正常用户的额度吃掉）；
//   2) 每 IP 每小时 2 次、全局每天 30 次 → 429 + Retry-After；
//   3) 档位强制锁定 standard，用户传什么都不算——免费档 = 4 题 × 2 轮 × N 家。
//
// 第 3 点是成本闸：如果允许用户传 custom 题面 + rounds=5，一次就能打 60 次调用，
// 而限流是按「次数」不是按「调用数」算的，等于限流形同虚设。
import { NextResponse } from "next/server";
import { FREE_MODE, FREE_PROFILE, GLOBAL_DAILY, PER_IP } from "@/lib/config";
import { configuredEngines } from "@/lib/engines";
import { statusHref } from "@/lib/report-token";
import { sweepNow } from "@/lib/ttl";
import { submitDiagnosis } from "@/lib/pipeline";
import { clientIp, hit, peek } from "@/lib/rate-limit";
import { validateSubmission } from "@/lib/submission";

export const dynamic = "force-dynamic";
export const maxDuration = 600;

function retryHint(retryAfterMs: number): string {
  const minutes = Math.max(1, Math.ceil(retryAfterMs / 60000));
  return minutes >= 60 ? `${Math.ceil(minutes / 60)} 小时后` : `${minutes} 分钟后`;
}

export async function POST(request: Request): Promise<NextResponse> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "请求体不是合法 JSON" }, { status: 400 });
  }

  const validated = validateSubmission(body);
  if (!validated.ok) {
    return NextResponse.json({ error: "参数不合法", details: validated.errors }, { status: 400 });
  }

  // 一家引擎都没配时直接说清楚，而不是建个作业再在 collect 阶段失败——
  // 对外服务最怕「提交成功、两分钟后告诉你跑不了」，那两分钟白等了。
  if (configuredEngines().length === 0) {
    return NextResponse.json(
      {
        error: "服务端还没有配置任何 AI 引擎的 API Key，暂时无法诊断。请联系运营方补齐后再试。",
        code: "NO_ENGINE",
      },
      { status: 503 },
    );
  }

  // ---------- 免费模式：限流 + 档位锁定 ----------
  let remaining: number | null = null;
  if (FREE_MODE) {
    const ip = clientIp(request.headers);
    const ipKey = `ip:${ip}`;
    const globalKey = "global";

    const ipState = peek(ipKey, PER_IP.windowMs, PER_IP.max);
    const globalState = peek(globalKey, GLOBAL_DAILY.windowMs, GLOBAL_DAILY.max);

    if (!ipState.ok) {
      return NextResponse.json(
        {
          error: `这个 IP 一小时内已经用掉了 ${PER_IP.max} 次免费诊断，请 ${retryHint(ipState.retryAfterMs)}再来。`,
          code: "RATE_LIMITED_IP",
          retryAfterMs: ipState.retryAfterMs,
        },
        { status: 429, headers: { "Retry-After": String(Math.ceil(ipState.retryAfterMs / 1000)) } },
      );
    }
    if (!globalState.ok) {
      return NextResponse.json(
        {
          error: `今天的免费诊断额度（${GLOBAL_DAILY.max} 次）已经用完，请${retryHint(globalState.retryAfterMs)}再来。`,
          code: "RATE_LIMITED_GLOBAL",
          retryAfterMs: globalState.retryAfterMs,
        },
        { status: 429, headers: { "Retry-After": String(Math.ceil(globalState.retryAfterMs / 1000)) } },
      );
    }

    // 通过检查才记额度（peek → hit 之间没有 await，单进程内是原子的）
    remaining = hit(ipKey, PER_IP.windowMs, PER_IP.max).remaining;
    hit(globalKey, GLOBAL_DAILY.windowMs, GLOBAL_DAILY.max);
  }

  // 免费档不允许自定义题面/轮次：只认标准档，防止用小请求探路后打大请求
  const finalRequest = FREE_MODE
    ? { ...validated.request, sampling: { profile: FREE_PROFILE } }
    : validated.request;

  try {
    // 提交时**保证**清扫一次（不受 maybeSweep 的节流影响）：这是「报告 30 天后真删除」的
    // 确定性落地点。sweepNow 内部吞掉读/写失败，清扫失败不能把一次正常提交变成 500。
    sweepNow();

    const result = submitDiagnosis(finalRequest);
    return NextResponse.json(
      {
        ...result,
        // 轮询地址带签名：本响应是这枚凭据唯一的发放点，只发给提交者本人。
        // 前端不要自己拼 /api/status/<id>，否则会被 404。
        statusUrl: statusHref(result.jobId),
        free: FREE_MODE
          ? { profile: FREE_PROFILE, remainingThisHour: remaining, maxPerHour: PER_IP.max }
          : null,
      },
      { status: 202, headers: { "Cache-Control": "no-store" } },
    );
  } catch (error) {
    return NextResponse.json({ error: (error as Error).message }, { status: 500 });
  }
}
