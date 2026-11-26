// ============================================================
// 红狐本地代理：把 redfox.hk 的分平台搜索接口包成本地 REST 端点
// geo-app 的 live 来源分布通过 http://127.0.0.1:3300 调用
//
// 2026-11 修复轮（依据代码审查 + MCP 工具实测校准）：
//  - 平台表只保留「真的有端点」的平台；知乎/官网当前红狐没有端点，
//    直接移除而不是恒返回 0（恒 0 会让用户误读成「这些平台零声量」）
//  - 微博改用实测可用的 /story/api/weibo/ability/searchWork（该接口无 total，
//    只能取样本条数，标记 sampled）
//  - 业务错误码判别：200/2000 成功、3108 限流重试、3201 积分不足熔断、
//    其余记 error；三种状态不再一律压成 0
//  - 权重改为 log1p 归一（跨平台 total 不可比，直接 total/Σtotal 测的是
//    平台语料库体积，不是品牌声量）；行业基线词见 industries.json，
//    有基线时按平台内密度（品牌量/基线量）归一，基线量 24h 缓存
//  - 平台并发受控（默认 3），不再 7 平台串行 × 15s 拖到 110s
//  - 缓存 key 归一化 + LRU + 负缓存 + single-flight
//  - 外层 try/catch + unhandledRejection 兜底，不再因为一个坏 URL 崩进程
//
// 运行：node server.mjs   （默认 3300，PORT 可覆盖）
// 凭据：redfox-proxy/.env 里 REDFOX_API_KEY=ak_xxx
// ============================================================
import http from "node:http";
import { readFileSync, statSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { readCount, classify, buildSourceRows, aggregateBaseline } from "./metrics.mjs";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

// ---- 载入 .env（极简解析，避免引依赖） ----
function loadDotEnv() {
  try {
    const txt = readFileSync(path.join(__dirname, ".env"), "utf8");
    for (const line of txt.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const m = trimmed.match(/^([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/);
      if (m && !process.env[m[1]]) {
        let v = m[2].trim();
        if (
          (v.startsWith('"') && v.endsWith('"')) ||
          (v.startsWith("'") && v.endsWith("'"))
        ) {
          v = v.slice(1, -1);
        }
        process.env[m[1]] = v;
      }
    }
  } catch {
    /* 没有 .env 就走系统环境变量 */
  }
}
loadDotEnv();

function boundedInt(name, fallback, min, max) {
  const value = Number(process.env[name] ?? fallback);
  if (!Number.isSafeInteger(value) || value < min || value > max) throw new Error(`${name} 必须是 ${min}–${max} 的整数`);
  return value;
}
const rawBase = new URL(process.env.REDFOX_BASE_URL ?? "https://redfox.hk");
if (rawBase.protocol !== "https:" && !["127.0.0.1", "localhost", "::1"].includes(rawBase.hostname)) throw new Error("REDFOX_BASE_URL 仅允许 HTTPS 或测试 loopback");
rawBase.username = ""; rawBase.password = ""; rawBase.search = ""; rawBase.hash = "";
const REDFOX_BASE = rawBase.origin;
const REDFOX_KEY = process.env.REDFOX_API_KEY ?? "";
const PORT = boundedInt("PORT", 3300, 1, 65535);
const PROXY_TOKEN = process.env.PROXY_TOKEN ?? process.env.REDFOX_PROXY_TOKEN ?? "";
const PLATFORM_TIMEOUT_MS = boundedInt("REDFOX_PLATFORM_TIMEOUT_MS", 9000, 100, 30000);
const CONCURRENCY = boundedInt("REDFOX_CONCURRENCY", 2, 1, 4);
/** 平台之间的最小发起间隔：红狐在突发并发下会误报 3107「API Key 无效」 */
const PLATFORM_GAP_MS = boundedInt("REDFOX_PLATFORM_GAP_MS", 500, 0, 5000);
const CACHE_TTL_MS = boundedInt("REDFOX_CACHE_TTL_MS", 600000, 1000, 86400000);
const NEGATIVE_TTL_MS = boundedInt("REDFOX_NEGATIVE_TTL_MS", 60000, 1000, 600000);
const CACHE_MAX = boundedInt("REDFOX_CACHE_MAX", 200, 1, 1000);
const QUOTA_COOLDOWN_MS = boundedInt("REDFOX_QUOTA_COOLDOWN_MS", 1800000, 1000, 86400000);
const SOURCE_BUDGET_MS = boundedInt("REDFOX_SOURCE_BUDGET_MS", 60000, 1000, 180000);
const MIN_BASELINE_MS = 8000;
/** 单个基线词至少要有的剩余预算，不够就不再追加下一个词 */
const MIN_BASELINE_TERM_MS = 8000;
const MAX_BODY_BYTES = boundedInt("REDFOX_MAX_BODY_BYTES", 1048576, 1024, 10485760);
const MAX_CONCURRENT_REQUESTS = boundedInt("REDFOX_MAX_CONCURRENT_REQUESTS", 4, 1, 20);
const REQUEST_RATE_MAX = boundedInt("REDFOX_REQUEST_RATE_MAX", 120, 1, 600);
/** 可选：平台基线词。配置后覆盖行业表，强制用这个词算密度，否则退 log1p */
const BASELINE_TERM = (process.env.REDFOX_BASELINE_TERM ?? "").trim();
/** 基线量缓存：同一个基线词 24 小时内只查一次（一个词 = 8 次额度） */
const BASELINE_TTL_MS = boundedInt("REDFOX_BASELINE_TTL_MS", 86400000, 1000, 604800000);
const INDUSTRIES_FILE = path.join(__dirname, "industries.json");

// ---- 红狐 AI 搜索（联网问答）端点表 ----
// 用途：给 geo-app 的第二条「AI 链路」提供回答，不需要另外买豆包/Kimi 的 key。
// 口径警示：这里是「联网搜索问答」，与自己直连引擎的「纯生成」不是同一种口径，
// 引用域名来自检索结果而非模型自发引用，报告必须标注，不能混着当成同一种能力。
const AI_ENGINES = {
  doubao: { submit: "/story/api/deepSearch/dbSubmit", result: "/story/api/deepSearch/dbResult" },
  deepseek: { submit: "/story/api/deepSearch/dsSubmit", result: "/story/api/deepSearch/dsResult" },
  kimi: { submit: "/story/api/kimi/submit", result: "/story/api/kimi/result" },
  qianwen: { submit: "/story/api/deepSearch/qwSubmit", result: "/story/api/deepSearch/qwResult" },
  yuanbao: { submit: "/story/api/deepSearch/ybSubmit", result: "/story/api/deepSearch/ybResult" },
  baidu: { submit: "/story/api/deepSearch/bdSubmit", result: "/story/api/deepSearch/bdResult" },
};
const AI_TIMEOUT_MS = boundedInt("REDFOX_AI_TIMEOUT_MS", 20000, 1000, 60000);

// ---- 行业基线词映射表（热加载：改 industries.json 不用重启） ----
const INDUSTRY_FALLBACK = {
  version: 1,
  defaultIndustry: "auto",
  industries: [{ id: "auto", name: "自动识别", baselineTerm: null }],
};

let industriesCache = { mtimeMs: -1, config: INDUSTRY_FALLBACK };

/** 读 industries.json，按 mtime 热加载；解析失败保留上一次可用配置 */
function loadIndustries() {
  try {
    const st = statSync(INDUSTRIES_FILE);
    if (st.mtimeMs === industriesCache.mtimeMs) return industriesCache.config;
    const parsed = JSON.parse(readFileSync(INDUSTRIES_FILE, "utf8"));
    if (!Array.isArray(parsed?.industries) || parsed.industries.length === 0) {
      throw new Error("industries 为空");
    }
    industriesCache = { mtimeMs: st.mtimeMs, config: parsed };
    console.log(
      `[redfox-proxy] industries.json 已加载：${parsed.industries.length} 个行业` +
        `（默认 ${parsed.defaultIndustry ?? "auto"}）`
    );
    return parsed;
  } catch (err) {
    if (industriesCache.mtimeMs >= 0) {
      console.warn(`[redfox-proxy] industries.json 读取失败，沿用上一版：${err?.message ?? err}`);
      return industriesCache.config;
    }
    console.warn(`[redfox-proxy] industries.json 不可用，行业匹配关闭：${err?.message ?? err}`);
    return INDUSTRY_FALLBACK;
  }
}

const normText = (s) => String(s ?? "").normalize("NFKC").replace(/\s+/g, "").toLowerCase();

/**
 * 把一个行业配置项归一成可用的基线词列表（多词取中位数用）。
 * baselineTerms 是主配置；只有 baselineTerm 的旧配置自动升级成单元素列表。
 */
function baselineTermsOf(entry) {
  const list = Array.isArray(entry?.baselineTerms) ? entry.baselineTerms : [];
  const cleaned = [];
  for (const t of list) {
    const s = String(t ?? "").trim();
    if (s && !cleaned.includes(s)) cleaned.push(s);
  }
  if (cleaned.length > 0) return cleaned;
  const single = String(entry?.baselineTerm ?? "").trim();
  return single ? [single] : [];
}

/**
 * 解析本次查询用哪个基线词。
 * 优先级：REDFOX_BASELINE_TERM（环境变量强制）> 显式 industry > 品牌名关键词自动匹配 > 无
 * 返回 { id, name, baselineTerm, baselineTerms, categoryTerm, matchedBy }
 */
function resolveIndustry(brand, industryParam) {
  const config = loadIndustries();
  const list = config.industries;
  const find = (id) => list.find((it) => normText(it.id) === normText(id));
  const shape = (it, base) => ({
    ...base,
    baselineTerm: it?.baselineTerm ?? null,
    baselineTerms: baselineTermsOf(it),
    categoryTerm: it?.categoryTerm ?? null,
  });

  if (BASELINE_TERM) {
    return {
      id: "env",
      name: `环境变量 ${BASELINE_TERM}`,
      baselineTerm: BASELINE_TERM,
      baselineTerms: [BASELINE_TERM],
      categoryTerm: null,
      matchedBy: "env",
    };
  }

  const wanted = String(industryParam ?? "").trim();
  if (wanted && normText(wanted) !== "auto") {
    const hit = find(wanted);
    if (hit) {
      return shape(hit, { id: hit.id, name: hit.name, matchedBy: "explicit" });
    }
    // 显式传了但没匹配上：不静默改成自动识别，明确告诉调用方
    return {
      id: wanted,
      name: wanted,
      baselineTerm: null,
      baselineTerms: [],
      categoryTerm: null,
      matchedBy: "unknown",
      unknownId: wanted,
    };
  }

  const b = normText(brand);
  if (b) {
    let best = null;
    for (const it of list) {
      if (it.id === "auto" || baselineTermsOf(it).length === 0) continue;
      for (const kw of it.keywords ?? []) {
        const k = normText(kw);
        if (k && k.length >= 3 && b.includes(k) && (!best || k.length > best.kwLen)) {
          best = { industry: it, kwLen: k.length };
        }
      }
    }
    if (best) {
      return shape(best.industry, { id: best.industry.id, name: best.industry.name, matchedBy: "keyword" });
    }
  }

  return {
    id: "auto",
    name: "未匹配到行业",
    baselineTerm: null,
    baselineTerms: [],
    categoryTerm: null,
    matchedBy: "none",
  };
}

/**
 * 每个平台：远端路径、请求体模板（各平台参数名不同，不能共用一套）、
 * 读数方式、是否只能取样本量。
 */
const PLATFORMS = [
  {
    name: "B站",
    path: "/story/api/bili/data/workSearch",
    build: (kw) => ({ keyword: kw, page: 1, page_size: 10, order: "time" }),
  },
  {
    name: "抖音",
    path: "/story/api/dy/data/searchWork",
    build: (kw) => ({ keyword: kw, page_num: 1, page_size: 10 }),
  },
  {
    name: "小红书",
    path: "/story/api/xhsUser/searchArticle",
    build: (kw) => ({ keyword: kw, offset: 0, sort_type: "_0" }),
  },
  {
    name: "公众号",
    path: "/story/api/gzhData/searchArticle",
    build: (kw) => ({ keyword: kw, offset: 0, sort_type: "_0" }),
  },
  {
    name: "快手",
    path: "/story/api/ksAllData/searchWork",
    build: (kw) => ({ keyword: kw, page: 1, size: 10, sort: "综合" }),
  },
  {
    name: "头条",
    path: "/story/api/toutiao/searchWork",
    build: (kw) => ({ keyword: kw, offset: 0 }),
  },
  {
    name: "视频号",
    path: "/story/api/sphAllData/searchWork",
    build: (kw) => ({ keyword: kw, page: 1, size: 10, sort: "综合" }),
  },
  {
    name: "微博",
    path: "/story/api/weibo/ability/searchWork",
    build: (kw) => ({
      searchType: 1,
      page: "1",
      keyword: kw,
      extParam: "",
      source: "",
    }),
    // 微博接口不返回 total，只能数样本条目 → 标记 sampled，权重口径不同
    sampled: true,
  },
];

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 3201 熔断：该平台在冷却期内不再请求，避免一整天白烧积分 */
const quotaBlockedUntil = new Map();

/**
 * 串行节流闸门：保证任意两次远端请求的「发起」至少间隔 PLATFORM_GAP_MS。
 * 红狐在突发并发下会返回 3107「API Key 无效」，与 key 真伪无关。
 */
let throttleGate = Promise.resolve();
function throttle() {
  const next = throttleGate.then(() => sleep(PLATFORM_GAP_MS));
  throttleGate = next.catch(() => {});
  return next;
}

export async function queryPlatform(p, keyword, attempt = 0, context = {}) {
  const blockedUntil = quotaBlockedUntil.get(p.name) ?? 0;
  if (Date.now() < blockedUntil) {
    return { name: p.name, status: "quota", total: 0 };
  }

  const remaining = () => context.deadline ? context.deadline - Date.now() : PLATFORM_TIMEOUT_MS;
  if (context.signal?.aborted || remaining() <= 0) return { name: p.name, status: "error", total: 0, code: 408 };
  await throttle();
  const controller = new AbortController();
  const onAbort = () => controller.abort();
  context.signal?.addEventListener("abort", onAbort, { once: true });
  const timeout = setTimeout(() => controller.abort(), Math.max(1, Math.min(PLATFORM_TIMEOUT_MS, remaining())));
  let res;
  try {
    res = await fetch(`${REDFOX_BASE}${p.path}`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        // 只发一个鉴权头：多头发送会被判为 3107「API Key 无效」
        "X-API-Key": REDFOX_KEY,
      },
      body: JSON.stringify(p.build(keyword)),
      signal: controller.signal,
      redirect: "error",
    });
  } catch (err) {
    console.log(`[redfox-proxy] ${p.name} 网络异常: ${err?.name ?? "Error"}`);
    return { name: p.name, status: "error", total: 0 };
  }

  if (!res.ok) {
    clearTimeout(timeout); context.signal?.removeEventListener("abort", onAbort);
    console.log(`[redfox-proxy] ${p.name} HTTP ${res.status}`);
    // 401/403 属配置问题，别当「没数据」
    return {
      name: p.name,
      status: res.status === 401 || res.status === 403 ? "config" : "error",
      total: 0,
      code: res.status,
    };
  }

  let data;
  try {
    const reader = res.body?.getReader();
    if (!reader) throw new Error("missing body");
    const chunks = []; let size = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_BODY_BYTES) { await reader.cancel(); throw new Error("body too large"); }
      chunks.push(value);
    }
    data = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch (err) {
    console.log(`[redfox-proxy] ${p.name} 响应解析失败: ${err?.message ?? err}`);
    return { name: p.name, status: "error", total: 0 };
  } finally {
    clearTimeout(timeout); context.signal?.removeEventListener("abort", onAbort);
  }

  const c = classify(data);
  console.log(`[redfox-proxy] ${p.name} code=${c.code} status=${c.status} total=${c.total ?? 0}`);

  if (c.status === "ratelimit" && attempt < 2) {
    await Promise.race([sleep(Math.min(5000 * (attempt + 1), Math.max(0, remaining()))), new Promise((resolve) => context.signal?.addEventListener("abort", resolve, { once: true }))]);
    return queryPlatform(p, keyword, attempt + 1, context);
  }
  if (c.status === "quota") {
    quotaBlockedUntil.set(p.name, Date.now() + QUOTA_COOLDOWN_MS);
    console.warn(`[redfox-proxy] ${p.name} 积分不足，熔断 ${Math.round(QUOTA_COOLDOWN_MS / 60000)} 分钟`);
  }
  return {
    name: p.name,
    status: c.status,
    total: c.total ?? 0,
    sampled: !!p.sampled,
    code: c.code,
  };
}

