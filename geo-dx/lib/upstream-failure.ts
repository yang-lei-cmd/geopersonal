// ============================================================
// 「云端取不到」的统一话术（三处 API 共用）
//
// 为什么要单独一个文件：result / status / lead 三处都要把 fetchJobResult 的失败
// 翻译成 HTTP 响应；各写一份的结果是下次只改一处、另一处继续用旧口径
// （本项目已经踩过：status 的 503 一度漏了 Retry-After）。
//
// 三种失败的性质完全不同，不能一律说「稍后重试」：
//   config    —— 服务端持久化配置有误（出网白名单/地址），重试一万次也不会好
//   shape     —— 云端回了结构不完整的作业，同样不会自愈
//   transport —— 网络/超时/5xx，值得重试
// 对客户/调用方给出诚实的 retryable，是我们这一轮一直在守的纪律。
// ============================================================
import type { FetchJobResult } from "./persist";

/** fetchJobResult 的失败分支（用它保证不遗漏新增的 reason） */
export type UpstreamFailureReason = Extract<FetchJobResult, { kind: "error" }>["reason"];

export interface UpstreamFailure {
  status: number;
  body: Record<string, unknown>;
  headers: Record<string, string>;
}

/**
 * @param reason 失败原因
 * @param subject 面向用户的称呼（"报告" / "作业状态" / "这份报告"）
 */
export function describeUpstreamFailure(
  reason: UpstreamFailureReason,
  subject = "报告",
): UpstreamFailure {
  const noStore = { "Cache-Control": "no-store" };

  if (reason === "config") {
    return {
      status: 500,
      body: {
        error: `服务端的归档配置有误，${subject}暂时取不到（已记录，不需要反复重试）`,
        code: "UPSTREAM_MISCONFIGURED",
        retryable: false,
      },
      headers: noStore,
    };
  }

  if (reason === "shape") {
    return {
      status: 502,
      body: {
        error: `${subject}归档读不出来（数据不完整），请把作业号发给顾问`,
        code: "UPSTREAM_BAD_PAYLOAD",
        retryable: false,
      },
      headers: noStore,
    };
  }

  return {
    status: 503,
    body: {
      error: `${subject}暂时取不到，请稍后重试`,
      code: "UPSTREAM_UNAVAILABLE",
      retryable: true,
    },
    headers: { ...noStore, "Retry-After": "5" },
  };
}
