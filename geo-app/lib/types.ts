// ============================================================
// GEO 免费诊断系统 - 核心类型定义
// 对应规范：geo-free-diagnosis-page.md「核心类型定义」
// ============================================================

// 类型-only 导入：pricing.ts 不反向依赖 types.ts，不会形成循环
import type { CostEstimate } from "./pricing";

export interface DiagnosisRequest {
  brandName: string;
  /** 未提供时为空字符串；live prompt 不再注入「（未提供）」哨兵值 */
  officialSite: string;
  phone: string;
  email?: string;
  /** 行业 id（见代理的 industries.json）；"auto" 或省略 = 按品牌名自动识别 */
  industry?: string;
  /** 提交时可选的竞品品牌名（最多 3 个）；live 模式下逐个查询来源分布 */
  competitors?: string[];
  /**
   * 是否做深度诊断（意图覆盖矩阵 + 语义对齐）。
   * 默认关：会额外花约 2 分钟与 (抽样数 × 2) 次引擎调用额度。
   */
  deepAnalysis?: boolean;
  /**
   * 采样规格（SOP 第 2 步）。省略 = single（单轮观察，1 题 × 1 次/引擎），
   * 即历史行为；baseline 才做 R=10 重复采样并给出置信区间。
   */
  sampling?: SamplingRequest;
}

export type JobStatus = "queued" | "scanning" | "completed" | "failed";

export type EngineRunStatus = "pending" | "running" | "ok" | "skipped" | "error";

export interface EngineProgress {
  engine: string;
  status: EngineRunStatus;
}

export interface DiagnosisJob {
  id: string;
  request: DiagnosisRequest;
  status: JobStatus;
  progress: EngineProgress[];
  result?: DiagnosisResult;
  error?: string;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
  /** 仅队列实例持有有效租约时，其他实例不得恢复其任务 */
  ownerInstanceId?: string;
  leaseUntil?: string;
}

export interface CompetitorData {
  name: string; // 竞品品牌名
  /** 各平台来源分布（与主品牌同口径，由 /sources?brand=&industry= 返回） */
  rows: SourceData[];
  /** 各平台提及数总和（仅统计状态为 ok/empty 的平台） */
  totalMentions: number;
  /** 本次竞品查询状态：ok = 取到数据；error = 查询失败（已降级，不中断主品牌） */
  status: "ok" | "error";
  /** status 为 error 时的失败原因（面向用户的中性文案） */
  error?: string;
}

export interface SourceData {
  source: string; // 平台名：B站/抖音/小红书/公众号/快手/头条/视频号/微博
  share: number; // 0-1，只在成功取数的平台之间归一
  mentionCount: number; // 品牌相关内容条数
  /** ok = 有真实总数；sampled = 只能取样本量（该接口不返回 total）；empty = 本次零命中 */
  status?: "ok" | "sampled" | "empty" | "error" | "quota" | "ratelimit" | "config";
  /** 是否参与占比归一化（sampled/empty 不计入，避免把「只拿到一页样本」当成「几乎没人聊」） */
  includedInShare?: boolean;
  /** log = log1p 归一（跨平台语料库不可比时的兜底）；density = 平台内密度 */
  weightMode?: "log" | "density";
  /** 本次查询状态；error/config/quota/ratelimit 的计数不可当作 0 */
  code?: number;
  /** 基线的真实 total；sampled 基线不得进入 density */
  baselineTotal?: number;
  baselineStatus?: "ok" | "sampled" | "empty" | "error" | "quota" | "ratelimit" | "config";
}

export interface EvidenceItem {
  engine: string;
  question: string;
  answer: string;
  /** 是否出现指向该主体的品牌文本，不是官网引用或推荐 */
  brandMentioned: boolean;
  /** 只排除明确「不了解/没有资料」的反例，不替代主体消歧 */
  mentionJudgement?: "observed" | "explicit_unknown";
  /** @deprecated 仅用于旧报告兼容，请使用 brandMentioned */
  cited?: boolean;
  source?: string;
  ts: string;
}

/**
 * 5 类购买意图 × 7 类提问场景 的覆盖矩阵。
 * 值 1/0 = 该问题下回答是否出现品牌文本；null = 本次未测（不许补 0、不许估算）。
 * live 未做深度诊断为 null（前端隐藏该矩阵）。
 */
