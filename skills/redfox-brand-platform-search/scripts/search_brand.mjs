#!/usr/bin/env node
/**
 * 红狐（Redfox）多平台品牌检索 CLI
 * ------------------------------------------------------------------
 * 用途：给定一个品牌词，串行查询 8 个平台的内容量，输出表格或 JSON。
 * 平台：B站 / 抖音 / 小红书 / 公众号 / 快手 / 头条 / 视频号 / 微博
 * 依赖：仅 Node.js 内置模块（node:fs / node:path / node:url）与全局 fetch，无 npm 依赖。
 *
 * 用法：
 *   node scripts/search_brand.mjs "极氪"
 *   node scripts/search_brand.mjs "极氪" --platforms B站,抖音
 *   node scripts/search_brand.mjs "极氪" --json
 *
 * 鉴权：REDFOX_API_KEY 环境变量；缺失时回退读取
 *       REDFOX_ENV_FILE（默认 E:\geo\geo-app\redfox-proxy\.env）中的 REDFOX_API_KEY。
 *       密钥不会被打印，输出里只出现来源标识。
 *
 * 退出码：0 = 至少一个平台拿到可判定结果；1 = 全部平台失败；2 = 参数/鉴权错误。
 */

import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SKILL_ROOT = path.resolve(__dirname, "..");

const BASE_URL = (process.env.REDFOX_BASE_URL || "https://redfox.hk").replace(/\/+$/, "");
const DEFAULT_ENV_FILE = "E:\\geo\\geo-app\\redfox-proxy\\.env";
const ENV_FILE = process.env.REDFOX_ENV_FILE || DEFAULT_ENV_FILE;
const STATE_FILE = path.join(SKILL_ROOT, ".cache", "quota-state.json");

/** 平台间隔（毫秒）。红狐在突发并发下会误报 3107「API Key 无效」。 */
let platformGapMs = Number(process.env.REDFOX_PLATFORM_GAP_MS || 500);
/** 单平台请求超时（毫秒）。 */
let platformTimeoutMs = Number(process.env.REDFOX_PLATFORM_TIMEOUT_MS || 15000);
/** 3108 限流：最多 3 次尝试（即 2 次重试），退避 5*(n+1) 秒。 */
const MAX_ATTEMPTS = 3;
const RATE_LIMIT_BASE_MS = 5000;
/** 3201 积分不足后的熔断时长（30 分钟）。 */
const QUOTA_COOLDOWN_MS = 30 * 60 * 1000;
const SUCCESS_CODES = new Set([200, 2000]);

/**
 * 平台表。
 * countMode:
 *   "total"  — 接口返回 data.total（真实总数）
 *   "sample" — 接口不返回 total，只能数当前页条目（样本口径）
 * 请求体各平台不同，不能共用一套参数名。
 */
const PLATFORMS = [
  {
    id: "bili",
    name: "B站",
    path: "/story/api/bili/data/workSearch",
    countMode: "total",
    build: (kw) => ({ keyword: kw, page: 1, page_size: 10, order: "time" }),
    aliases: ["bili", "b站", "哔哩哔哩", "bilibili"],
  },
  {
    id: "douyin",
    name: "抖音",
    path: "/story/api/dy/data/searchWork",
    countMode: "total",
    build: (kw) => ({ keyword: kw, page_num: 1, page_size: 10 }),
    aliases: ["douyin", "dy", "抖音"],
  },
  {
    id: "xhs",
    name: "小红书",
    path: "/story/api/xhsUser/searchArticle",
    countMode: "total",
    build: (kw) => ({ keyword: kw, offset: 0, sort_type: "_0" }),
    aliases: ["xhs", "xhsuser", "小红书", "red", "rednote"],
  },
  {
    id: "gzh",
    name: "公众号",
    path: "/story/api/gzhData/searchArticle",
    countMode: "total",
    build: (kw) => ({ keyword: kw, offset: 0, sort_type: "_0" }),
    aliases: ["gzh", "wechat", "公众号", "微信"],
  },
  {
    id: "ks",
    name: "快手",
    path: "/story/api/ksAllData/searchWork",
    countMode: "sample",
    build: (kw) => ({ keyword: kw, page: 1, size: 10, sort: "综合" }),
    aliases: ["ks", "kuaishou", "快手"],
  },
  {
    id: "toutiao",
    name: "头条",
    path: "/story/api/toutiao/searchWork",
    countMode: "sample",
    build: (kw) => ({ keyword: kw, offset: 0 }),
    aliases: ["toutiao", "tt", "头条", "今日头条"],
  },
  {
    id: "sph",
    name: "视频号",
    path: "/story/api/sphAllData/searchWork",
    countMode: "total",
    build: (kw) => ({ keyword: kw, page: 1, size: 10, sort: "综合" }),
    aliases: ["sph", "channels", "视频号", "wechat_channels"],
  },
  {
    id: "weibo",
    name: "微博",
    path: "/story/api/weibo/ability/searchWork",
    countMode: "sample",
    build: (kw) => ({ searchType: 1, page: "1", keyword: kw, extParam: "", source: "" }),
    aliases: ["weibo", "wb", "微博"],
  },
];