/** 受控并发执行，避免一次打满所有平台触发限流 */
async function runPool(tasks, limit) {
  const results = [];
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, tasks.length) }, async () => {
    while (cursor < tasks.length) {
      const i = cursor++;
      results[i] = await tasks[i]();
    }
  });
  await Promise.all(workers);
  return results;
}

/** 基线量缓存：同一个基线词 24h 内只查一次，N 个品牌摊薄 8 次额度 */
const baselineCache = new Map();
const baselineInflight = new Map();

async function getBaselineCounts(term, context) {
  const key = normText(term);
  const hit = baselineCache.get(key);
  if (hit && Date.now() - hit.ts < hit.ttl) {
    baselineCache.delete(key); baselineCache.set(key, hit);
    return { counts: hit.counts, cached: true };
  }
  baselineCache.delete(key);
  if (baselineInflight.has(key)) return { ...(await baselineInflight.get(key)), cached: true };
  const task = (async () => {
    const tasks = PLATFORMS.map((p) => async () => {
      const r = await queryPlatform(p, term, 0, context);
      return { name: p.name, total: r.total ?? 0, status: r.status };
    });
    const rows = await runPool(tasks, CONCURRENCY);
    const counts = new Map(rows.map((r) => [r.name, { value: r.total, status: r.status }]));
    // 有任一项失败时只短缓存，不能冻结 24h 后持续产生假密度。
    const ttl = rows.some((r) => !["ok", "empty"].includes(r.status)) ? NEGATIVE_TTL_MS : BASELINE_TTL_MS;
    baselineCache.set(key, { ts: Date.now(), ttl, counts });
    while (baselineCache.size > CACHE_MAX) baselineCache.delete(baselineCache.keys().next().value);
    return { counts, cached: false };
  })();
  baselineInflight.set(key, task);
  try { return await task; } finally { baselineInflight.delete(key); }
}