export type IntentCoverageMatrix = (0 | 1 | null)[][] | null;

export const INTENT_DIMS = ["了解品牌", "对比选择", "购买决策", "使用场景", "售后信任"];
export const SCENE_DIMS = ["泛搜索", "功能问答", "口碑评价", "价格咨询", "替代品", "使用教程", "官方信息"];

/** 深度诊断（意图覆盖矩阵 + 语义对齐）的执行元信息 */
export interface DeepAnalysisMeta {
  /** 实际执行深度诊断的引擎 id；没执行时为 null */
  engine: string | null;
  /** 实际问到且拿到回答的问题数 */
  asked: number;
  /** 计划抽样的问题数 */
  planned: number;
  /** 矩阵格子总数（固定 5×7=35） */
  cellsTotal: number;
  /** 本次抽样的上限（GEO_DEEP_SAMPLE_MAX） */
  sampleMax: number;
  /** 语义对齐有效判定数（判不出来的不计入分母） */
  judged: number;
  /** 判定为切题的数量 */
  aligned: number;
  elapsedMs: number;
  /** 是否因为时间预算被截断 */
  truncated: boolean;
  /** 没执行时的原因（中性文案） */
  skippedReason?: string;
}

/** 深度诊断单个问题的可追溯记录（只存摘要，不存整段回答） */
export interface DeepProbe {
  intent: string;
  scene: string;
  question: string;
  engine: string;
  brandMentioned: boolean;
  /** 语义对齐判定；null = 判定失败，已从分母剔除 */
  aligned: 0 | 1 | null;
  judgeReason?: string;
  answerChars: number;
  excerpt: string;
}

/** 来源分布的口径元信息（由内容平台数据代理按行业基线词解析后回传） */
export interface SourceMeta {
  /** 解析出的行业 id，如 auto-mobile */
  industryId: string;
  /** 行业显示名，如「汽车 / 新能源车」 */
  industryName: string;
  /** 本次用于对比的平台内基线词（主词），如「汽车」；null = 没解析到行业 */
  baselineTerm: string | null;
  /** 该行业配置的全部基线词（多词取中位数） */
  baselineTerms?: string[];
  /** 本次实际取到数据的基线词（预算不够时会少于计划） */
  baselineTermsUsed?: string[];
  /** 该行业的品类词（深度诊断的问题模板用它替代 {cat}，绝不用品牌名） */
  categoryTerm?: string | null;
  /** density = 按平台内密度算占比；log = 跨平台不可比时的兜底 */
  weightMode: "log" | "density" | "none";
  /** 基线量是否命中 24h 缓存（首次查询会多花 8 次额度） */
  baselineCached?: boolean;
  /** 拿到真实 total 基线的平台数 */
  baselineCoverage?: number;
  /** 是否存在参与归一的真实总数平台 */
  shareAvailable?: boolean;
  /** 本次查询成功的平台数 / 平台总数 */
  queriedCoverage?: { ok: number; total: number };
}

/**
 * AI 回答引用的域名分布的一行。
 * 口径见 lib/stats/citations.ts：分母是「给出引用的回答数」，同一回答可命中多个域名。
 */
export interface CitationDomainRow {
  /** 归一化后的域名（小写、去 www.、去端口） */
  domain: string;
  /** 提到该域名的有效回答条数（同一回答里多链接只算一次） */
  answers: number;
  /** 该域名下去重后的原始链接数 */
  urls: number;
  /** answers ÷ citedAnswers；citedAnswers 为 0 时 null（不是 0） */
  share: number | null;
}

/** 引用域名分布的口径元信息（前端要用它把分母说清楚） */
export interface CitationDomainMeta {
  /** 至少给出一个可解析域名的有效回答数 */
  citedAnswers: number;
  /** 参与统计的有效回答总数 */
  totalAnswers: number;
  /** 去重后的域名总数（rows 可能按上限截断） */
  distinctDomains: number;
}

/**
 * 「同批问题里 AI 回答提到了谁」的一行（主品牌与竞品同口径）。
 * 口径见 lib/stats/mentions.ts：分母是同一批有效回答，判据复用 lib/judge.ts。
 */
