// ============================================================
// 出网白名单（运行期闸门）
//
// 产品口径：**只用 AI 平台直连**。这条口径只有写进代码才算数——写在文档里的人会忘，
// 写在配置里的会被下一个维护者改掉。
//
// 闸门守的是「实际要打的地址」，因此能拦住两类静态检查看不见的东西：
//   1) 有人把自定义 apiBase 配成第三方聚合服务（OpenAI 兼容接口到处都是）；
//   2) 有人新写一条 fetch，地址来自上游返回值而不是源码字面量。
//
// 放行三类：
//   - 7 家 AI 平台直连 base
//   - 本机回环（不出网）
//   - RFC 6761/2606 保留域（*.test / *.invalid / *.localhost / example.com…，标准上不可解析，
//     只用于测试与文档示例，不可能代表某家真实第三方）
//
// 其余一律 EgressBlockedError。宁可这次调用失败被记成「未测」，
// 也不偷偷把客户的问题发给一个我们没承诺过的第三方。
// ============================================================

/** 7 家 AI 平台的直连主机（与 lib/engines.ts 的 defaultBase 一一对应） */
export const AI_EGRESS_HOSTS: readonly string[] = [
  "api.deepseek.com",
  "dashscope.aliyuncs.com",
  "ark.cn-beijing.volces.com",
  "api.moonshot.cn",
  "open.bigmodel.cn",
  "qianfan.baidubce.com",
  "hunyuan.tencentcloudapi.com",
];

/** 本机回环：不出网 */
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "localhost", "::1", "[::1]", "0.0.0.0"]);

/** 保留域：不可解析 / 专供示例 */
const RESERVED_HOSTS = new Set(["example.com", "example.net", "example.org"]);
const RESERVED_SUFFIXES = [".test", ".invalid", ".example", ".localhost"];

/** 出网被拒。带 code 是为了让上层能把它记成 egress 而不是笼统的「失败」。 */
export class EgressBlockedError extends Error {
  readonly code = "EGRESS_BLOCKED" as const;
  readonly host: string;
  constructor(host: string, purpose: string) {
    super(`出网被拒：${host} 不在 AI 平台直连白名单（${purpose}）`);
    this.name = "EgressBlockedError";
    this.host = host;
  }
}

/** @param host 主机名（不含协议与端口） */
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
 * @returns 解析后的 URL（调用方通常只需要 origin 或 toString()）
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

// ============================================================
// 基础设施出网（第二类白名单）
//
// 持久化中转（云函数 geo-persist）不是「AI 平台直连」，不能混进上面那张表：
// 一旦混进去，等于宣称「我们只和这几家 AI 平台通信」这句话不再成立。
//
// 这一类的放行范围更窄：**只认 GEO_PERSIST_URL 自己的 host**。
// 地址来自环境变量，未配置时不放行任何主机（而不是放行全部）。
// ============================================================

/** 基础设施出网被拒。与 AI 白名单分开报，避免日志里两类错误混在一起。 */
export class InfraEgressBlockedError extends EgressBlockedError {
  constructor(host: string, purpose: string) {
    super(host, purpose);
    this.name = "InfraEgressBlockedError";
    // 覆盖父类消息：这里不是「AI 平台白名单」的问题
    (this as { message: string }).message =
      `出网被拒：${host} 不是配置的基础设施主机（${purpose}）`;
  }
}

/** 当前配置的基础设施主机（取自 GEO_PERSIST_URL）；未配置或非法时返回 null */
export function infraEgressHost(): string | null {
  const raw = (process.env.GEO_PERSIST_URL || "").trim();
  if (!raw) return null;
  try {
    return new URL(raw).hostname.toLowerCase();
  } catch {
    return null;
  }
}

/**
 * 校验基础设施出网 URL。只允许 http/https，且 host 必须等于 GEO_PERSIST_URL 的 host。
 * 未配置 GEO_PERSIST_URL 时一律拒绝——默认关闭，不是默认放行。
 */
export function assertInfraEgressAllowed(rawUrl: string, purpose: string): URL {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new InfraEgressBlockedError(String(rawUrl).slice(0, 80), purpose);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new InfraEgressBlockedError(`${url.protocol}//${url.hostname}`, purpose);
  }
  const allowed = infraEgressHost();
  if (!allowed || url.hostname.toLowerCase() !== allowed) {
    throw new InfraEgressBlockedError(url.hostname, purpose);
  }
  return url;
}