/**
 * 多基线词聚合：按词顺序取，每个词各自查 8 平台，最终逐平台取中位数。
 * 预算不够就少取几个词（termsUsed 少于 terms），绝不因为补词把请求拖到超时；
 * 单个词失败不进样本，全部词失败则整表退回 log1p（由 buildSourceRows 判定）。
 */
async function getBaselineAggregate(terms, context) {
  const deadline = context.deadline ?? Date.now() + SOURCE_BUDGET_MS;
  const results = [];
  const termsUsed = [];
  let allCached = true;
  for (const term of terms) {
    if (context.signal?.aborted) break;
    if (deadline - Date.now() < MIN_BASELINE_TERM_MS) break;
    const got = await getBaselineCounts(term, { signal: context.signal, deadline });
    if (!got.cached) allCached = false;
    const counts = {};
    for (const [name, v] of got.counts) {
      if (v.status === "ok" && Number.isSafeInteger(v.value) && v.value > 0) counts[name] = v.value;
    }
    results.push({ term, status: Object.keys(counts).length > 0 ? "ok" : "empty", counts });
    termsUsed.push(term);
  }
  const agg = aggregateBaseline(results);
  return {
    counts: agg.counts,
    coverage: agg.coverage,
    terms,
    termsUsed,
    termsOk: agg.termsOk,
    cached: allCached && termsUsed.length === terms.length && termsUsed.length > 0,
  };
}

