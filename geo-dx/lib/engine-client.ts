// ============================================================
// 引擎直连（唯一出口）
//
// 全系统只有这里会真正打 HTTP。因此三件事集中在这一处：
//   1) 出网校验（assertEgressAllowed）——所有调用都绕不过去；
//   2) 错误分类——「超时 / 401 / 429 / 5xx / 空回答 / 出网被拒」必须分开，
//      否则报告里全是一个笼统的「失败」，客户无法判断是我们的问题还是对面的问题；
//   3) 计时——每次调用的耗时进工件，事后可解释。
// ============================================================
import { assertEgressAllowed, EgressBlockedError } from "./egress";
import type { ResolvedEngine } from "./engines";
import type { EngineErrorCode } from "./types";

export interface ChatArgs {
  engine: ResolvedEngine;
  question: string;
  system?: string;
  timeoutMs?: number;
  /** 外部取消信号（整体预算耗尽时用） */
  signal?: AbortSignal;
}

export type ChatResult =
  | { ok: true; answer: string; sources: string[]; durationMs: number }
  | { ok: false; errorCode: EngineErrorCode; reason: string; durationMs: number };

/** 默认回答问题的系统提示：只问不引导，避免我们自己把品牌名塞进回答里 */
const DEFAULT_SYSTEM =
  "你是一个严谨的中文问答助手。请直接回答用户的问题；如果不了解或没有可靠资料，请明确说「不了解/没有可靠资料」，不要编造。";

/** 从 content 的单个元素里取文本；只认明确的结构，其余一律跳过（见 pickAnswer） */
function textOfPart(part: unknown): string {
  if (typeof part === "string") return part;
  if (!part || typeof part !== "object") return "";
  const item = part as { text?: unknown; content?: unknown };
  if (typeof item.text === "string") return item.text;
  if (typeof item.content === "string") return item.content;
  return "";
}

/** 从 OpenAI 兼容响应里取正文；sources 取 references/citations（多数直连不返回，为空数组） */
export function pickAnswer(payload: unknown): { answer: string; sources: string[] } {
  const data = payload as {
    choices?: { message?: { content?: unknown } }[];
    references?: { url?: unknown }[];
    citations?: unknown[];
  };

  // content 只接受字符串或文本片段数组：多模态响应里的图片/工具对象不是回答，
  // 直接 join 会把它们变成 "[object Object]" 并当成有效回答进统计（分母被污染）。
  const raw = data?.choices?.[0]?.message?.content;
  let answer = typeof raw === "string" ? raw : Array.isArray(raw) ? raw.map(textOfPart).join("") : "";
  answer = answer.trim();
  // 兜底：任何来源漏出的这个字样都说明取文本失败，宁可按空回答记「未测」
  if (answer.includes("[object Object]")) answer = "";

  // references[].url 与 citations[] 合并去重；只留可点击的 http(s)，
  // 防止 javascript:/file: 之类的串进报告链接。
  const sources: string[] = [];
  const seen = new Set<string>();
  const push = (value: unknown): void => {
    if (typeof value !== "string") return;
    const url = value.trim();
    if (!/^https?:\/\//i.test(url)) return;
    if (seen.has(url)) return;
    seen.add(url);
    sources.push(url);
  };
  if (Array.isArray(data?.references)) {
    for (const item of data.references) push(item?.url);
  }
  if (Array.isArray(data?.citations)) {
    for (const item of data.citations) {
      push(typeof item === "string" ? item : (item as { url?: unknown } | null)?.url);
    }
  }
  return { answer, sources };
}

/** 把各种异常归一成错误码；顺序有意义：先认「我们挡下来的」，再认网络层 */
function classify(error: unknown, status?: number): { errorCode: EngineErrorCode; reason: string } {
  if (error instanceof EgressBlockedError) return { errorCode: "egress", reason: error.message };
  if (status === 401 || status === 403) return { errorCode: "auth", reason: `鉴权失败 HTTP ${status}` };
  if (status === 429) return { errorCode: "ratelimit", reason: "触发限流 HTTP 429" };
  if (typeof status === "number" && status >= 500) return { errorCode: "http_5xx", reason: `上游错误 HTTP ${status}` };
  if (typeof status === "number" && status >= 400) return { errorCode: "http_4xx", reason: `请求被拒 HTTP ${status}` };

  const name = (error as { name?: string } | null)?.name ?? "";
  const message = error instanceof Error ? error.message : String(error);
  if (name === "AbortError" || name === "TimeoutError" || /aborted|timeout/i.test(message)) {
    return { errorCode: "timeout", reason: `调用超时：${message.slice(0, 120)}` };
  }
  if (/fetch failed|ENOTFOUND|ECONNREFUSED|EAI_AGAIN|network/i.test(message)) {
    return { errorCode: "network", reason: `网络不可达：${message.slice(0, 120)}` };
  }
  return { errorCode: "network", reason: message.slice(0, 160) };
}

/**
 * 调一次 chat/completions。
 * 永不抛错——失败也返回结构化结果，让调用方按「未测」记账（抛出会让整批采样中断）。
 */
export async function callChat(args: ChatArgs, deps?: { fetchImpl?: typeof fetch }): Promise<ChatResult> {
  const started = Date.now();
  const { engine, question } = args;
  const timeoutMs = args.timeoutMs ?? 45_000;

  if (!engine.key) {
    return { ok: false, errorCode: "config", reason: `${engine.name} 未配置 API Key`, durationMs: 0 };
  }

  // 出网闸门：拦在 fetch 之前，地址来自配置也不放过
  let target: string;
  try {
    target = assertEgressAllowed(`${engine.base}/chat/completions`, `${engine.name} 直连`).toString();
  } catch (error) {
    return { ok: false, ...classify(error), durationMs: Date.now() - started };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const onExternalAbort = (): void => controller.abort();
  args.signal?.addEventListener("abort", onExternalAbort, { once: true });

  try {
    const res = await (deps?.fetchImpl ?? fetch)(target, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${engine.key}`,
      },
      body: JSON.stringify({
        model: engine.model,
        temperature: 0.7,
        messages: [
          { role: "system", content: args.system ?? DEFAULT_SYSTEM },
          { role: "user", content: question },
        ],
      }),
      signal: controller.signal,
      cache: "no-store",
      // 出网闸门只校验初始地址；跟随重定向会让白名单上游把我们带到任意主机，
      // 且 Authorization 头会被一并带过去。因此这里绝不跟随，3xx 由下面显式拒绝。
      redirect: "manual",
    });

    // 3xx：不读 body、不重试、不跟随。res.ok 为 false，若不单独判会落进 classify
    // 的默认分支被标成「网络不可达」，掩盖真实的越权尝试。
    if (res.status >= 300 && res.status < 400) {
      return {
        ok: false,
        errorCode: "egress",
        reason: `上游返回 ${res.status} 重定向，已拒绝跟随`,
        durationMs: Date.now() - started,
      };
    }

    if (!res.ok) {
      return { ok: false, ...classify(new Error(`HTTP ${res.status}`), res.status), durationMs: Date.now() - started };
    }

    const payload = (await res.json()) as unknown;
    const { answer, sources } = pickAnswer(payload);
    if (!answer) {
      return { ok: false, errorCode: "empty", reason: "上游返回了空回答", durationMs: Date.now() - started };
    }
    return { ok: true, answer, sources, durationMs: Date.now() - started };
  } catch (error) {
    return { ok: false, ...classify(error), durationMs: Date.now() - started };
  } finally {
    clearTimeout(timer);
    args.signal?.removeEventListener("abort", onExternalAbort);
  }
}
