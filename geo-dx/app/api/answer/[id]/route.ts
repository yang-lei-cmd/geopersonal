// ============================================================
// 按需返回「某一条回答的原文」
//
// 背景：云函数默认下发的 job 骨架里 `evidence[].answer` 是空串——因为 SCF 会把
// 完整响应体记进 CLS 日志，整包原文等于把客户报告抄进日志。页面点开某条证据时
// 才走这里拉那一条（单页上限 5 由云端强制）。
//
// 鉴权与报告页同一套：`?t=` 签名。验不过一律 404，不区分「没这条」与「签名不对」，
// 否则它就成了「这个 id 有没有第 N 条证据」的探测口。
// ============================================================
import { NextResponse } from "next/server";
import { fetchEvidenceAnswers } from "@/lib/persist";
import { verifyReportToken } from "@/lib/report-token";
import { describeUpstreamFailure } from "@/lib/upstream-failure";

export const dynamic = "force-dynamic";

export async function GET(
  request: Request,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;
  const url = new URL(request.url);
  const token = url.searchParams.get("t") ?? "";

  // 两种用法共用一个路由，避免多一个入口就多一套鉴权要维护：
  //   ?index=N            → 单条（页面点开某条证据）
  //   ?from=N&size=M      → 一段（导出时循环拉全，M 上限 5，云端也会再夹一次）
  const indexRaw = url.searchParams.get("index");
  const fromRaw = url.searchParams.get("from");
  const sizeRaw = url.searchParams.get("size");
  const single = indexRaw !== null;
  const from = single ? Number(indexRaw) : Number(fromRaw ?? "0");
  const size = single ? 1 : Math.min(Number(sizeRaw ?? "5"), 5);

  if (!verifyReportToken(id, token)) {
    return NextResponse.json({ error: "作业不存在" }, { status: 404 });
  }
  if (!Number.isInteger(from) || from < 0 || !Number.isFinite(size) || size < 1) {
    return NextResponse.json({ error: "index / from / size 不合法" }, { status: 400 });
  }

  const page = await fetchEvidenceAnswers(id, from, size);

  if (page.kind === "disabled") {
    // 没配云端就取不到原文——如实说「取不到」，不要回空串假装成功
    return NextResponse.json(
      { error: "这条回答的原文暂时取不到（云端归档未启用）", code: "UPSTREAM_DISABLED" },
      { status: 404, headers: { "Cache-Control": "no-store" } },
    );
  }
  if (page.kind === "error") {
    // reason 在类型上是可选的（disabled/ok 没有它），归一到 transport 是安全的兜底：
    // 真正区分 config/shape/transport 的那三种情况上游一定会带上。
    const failure = describeUpstreamFailure(page.reason ?? "transport", "这条回答");
    return NextResponse.json(failure.body, { status: failure.status, headers: failure.headers });
  }

  const answers = page.answers ?? [];
  if (single) {
    const hit = answers.find((item) => item.index === from);
    if (!hit) {
      return NextResponse.json(
        { error: "没有这一条", code: "NOT_FOUND" },
        { status: 404, headers: { "Cache-Control": "no-store" } },
      );
    }
    return NextResponse.json(
      { ok: true, index: from, answer: hit.answer },
      { headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } },
    );
  }

  return NextResponse.json(
    { ok: true, from, size, total: page.total ?? answers.length, answers },
    { headers: { "Cache-Control": "no-store", "X-Content-Type-Options": "nosniff" } },
  );
}
