// POST /api/lead —— 报告之后的自愿留资
//
// 三件事必须做对：
//   1) **jobId 必须真实存在**：否则留资会变成无主线索，顾问拿着「某份报告」找不到对应内容；
//   2) **同一份报告只留一次**：重复提交返回已有记录，不制造重复线索；
//   3) **限流**：留资不花模型钱，但可以被刷成垃圾库，每 IP 每小时 5 次。
import { NextResponse } from "next/server";
import { LEAD_PER_IP } from "@/lib/config";
import { createLeadPersisted, leadsForJobWithCloud, validateLead } from "@/lib/leads";
import { clientIp, hit, peek } from "@/lib/rate-limit";
import { getJob } from "@/lib/store";
import { fetchJobResult } from "@/lib/persist";
import { describeUpstreamFailure } from "@/lib/upstream-failure";
import { verifyReportToken } from "@/lib/report-token";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<NextResponse> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return NextResponse.json({ error: "请求体不是合法 JSON" }, { status: 400 });
  }

  const validated = validateLead(body);
  if (!validated.ok) {
    // 422 而不是 400：这是"内容不满足要求"（缺隐私同意 / 字段不全），
    // 与"请求体根本不是 JSON"（400）不是一回事，客户端据此可以区分提示。
    return NextResponse.json({ error: "留资信息不完整", details: validated.errors }, { status: 422 });
  }

  const { jobId } = validated.value;

  // 留资与「看报告」同级凭据：必须带该作业的 ?t= 签名。
  // 否则任何知道/猜到作业号的人都能给别人的报告抢注留资（先到先得去重），
  // 受害者再提交会命中 duplicate 却以为成功了——他的联系方式从未落库。
  const token = new URL(request.url).searchParams.get("t");
  if (!verifyReportToken(jobId, token)) {
    // 与报告页/状态接口一致：不区分「不存在」和「没凭据」，404 不给枚举信号
    return NextResponse.json({ error: "作业不存在" }, { status: 404 });
  }

  // 作业可能只在云端（容器重建后本地为空）：先本地、再回源。
  // 否则会出现「报告能打开、留资却 404」这种自相矛盾的状态。
  // 回源也要分「确认没有」与「取不到」：后者让客户稍后重试，而不是告诉他报告不存在。
  if (!getJob(jobId)) {
    const fetched = await fetchJobResult(jobId);
    if (fetched.kind === "error") {
      // 与 result/status 共用同一套分派：结构坏了重试不会好，别让客户白试
      const failure = describeUpstreamFailure(fetched.reason, "这份报告");
      return NextResponse.json(
        { ...failure.body, error: `${String(failure.body.error)}（本次未提交）` },
        { status: failure.status, headers: failure.headers },
      );
    }
    if (fetched.kind !== "ok") {
      return NextResponse.json({ error: "找不到这份诊断报告，可能已过期" }, { status: 404 });
    }
  }

  let existing: Awaited<ReturnType<typeof leadsForJobWithCloud>> = [];
  try {
    // 本地为空也要看云端：容器重建后本地是空的，但客户可能已经留过资
    existing = await leadsForJobWithCloud(jobId);
  } catch (error) {
    // 去重查询也走同一个库：读不动就没法判断是不是重复，宁可让客户稍后重试
    console.error("[lead] 留资库读不动：", error);
    return NextResponse.json(
      { error: "留资暂时不可用，请稍后重试（本次未提交成功）", code: "LEADS_UNAVAILABLE" },
      { status: 503 },
    );
  }
  if (existing.length > 0) {
    return NextResponse.json({ ok: true, id: existing[0].id, duplicate: true });
  }

  const ipKey = `lead:${clientIp(request.headers)}`;
  const state = peek(ipKey, LEAD_PER_IP.windowMs, LEAD_PER_IP.max);
  if (!state.ok) {
    return NextResponse.json(
      {
        error: `一小时内提交太多次了，请 ${Math.max(1, Math.ceil(state.retryAfterMs / 60000))} 分钟后再试。`,
        code: "RATE_LIMITED_LEAD",
      },
      { status: 429 },
    );
  }
  hit(ipKey, LEAD_PER_IP.windowMs, LEAD_PER_IP.max);

  try {
    const lead = await createLeadPersisted(validated.value);
    return NextResponse.json({ ok: true, id: lead.id }, { status: 201 });
  } catch (error) {
    // leads.json 读不动时 store 层会抛（不隔离、不写空）。这里必须把它变成
    // 「稍后重试」而不是 500：客户刚看完报告，不能因为一次磁盘抖动丢掉这条线索的提交机会。
    console.error("[lead] 留资库不可读写（未落盘）：", error);
    return NextResponse.json(
      { error: "留资暂时不可用，请稍后重试（本次未提交成功）", code: "LEADS_UNAVAILABLE" },
      { status: 503 },
    );
  }
}