async function realSources(brand, industryParam, context) {
  const industry = resolveIndustry(brand, industryParam);
  if (!REDFOX_KEY) return { sources: [], weightMode: "none", industry, usedReal: false, configured: false, shareAvailable: false };
  const started = Date.now();
  const totalDeadline = context.deadline ?? started + SOURCE_BUDGET_MS;
  const terms = Array.isArray(industry.baselineTerms) ? industry.baselineTerms : [];
  const needBaselines = terms.length > 0 && !context.signal?.aborted;
  // 基线是「取中位数」的前提，必须给它留够钱：每个词至少 MIN_BASELINE_TERM_MS。
  // 之前按 70/30 切预算，基线只拿到零头，实测 3 个词只跑完 1 个，中位数名存实亡。
  // 现在先给基线预留整块，主品牌在剩余预算内跑（主品牌 8 个平台的实测耗时远小于预留后的余额）。
  const baselineReserve = needBaselines ? terms.length * MIN_BASELINE_TERM_MS : 0;
  const mainDeadline = Math.max(started + MIN_BASELINE_MS, totalDeadline - baselineReserve);
  const base = brand.trim();
  const tasks = PLATFORMS.map((p) => () => queryPlatform(p, base, 0, { signal: context.signal, deadline: mainDeadline }));
  const raw = await runPool(tasks, CONCURRENCY);

  // 保留全部平台状态，绝不把失败平台静默删除或当作零命中。
  let baselineCached = false;
  let baselineSkipped = false;
  let baselineTermsUsed = [];
  const baselines = new Map();
  if (needBaselines) {
    const remaining = totalDeadline - Date.now();
    if (remaining >= MIN_BASELINE_MS) {
      const got = await getBaselineAggregate(terms, { signal: context.signal, deadline: totalDeadline });
      baselineCached = got.cached;
      baselineTermsUsed = got.termsUsed;
      for (const [name, value] of Object.entries(got.counts)) {
        baselines.set(name, { value, status: "ok", terms: got.coverage[name] ?? 1 });
      }
    } else {
      baselineSkipped = true;
    }
  }
  const enriched = raw.map((r) => ({
    ...r,
    baselineTotal: baselines.get(r.name)?.value ?? 0,
    baselineStatus: baselines.get(r.name)?.status,
  }));
  const result = buildSourceRows(enriched, industry);
  return {
    ...result,
    industry,
    usedReal: true,
    configured: true,
    baselineCached,
    baselineSkipped,
    baselineTerms: terms,
    baselineTermsUsed,
    budgetExceeded: !!context.signal?.aborted || Date.now() > totalDeadline,
    elapsedMs: Date.now() - started,
    baselineCoverage: [...baselines.values()].filter((v) => v.status === "ok" && v.value > 0).length,
  };
}

