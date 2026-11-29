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
import { normalizeEmail, verifyEmailToken } from "@/lib/email-verify";
import { configuredEngines } from "@/lib/engines";
import { statusHref } from "@/lib/report-token";
import { sweepNow } from "@/lib/ttl";
import { submitDiagnosis } from "@/lib/pipeline";
import { clientIp, hit, peek } from "@/lib/rate-limit";
import { validateSubmission } from "@/lib/submission";
import { bindEmailToJob, isEmailBoundForFree, isEmailExempt } from "@/lib/verified-emails";

export const dynamic = "force-dynamic";
export const maxDuration = 600;

/**
 * 进程内「同一邮箱正在提交」占位：挡并发双提交。
 * 跨实例/重启后的兜底是云端 geo_dx_verified_emails 的 job_id 绑定（见 bindEmailToJob）。
 */
const emailInFlight = new Set<string>();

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

  // ---------- 免费模式：邮箱校验（硬门槛，且不消耗额度）----------
  // 校验通过才能进入下面按 IP/全局的额度扣减：未校验的请求不该占别人的名额。
  let verifiedEmail = "";
  if (FREE_MODE) {
    verifiedEmail = normalizeEmail((body as { email?: unknown }).email);
    const verifyToken = (body as { emailVerifyToken?: unknown }).emailVerifyToken;
    if (!verifiedEmail || !verifyEmailToken(verifiedEmail, verifyToken)) {
      return NextResponse.json(
        {
          error: "请先完成邮箱校验，再开始免费体检。",
          code: "EMAIL_NOT_VERIFIED",
        },
        { status: 403 },
      );
    }

    // 同一邮箱只能免费体检一次。提交侧只认「已绑定作业」：
    // 「校验过就算用掉」是校验侧的规则，用它挡提交会把刚校验完的自己挡在外面。
    const used = await isEmailBoundForFree(verifiedEmail);
    if (used === null) {
      return NextResponse.json(
        { error: "暂时无法确认该邮箱的使用状态，请稍后重试。", code: "EMAIL_USED_UNKNOWN" },
        { status: 503 },
      );
    }
    if (used) {
      return NextResponse.json(
        {
          error: "这个邮箱已经用掉过一次免费体检了。想再测可以换个邮箱，或联系我们开通正式诊断。",
          code: "EMAIL_ALREADY_USED",
        },
        { status: 409 },
      );
    }
    if (emailInFlight.has(verifiedEmail)) {
      return NextResponse.json(
        { error: "这个邮箱正在提交中，请不要重复点击。", code: "EMAIL_IN_FLIGHT" },
        { status: 409 },
      );
    }
    emailInFlight.add(verifiedEmail);
  }

  // ---------- 免费模式：限流 + 档位锁定 ----------
  // 白名单邮箱（内部/客户测试号）不受 IP 与全站日额度限制：他们本来就要反复跑。
  // 仍然要过邮箱验证码这道门槛，所以不是完全敞开。
  let remaining: number | null = null;
  if (FREE_MODE && !isEmailExempt(verifiedEmail)) {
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

    // 提交成功即把邮箱绑定到这次作业（本地同步生效，云端补写失败只记日志），
    // 之后同一邮箱再来就是 409 EMAIL_ALREADY_USED。
    if (FREE_MODE && verifiedEmail) {
      await bindEmailToJob(verifiedEmail, result.jobId).catch(() => false);
    }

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
    // 原文只进服务端日志，不回给客户端：异常 message 可能带内部路径/上游原文，
    // 回显等于把实现细节与第三方响应透给公网访客（全仓唯一漏网的 500 分支）。
    console.error("[submit] 提交失败：", error);
    return NextResponse.json(
      { error: "提交失败，请稍后重试", code: "SUBMIT_FAILED" },
      { status: 500 },
    );
  } finally {
    // 无论成功失败都要释放占位，否则一次异常会把该邮箱永久卡在「提交中」
    if (FREE_MODE && verifiedEmail) emailInFlight.delete(verifiedEmail);
  }
}
