// ============================================================
// 内容平台数据代理的最小客户端（默认停用，代码保留）
//
// 产品口径（用户定调 2026-11）：「只用直接 API，只用 AI 平台数据」。
// 红狐代理这条线（8 个内容平台的语料、行业基线、联网检索）不再参与交付，
// 但**不物理删除** —— 需要时把 GEO_ENABLE_REDFOX 置 1 即可恢复，回滚成本为零。
//
// 因此这里是整条线的唯一闸门：
//   - 未开启时 redfoxFetch 直接 reject（RedfoxDisabledError），不发出任何请求；
//   - 调用方原有的 try/catch 会把失败降级成「本次不可用」，不会把主流程拖死；
//   - 静态侧还有 scripts/check-egress.mjs 守源码里的 URL 字面量。
// ============================================================

/** 红狐代理这条线是否开启；默认关（只有显式 GEO_ENABLE_REDFOX=1 才开） */
export function redfoxEnabled(): boolean {
  return process.env.GEO_ENABLE_REDFOX === "1";
}

/** 代理已停用时的错误；调用方按普通失败降级处理即可 */
export class RedfoxDisabledError extends Error {
  readonly code = "REDFOX_DISABLED" as const;
  constructor() {
    super("内容平台数据代理已停用（GEO_ENABLE_REDFOX 未开启），本次不取平台语料");
    this.name = "RedfoxDisabledError";
  }
}

export function redfoxFetch(path: string, init: RequestInit = {}): Promise<Response> {
  if (!redfoxEnabled()) return Promise.reject(new RedfoxDisabledError());
  const base = process.env.REDFOX_PROXY_URL ?? "http://127.0.0.1:3300";
  const token = process.env.REDFOX_PROXY_TOKEN;
  return fetch(`${base}${path}`, {
    ...init,
    headers: { ...(init.headers as Record<string, string> | undefined), ...(token ? { "x-proxy-token": token } : {}) },
    cache: "no-store",
  });
}