// ---- 缓存：LRU + 正/负 TTL + single-flight ----
const cache = new Map();
const inflight = new Map();

/** 归一化品牌名做缓存键：「小米汽车 」「XIAOMI」不会各自 miss */
function cacheKey(brand) {
  return brand.normalize("NFKC").replace(/\s+/g, "").toLowerCase();
}

function cacheGet(key) {
  const hit = cache.get(key);
  if (!hit) return null;
  if (Date.now() - hit.ts >= hit.ttl) {
    cache.delete(key);
    return null;
  }
  cache.delete(key);
  cache.set(key, hit);
  return hit;
}

function cacheSet(key, payload, ttl) {
  cache.set(key, { ts: Date.now(), ttl, payload });
  while (cache.size > CACHE_MAX) {
    const oldest = cache.keys().next().value;
    if (oldest === undefined) break;
    cache.delete(oldest);
  }
}

export async function getSources(brand, industryParam, context = {}) {
  if (!REDFOX_KEY) return realSources(brand, industryParam, context);
  // 缓存键必须带上行业与基线词组合：同一个品牌换行业/换词表 = 换基线 = 不同的 density 占比
  const effective = resolveIndustry(brand, industryParam);
  const termsKey = normText((effective.baselineTerms ?? []).join(","));
  const key = `${cacheKey(brand)}|${effective.id}|${termsKey}`;
  const hit = cacheGet(key);
  if (hit) return { ...hit.payload, cached: true };

  const running = inflight.get(key);
  if (running) return { ...(await running), cached: false };

  const task = (async () => {
    const payload = await realSources(brand, industryParam, context);
    return { ...payload, baselineCached: !!payload.baselineCached, baselineCoverage: payload.baselineCoverage ?? 0 };
  })();

  inflight.set(key, task);
  try {
    const payload = await task;
    // 没拿到任何平台数据 or 预算被截断 → 短 TTL 负缓存，避免把残缺结果冻结一整个缓存周期
    const healthy = payload.sources.some((s) => s.status === "ok" || s.status === "empty" || s.status === "sampled");
    cacheSet(key, payload, healthy && !payload.budgetExceeded ? CACHE_TTL_MS : NEGATIVE_TTL_MS);
    return { ...payload, cached: false };
  } finally {
    inflight.delete(key);
  }
}