// ------------------------------------------------------------------
// 小工具
// ------------------------------------------------------------------

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 读取 API Key：环境变量优先，其次回退 .env 文件。只返回来源标识，绝不返回明文。 */
function resolveApiKey() {
  const fromEnv = (process.env.REDFOX_API_KEY || "").trim();
  if (fromEnv) return { key: fromEnv, source: "环境变量 REDFOX_API_KEY" };

  try {
    const txt = readFileSync(ENV_FILE, "utf8");
    const m = txt.match(/^[ \t]*REDFOX_API_KEY[ \t]*=[ \t]*(.+?)[ \t]*$/m);
    if (m) {
      const v = m[1].trim().replace(/^["']|["']$/g, "").trim();
      if (v) return { key: v, source: `本地文件 ${ENV_FILE}` };
    }
  } catch {
    /* 读不到就当没配置 */
  }
  return null;
}

/** 从响应体里找真实 total。 */
function findTotal(payload) {
  const candidates = [
    payload?.data?.total,
    payload?.total,
    payload?.data?.data?.total,
    payload?.data?.count,
    payload?.count,
  ];
  for (const c of candidates) {
    if (c === undefined || c === null) continue;
    const n = Number(c);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

/** 从响应体里找列表（部分平台直接把数组放在 data 上）。 */
function findList(payload) {
  const candidates = [
    payload?.data?.list,
    payload?.data?.workList,
    payload?.data?.data?.list,
    payload?.data?.data?.workList,
    payload?.list,
    payload?.workList,
  ];
  for (const c of candidates) if (Array.isArray(c)) return c;
  if (Array.isArray(payload?.data)) return payload.data;
  if (Array.isArray(payload)) return payload;
  return null;
}

/** 串行节流闸门：任意两次远端请求的「发起」至少间隔 PLATFORM_GAP_MS。 */
let gate = Promise.resolve();
function throttle() {
  const next = gate.then(() => sleep(platformGapMs));
  gate = next.catch(() => {});
  return next;
}

/** 3201 熔断状态：进程内 + 落盘，避免同机连续跑把积分烧光。 */
function loadQuotaState() {
  try {
    const raw = readFileSync(STATE_FILE, "utf8");
    const obj = JSON.parse(raw);
    const now = Date.now();
    const map = {};
    for (const [name, until] of Object.entries(obj || {})) {
      if (Number(until) > now) map[name] = Number(until);
    }
    return map;
  } catch {
    return {};
  }
}

function saveQuotaState(map) {
  try {
    const now = Date.now();
    const out = {};
    for (const [name, until] of Object.entries(map)) if (Number(until) > now) out[name] = Number(until);
    mkdirSync(path.dirname(STATE_FILE), { recursive: true });
    writeFileSync(STATE_FILE, JSON.stringify(out, null, 2), "utf8");
  } catch {
    /* 状态落盘失败不影响主流程 */
  }
}

// ------------------------------------------------------------------
// 单平台请求
// ------------------------------------------------------------------

async function queryPlatform(platform, keyword, apiKey, quotaState) {
  const blockedUntil = quotaState[platform.name];
  if (blockedUntil && Date.now() < blockedUntil) {
    const mins = Math.ceil((blockedUntil - Date.now()) / 60000);
    return {
      platform: platform.name,
      status: "quota",
      count: null,
      code: 3201,
      msg: `积分不足，熔断中（约剩 ${mins} 分钟）`,
      latencyMs: 0,
      cachedCircuit: true,
    };
  }

  const started = Date.now();
  let lastCode = null;
  let lastMsg = "";

  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
    await throttle();

    let resp;
    try {
      resp = await fetch(`${BASE_URL}${platform.path}`, {
        method: "POST",
        headers: {
          // 只发一个鉴权头：同时发 X-API-Key 与 X-API-KEY 会被判 3107「API Key 无效」
          "X-API-Key": apiKey,
          "Content-Type": "application/json",
        },
        body: JSON.stringify(platform.build(keyword)),
        signal: AbortSignal.timeout(platformTimeoutMs),
      });
    } catch (err) {
      return {
        platform: platform.name,
        status: "error",
        count: null,
        code: null,
        msg: `网络异常：${err?.message ?? String(err)}`,
        latencyMs: Date.now() - started,
      };
    }

    const latencyMs = Date.now() - started;

    if (!resp.ok) {
      return {
        platform: platform.name,
        status: "error",
        count: null,
        code: resp.status,
        msg: `HTTP ${resp.status} ${resp.statusText || ""}`.trim(),
        latencyMs,
      };
    }

    let payload;
    try {
      payload = await resp.json();
    } catch (err) {
      return {
        platform: platform.name,
        status: "error",
        count: null,
        code: null,
        msg: `响应解析失败：${err?.message ?? String(err)}`,
        latencyMs,
      };
    }

    const code = Number(payload?.code ?? 0);
    const msg = payload?.msg ?? payload?.message ?? "";
    lastCode = Number.isFinite(code) ? code : null;
    lastMsg = String(msg || "");

    if (!SUCCESS_CODES.has(code)) {
      if (code === 3108 && attempt < MAX_ATTEMPTS - 1) {
        // 限流：退避 5*(n+1) 秒后重试
        await sleep(RATE_LIMIT_BASE_MS * (attempt + 1));
        continue;
      }
      if (code === 3201) {
        quotaState[platform.name] = Date.now() + QUOTA_COOLDOWN_MS;
        saveQuotaState(quotaState);
        return {
          platform: platform.name,
          status: "quota",
          count: null,
          code,
          msg: lastMsg || "积分不足",
          latencyMs,
        };
      }
      if (code === 3203) {
        return {
          platform: platform.name,
          status: "empty",
          count: 0,
          code,
          msg: lastMsg || "无数据",
          latencyMs,
        };
      }
      if (code === 3108) {
        return {
          platform: platform.name,
          status: "ratelimit",
          count: null,
          code,
          msg: lastMsg || "触发限流，重试后仍失败",
          latencyMs,
        };
      }
      return {
        platform: platform.name,
        status: "error",
        count: null,
        code,
        msg: lastMsg || "未知业务错误",
        latencyMs,
      };
    }

    // ---- 成功：按既定口径取量 ----
    const total = findTotal(payload);
    const list = findList(payload);
    let count = null;
    let sampled = false;
    let note = "";

    if (platform.countMode === "total") {
      if (total !== null) {
        count = total;
      } else if (list) {
        // 接口本该返回 total 却没返回：降级为样本，并如实标注
        count = list.length;
        sampled = true;
        note = "接口未返回 total，回退为当前页样本条数";
      }
    } else {
      // 既定口径：这些平台只取样本条数；若意外出现 total，记录但不改变口径
      count = list ? list.length : 0;
      sampled = true;
      if (total !== null) note = `接口意外返回 total=${total}，按既定口径仍取样本条数`;
    }

    if (count === null) {
      return {
        platform: platform.name,
        status: "error",
        count: null,
        code,
        msg: "响应里既没有 total 也没有列表",
        latencyMs,
      };
    }

    const status = count > 0 ? (sampled ? "sampled" : "ok") : "empty";
    return {
      platform: platform.name,
      status,
      count,
      code,
      msg: lastMsg,
      latencyMs,
      ...(note ? { note } : {}),
    };
  }

  return {
    platform: platform.name,
    status: "ratelimit",
    count: null,
    code: lastCode,
    msg: lastMsg || `连续 ${MAX_ATTEMPTS} 次触发限流`,
    latencyMs: Date.now() - started,
  };
}

// ------------------------------------------------------------------
// 汇总：只在「真实总数」平台之间做 log1p 归一
// ------------------------------------------------------------------

function summarize(rows) {
  const real = rows.filter((r) => r.status === "ok" && typeof r.count === "number" && r.count > 0);
  const denom = real.reduce((acc, r) => acc + Math.log1p(r.count), 0);

  for (const r of rows) {
    const included = real.includes(r) && denom > 0;
    r.includedInShare = included;
    r.share = included ? Math.round((Math.log1p(r.count) / denom) * 1000) / 1000 : null;
  }

  const counts = (s) => rows.filter((r) => r.status === s).length;
  const sorted = [...rows].filter((r) => typeof r.count === "number").sort((a, b) => b.count - a.count);

  return {
    total: rows.length,
    ok: counts("ok"),
    sampled: counts("sampled"),
    empty: counts("empty"),
    quota: counts("quota"),
    error: counts("error"),
    ratelimit: counts("ratelimit"),
    shareBasis: "log1p",
    sharePlatforms: real.map((r) => r.platform),
    shareDenominator: denom > 0 ? Math.round(denom * 1000) / 1000 : 0,
    topByCount: sorted[0] ? { platform: sorted[0].platform, count: sorted[0].count } : null,
    anyUsable: rows.some((r) => ["ok", "sampled", "empty"].includes(r.status)),
  };
}

// ------------------------------------------------------------------
// 输出渲染
// ------------------------------------------------------------------

/** 简易 wcwidth：CJK 与全角符号按 2 列计。 */
function dispWidth(str) {
  let w = 0;
  for (const ch of str) {
    const c = ch.codePointAt(0);
    const wide =
      (c >= 0x1100 && c <= 0x115f) ||
      (c >= 0x2e80 && c <= 0xa4cf && c !== 0x303f) ||
      (c >= 0xac00 && c <= 0xd7a3) ||
      (c >= 0xf900 && c <= 0xfaff) ||
      (c >= 0xfe30 && c <= 0xfe6f) ||
      (c >= 0xff00 && c <= 0xff60) ||
      (c >= 0xffe0 && c <= 0xffe6) ||
      (c >= 0x1f300 && c <= 0x1f64f) ||
      (c >= 0x1f900 && c <= 0x1f9ff) ||
      (c >= 0x20000 && c <= 0x3fffd);
    w += wide ? 2 : 1;
  }
  return w;
}

function padCell(text, width, align = "left") {
  const s = String(text ?? "");
  const gap = Math.max(0, width - dispWidth(s));
  return align === "right" ? " ".repeat(gap) + s : s + " ".repeat(gap);
}

function renderTable(headers, rows, aligns) {
  const widths = headers.map((h, i) =>
    Math.max(dispWidth(h), ...rows.map((r) => dispWidth(r[i])))
  );
  const line = (l, m, r) => l + widths.map((w) => "─".repeat(w + 2)).join(m) + r;
  const fmt = (cells, alignMode) =>
    "│" + cells.map((c, i) => ` ${padCell(c, widths[i], alignMode[i])} `).join("│") + "│";

  const out = [line("┌", "┬", "┐"), fmt(headers, aligns.map(() => "center")), line("├", "┼", "┤")];
  for (const r of rows) out.push(fmt(r, aligns));
  out.push(line("└", "┴", "┘"));
  return out.join("\n");
}

/** 红狐数字规范：<1w 原数，≥1w 用 x.xw，≥1亿 用 x.x亿（JSON 里保留原始整数）。 */
function formatCount(n) {
  if (n === null || n === undefined) return "—";
  if (n >= 100000000) return `${(n / 100000000).toFixed(1)}亿`;
  if (n >= 10000) return `${(n / 10000).toFixed(1)}w`;
  return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function formatShare(share) {
  if (share === null || share === undefined) return "—";
  return share.toFixed(3);
}

const STATUS_TEXT = {
  ok: "ok",
  sampled: "sampled",
  empty: "empty",
  quota: "quota",
  error: "error",
  ratelimit: "ratelimit",
};

function renderHuman(result) {
  const rows = result.platforms.map((r) => [
    r.platform,
    STATUS_TEXT[r.status] ?? r.status,
    formatCount(r.count),
    r.includedInShare ? "总数" : r.status === "sampled" ? "样本" : "—",
    formatShare(r.share),
    r.code === null || r.code === undefined ? "—" : String(r.code),
    `${r.latencyMs}ms`,
  ]);

  const table = renderTable(
    ["平台", "状态", "内容量", "口径", "占比", "代码", "耗时"],
    rows,
    ["left", "left", "right", "left", "right", "right", "right"]
  );

  const s = result.summary;
  const lines = [
    "红狐 · 跨平台品牌声量检索",
    `品牌：${result.brand}`,
    `时间：${result.generatedAt}    鉴权：${result.keySource}`,
    `范围：${s.total} 个平台 · 串行请求 · 间隔 ${result.config.platformGapMs}ms`,
    "",
    table,
    "",
    `口径：总数 = 平台返回的真实 total，参与占比归一；样本 = 只取到当前页条数，不参与占比。`,
    `占比：share = log1p(内容量) / Σlog1p(内容量)，分母仅含真实总数平台（${s.sharePlatforms.join("、") || "无"}）。`,
    "",
    `汇总：ok ${s.ok} · sampled ${s.sampled} · empty ${s.empty} · quota ${s.quota} · error ${s.error} · ratelimit ${s.ratelimit}`,
  ];

  const notes = result.platforms.filter((r) => r.note);
  if (notes.length) {
    lines.push("");
    lines.push("异常说明：");
    for (const n of notes) lines.push(`  · ${n.platform}：${n.note}`);
  }

  if (s.topByCount) {
    lines.push("");
    lines.push(`内容量最高：${s.topByCount.platform}（${formatCount(s.topByCount.count)}）`);
  }

  if (s.sharePlatforms.length < 2) {
    lines.push("");
    lines.push("注意：参与占比的平台不足 2 个，占比不具备横向比较意义。");
  }

  if (result.platforms.some((r) => ["error", "quota", "ratelimit"].includes(r.status))) {
    lines.push("注意：error / quota / ratelimit 表示「没拿到数」，不是「零声量」，未按 0 计入。");
  }

  return lines.join("\n");
}

// ------------------------------------------------------------------
// 参数解析
// ------------------------------------------------------------------

function usage() {
  return [
    "用法：node scripts/search_brand.mjs \"<品牌词>\" [选项]",
    "",
    "选项：",
    "  --platforms <列表>  只查指定平台，逗号分隔，如 B站,抖音（默认全部 8 个）",
    "  --json              输出结构化 JSON",
    "  --gap <毫秒>        平台间隔，默认 500",
    "  --timeout <毫秒>    单平台超时，默认 15000",
    "  -h, --help          显示本帮助",
    "",
    "环境变量：REDFOX_API_KEY（必需）",
    "          REDFOX_ENV_FILE（可选，缺省密钥文件路径）",
    "          REDFOX_BASE_URL（可选，默认 https://redfox.hk）",
  ].join("\n");
}

function die(msg, code = 2) {
  const err = new Error(msg);
  err.isCliError = true;
  err.exitCode = code;
  throw err;
}

/** 帮助文本直接打印，然后正常退出（不用 process.exit，避免 Windows 上强退崩溃）。 */
function printHelpAndExit() {
  process.stdout.write(`${usage()}\n`);
  const err = new Error("help");
  err.isHelp = true;
  throw err;
}

function parseArgs(argv) {
  const opts = { json: false, platforms: null, gap: platformGapMs, timeout: platformTimeoutMs, brand: "" };
  const positional = [];

  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--json") opts.json = true;
    else if (a === "-h" || a === "--help") printHelpAndExit(); else if (a === "--platforms") opts.platforms = argv[++i] ?? "";
    else if (a.startsWith("--platforms=")) opts.platforms = a.slice("--platforms=".length);
    else if (a === "--gap") opts.gap = Number(argv[++i]);
    else if (a.startsWith("--gap=")) opts.gap = Number(a.slice(6));
    else if (a === "--timeout") opts.timeout = Number(argv[++i]);
    else if (a.startsWith("--timeout=")) opts.timeout = Number(a.slice(10));
    else if (a.startsWith("-")) die(`未知参数：${a}\n\n${usage()}`);
    else positional.push(a);
  }

  opts.brand = positional.join(" ").trim();
  return opts;
}

function selectPlatforms(spec) {
  if (!spec) return PLATFORMS;
  const tokens = spec
    .split(/[,，、\s]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  if (!tokens.length) die("--platforms 不能为空");

  const picked = [];
  const unknown = [];
  for (const t of tokens) {
    const key = t.toLowerCase();
    const hit = PLATFORMS.find(
      (p) => p.id === key || p.name === t || p.aliases.some((a) => a.toLowerCase() === key)
    );
    if (hit && !picked.includes(hit)) picked.push(hit);
    else if (!hit) unknown.push(t);
  }
  if (unknown.length) {
    die(
      `未知平台：${unknown.join("、")}\n可用：${PLATFORMS.map((p) => p.name).join("、")}`
    );
  }
  return picked;
}

function timestamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, "0");
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

// ------------------------------------------------------------------
// 主流程
// ------------------------------------------------------------------

async function main() {
  const opts = parseArgs(process.argv.slice(2));

  if (!opts.brand) die(`缺少品牌词。\n\n${usage()}`);
  if (!Number.isFinite(opts.gap) || opts.gap < 0) die("--gap 必须是 >= 0 的毫秒数");
  if (!Number.isFinite(opts.timeout) || opts.timeout < 1000) die("--timeout 必须 >= 1000 毫秒");

  platformGapMs = opts.gap;
  platformTimeoutMs = opts.timeout;

  const auth = resolveApiKey();
  if (!auth) {
    die(
      "未找到红狐 API Key。请设置环境变量 REDFOX_API_KEY，或把它写进 " +
        `${ENV_FILE}（REDFOX_API_KEY=ak_xxx）。`
    );
  }

  const selected = selectPlatforms(opts.platforms);
  const quotaState = loadQuotaState();
  const platforms = [];
  // 进度只写 stderr，且仅在交互终端显示，避免污染 --json 与重定向输出
  const showProgress = !opts.json && Boolean(process.stderr.isTTY);

  for (const platform of selected) {
    const row = await queryPlatform(platform, opts.brand, auth.key, quotaState);
    platforms.push(row);
    if (showProgress) {
      process.stderr.write(`  · ${row.platform} ${row.status} ${row.count ?? "—"} (${row.latencyMs}ms)\n`);
    }
  }

  const summary = summarize(platforms);
  const result = {
    brand: opts.brand,
    generatedAt: timestamp(),
    baseUrl: BASE_URL,
    keySource: auth.source,
    config: { platformGapMs: opts.gap, timeoutMs: opts.timeout, serial: true },
    platforms: platforms.map((r) => ({
      platform: r.platform,
      status: r.status,
      count: r.count,
      code: r.code,
      msg: r.msg,
      latencyMs: r.latencyMs,
      sampled: r.status === "sampled",
      includedInShare: !!r.includedInShare,
      share: r.share,
      ...(r.note ? { note: r.note } : {}),
    })),
    summary,
  };

  if (opts.json) process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  else process.stdout.write(`${renderHuman(result)}\n`);

  // 用 exitCode 而非 process.exit()：Windows 上带未决 handle 强退会触发 libuv 断言崩溃
  process.exitCode = summary.anyUsable ? 0 : 1;
}

main().catch((err) => {
  if (err?.isHelp) {
    process.exitCode = 0;
    return;
  }
  if (err?.isCliError) {
    process.stderr.write(`${err.message}\n`);
    process.exitCode = Number(err.exitCode) || 2;
    return;
  }
  process.stderr.write(`执行失败：${err?.stack ?? err}\n`);
  process.exitCode = 1;
});
