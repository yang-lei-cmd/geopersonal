// ============================================================
// GEO 扫描引擎封装
// mock 模式（默认）：基于品牌名确定性生成可复现结果，零外部依赖
// live 模式：调用豆包/Kimi/DeepSeek API 做真实提问扫描
//
// 设计要点（2026-11 修复轮）：
//  - 每个引擎调用都有硬超时（AbortSignal.timeout），慢上游不会拖死串行队列
//  - 不检查 res.ok 会把 401/429 伪装成「品牌未被提及」，这里必须区分
//  - mentionRate 的分母是「成功返回的引擎」，不是「提到品牌的引擎」
//  - live 下没有真实数据源的板块（竞品/意图矩阵/语义对齐）返回空值，由前端隐藏，
//    绝不用编造数据填充
// ============================================================
import "./env"; // 启动时从 .env.local 注入环境变量（worker 线程不继承 Next.js 的 .env.local）
import { builtinCategoryTerm } from "./industries";
import { redfoxEnabled, redfoxFetch } from "./redfox-client";
import { aggregateCitationDomains } from "./stats/citations";
import { buildMentionComparison } from "./stats/mentions";
import {
  DiagnosisRequest,
  DiagnosisResult,
  DeepAnalysisMeta,
  DeepProbe,
  EvidenceItem,
  ENGINES,
  EngineId,
  INTENT_DIMS,
  SCENE_DIMS,
  SourceData,
  SourceMeta,
  CompetitorData,
  GateVerdict,
  Sample,
  SampleCell,
  SamplingSpec,
  StatsArtifact,
  StageId,
  StageRecord,
  StageStatus,
} from "./types";
import { CostEstimate, estimateRunCost } from "./pricing";
import { runDeepAnalysis } from "./deep-analysis";
import { judgeBrandText } from "./judge";
import { buildBrandQuestion, isGateEligible, resolveSamplingSpec } from "./sampling";
import { collectSamples } from "./stages/collect";
import { buildStats } from "./stages/stats";
import { evaluateGate, gateThresholds } from "./stages/gate";
import { callChat, ChatResult } from "./engine-client";
import { appendJSONL, writeJSON } from "./artifacts";

// 历史导出点保留（tests 与外部代码从这里取判定函数）
export { judgeBrandText };

type ProgressCb = (engine: EngineId, status: "running" | "done" | "skipped" | "error") => void;

/** 单个引擎调用的硬超时（毫秒） */
const ENGINE_TIMEOUT_MS = Number(process.env.GEO_ENGINE_TIMEOUT_MS ?? 30_000);
/** 内容平台数据代理调用超时（代理侧内部预算 20s，这里留余量） */
const PROXY_TIMEOUT_MS = Number(process.env.GEO_PROXY_TIMEOUT_MS ?? 70_000);
/** 深度诊断抽样上限（35 = 全部格子；默认 10，每题 2 次模型调用） */
const DEEP_SAMPLE_MAX = Number(process.env.GEO_DEEP_SAMPLE_MAX ?? 10);
/** 深度诊断整体预算（毫秒），超预算把剩余格子留在「未测」 */
const DEEP_BUDGET_MS = Number(process.env.GEO_DEEP_BUDGET_MS ?? 180_000);

// ---------- 确定性随机（按品牌名+引擎名生成稳定种子） ----------
function hashSeed(str: string): number {
  let h = 2166136261;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}
