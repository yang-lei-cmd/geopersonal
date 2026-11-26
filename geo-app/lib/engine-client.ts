// ============================================================
// 引擎调用客户端（OpenAI 兼容 /chat/completions）
//
// 为什么单独一层：R=10 采样需要「可重复、可截断、错误可归类」的调用，
// 而错误码要能进 SampleCell.errorCode 落盘（失败必须留痕，不能从分母里消失）。
//
// 硬约束：
//  - 上游错误正文一律不读、不记（可能回显 Authorization 或 prompt）
//  - 超时用 AbortSignal，覆盖整个响应体读取
//  - 只返回 code，不返回原始报文
//  - 出网前必须过 lib/egress.ts 的白名单：GEO_ENGINE_CONFIG 能填任意 base，
//    静态文本检查看不见这种「配置级接进来的第三方」，只有运行期校验拦得住
// ============================================================

import { assertEgressAllowed } from "./egress";

export type ChatErrorCode =
  | "timeout"
  | "network"
  | "http_401"
  | "http_403"
  | "http_429"
  | "http_5xx"
  | "http_other"
  | "parse"
  | "empty"
  /** 出网被白名单拒绝（base 不是 AI 平台直连） */
  | "egress"
  /** 上游业务错误（HTTP 200 但业务码非成功、缺少必要字段） */
  | "upstream";

export interface ChatResult {
  ok: boolean;
  answer: string;
  /** 失败分类；ok=true 时为空 */
  errorCode?: ChatErrorCode;
  /** 上游 HTTP 状态码（网络异常/超时时无） */
  status?: number;
  durationMs: number;
  /**
   * 本次回答的引用来源 URL（去重前）。
   * 直连纯生成通常为空（最多是正文里自带的链接）；带检索的通道由检索结果单独回传，
   * 因为正文里只有 [citation:n] 标记，靠正文抽 URL 会得到空集合，
   * 让「引用域名 Jaccard」永远是 null，闸口就等于没做。
   */
  sources?: string[];
}

export interface ChatOptions {
  base: string;
  model: string;
  key: string;
  question: string;
  temperature?: number;
  maxTokens?: number;
  timeoutMs?: number;
  /** 外部取消（预算耗尽 / 客户端断开）；优先级高于内部超时 */
  signal?: AbortSignal;
}

const DEFAULT_TIMEOUT_MS = 30_000;

function classifyHttp(status: number): ChatErrorCode {
  if (status === 401) return "http_401";
  if (status === 403) return "http_403";
  if (status === 429) return "http_429";
  if (status >= 500) return "http_5xx";
  return "http_other";
}

export async function callChat(opts: ChatOptions): Promise<ChatResult> {
  const started = Date.now();
  const timeoutMs = opts.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const timeoutSignal = AbortSignal.timeout(timeoutMs);
  const signal = opts.signal ? AbortSignal.any([opts.signal, timeoutSignal]) : timeoutSignal;

  // 出网闸门：不在白名单就当场失败，不把客户问题发出去
  let target: string;
  try {
    target = assertEgressAllowed(`${opts.base.replace(/\/+$/, "")}/chat/completions`, "AI 引擎直连").toString();
  } catch {
    return { ok: false, answer: "", errorCode: "egress", durationMs: Date.now() - started };
  }

  let res: Response;
  try {
    res = await fetch(target, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${opts.key}`,
      },
      body: JSON.stringify({
        model: opts.model,
        messages: [{ role: "user", content: opts.question }],
        temperature: opts.temperature ?? 0.2,
        ...(opts.maxTokens ? { max_tokens: opts.maxTokens } : {}),
      }),
      signal,
    });
  } catch (err) {
    const name = err instanceof Error ? err.name : "";
    const aborted = name === "TimeoutError" || name === "AbortError";
    return {
      ok: false,
      answer: "",
      errorCode: aborted ? "timeout" : "network",
      durationMs: Date.now() - started,
    };
  }

  if (!res.ok) {
    // 不读正文：状态码足够定位，正文可能回显密钥
    try { await res.body?.cancel(); } catch { /* ignore */ }
    return {
      ok: false,
      answer: "",
      errorCode: classifyHttp(res.status),
      status: res.status,
      durationMs: Date.now() - started,
    };
  }

  let answer = "";
  try {
    const data = (await res.json()) as { choices?: { message?: { content?: string } }[] };
    answer = data.choices?.[0]?.message?.content ?? "";
  } catch {
    return { ok: false, answer: "", errorCode: "parse", status: res.status, durationMs: Date.now() - started };
  }

  if (!answer.trim()) {
    return { ok: false, answer: "", errorCode: "empty", status: res.status, durationMs: Date.now() - started };
  }

  return { ok: true, answer, status: res.status, durationMs: Date.now() - started };
}