export interface CompetitorMention {
  name: string;
  /** brand = 主品牌（恒在首位）；competitor = 提交的竞品 */
  role: "brand" | "competitor";
  /** 分母：参与对比的有效回答数 */
  answers: number;
  /** 其中提到该主体的回答数 */
  hits: number;
  /** hits ÷ answers 的 Wilson 区间；answers 为 0 时 p/ci95 为 null */
  rate: RateStat;
  /** 命中的题面（去重，最多 5 条），供人工复核 */
  hitQuestions: string[];
}

export interface DiagnosisResult {
  /** 命中品牌的「成功返回」引擎数 / 成功返回的引擎总数。无成功引擎时为 null */
  mentionRate: number | null;
  /** 本次采样的分子、分母与技术失败；unit 区分「引擎数」与「调用数」两种口径 */
  sample: Sample;
  /** 明确未测的能力，防止把文本命中误读成推荐或引用 */
  measurementLimits?: string[];
  /** 每引擎命中 1/0 或 0..1（multi-wheel 口径）；引擎未成功返回时不含该键 */
  mentionRateByEngine: Record<string, number | null>;
  /** 候选列表中的真实位次；live 本轮未测量，全部 null，不可把文本出现写成第 1 位 */
  rankingByEngine: Record<string, number | null>;
  /** 每引擎本次运行状态：ok / skipped（无凭证）/ error */
  engineStatus: Record<string, "ok" | "skipped" | "error">;
  /** live 模式下每个提交竞品的查询结果；空数组表示未提交竞品或全部查询失败，前端整卡隐藏 */
  competitors: CompetitorData[];
  /** 只包含本次真实取到数据的平台；空数组表示来源分布不可用 */
  sourceDistribution: SourceData[];
  /** 来源分布口径（行业 / 基线词 / 权重模式）；没取到数据时为空 */
  sourceMeta?: SourceMeta | null;
  /**
   * AI 回答引用的域名分布（只来自 AI 回答本身，不依赖任何外部检索）。
   * 空数组 = 本次所有回答都没给出可解析的引用域名（不是「没查」）。
   */
  citationDomains?: CitationDomainRow[];
  /** 引用域名分布的口径元信息；没取到任何域名时 citedAnswers 为 0 */
  citationDomainMeta?: CitationDomainMeta | null;
  /**
   * 同批问题里 AI 回答提到了谁（主品牌在首位，其后为提交的竞品）。
   * 与 competitors（内容平台语料口径）无关；历史 job 无此字段。
   */
  competitorMentions?: CompetitorMention[];
  evidence: EvidenceItem[];
  /** 语义对齐度（0-1）；live 未测量或判定全部失败时为 null（前端隐藏） */
  semanticAlignment: number | null;
  /** live 未做深度诊断为 null（前端隐藏该矩阵） */
  intentCoverage: IntentCoverageMatrix;
  /** 深度诊断执行元信息；未做深度诊断时为空 */
  deepMeta?: DeepAnalysisMeta | null;
  /** 深度诊断逐题记录（最多 GEO_DEEP_SAMPLE_MAX 条） */
  deepProbes?: DeepProbe[];
  /** 面向用户的降级/失败说明（中性文案，不含内部配置细节） */
  warnings: string[];
  /** 扫描模式，便于前端按口径展示 */
  mode: "mock" | "live";
  /** SOP 第 3 步：重复采样后的统计口径（single 规格下不产出） */
  stats?: StatsArtifact;
  /** SOP 第 5 步：一致性闸口结论（single 规格下不产出，不伪造通过） */
  gate?: GateVerdict;
  /** SOP 阶段记录，便于前端展示时间线；历史 job 无此字段 */
  stages?: StageRecord[];
  /** 本次扫描的积分估算（计费口径）；历史 job 无此字段 */
  cost?: CostEstimate | null;
}

export const ENGINES = [
  { id: "deepseek", name: "DeepSeek" },
  { id: "qwen", name: "通义千问" },
  { id: "doubao", name: "豆包" },
  { id: "kimi", name: "Kimi" },
  { id: "zhipu", name: "智谱 GLM" },
] as const;

export type EngineId = (typeof ENGINES)[number]["id"];