// ---- HTTP ----
// ---- 红狐 AI 搜索转发 ----
/** 读 JSON body，带大小上限（不信任 Content-Length） */
async function readJsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_BODY_BYTES) throw new Error("body too large");
    chunks.push(chunk);
  }
  if (!chunks.length) return {};
  return JSON.parse(Buffer.concat(chunks).toString("utf8"));
}

/** 调一次红狐（只发一个鉴权头：多头发送会被判 3107） */
async function redfoxPost(pathname, body) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AI_TIMEOUT_MS);
  try {
    const res = await fetch(`${REDFOX_BASE}${pathname}`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-API-Key": REDFOX_KEY },
      body: JSON.stringify(body),
      signal: controller.signal,
      redirect: "error",
    });
    const text = await res.text();
    if (!res.ok) return { ok: false, status: res.status, body: null };
    let parsed = null;
    try { parsed = JSON.parse(text); } catch { return { ok: false, status: res.status, body: null }; }
    return { ok: true, status: res.status, body: parsed };
  } catch (err) {
    const aborted = err?.name === "AbortError" || err?.name === "TimeoutError";
    return { ok: false, status: aborted ? 408 : 0, body: null };
  } finally {
    clearTimeout(timer);
  }
}

/** 从上游回包里尽量取业务错误信息（不落盘，只回给调用方判定） */
function upstreamErrorOf(body) {
  if (!body || typeof body !== "object") return null;
  const code = body.code ?? body.codeNumber ?? body.status;
  const msg = body.msg ?? body.message ?? null;
  if (code === undefined || code === null) return null;
  const okCodes = new Set([0, 200, 2000, "0", "200", "2000"]);
  if (okCodes.has(code)) return null;
  return { code: String(code), msg: msg ? String(msg).slice(0, 120) : "" };
}

function pickAiEngine(name) {
  return Object.prototype.hasOwnProperty.call(AI_ENGINES, name) ? AI_ENGINES[name] : null;
}

