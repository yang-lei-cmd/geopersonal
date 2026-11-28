// ============================================================
// 滑动窗口限流（进程内内存）
//
// 为什么不用 Redis：这套系统是单机部署（store.ts 也是单文件），
// 引入 Redis 只为了限流，等于给一个演示系统加一个必须维护的中间件。
// 代价写清楚：**多实例部署时每个实例各算各的**，实际额度 = 实例数 × max。
// 单机够用，不假装它能水平扩展。
//
// 为什么是滑动窗口而不是固定窗口：固定窗口在边界处会放过 2 倍流量
// （59 分一次、01 分一次，两分钟两次都合法）。滑动窗口没有这个漏洞。
// ============================================================

type Timestamps = number[];

/** key → 命中时间戳（升序） */
const buckets = new Map<string, Timestamps>();

/** 超过这个数量的 key 就清一次，避免长期运行后 Map 无限增长 */
const MAX_KEYS = 5000;

export interface LimitResult {
  ok: boolean;
  /** 本窗口还剩几次 */
  remaining: number;
  /** 被拦时，多久后可以再试（毫秒） */
  retryAfterMs: number;
}

function prune(list: Timestamps, windowMs: number, now: number): Timestamps {
  const cutoff = now - windowMs;
  let index = 0;
  while (index < list.length && list[index] <= cutoff) index += 1;
  return index === 0 ? list : list.slice(index);
}

function sweep(now: number): void {
  if (buckets.size < MAX_KEYS) return;
  for (const [key, list] of buckets) {
    // 超过一天没动静的桶直接丢掉
    const last = list[list.length - 1] ?? 0;
    if (now - last > 24 * 60 * 60 * 1000) buckets.delete(key);
  }
}

/**
 * 记一次命中并判定是否超限。
 * @param key 维度（如 `ip:1.2.3.4` 或 `global`）
 */
export function hit(key: string, windowMs: number, max: number, now: number = Date.now()): LimitResult {
  sweep(now);
  const list = prune(buckets.get(key) ?? [], windowMs, now);

  if (list.length >= max) {
    const oldest = list[0] ?? now;
    return { ok: false, remaining: 0, retryAfterMs: Math.max(0, oldest + windowMs - now) };
  }

  list.push(now);
  buckets.set(key, list);
  return { ok: true, remaining: Math.max(0, max - list.length), retryAfterMs: 0 };
}

/** 只看不记（用于展示「你还能跑几次」） */
export function peek(key: string, windowMs: number, max: number, now: number = Date.now()): LimitResult {
  const list = prune(buckets.get(key) ?? [], windowMs, now);
  if (list.length >= max) {
    const oldest = list[0] ?? now;
    return { ok: false, remaining: 0, retryAfterMs: Math.max(0, oldest + windowMs - now) };
  }
  return { ok: true, remaining: max - list.length, retryAfterMs: 0 };
}

/** 测试用：清空所有窗口 */
export function resetLimits(): void {
  buckets.clear();
}

/**
 * 从请求头取客户端 IP。
 *
 * 信任边界（重要）：
 *   1) 优先 `x-real-ip`：这是反向代理/网关**注入**的头，客户端改不动（CloudBase 会写它）。
 *   2) 退化到 `X-Forwarded-For` 时取**最后一段**，不是第一段。
 *      XFF 的标准语义是「client, proxy1, proxy2」——代理把真实来源**追加在末尾**；
 *      第一段恰是客户端自己填的，取它等于让调用方随便改自己的限流桶
 *      （实测：换一个伪造 XFF 就重置单 IP 额度）。
 *   3) 两个都没有 → "unknown"（所有直连请求共享一个桶：宁可误伤，
 *      也不让「取不到 IP 就无限用」）。
 *
 * 剩余风险：若平台既不注入 x-real-ip、又把客户端 XFF 原样透传，仍可伪造。
 * 因此**不能只靠单 IP 桶**：全局桶（全站日额度）与 admin 登录的全局限额必须同时存在，
 * 让伪造 IP 只能「换一个桶」而不能「无限用」。
 */
export function clientIp(headers: Headers): string {
  const real = headers.get("x-real-ip")?.trim();
  if (real) return real;

  const forwarded = headers.get("x-forwarded-for");
  if (forwarded) {
    const parts = forwarded
      .split(",")
      .map((value) => value.trim())
      .filter(Boolean);
    const last = parts[parts.length - 1];
    if (last) return last;
  }
  return "unknown";
}
