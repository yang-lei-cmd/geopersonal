// POST /api/submit —— 入库 + 触发队列任务
//
// 2026-11 修复轮：live 模式下每次提交都会真实调用模型厂商接口，
// 因此必须限流 + 校验入参长度/格式，否则等于开放一个成本放大器。
import { NextRequest, NextResponse } from "next/server";
import crypto from "crypto";
import { db } from "@/lib/db";
import { enqueue } from "@/lib/queue";
import { DiagnosisJob, ENGINES } from "@/lib/types";
import { parseSubmission, rateLimitValue } from "@/lib/submission";

export const dynamic = "force-dynamic";

/** 简单进程内限流：同一 IP 每小时最多 N 次提交 */
const RATE_WINDOW_MS = 60 * 60 * 1000;
const RATE_MAX = rateLimitValue(process.env.GEO_SUBMIT_RATE_MAX);
const hits = new Map<string, number[]>();

function rateLimited(ip: string): boolean {
  const now = Date.now();
  const arr = (hits.get(ip) ?? []).filter((t) => now - t < RATE_WINDOW_MS);
  if (arr.length >= RATE_MAX) {
    hits.set(ip, arr);
    return true;
  }
  arr.push(now);
  hits.set(ip, arr);
  // 控制内存：超量时清掉过期键
  if (hits.size > 5000) {
    for (const [k, v] of hits) {
      if (v.every((t) => now - t >= RATE_WINDOW_MS)) hits.delete(k);
    }
  }
  return false;
}

function clientIp(req: NextRequest): string {
  const fwd = req.headers.get("x-forwarded-for");
  // 只在受控反代显式覆写时信任转发头；直接面向客户端时不能把伪造 IP 当身份。
  if (process.env.GEO_TRUST_PROXY === "true" && fwd) return fwd.split(",")[0]!.trim();
  return req.headers.get("x-real-ip") ?? "local";
}

/** 品牌名：2–50 字符，拒绝控制字符与首尾空白 */
function validateBrand(raw: string): { ok: true; value: string } | { ok: false; error: string } {
  const v = raw.trim();
  if (v.length < 2) return { ok: false, error: "品牌名至少 2 个字符" };
  if (v.length > 50) return { ok: false, error: "品牌名最多 50 个字符" };
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(v)) return { ok: false, error: "品牌名包含非法字符" };
  return { ok: true, value: v };
}

/** 官网：可为空；非空时必须是 http(s) 且长度受限 */
function validateSite(raw: string): { ok: true; value: string } | { ok: false; error: string } {
  const v = raw.trim();
  if (!v) return { ok: true, value: "" };
  if (v.length > 200) return { ok: false, error: "官网地址过长" };
  try {
    const u = new URL(v);
    if (u.protocol !== "http:" && u.protocol !== "https:") {
      return { ok: false, error: "官网地址必须以 http:// 或 https:// 开头" };
    }
    return { ok: true, value: u.toString() };
  } catch {
    return { ok: false, error: "官网地址格式不正确" };
  }
}

export async function POST(req: NextRequest) {
  const contentLength = Number(req.headers.get("content-length") ?? 0);
  if (contentLength > 16_384) return NextResponse.json({ error: "请求体过大" }, { status: 413 });
  const contentType = req.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "application/json") return NextResponse.json({ error: "请使用 application/json" }, { status: 415 });
  const ip = clientIp(req);
  if (rateLimited(ip)) {
    return NextResponse.json(
      { error: "提交过于频繁，请稍后再试" },
      { status: 429, headers: { "Retry-After": "600" } }
    );
  }

  let body: {
    brandName?: string;
    officialSite?: string;
    phone?: string;
    email?: string;
    industry?: string;
    competitors?: unknown;
    deepAnalysis?: unknown;
    sampling?: unknown;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }

  const parsed = parseSubmission(body);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });
  const { brandName, officialSite, phone, email, industry, competitors, deepAnalysis, sampling } = parsed.value;

  const id = crypto.randomBytes(8).toString("hex");
  const job: DiagnosisJob = {
    id,
    request: {
      brandName,
      officialSite,
      phone,
      email: email || undefined,
      industry,
      ...(competitors ? { competitors } : {}),
      ...(deepAnalysis ? { deepAnalysis } : {}),
      ...(sampling ? { sampling } : {}),
    },
    status: "queued",
    progress: ENGINES.map((e) => ({ engine: e.id, status: "pending" as const })),
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  try {
    db.createJob(job);
  } catch (err) {
    console.error("[submit] 入库失败:", err);
    return NextResponse.json({ error: "服务暂时不可用，请稍后重试" }, { status: 503 });
  }

  enqueue(job);
  return NextResponse.json({ jobId: id });
}