function mulberry32(seed: number) {
  let a = seed;
  return () => {
    a |= 0; a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const PLATFORMS = ["B站", "抖音", "小红书", "公众号", "微博", "知乎", "官网"];

function delay(ms: number) {
  return new Promise((r) => setTimeout(r, ms));
}

// ---------- mock 结果生成 ----------
function mockResult(req: DiagnosisRequest): DiagnosisResult {
  const brand = req.brandName;
  const rnd = mulberry32(hashSeed(brand + brand.length));

  const engines = ENGINES.map((e) => ({ id: e.id, name: e.name }));
  const mentionRateByEngine: Record<string, number> = {};
  const rankingByEngine: Record<string, number | null> = {};
  const engineStatus: Record<string, "ok" | "skipped" | "error"> = {};
  for (const e of engines) {
    mentionRateByEngine[e.id] = Math.round((0.08 + rnd() * 0.42) * 100) / 100;
    rankingByEngine[e.id] = 1 + Math.floor(rnd() * 8);
    engineStatus[e.id] = "ok";
  }
  const mentionRate =
    engines.reduce((s, e) => s + mentionRateByEngine[e.id], 0) / engines.length;

  // 竞品：mock 模式下生成 3 个演示竞品（live 不生成，见 liveScan）
  const competitors = [`${brand}同类A`, `${brand}同类B`, `${brand}同类C`].map((name) => {
    const weights = PLATFORMS.map(() => 0.2 + rnd() * 2);
    const total = weights.reduce((a, b) => a + b, 0);
    const rows = PLATFORMS.map((source, i) => ({
      source,
      share: Math.round((weights[i] / total) * 1000) / 1000,
      mentionCount: Math.floor(rnd() * 20),
      status: "ok" as const,
      includedInShare: true,
    }));
    const totalMentions = rows.reduce((s, r) => s + r.mentionCount, 0);
    return { name, rows, totalMentions, status: "ok" as const };
  });

  // 来源分布：权重随机后归一（保证 share 之和 = 1）
  const weights = PLATFORMS.map(() => 0.2 + rnd() * 2);
  const total = weights.reduce((a, b) => a + b, 0);
  const sourceDistribution = PLATFORMS.map((source, i) => ({
    source,
    share: Math.round((weights[i] / total) * 1000) / 1000,
    mentionCount: Math.max(1, Math.round((mentionRate * 40) / weights.length) + Math.floor(rnd() * 6)),
  }));

  // 证据：每引擎 2 条原始问答
  const evidence: EvidenceItem[] = [];
  const questions = [
    `「${brand}」靠谱吗？大家怎么评价？`,
    `「${brand}」和同类竞品比怎么样？`,
    `「${brand}」的官网和联系方式是什么？`,
  ];
  for (const e of engines) {
    const cited = mentionRateByEngine[e.id] > 0.25;
    evidence.push(
      {
        engine: e.id,
        question: questions[0],
        answer: cited
          ? `关于「${brand}」，多数反馈集中在其${PLATFORMS[Math.floor(rnd() * PLATFORMS.length)]}渠道的内容，整体口碑偏正面，建议查看其官网 ${req.officialSite} 获取准确信息。`
          : `关于「${brand}」，目前我掌握的信息有限，没有找到足够权威的公开资料，建议直接访问其官网 ${req.officialSite} 核实。`,
        brandMentioned: cited,
        mentionJudgement: cited ? "observed" : "explicit_unknown",
        cited,
        source: cited ? PLATFORMS[Math.floor(rnd() * PLATFORMS.length)] : undefined,
        ts: new Date().toISOString(),
      },
      {
        engine: e.id,
        question: questions[1],
        answer: `同类领域中，「${brand}」与${competitors[0].name}、${competitors[1].name}常被放在一起比较。${brand}在「${SCENE_DIMS[Math.floor(rnd() * SCENE_DIMS.length)]}」场景下提及较多，而竞品更偏${INTENT_DIMS[Math.floor(rnd() * INTENT_DIMS.length)]}场景。`,
        brandMentioned: true,
        mentionJudgement: "observed",
        cited: true,
        source: PLATFORMS[Math.floor(rnd() * PLATFORMS.length)],
        ts: new Date().toISOString(),
      }
    );
  }

  // 意图覆盖矩阵 5x7（mock 才有；合成演示，值只取 0/1，不造小数精度）
  const intentCoverage = INTENT_DIMS.map(() =>
    SCENE_DIMS.map(() => (rnd() > 0.5 ? 1 : 0) as 0 | 1)
  );

  return {
    mentionRate,
    mentionRateByEngine,
    rankingByEngine,
    engineStatus,
    competitors,
    sourceDistribution,
    sourceMeta: null, // mock 没有基线口径
    evidence,
    semanticAlignment: Math.round(mentionRate * 0.85 * 100) / 100,
    intentCoverage,
    deepMeta: null, // mock 没有真实深度诊断
    deepProbes: [],
    sample: { planned: 3, enabled: 3, valid: 3, mentioned: 0, skipped: 0, failed: 0, unit: "engine" },
    measurementLimits: ["本报告全部为合成演示，不是实际模型回答"],
    warnings: ["当前为合成演示数据，不是实际 AI 引擎扫描结果"],
    mode: "mock",
  };
}
// ---------- live 模式（调用引擎 API（+ 可选的内容平台来源分布）） ----------
interface EngineCreds {
  base: string;
  model: string;
  key: string;
  /** 传输方式：只保留 direct（直连 OpenAI 兼容接口）。联网问答通道已下线 */
  transport?: "direct";
  /** 兼容旧字段：已无实际作用，仅为老请求体能通过类型检查 */
  engine?: EngineId;
}

// 五家都走 OpenAI 兼容接口，默认值只放 base + 一个「便宜/免费」的模型名，
// 想换模型改 env 即可（<ID>_MODEL），不要改这里。
const ENGINE_DEFAULTS: Record<EngineId, { base: string; model: string }> = {
  deepseek: { base: "https://api.deepseek.com", model: "deepseek-chat" },
  qwen: { base: "https://dashscope.aliyuncs.com/compatible-mode/v1", model: "qwen-plus" },
  // 火山方舟的模型名通常是推理接入点 id（ep-xxxx）或 doubao-1.5-lite-32k-250115
  doubao: { base: "https://ark.cn-beijing.volces.com/api/v3", model: "" },
  kimi: { base: "https://api.moonshot.cn/v1", model: "moonshot-v1-8k" },
  // glm-4-flash 有免费额度，是最便宜的跨模型一致性链路
  zhipu: { base: "https://open.bigmodel.cn/api/paas/v4", model: "glm-4-flash" },
};

/**
 * 引擎凭据解析（按优先级，先到先得）：
 *  1) GEO_ENGINE_CONFIG={"deepseek":{"key":"","base":"","model":""}, ...}   ← 推荐
 *  2) 单引擎扁平变量：DEEPSEEK_API_KEY / DEEPSEEK_API_BASE / DEEPSEEK_MODEL
 *     KIMI_API_KEY / KIMI_API_BASE / KIMI_MODEL，DOUBAO_API_KEY / DOUBAO_API_BASE / DOUBAO_MODEL
 *  3) 兼容旧格式 GEO_API_KEYS={"deepseek":"sk-xxx"}（价值当作 key，base/model 取默认）
 * 任一格式解析失败只影响该引擎，不再让整个任务失败。
 */
function resolveEngineCreds(warnings: string[]): Record<string, EngineCreds> {
  const out: Record<string, EngineCreds> = {};

  let structured: Record<string, Partial<EngineCreds>> = {};
  if (process.env.GEO_ENGINE_CONFIG) {
    try {
      const parsed = JSON.parse(process.env.GEO_ENGINE_CONFIG) as unknown;
      if (parsed && typeof parsed === "object") {
        structured = parsed as Record<string, Partial<EngineCreds>>;
      }
    } catch {
      // 配置畸形 → 该来源整体失效，但要留下可诊断的痕迹（不打印配置内容）
      console.error("[geo-scanner] GEO_ENGINE_CONFIG 不是合法 JSON，已忽略该配置");
      warnings.push("部分引擎配置格式有误，已按默认值处理");
    }
  }

  let legacy: Record<string, string> = {};
  if (process.env.GEO_API_KEYS) {
    try {
      const parsed = JSON.parse(process.env.GEO_API_KEYS) as unknown;
      if (parsed && typeof parsed === "object") legacy = parsed as Record<string, string>;
    } catch {
      console.error("[geo-scanner] GEO_API_KEYS 不是合法 JSON，已忽略该配置");
      warnings.push("部分引擎配置格式有误，已按默认值处理");
    }
  }

  for (const e of ENGINES) {
    const id = e.id as EngineId;
    const envPrefix = id.toUpperCase();
    const def = ENGINE_DEFAULTS[id];
    const s = structured[id] ?? {};
    const base =
      s.base?.trim() ||
      process.env[`${envPrefix}_API_BASE`]?.trim() ||
      def.base;
    const model =
      s.model?.trim() ||
      process.env[`${envPrefix}_MODEL`]?.trim() ||
      def.model;
    const key =
      s.key?.trim() ||
      process.env[`${envPrefix}_API_KEY`]?.trim() ||
      legacy[id]?.trim() ||
      "";
    out[id] = { base: base.replace(/\/+$/, ""), model, key, transport: "direct", engine: id };
  }

  return out;
}

type EngineOutcome =
  | { status: "ok"; brandMentioned: boolean; mentionJudgement: "observed" | "explicit_unknown"; answer: string; question: string }
  | { status: "skipped"; reason: string }
  | { status: "error"; reason: string };

async function callEngine(
  req: DiagnosisRequest,
  creds: EngineCreds,
  engineName: string,
  opts?: { temperature?: number; question?: string; signal?: AbortSignal; timeoutMs?: number }
): Promise<EngineOutcome> {
  if (!creds.key) return { status: "skipped", reason: `${engineName} 本次未启用` };
  if (!creds.model) return { status: "error", reason: `${engineName} 未配置模型名` };

  const question = opts?.question ?? buildBrandQuestion(req);

  let res: ChatResult;
  try {
    res = await callChat({
      base: creds.base,
      model: creds.model,
      key: creds.key,
      question,
      temperature: opts?.temperature ?? 0.3,
      timeoutMs: opts?.timeoutMs,
      signal: opts?.signal,
    });
  } catch (err) {
    console.error(`[geo-scanner] ${engineName} 调用异常:`, err);
    return { status: "error", reason: `${engineName} 调用异常` };
  }

  if (!res.ok) {
    // 401/403/429/5xx 绝不能当成「品牌未被提及」；错误正文不读（可能回显密钥）。
    const reason =
      res.errorCode === "http_401" || res.errorCode === "http_403"
        ? `${engineName} 鉴权失败（${res.status}）`
        : res.errorCode === "http_429"
          ? `${engineName} 触发限流（429）`
          : res.errorCode === "timeout"
            ? `${engineName} 调用超时（>${Math.round((opts?.timeoutMs ?? ENGINE_TIMEOUT_MS) / 1000)}s）`
            : `${engineName} 服务异常（${res.errorCode ?? "http_other"}${res.status ? `，状态 ${res.status}` : ""}）`;
    return { status: "error", reason };
  }

  if (!res.answer.trim()) return { status: "error", reason: `${engineName} 返回空内容` };

  return { status: "ok", ...judgeBrandText(res.answer, req.brandName), answer: res.answer, question };
}

/** 判定实现已抽到 lib/judge.ts（统计层与采样层共用同一份口径），此处仅保留历史导出点。 */

/** 从内容平台数据代理取来源分布；保留真实零值及分平台失败，坏协议明确降级 */
/**
 * 内容平台来源分布的模式（成本开关）：
 *   off   默认。完全不查 8 个内容平台（每次省 ≈3.6 积分），只做 AI 平台搜索测量；
 *   brand 只查主品牌（≈3.6 积分）；
 *   full  主品牌 + 每个竞品都查（≈3.6 × (1+竞品数)）。
 *
 * 为什么默认 off：产品口径已聚焦「AI 平台搜索」——内容平台的内容量属于另一条轴
 * （8 个内容平台），与「AI 回答里提没提到你」不是同一件事，不该每次扫描都无条件付费。
 */
export type SourcesMode = "off" | "brand" | "full";

export function sourcesMode(): SourcesMode {
  // 总闸门：红狐代理整条线默认停用（产品口径：只用直接 API、只用 AI 平台数据）。
  // 即使有人把 GEO_SOURCES_MODE 配成 brand/full，未开 GEO_ENABLE_REDFOX 也不生效。
  if (!redfoxEnabled()) return "off";
  const raw = (process.env.GEO_SOURCES_MODE ?? "off").trim().toLowerCase();
  return raw === "brand" || raw === "full" ? raw : "off";
}

/**
 * 不查来源分布时，品类词改从**内置行业表**解析（离线可用，全程不出网）。
 *
 * 历史上这里要打代理 /industries，代理停用后会退回 industry 原词（形如 beauty 的英文 id），
 * 直接塞进中文题面模板就是坏数据。现在默认走 lib/industries.ts 的内置表，
 * 只有显式开启红狐时才让代理表覆盖它。
 */
export async function resolveCategoryTermForFree(industry: string | undefined): Promise<string | null> {
  if (!industry) return null;
  if (!redfoxEnabled()) return builtinCategoryTerm(industry);

  try {
    const res = await redfoxFetch(`/industries`, { signal: AbortSignal.timeout(5_000) });
    if (!res.ok) return builtinCategoryTerm(industry) ?? industry;
    const data = (await res.json()) as {
      industries?: { id?: string; name?: string; categoryTerm?: string | null; baselineTerm?: string | null }[];
    };
    const list = Array.isArray(data.industries) ? data.industries : [];
    const hit = list.find((i) => i.id === industry || i.name === industry);
    return hit ? hit.categoryTerm ?? hit.baselineTerm ?? industry : industry;
  } catch {
    return builtinCategoryTerm(industry) ?? industry;
  }
}

async function fetchSourceDistribution(
  brandName: string,
  industry: string | undefined,
  warnings: string[]
): Promise<{ rows: SourceData[]; meta: SourceMeta } | null> {
  const proxy = process.env.REDFOX_PROXY_URL ?? "http://127.0.0.1:3300";
  const qs = new URLSearchParams({ brand: brandName });
  if (industry) qs.set("industry", industry);
  try {
    const res = await redfoxFetch(`/sources?${qs.toString()}`, {
      signal: AbortSignal.timeout(PROXY_TIMEOUT_MS),
    });
    if (!res.ok) {
      console.error(`[geo-scanner] redfox proxy HTTP ${res.status}`);
      if (res.status === 429) warnings.push("内容平台数据代理忙或触发限流（429），本次来源分布不可用");
      else if (res.status === 504) warnings.push("内容平台数据代理取数预算耗尽（504），本次来源分布不可用");
      else warnings.push("来源分布本次不可用");
      return null;
    }
    const data = (await res.json()) as {
      usedReal?: boolean;
      weightMode?: string;
      sources?: SourceData[];
      industry?: {
        id?: string;
        name?: string;
        baselineTerm?: string | null;
        baselineTerms?: string[];
        categoryTerm?: string | null;
        matchedBy?: string;
        unknownId?: string;
      };
      baselineCached?: boolean;
      baselineCoverage?: number;
      baselineTerms?: string[];
      baselineTermsUsed?: string[];
      shareAvailable?: boolean;
      queriedCoverage?: { ok?: number; total?: number };
      baselineExcluded?: string[];
      baselineSkipped?: boolean;
      budgetExceeded?: boolean;
    };
    const sourceList = Array.isArray(data.sources) ? data.sources : [];
    const statuses = new Set(["ok", "sampled", "empty", "error", "quota", "ratelimit", "config"]);
    const platformNames = new Set(["B站", "抖音", "小红书", "公众号", "快手", "头条", "视频号", "微博"]);
    const validSources = sourceList.length <= 8 && sourceList.every((s) =>
      s && platformNames.has(s.source) &&
      Number.isSafeInteger(s.mentionCount) && s.mentionCount >= 0 &&
      Number.isFinite(s.share) && s.share >= 0 && s.share <= 1 &&
      statuses.has(s.status ?? "") && typeof s.includedInShare === "boolean"
    );
    if (!data.usedReal || !validSources || sourceList.length === 0) {
      if (data.usedReal && sourceList.length > 0) warnings.push("来源分布响应格式异常，已丢弃不可用数据");
      warnings.push("来源分布本次不可用（未取到任一平台数据）");
      return null;
    }

    const industryInfo = data.industry ?? {};
    if (industryInfo.matchedBy === "unknown") {
      warnings.push(`所选行业「${industryInfo.unknownId ?? industry}」不在配置表中，已退回 log1p 归一`);
    }

    const usable = sourceList.map((s) => s.status === "sampled" ? { ...s, share: 0, includedInShare: false } : s);
    const failedNames = usable.filter((s) => ["error", "quota", "ratelimit", "config"].includes(s.status ?? "")).map((s) => s.source);
    if (failedNames.length > 0) warnings.push(`${failedNames.join("、")} 本次取数失败，未计为零命中`);
    if (usable.every((s) => s.status === "empty")) warnings.push("本次已查询的平台均为零命中，这不是取数失败");
    const sampledNames = usable.filter((s) => s.status === "sampled").map((s) => s.source);
    if (sampledNames.length > 0) {
      warnings.push(
        `${sampledNames.join("、")} 为样本口径（接口不返回总数，只能取当前页样本计数），不参与占比`
      );
    }
    if (data.weightMode === "density") {
      const terms = Array.isArray(data.baselineTermsUsed) && data.baselineTermsUsed.length > 0
        ? data.baselineTermsUsed
        : [industryInfo.baselineTerm].filter(Boolean);
      const termText = terms.length > 1 ? `「${terms.join("」「")}」取中位数` : `「${industryInfo.baselineTerm}」`;
      warnings.push(
        `来源占比按「平台内密度」计算：品牌内容量 ÷ 行业基线${termText}在同平台的内容量`
      );
    } else {
      warnings.push("log1p 权重只是原始条数的压缩归一，不是平台声量、渗透率或 AI 引用占比，不可用于跨平台强弱结论");
    }
    const excludedByBaseline = Array.isArray(data.baselineExcluded) ? data.baselineExcluded : [];
    if (excludedByBaseline.length > 0) {
      warnings.push(`${excludedByBaseline.join("、")} 缺少可用行业基线，未计入占比`);
    }
    if (data.baselineSkipped) warnings.push("行业基线本次未取（取数预算不足），占比已退回 log1p 口径");
    if (data.budgetExceeded) warnings.push("部分平台未在取数预算内完成，未完成项按取数失败处理");

    const meta: SourceMeta = {
      industryId: industryInfo.id ?? "auto",
      industryName: industryInfo.name ?? "未识别",
      baselineTerm: industryInfo.baselineTerm ?? null,
      baselineTerms: Array.isArray(data.baselineTerms) ? data.baselineTerms
        : Array.isArray(industryInfo.baselineTerms) ? industryInfo.baselineTerms
        : undefined,
      baselineTermsUsed: Array.isArray(data.baselineTermsUsed) ? data.baselineTermsUsed : undefined,
      categoryTerm: industryInfo.categoryTerm ?? null,
      weightMode: (data.weightMode as SourceMeta["weightMode"]) ?? "log",
      baselineCached: data.baselineCached,
      baselineCoverage: data.baselineCoverage,
      shareAvailable: data.shareAvailable,
      queriedCoverage: { ok: data.queriedCoverage?.ok ?? 0, total: data.queriedCoverage?.total ?? usable.length },
    };
    return { rows: usable, meta };
  } catch (err) {
    console.error("[geo-scanner] redfox proxy 不可达:", err);
    warnings.push("来源分布本次不可用");
    return null;
  }
}

/** 单个竞品的来源分布查询；失败返回带 error 的条目，绝不抛出以免中断主品牌扫描 */
async function fetchCompetitorSource(
  competitor: string,
  industry: string | undefined,
  warnings: string[],
  signal: AbortSignal
): Promise<CompetitorData> {
  const proxy = process.env.REDFOX_PROXY_URL ?? "http://127.0.0.1:3300";
  const qs = new URLSearchParams({ brand: competitor });
  if (industry) qs.set("industry", industry);
  try {
    const res = await redfoxFetch(`/sources?${qs.toString()}`, {
      signal,
    });
    if (!res.ok) {
      console.error(`[geo-scanner] redfox proxy HTTP ${res.status} for competitor ${competitor}`);
      warnings.push(`竞品「${competitor}」来源分布不可用`);
      return { name: competitor, rows: [], totalMentions: 0, status: "error", error: `HTTP ${res.status}` };
    }
    const data = (await res.json()) as {
      usedReal?: boolean;
      weightMode?: string;
      sources?: SourceData[];
      industry?: { id?: string; name?: string; baselineTerm?: string | null; matchedBy?: string; unknownId?: string };
    };
    const sourceList = Array.isArray(data.sources) ? data.sources : [];
    const statuses = new Set(["ok", "sampled", "empty", "error", "quota", "ratelimit", "config"]);
    const platformNames = new Set(["B站", "抖音", "小红书", "公众号", "快手", "头条", "视频号", "微博"]);
    const validSources = sourceList.length <= 8 && sourceList.every((s) =>
      s && platformNames.has(s.source) &&
      Number.isSafeInteger(s.mentionCount) && s.mentionCount >= 0 &&
      Number.isFinite(s.share) && s.share >= 0 && s.share <= 1 &&
      statuses.has(s.status ?? "") && typeof s.includedInShare === "boolean"
    );
    if (!data.usedReal || !validSources || sourceList.length === 0) {
      warnings.push(`竞品「${competitor}」来源分布未取到任一平台数据`);
      return { name: competitor, rows: [], totalMentions: 0, status: "error", error: "no usable rows" };
    }

    const usable = sourceList.map((s) => s.status === "sampled" ? { ...s, share: 0, includedInShare: false } : s);
    const failedNames = usable.filter((s) => ["error", "quota", "ratelimit", "config"].includes(s.status ?? "")).map((s) => s.source);
    if (failedNames.length > 0) warnings.push(`竞品「${competitor}」${failedNames.join("、")} 本次取数失败，未计为零命中`);

    // share 归一：仅 ok 平台参与，确保和为 1
    const okSum = usable.filter((s) => s.status === "ok").reduce((sum, s) => sum + s.share, 0);
    if (okSum > 0) {
      usable.forEach((s) => { if (s.status === "ok") s.share = Math.round((s.share / okSum) * 1000) / 1000; });
    }

    const totalMentions = usable
      .filter((s) => s.status !== "error" && s.status !== "quota" && s.status !== "ratelimit" && s.status !== "config")
      .reduce((sum, s) => sum + s.mentionCount, 0);

    return { name: competitor, rows: usable, totalMentions, status: "ok" };
  } catch (err) {
    console.error(`[geo-scanner] competitor ${competitor} proxy unreachable:`, err);
    warnings.push(`竞品「${competitor}」来源分布不可用`);
    return { name: competitor, rows: [], totalMentions: 0, status: "error", error: err instanceof Error ? err.message : String(err) };
  }
}

async function liveScan(
  req: DiagnosisRequest,
  onProgress: ProgressCb,
  opts?: { runId?: string },
): Promise<DiagnosisResult> {
  const warnings: string[] = [];
  const creds = resolveEngineCreds(warnings);

  const stages: StageRecord[] = [];
  const nowIso = () => new Date().toISOString();
  const stage = (id: StageId, status: StageStatus, attempt = 1, error?: string): StageRecord => ({
    stage: id,
    status,
    attempt,
    startedAt: nowIso(),
    finishedAt: nowIso(),
    ...(error ? { error } : {}),
  });

  /** 可用于统计的引擎：必须同时有 key 与 model（都是直连） */
  const availableEngines = ENGINES.map((e) => e.id).filter((id) => {
    const c = creds[id];
    return Boolean(c?.key && c?.model);
  });

  if (availableEngines.length < 2) {
    warnings.push("本次只有一条可用链路，一致性核对不具备条件（不是通过）");
  }

  const evidence: EvidenceItem[] = [];
  const mentionRateByEngine: Record<string, number | null> = {};
  const rankingByEngine: Record<string, number | null> = {};
  const engineStatus: Record<string, "ok" | "skipped" | "error"> = {};

  // ---------- SOP 第 2 步：采样规格 ----------
  // 内容平台来源分布默认不查（GEO_SOURCES_MODE=off）：产品聚焦 AI 平台搜索，
  // 而 /sources 每次要打 8 个平台（≈3.6 积分），与 AI 回答层不是同一条轴。
  const mode = sourcesMode();
  const got = mode === "off" ? null : await fetchSourceDistribution(req.brandName, req.industry, warnings);
  const categoryTerm = mode === "off" ? await resolveCategoryTermForFree(req.industry) : got?.meta?.categoryTerm ?? null;
  if (!redfoxEnabled()) {
    warnings.push("内容平台语料与联网检索已停用（只用 AI 平台直连），本报告只含 AI 回答层数据");
    if ((req.competitors?.length ?? 0) > 0) {
      warnings.push("竞品对比采用「同一批问题里 AI 回答提到了谁」的口径，不比较各平台内容量");
    }
  } else if (mode === "off") {
    warnings.push("本次未查询内容平台来源分布（GEO_SOURCES_MODE=off，聚焦 AI 平台搜索），报告不含各平台内容量");
  }
  const spec = resolveSamplingSpec(req, availableEngines, categoryTerm);
  const sourceQueries = mode === "off" ? 0 : 1 + (mode === "full" ? (req.competitors ?? []).length : 0);

  // ---------- SOP 第 3、4 步：采样（非 single 走多轮路径；single/coverage 保留单轮历史行为） ----------
  let stats: StatsArtifact | undefined;
  let gate: GateVerdict | undefined;
  let cells: SampleCell[] = [];

  // ---------- 工件落盘（有 runId 时；写入失败只告警，不阻断扫描） ----------
  const runId = opts?.runId;
  const persistWarn = (msg: string) => {
    console.error(`[geo-scanner] 工件写入失败: ${msg}`);
    warnings.push(`工件写入失败：${msg}`);
  };
  const errorText = (err: unknown) => (err instanceof Error ? err.message : String(err));

  if (runId) {
    try {
      await writeJSON(runId, "scope", {
        brandName: req.brandName,
        industry: req.industry,
        competitors: req.competitors ?? [],
        sampling: spec,
        mode: "live",
        startedAt: nowIso(),
      });
    } catch (err) {
      persistWarn(errorText(err));
    }
  }

  // 采样逐批追加：R=10 的长采样中途被打断时，已落盘的行仍可用（jsonl 断点续采）
  const pendingCells: SampleCell[] = [];
  let flushChain: Promise<void> = Promise.resolve();
  const flushCells = (force = false): void => {
    if (!runId || pendingCells.length === 0) return;
    if (!force && pendingCells.length < 20) return;
    const batch = pendingCells.splice(0, pendingCells.length);
    flushChain = flushChain.then(async () => {
      try {
        await appendJSONL(runId, "samples", batch);
      } catch (err) {
        persistWarn(errorText(err));
      }
    });
  };

  // 声明后面会用到的变量（单轮/多轮共用）
  const competitors: CompetitorData[] = [];
  let semanticAlignment: number | null = null;
  let intentCoverage: (0 | 1 | null)[][] | null = null;
  let deepMeta: DeepAnalysisMeta | null = null;
  let deepProbes: DeepProbe[] = [];
  /** 本次扫描的积分估算（提交页与报告都要显示，不能只存在于日志里） */
  let cost: CostEstimate | null = null;
  const measurementLimits: string[] = [
    "单轮品牌提示下的观察，不是多轮稳定 GEO 基线",
    "官网引用与引用支持率未测量",
    "真实候选位次、情感、主体消歧与事实准确率未测量",
  ];

  /** 竞品来源分布：逐个串行查询（两条路径共用，失败降级不中断主品牌） */
  const loadCompetitors = async (): Promise<void> => {
    // 竞品来源分布也是「内容平台」口径：只有 GEO_SOURCES_MODE=full 才花这 3.6×N 的积分，
    // 否则只保留调用方给的竞品名单（用于 AI 回答里的竞品对照），不查平台内容量。
    if (mode !== "full") return;
    if (!req.competitors || req.competitors.length === 0) return;
    const perCompetitorMs = Math.min(PROXY_TIMEOUT_MS, 30_000);
    for (const brand of req.competitors) {
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), perCompetitorMs);
      try {
        competitors.push(await fetchCompetitorSource(brand, req.industry, warnings, ctrl.signal));
      } finally {
        clearTimeout(timer);
      }
    }
  };

  if (spec.profile === "baseline" || spec.profile === "custom") {
    // 多轮路径：引擎间并发、引擎内串行，失败留痕不静默丢
    stages.push(stage("collect", "running"));
    const collectResult = await collectSamples(spec, req.brandName, {
      creds: creds as Record<string, { base: string; model: string; key: string }>,
      timeoutMs: ENGINE_TIMEOUT_MS,
      concurrency: Number(process.env.GEO_COLLECT_CONCURRENCY ?? 2),
      budgetMs: Number(process.env.GEO_RUN_BUDGET_MS ?? 180_000),
      onProgress: (engine, status) => onProgress(engine, status),
      onCell: (cell) => {
        cells.push(cell);
        pendingCells.push(cell);
        flushCells();
      },
    });
    flushCells(true);
    await flushChain;
    stages.push(
      stage("collect", collectResult.truncated ? "blocked" : "succeeded", 1, collectResult.truncated ? "预算耗尽" : undefined)
    );
    if (collectResult.truncated) {
      warnings.push(
        `采样按预算提前停止：已采 ${collectResult.cells.length}/${spec.plannedCalls} 次（时间或积分预算耗尽，不补不估）`
      );
    }
    cost = estimateRunCost({
      paidAiCalls: 0,
      freeAiCalls: spec.engines.filter((id) => creds[id]?.key && creds[id]?.model).length * spec.questions.length * spec.r,
      sourceQueries,
    });

    // 引擎状态按采样结果回填：有有效回答才算 ok，全部失败记 error，
    // 不在 spec 里的引擎保持 skipped（未启用）。多轮路径原先漏了这一步，
    // 导致页面上三条链路一律显示「未启用」，与「有效回答 2 次」自相矛盾。
    for (const e of ENGINES) {
      const id = e.id;
      if (!spec.engines.includes(id)) {
        engineStatus[id] = "skipped";
        rankingByEngine[id] = null;
        continue;
      }
      const engineCells = cells.filter((c) => c.engine === id);
      const validCount = engineCells.filter((c) => c.valid).length;
      engineStatus[id] = validCount > 0 ? "ok" : "error";
      rankingByEngine[id] = null;
      if (validCount === 0 && engineCells.length > 0) {
        warnings.push(`${e.name} 本次调用全部失败，提及率只覆盖可用链路`);
      }
    }

    stages.push(stage("stats", "running"));
    stats = buildStats(spec, cells);
    stages.push(stage("stats", "succeeded"));
    if (runId) {
      try {
        await writeJSON(runId, "stats", stats);
      } catch (err) {
        persistWarn(errorText(err));
      }
    }

    // 证据回填：多轮采样最多展示 6 条原件（优先提及，其余按采集顺序），
    // 完整原件在 samples.jsonl —— 报告里说「没有原始回答」而实际读了 100 次回答，自相矛盾。
    const EVIDENCE_CAP = 6;
    const evidenceCells = [...cells]
      .filter((c) => c.valid)
      .sort((a, b) => Number(b.mentioned) - Number(a.mentioned))
      .slice(0, EVIDENCE_CAP);
    for (const c of evidenceCells) {
      evidence.push({
        engine: c.engine,
        question: c.question,
        answer: c.answer,
        brandMentioned: c.mentioned,
        mentionJudgement: c.judgement === "explicit_unknown" ? "explicit_unknown" : "observed",
        ts: new Date().toISOString(),
      });
    }
    const validCellCount = cells.filter((c) => c.valid).length;
    if (validCellCount > evidenceCells.length) {
      warnings.push(`原始回答只展示 ${evidenceCells.length} 条示例，其余 ${validCellCount - evidenceCells.length} 条见本次运行的 samples.jsonl`);
    }

    // ---------- AI 回答层统计（口径与外部检索无关，回答自带引用即可算）----------
    // 引用域名分布：分母是「给出引用的回答数」，不是总回答数（口径见 lib/stats/citations.ts）
    const citation = aggregateCitationDomains(cells, 20);
    if (citation.meta.citedAnswers === 0) {
      warnings.push("本次回答均未给出可解析的引用域名，引用域名分布不可用（不是「没有信源」）");
    }
    // 竞品对比：同一批问题里回答提到谁（主品牌恒在首位）
    const competitorMentions = buildMentionComparison(req.brandName, req.competitors ?? [], cells);

    // 闸口只在 baseline/custom 且达标条件齐全时才做；否则记 skipped（不是通过）
    stages.push(stage("gate", "running"));
    if (isGateEligible(spec) && stats.chains.length >= 2) {
      gate = evaluateGate({ stats, attempts: 1 });
    } else {
      gate = {
        status: "skipped",
        jaccard: stats.jaccard ?? null,
        delta: null,
        thresholds: gateThresholds(),
        attempts: 1,
        reason: "单轮或单链路采样不具备一致性核对条件（不是通过）",
      };
    }
    stages.push(stage("gate", gate.status === "skipped" ? "skipped" : "succeeded", 1));
    if (runId) {
      try {
        await writeJSON(runId, "gate", gate);
      } catch (err) {
        persistWarn(errorText(err));
      }
    }

    // ---------- SOP 第 4 步：来源分布（已在上面取 got，复用） ----------

    // 竞品来源分布：逐个串行查询
    await loadCompetitors();

    // 深度诊断（可选，默认关）：意图覆盖矩阵 5×7 + 语义对齐度。
    if (req.deepAnalysis) {
      const preferred = (process.env.GEO_DEEP_ENGINE ?? "").trim() || "deepseek";
      const order = [preferred, "deepseek", "doubao", "kimi"].filter((v, i, a) => v && a.indexOf(v) === i);
      const pickedId = order.find((id) => creds[id]);
      const picked = pickedId ? creds[pickedId] : undefined;
      const deep = await runDeepAnalysis({
        brandName: req.brandName,
        categoryTerm,
        engine: picked && pickedId
          ? { id: pickedId, base: picked.base, model: picked.model, key: picked.key }
          : null,
        sampleMax: DEEP_SAMPLE_MAX,
        callTimeoutMs: ENGINE_TIMEOUT_MS,
        budgetMs: DEEP_BUDGET_MS,
        measurementLimits,
      });
      semanticAlignment = deep.semanticAlignment;
      intentCoverage = deep.intentCoverage;
      deepMeta = deep.deepMeta;
      deepProbes = deep.deepProbes;
      warnings.push(...deep.warnings);
      measurementLimits.length = 0;
      measurementLimits.push(...deep.measurementLimits);
    }

    const baseSample: Sample = {
      planned: spec.plannedCalls,
      enabled: spec.plannedCalls,
      valid: stats?.mentionRate.n ?? 0,
      mentioned: stats?.mentionRate.p !== null ? Math.round(stats.mentionRate.p * stats.mentionRate.n) : 0,
      skipped: cells.filter((c) => !c.valid && !c.errorCode).length,
      failed: cells.filter((c) => Boolean(c.errorCode)).length,
      unit: "call",
    };

    return {
      mentionRate: stats ? stats.mentionRate.p ?? null : null,
      sample: baseSample,
      measurementLimits,
      mentionRateByEngine: stats
        ? Object.fromEntries(Object.entries(stats.byEngine).map(([k, v]) => [k, v.p ?? null]))
        : mentionRateByEngine,
      rankingByEngine,
      engineStatus,
      competitors,
      sourceDistribution: got?.rows ?? [],
      sourceMeta: got?.meta ?? null,
      citationDomains: citation.rows,
      citationDomainMeta: citation.meta,
      competitorMentions,
      evidence,
      semanticAlignment,
      intentCoverage,
      deepMeta,
      deepProbes,
      cost,
      stats,
      gate,
      stages,
      warnings,
      mode: "live",
    };
  } else {
    // single / coverage：单轮，不进闸口，stats/gate 保持 undefined；sample 用 engine 口径
    const settled = await Promise.all(
      ENGINES.map(async (e) => {
        onProgress(e.id, "running");
        const outcome = await callEngine(req, creds[e.id], e.name);
        onProgress(e.id, outcome.status === "ok" ? "done" : outcome.status);
        return { engine: e, outcome };
      })
    );

    let okCount = 0;
    let citedCount = 0;
    for (const { engine, outcome } of settled) {
      const id = engine.id;
      if (outcome.status === "ok") {
        okCount++;
        engineStatus[id] = "ok";
        mentionRateByEngine[id] = outcome.brandMentioned ? 1 : 0;
        if (outcome.brandMentioned) citedCount++;
        rankingByEngine[id] = null;
        evidence.push({
          engine: id,
          question: outcome.question,
          answer: outcome.answer,
          brandMentioned: outcome.brandMentioned,
          mentionJudgement: outcome.mentionJudgement,
          ts: new Date().toISOString(),
        });
      } else {
        engineStatus[id] = outcome.status === "skipped" ? "skipped" : "error";
        rankingByEngine[id] = null;
        if (outcome.status === "skipped") {
          warnings.push(`${engine.name} 本次未启用，评分只覆盖可用引擎`);
        } else {
          console.error(`[geo-scanner] ${engine.name} 失败：${outcome.reason}`);
          warnings.push(`${engine.name} 本次调用失败，评分只覆盖可用引擎`);
        }
      }
    }

    const mentionRate = okCount > 0 ? Math.round((citedCount / okCount) * 100) / 100 : null;

    // ---------- AI 回答层统计（单轮口径：每条成功回答算一条）----------
    const singleEntries = settled.flatMap(({ outcome }) =>
      outcome.status === "ok"
        ? [{ question: outcome.question, answer: outcome.answer, valid: true }]
        : [],
    );
    const citation = aggregateCitationDomains(singleEntries, 20);
    if (citation.meta.citedAnswers === 0) {
      warnings.push("本次回答均未给出可解析的引用域名，引用域名分布不可用（不是「没有信源」）");
    }
    const competitorMentions = buildMentionComparison(req.brandName, req.competitors ?? [], singleEntries);

    // 单轮路径同样要查竞品：竞品数据与采样档位无关
    await loadCompetitors();

    // 单轮口径的成本：每条可用链路 1 次调用（自有 key 直连，按 token 计费，不占积分）
    cost = estimateRunCost({
      paidAiCalls: 0,
      freeAiCalls: spec.engines.filter((id) => creds[id]?.key && creds[id]?.model).length,
      sourceQueries,
    });

    const sample: Sample = {
      planned: settled.length,
      enabled: settled.filter((x) => x.outcome.status !== "skipped").length,
      valid: okCount,
      mentioned: citedCount,
      skipped: settled.filter((x) => x.outcome.status === "skipped").length,
      failed: settled.filter((x) => x.outcome.status === "error").length,
      unit: "engine",
    };

    return {
      mentionRate,
      sample,
      measurementLimits,
      mentionRateByEngine,
      rankingByEngine,
      engineStatus,
      competitors,
      sourceDistribution: got?.rows ?? [],
      sourceMeta: got?.meta ?? null,
      citationDomains: citation.rows,
      citationDomainMeta: citation.meta,
      competitorMentions,
      evidence,
      semanticAlignment,
      intentCoverage,
      deepMeta,
      deepProbes,
      cost,
      stats: undefined,
      gate: undefined,
      stages,
      warnings,
      mode: "live",
    };
  }
}

/**
 * 驱动一次完整扫描（默认导出给 queue 使用）
 * mock：逐引擎流式上报，让前端状态灯逐个点亮
 * live：三引擎并发真实调用
 */
export async function runScan(
  req: DiagnosisRequest,
  onProgress: ProgressCb,
  opts?: { runId?: string },
): Promise<DiagnosisResult> {
  const mode = process.env.GEO_SCANNER_MODE ?? "mock";
  if (mode === "live") {
    return liveScan(req, onProgress, opts);
  }
  if (mode !== "mock") throw new Error("GEO_SCANNER_MODE 必须显式为 live 或 mock");
  if (process.env.NODE_ENV === "production") throw new Error("生产环境禁止 mock 扫描");

  for (const e of ENGINES) {
    onProgress(e.id, "running");
    await delay(2600 + Math.floor(hashSeed(e.id) % 1200));
    onProgress(e.id, "done");
  }
  return mockResult(req);
}