// ============================================================
// SOP v1.3 流水线：采样规格 / 采样单元 / 统计 / 闸口 / 阶段
// 设计见 E:\geo\.spec-workflow\geo-app-quality\sop-pipeline-design.md
// ============================================================

/**
 * 采样档位：
 *  - single   ：1 题 × 1 次/引擎（历史行为，只做单轮观察，不进闸口）
 *  - coverage ：35 格 × 1 次，用于意图覆盖矩阵的小样本探索
 *  - baseline ：主线 5 题 × 2 链路 × R=10 = 100 次，闸口的依据
 *  - custom   ：提交方显式给题面与 R（有上限）
 */
export type SamplingProfile = "single" | "coverage" | "baseline" | "custom";

export interface SamplingRequest {
  profile?: SamplingProfile;
  /** 1..10；single 固定 1，baseline 默认 10 */
  r?: number;
  /** 仅 custom 可用；题面不得含品牌名 */
  questions?: string[];
}

export interface SamplingSpec {
  profile: SamplingProfile;
  /** 冻结题面（已把 {cat} 渲染成品类词，绝不含品牌名） */
  questions: string[];
  /** 参与主线的引擎 id（按 ENGINES 顺序，最多 2 条链路） */
  engines: EngineId[];
  /** 每 (question, engine) 重复次数 */
  r: number;
  temperature: number;
  /** 渲染题面用的品类词；null 表示没解析到行业 */
  categoryTerm: string | null;
  /** 计划调用次数 = questions.length × engines.length × r */
  plannedCalls: number;
}

/** 一次采样：一个 (问题 × 引擎 × 第几次) 的可追溯记录 */
export interface SampleCell {
  question: string;
  engine: EngineId;
  /** 1..r */
  attempt: number;
  /** 原始回答，落盘时截断到 8k 字符 */
  answer: string;
  /** 成功返回且非空 */
  valid: boolean;
  mentioned: boolean;
  judgement: "observed" | "explicit_unknown" | "unjudged";
  durationMs: number;
  /** valid=false 时的错误码（timeout/http_401/empty/parse 等），禁止静默丢 */
  errorCode?: string;
  /**
   * 本次回答的引用来源 URL（带检索的通道才会给出，直连纯生成通常为空）。
   * 统计引用域名时优先用它，没有再退回从正文抽 URL。
   */
  sources?: string[];
}

/** 二项比例的区间估计；n=0 时 p 与 ci95 都是 null（不许用 0 代替） */
export interface RateStat {
  p: number | null;
  n: number;
  ci95: [number, number] | null;
}

/** 单一轮询采样结果：engine 口径（每引擎一次问答） */
export interface Sample {
  planned: number;
  enabled: number;
  valid: number;
  mentioned: number;
  skipped: number;
  failed: number;
  unit: "engine" | "call";
}

export interface StatsArtifact {
  /** 全链路合并：Σmentioned / Σvalid */
  mentionRate: RateStat;
  byEngine: Record<string, RateStat>;
  /** 两条链路引用域名的 Jaccard；单链路或空集合为 null */
  jaccard: number | null;
  jaccardInput: { aCount: number; bCount: number; inter: number; union: number } | null;
  /** 每条链路的引用域名（去重、已归一化） */
  sourceDomains: Record<string, string[]>;
  /** 参与统计的链路引擎 id */
  chains: EngineId[];
}

export interface GateVerdict {
  /** 只有真的跑了双链路一致性核对才可能为 true；单链路一律 skipped */
  status: "passed" | "rejected" | "skipped";
  jaccard: number | null;
  delta: number | null;
  thresholds: { minJaccard: number; maxDelta: number };
  attempts: number;
  reason: string;
}

export type StageId =
  | "scope"
  | "collect"
  | "stats"
  | "issues"
  | "gate"
  | "clean"
  | "report"
  | "delivery";

export type StageStatus = "pending" | "running" | "succeeded" | "failed" | "skipped" | "blocked";

export interface StageRecord {
  stage: StageId;
  status: StageStatus;
  attempt: number;
  startedAt?: string;
  finishedAt?: string;
  /** 失败原因（只记名称/码，不含上游响应正文） */
  error?: string;
  /** 工件相对路径，如 runs/<id>/stats.json */
  artifact?: string;
}