function send(res, status, payload) {
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function authorized(req) {
  if (!PROXY_TOKEN) return true;
  const bearer = req.headers["authorization"];
  const token =
    (typeof bearer === "string" ? bearer.replace(/^Bearer\s+/i, "") : "") ||
    req.headers["x-proxy-token"] ||
    "";
  return token === PROXY_TOKEN;
}

const requestWindows = new Map();
let activeRequests = 0;
function requestAllowed(req) {
  const identity = req.socket.remoteAddress ?? "local";
  const now = Date.now();
  const history = (requestWindows.get(identity) ?? []).filter((t) => now - t < 60000);
  if (history.length >= REQUEST_RATE_MAX) return false;
  history.push(now); requestWindows.set(identity, history);
  if (requestWindows.size > 1000) for (const [key, values] of requestWindows) if (!values.length) requestWindows.delete(key);
  return true;
}

const server = http.createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", `http://127.0.0.1:${PORT}`);

    if (url.pathname === "/health") {
      const config = loadIndustries();
      return send(res, 200, {
        ok: true,
        ready: !!REDFOX_KEY,
        authRequired: !!PROXY_TOKEN,
        sourceBudgetMs: SOURCE_BUDGET_MS,
        platforms: PLATFORMS.map((p) => p.name),
        weightMode: BASELINE_TERM ? "density" : "log",
        industries: config.industries.length,
        defaultIndustry: config.defaultIndustry ?? "auto",
        baselineTermOverride: BASELINE_TERM || null,
      });
    }

    // 行业表：前端下拉用，单一事实来源是 industries.json
    if (url.pathname === "/industries" && req.method === "GET") {
      const config = loadIndustries();
      return send(res, 200, {
        version: config.version ?? 1,
        defaultIndustry: config.defaultIndustry ?? "auto",
        industries: config.industries.map((it) => ({
          id: it.id,
          name: it.name,
          baselineTerm: it.baselineTerm ?? null,
          baselineTerms: baselineTermsOf(it),
          categoryTerm: it.categoryTerm ?? null,
          description: it.description ?? null,
          keywordCount: Array.isArray(it.keywords) ? it.keywords.length : 0,
        })),
        baselineTermOverride: BASELINE_TERM || null,
      });
    }

    if (url.pathname === "/sources" && req.method === "GET") {
      if (!authorized(req)) return send(res, 401, { error: "unauthorized" });
      if (!requestAllowed(req)) return send(res, 429, { error: "rate limited" });
      if (activeRequests >= MAX_CONCURRENT_REQUESTS) return send(res, 429, { error: "proxy busy" });
      activeRequests++;
      res.once("close", () => { activeRequests = Math.max(0, activeRequests - 1); });

      const brand = (url.searchParams.get("brand") ?? "").trim();
      if (!brand) return send(res, 400, { error: "missing brand" });
      if (brand.length > 50) return send(res, 400, { error: "brand too long" });
      const industry = (url.searchParams.get("industry") ?? "").trim();
      if (industry.length > 40) return send(res, 400, { error: "industry too long" });

      const controller = new AbortController();
      const budget = setTimeout(() => controller.abort(), SOURCE_BUDGET_MS);
      req.once("aborted", () => controller.abort());
      req.once("close", () => { if (!req.readableEnded) controller.abort(); });
      res.once("close", () => { if (!res.writableEnded) controller.abort(); });
      try {
        const payload = await getSources(brand, industry, { signal: controller.signal, deadline: Date.now() + SOURCE_BUDGET_MS });
        // 预算耗尽也必须回包：客户端需要知道「哪些平台没跑完」，不能拿到一个悬空连接。
        if (res.destroyed || res.writableEnded) return;
        return send(res, 200, { brand, ...payload, budgetExceeded: controller.signal.aborted });
      } catch (err) {
        console.error("[redfox-proxy] /sources 失败:", err?.message ?? err);
        if (res.destroyed || res.writableEnded) return;
        return send(res, 504, { brand, error: "source budget exceeded or upstream failure", budgetExceeded: true });
      } finally { clearTimeout(budget); }
    }

    // ---- 红狐 AI 搜索：提交 ----
    if (url.pathname === "/ai/search" && req.method === "POST") {
      if (!authorized(req)) return send(res, 401, { error: "unauthorized" });
      if (!requestAllowed(req)) return send(res, 429, { error: "rate limited" });
      if (!REDFOX_KEY) return send(res, 503, { error: "missing REDFOX_API_KEY", code: "config" });

      let body;
      try { body = await readJsonBody(req); } catch (err) {
        return send(res, 400, { error: err?.message === "body too large" ? "body too large" : "invalid json" });
      }
      const engine = String(body.engine ?? "").trim();
      const inquiry = String(body.inquiry_text ?? "").trim();
      const spec = pickAiEngine(engine);
      if (!spec) return send(res, 400, { error: "unsupported engine" });
      if (!inquiry) return send(res, 400, { error: "missing inquiry_text" });
      if (inquiry.length > 500) return send(res, 400, { error: "inquiry too long" });

      const out = await redfoxPost(spec.submit, { inquiry_text: inquiry });
      if (!out.ok) return send(res, 502, { error: "upstream submit failed", status: out.status, code: out.status === 408 ? "timeout" : "network" });
      const biz = upstreamErrorOf(out.body);
      if (biz) return send(res, 200, { ok: false, code: biz.code, message: biz.msg });
      const taskId = out.body?.taskId ?? out.body?.task_id ?? out.body?.data?.taskId ?? null;
      if (!taskId) return send(res, 200, { ok: false, code: "no_task_id" });
      return send(res, 200, { ok: true, taskId: String(taskId) });
    }

    // ---- 红狐 AI 搜索：取结果（调用方自己轮询，代理不挂长连接） ----
    if (url.pathname === "/ai/result" && req.method === "POST") {
      if (!authorized(req)) return send(res, 401, { error: "unauthorized" });
      if (!requestAllowed(req)) return send(res, 429, { error: "rate limited" });
      if (!REDFOX_KEY) return send(res, 503, { error: "missing REDFOX_API_KEY", code: "config" });

      let body;
      try { body = await readJsonBody(req); } catch { return send(res, 400, { error: "invalid json" }); }
      const engine = String(body.engine ?? "").trim();
      const taskId = String(body.task_id ?? "").trim();
      const spec = pickAiEngine(engine);
      if (!spec) return send(res, 400, { error: "unsupported engine" });
      if (!taskId) return send(res, 400, { error: "missing task_id" });

      const out = await redfoxPost(spec.result, { task_id: taskId });
      if (!out.ok) return send(res, 502, { error: "upstream result failed", status: out.status, code: out.status === 408 ? "timeout" : "network" });
      const biz = upstreamErrorOf(out.body);
      if (biz) return send(res, 200, { ok: false, code: biz.code, message: biz.msg });

      // 统一成 { ok, completed, status, content, references[] }：上游字段名与层级各引擎不一致
      // 注意：红狐把业务负载包在 data 里（{code:2000,data:{status,result}}），
      // 只看顶层会永远读到 pending——这正是「明明上游已完成，我们却一直等」的坑。
      const d = out.body?.data ?? out.body ?? {};
      const r = d?.result ?? {};
      const content = typeof r?.content === "string" ? r.content : "";
      const refs = Array.isArray(r?.references) ? r.references : [];
      const completed = Boolean(d?.completed) || d?.status === "completed" || Boolean(content);
      return send(res, 200, {
        ok: true,
        completed,
        status: String(d?.status ?? (completed ? "completed" : "pending")),
        content,
        references: refs
          .map((it) => ({
            url: typeof it?.url === "string" ? it.url : "",
            title: typeof it?.title === "string" ? it.title : "",
            site: typeof it?.site_name === "string" ? it.site_name : "",
          }))
          .filter((it) => it.url),
        costTime: typeof r?.costTime === "number" ? r.costTime : null,
      });
    }

    return send(res, 404, { error: "not found" });
  } catch (err) {
    console.error("[redfox-proxy] 未捕获异常:", err);
    try {
      if (!res.headersSent) send(res, 500, { error: "internal error" });
      else res.end();
    } catch {
      /* socket 已断 */
    }
  }
});

server.on("clientError", (_err, socket) => {
  try {
    socket.destroy();
  } catch {
    /* ignore */
  }
});

process.on("unhandledRejection", (err) => {
  console.error("[redfox-proxy] unhandledRejection:", err);
});
process.on("uncaughtException", (err) => {
  console.error("[redfox-proxy] uncaughtException:", err);
});

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) server.listen(PORT, "127.0.0.1", () => {
  const cfg = loadIndustries();
  console.log(
    `[redfox-proxy] listening on http://127.0.0.1:${PORT} ` +
      `(hasKey=${!!REDFOX_KEY}, base=${REDFOX_BASE}, ` +
      `platforms=${PLATFORMS.map((p) => p.name).join("/")}, ` +
      `industries=${cfg.industries.length}, ` +
      `baselineOverride=${BASELINE_TERM || "none"})`
  );
});
