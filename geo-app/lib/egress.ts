// ============================================================
// 出网白名单（运行期闸门）
//
// 产品口径（用户定调）：「只用直接 API，只用 AI 平台数据」。
// 这条口径靠两层守住：
//   1) 静态闸门 scripts/check-egress.mjs —— 源码里出现白名单以外的 URL 字面量就报错；
//   2) 本文件 —— 发请求前校验**实际要打的地址**，拦住「配置项把第三方接进来」这条路
//      （GEO_ENGINE_CONFIG 可以填任意 OpenAI 兼容 base，静态文本检查看不见）。
//
// 放行范围只有三类：
//   - AI 平台直连 base（下面 5 个，与 lib/geo-scanner.ts 的 ENGINE_DEFAULTS 一致）
//   - 本机回环（127.0.0.1 / localhost / ::1）—— 不出网，只打本机服务
//   - RFC 6761/2606 保留域（*.test / *.invalid / *.localhost / example.com…）—— 标准规定不可解析，
//     只用于测试与文档示例，不可能是某家真实第三方
// 其它一律 EgressBlockedError：宁可这次调用失败被记成「未测」，也不偷偷把客户问题发给第三方。
// ============================================================

/** AI 平台直连 base 的主机名（与 ENGINE_DEFAULTS 的 5 家一一对应） */
export const AI_EGRESS_HOSTS: readonly string[] = [
  "api.deepseek.com",
  "dashscope.aliyuncs.com",
  "ark.cn-beijing.volces.com",
  "api.moonshot.cn",
  "open.bigmodel.cn",
];

/** 本机回环：不打外网，允许（本地引擎 / 本地代理调试） */
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]", "0.0.0.0"]);

/**
 * 保留域（RFC 6761 测试域 + RFC 2606 文档域）：
 *   .test / .invalid / .localhost 按标准不可解析，example.com 等专供文档示例，
 *   都不可能落到某家真实第三方手里；测试与本地桩全靠它们，所以与 scripts/check-egress.mjs 同一口径放行。
 */
const RESERVED_HOSTS = new Set(["example.com", "example.net", "example.org"]);
const RESERVED_SUFFIXES = [".test", ".invalid", ".example", ".localhost"];

/** 出网被拒。继承 Error 以便调用方按 code 分类记进 SampleCell.errorCode。 */
export class EgressBlockedError extends Error {
  readonly code = "EGRESS_BLOCKED" as const;
  readonly host: string;
  constructor(host: string, purpose: string) {
    super(`出网被拒：${host} 不在 AI 平台直连白名单（${purpose}）`);
    this.name = "EgressBlockedError";
    this.host = host;
  }
}

/** 主机名是否在放行范围内（不含协议、不含端口） */
export function isAllowedEgressHost(host: string): boolean {
  const h = host.trim().toLowerCase();
  if (!h) return false;
  if (LOOPBACK_HOSTS.has(h)) return true;
  if (RESERVED_HOSTS.has(h)) return true;
  if (RESERVED_SUFFIXES.some((suffix) => h.endsWith(suffix))) return true;
  return AI_EGRESS_HOSTS.includes(h);
}

/**
 * 校验一个完整 URL 是否允许出网；不允许直接抛错。
 *
 * @returns 解析后的 URL（调用方通常只需要它的 origin）
 * @throws EgressBlockedError 非 http(s)、无法解析、或主机不在白名单
 */
export function assertEgressAllowed(rawUrl: string, purpose: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new EgressBlockedError(String(rawUrl).slice(0, 80), purpose);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new EgressBlockedError(`${url.protocol}//${url.hostname}`, purpose);
  }
  if (!isAllowedEgressHost(url.hostname)) {
    throw new EgressBlockedError(url.hostname, purpose);
  }
  return url;
}
