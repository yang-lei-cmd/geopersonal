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
  // 优先网关写入的 x-real-ip；没有再看 XFF 最后一跳（前缀客户端可伪造）
  const real = req.headers.get("x-real-ip");
  if (real && real.trim()) return real.trim();
  const fwd = req.headers.get("x-forwarded-for");
  if (fwd) {
    const parts = fwd.split(",").map((s) => s.trim()).filter(Boolean);
    if (parts.length) return parts[parts.length - 1]!;
  }
  return "local";
}

/** 远端放行时也在本地记一笔：远端抖动期间每个实例仍有兜底额度 */
function recordLocalHit(ip: string) {
  const now = Date.now();
  const arr = (hits.get(ip) ?? []).filter((t) => now - t < RATE_WINDOW_MS);
  arr.push(now);
  hits.set(ip, arr);
  if (hits.size > 5000) {
    for (const [k, v] of hits) {
      if (v.every((t) => now - t >= RATE_WINDOW_MS)) hits.delete(k);
    }
  }
}

/**
 * 持久限流：走 api-job 的 bump_rate（PG 原子计数），多实例/冷启动共享窗口。
 * 返回 null 表示远端不可用，调用方退回进程内 Map 兜底。
 */
async function remoteRate(bucket: string): Promise<"allow" | "deny" | null> {
  const url = process.env.GEO_JOB_INGEST_URL;
  const secret = process.env.GEO_JOB_INGEST_SECRET;
  if (!url || !secret) return null;
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-ingest-secret": secret },
      body: JSON.stringify({ op: "rate", bucket: bucket, windowSeconds: 3600, limit: RATE_MAX }),
      signal: AbortSignal.timeout(800),
    });
    if (!res.ok) return null;
    const data = (await res.json()) as { ok?: boolean; allowed?: boolean };
    if (!data || !data.ok) return null;
    return data.allowed === false ? "deny" : "allow";
  } catch (err) {
    console.warn("[submit] 远端限流不可用，退回进程内计数:", err instanceof Error ? err.message : err);
    return null;
  }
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

/** 读取请求体并硬截断：Content-Length 可缺失（chunked），不能只信它 */
async function readBodyLimited(req: NextRequest, limit: number): Promise<string | null> {
  const reader = req.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let size = 0;
  let out = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > limit) {
      try { await reader.cancel(); } catch { /* ignore */ }
      return null;
    }
    out += decoder.decode(value, { stream: true });
  }
  out += decoder.decode();
  return out;
}

export async function POST(req: NextRequest) {
  const contentLength = Number(req.headers.get("content-length") ?? 0);
  if (contentLength > 16_384) return NextResponse.json({ error: "请求体过大" }, { status: 413 });
  const contentType = req.headers.get("content-type")?.split(";", 1)[0]?.trim().toLowerCase();
  if (contentType !== "application/json") return NextResponse.json({ error: "请使用 application/json" }, { status: 415 });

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
    const raw = await readBodyLimited(req, 16_384);
    if (raw === null) return NextResponse.json({ error: "请求体过大" }, { status: 413 });
    body = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "invalid json" }, { status: 400 });
  }

  const parsed = parseSubmission(body);
  if (!parsed.ok) return NextResponse.json({ error: parsed.error }, { status: 400 });

  // 限流放在校验之后：只有「合法提交」才消耗额度，坏请求不再牵连同出口 IP 的其他人
  const ip = clientIp(req);
  const verdict = await remoteRate("submit:" + ip);
  if (verdict === "deny" || (verdict === null && rateLimited(ip))) {
    return NextResponse.json(
      { error: "提交过于频繁，请稍后再试" },
      { status: 429, headers: { "Retry-After": "600" } }
    );
  }
  recordLocalHit(ip);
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

  // 线索落库（失败不影响提交）：容器内没有 PG 直连权限，交给 api-lead 云函数写入 leads 表
  void pushLead({ brandName, phone, email, industry, jobId: id, officialSite });

  return NextResponse.json({ jobId: id });
}

/** 把本次提交的关键联系信息推送到 CloudBase 云函数（异步、失败只记日志） */
async function pushLead(payload: Record<string, unknown>): Promise<void> {
  const url = process.env.LEAD_INGEST_URL;
  const secret = process.env.LEAD_INGEST_SECRET;
  if (!url || !secret) {
    console.warn("[submit] LEAD_INGEST_URL/SECRET 未配置，跳过线索落库");
    return;
  }
  try {
    const res = await fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-ingest-secret": secret },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(3000),
    });
    if (!res.ok) {
      console.error("[submit] lead ingest 失败:", res.status, (await res.text()).slice(0, 300));
    }
  } catch (err) {
    console.error("[submit] lead ingest 异常:", err instanceof Error ? err.message : err);
  }
}
