// ============================================================
// 领域契约（唯一真相）
//
// 重建的第一条纪律：**类型定义只在这里**。
// geo-app 的教训是「同一个概念在不同文件里各自演化」——采样口径两套、引擎状态两套、
// 结果 DTO 两套，最后页面上的数字和工件里的数字对不上。
//
// 第二条纪律：所有「未测」都是 null，不是 0。
// null（未测）/ 0（测了确实没有）/ 数据缺失，是三种不同的事实，混一个就会在报告里撒谎。
// ============================================================

/** 支持的 AI 平台（只用直连，不走任何聚合/代理）；顺序即采样与报告展示顺序 */
export const ENGINE_IDS = ["deepseek", "qwen", "doubao", "kimi", "zhipu", "wenxin", "yuanbao"] as const;
export type EngineId = (typeof ENGINE_IDS)[number];

export interface EngineMeta {
  id: EngineId;
  /** 报告里显示的名字 */
  name: string;
  /** 默认 OpenAI 兼容 base；实际 base 可被环境变量覆盖 */
  defaultBase: string;
  defaultModel: string;
  /** 读哪个环境变量拿 key */
  keyEnv: string;
  baseEnv: string;
  modelEnv: string;
}

/** 一次引擎调用的错误分类（决定报告里写「没查」还是「查了失败」） */
export type EngineErrorCode =
  | "timeout"
  | "network"
  | "http_4xx"
  | "http_5xx"
  | "auth"
  | "ratelimit"
  | "empty"
  | "egress"
  | "config";

/** 品牌提及判定 */
export interface MentionJudgement {
  /** 回答正文是否出现该主体的品牌文本 */
  brandMentioned: boolean;
  /** 明确拒答（「不了解 / 查不到 / 无法确认」）——出现品牌名也不算提到 */
  explicitUnknown: boolean;
  /** 命中的字面片段，供人工复核 */
  matched: string[];
}

/** 一次采样调用（引擎 × 题面 × 轮次）的完整结果 */
export type EngineOutcome =
  | {
      status: "ok";
      engine: EngineId;
      question: string;
      round: number;
      answer: string;
      /** 采集层拿到的引用来源；直连通道通常为空数组（不是「没有信源」，是「没有回传」） */
      sources: string[];
      mention: MentionJudgement;
      durationMs: number;
    }
  | {
      status: "error";
      engine: EngineId;
      question: string;
      round: number;
      errorCode: EngineErrorCode;
      reason: string;
      durationMs: number;
    }
  | { status: "skipped"; engine: EngineId; question: string; round: number; reason: string };

/** 落盘的一条采样记录（samples.jsonl 的行） */
export interface SampleCell {
  index: number;
  engine: EngineId;
  question: string;
  round: number;
  /**
   * 交叉核对分组：同一引擎的样本按轮次奇偶分成 A / B 两组。
   * 闸口比的是「同一家引擎的 A 组 vs B 组」——控制厂商变量，只测采样稳定性（SOP v1.4 口径）。
   * 旧工件没有这个字段，读取时按 round 奇偶回退推导。
   */
  group?: "A" | "B";
  /** 题面分层与候选语义（v2 起冗余落盘，旧数据没有就是 undefined） */
  layer?: QuestionLayer;
  expectsList?: boolean;
  /**
   * 候选语义下的「进入候选名单」判定：
   * - 清单型答案里，品牌必须出现在某一条枚举项内（不是正文随口一提）；
   * - 非清单型答案退回 brandMentioned。
   * 旧数据没有该字段 → 候选率计算时按 brandMentioned 回退。
   */
  candidateMention?: boolean;
  /**
   * 首位提及排名：答案里第一次点到品牌时，前面已经出现了几个不同竞品（1 = 第一个被点到的）。
   * 未提到品牌时为空。旧数据没有该字段 → 不参与统计。
   */
  firstMentionRank?: number;
  /** 品牌防御核对：这条回答里命中了哪些「关键事实」（只对 defense 层题目计算） */
  factHits?: string[];
  status: "ok" | "error" | "skipped";
  answer: string;
  sources: string[];
  brandMentioned: boolean;
  judged: "observed" | "explicit_unknown" | "missing";
  errorCode: EngineErrorCode | null;
  durationMs: number;
}

export interface Question {
  id: string;
  text: string;
  /** 意图分类，用于覆盖矩阵（可选） */
  intent: string;
  /**
   * 采购意图分层（题面库 v2）：
   * demand=需求描述、select=选型、compare=对比、scenario=场景约束、defense=品牌防御、rival=竞品镜像。
   * 旧题面没有这个字段，按 undefined 处理。
   */
  layer?: QuestionLayer;
  /**
   * 这题是否"应该给出候选名单"（select/demand/compare/rival 为 true）。
   * 候选命中率只在 expectsList=true 的格子上算——没有候选语义的题算进来会把分母掺水。
   */
  expectsList?: boolean;
}

/** 采购意图分层：决定这题在报告里算什么指标 */
export type QuestionLayer = "demand" | "select" | "compare" | "scenario" | "defense" | "rival";

/** 采样计划：题面 × 轮次 × 引擎 = 计划调用数 */
export interface SampleSpec {
  profile: "quick" | "standard" | "baseline" | "custom";
  /** 每个题面的重复采样次数 */
  rounds: number;
  questions: Question[];
  engines: EngineId[];
  /** 计划调用数（= questions × rounds × engines），由计划生成时算好，执行后不重算 */
  plannedCalls: number;
}

/** 采样执行后的实际计数。unit 决定分母怎么读。 */
export interface SampleTally {
  planned: number;
  /** 真正发出去并拿到终态的次数（ok + error） */
  executed: number;
  /** 有效回答数 = 统计层唯一的分母 */
  valid: number;
  /** 提到主品牌的回答数 */
  mentioned: number;
  skipped: number;
  failed: number;
  unit: "call";
}

/** 比率 + 有效样本数 + Wilson 区间；n=0 时 p 与 ci95 都是 null（未测） */
export interface RateStat {
  p: number | null;
  n: number;
  ci95: [number, number] | null;
}

export interface EngineRate {
  engine: EngineId;
  name: string;
  status: "ok" | "error" | "skipped" | "unconfigured";
  rate: RateStat;
  /** 该引擎的失败原因（有的话），报告要能解释「为什么这条链路的 n 是 0」 */
  errorCode: EngineErrorCode | null;
}

/** AI 回答引用的域名分布 */
export interface CitationDomainRow {
  domain: string;
  /** 有多少条有效回答引用了该域名（分母是 citedAnswers） */
  answers: number;
  /** 去重后的链接数（同一条回答里同域名多链接只算一次回答命中） */
  urls: number;
  /** answers / citedAnswers；citedAnswers=0 时为 null */
  share: number | null;
}

export interface CitationDomainMeta {
  citedAnswers: number;
  totalAnswers: number;
  distinctDomains: number;
}

/** 主品牌与竞品的同口径对比 */
export interface CompetitorMention {
  name: string;
  role: "brand" | "competitor";
  /** 分母：同一批有效回答 */
  answers: number;
  hits: number;
  rate: RateStat;
  /** 命中的题面（最多 5 条），供人工复核 */
  hitQuestions: string[];
}

/**
 * 一致性闸口：三态。skipped ≠ passed，报告上必须可区分。
 *
 * 口径（2026-11-27 定）：**同引擎双组**。SOP v1.4 说明②写的是「仅在两路 DeepSeek 链路（各 R=10）
 * 达成交叉核对」，即控制厂商变量、只测采样稳定性。跨厂商的重合度作为探索指标保留，
 * 不再充当「能不能外推」的判据——两家不同厂商本来就该说得不一样。
 */
export interface GateVerdict {
  status: "passed" | "rejected" | "skipped";
  /** 判据口径。cross_engine 仅用于回读旧工件，新跑一律 same_engine */
  mode: "same_engine" | "cross_engine";
  reason: string;
  thresholds: { minJaccard: number; maxDelta: number };
  /** 参与比对的两条链路；同引擎双组时两个元素相同（如 [deepseek, deepseek]） */
  chains: EngineId[];
  /** 做闸口的那一家引擎 */
  primaryEngine: EngineId | null;
  /** 主引擎 A / B 两组各自的有效回答数 */
  groups: { a: number; b: number } | null;
  jaccard: number | null;
  /** 两条链路提及率之差（百分点） */
  mentionDelta: number | null;
  /** 跨引擎重合度：只作探索参考，不参与判定 */
  exploratory: { pairs: Array<{ a: EngineId; b: EngineId; jaccard: number }> } | null;
}

/** 报告证据：一条可直接回溯到原文的回答 */
export interface Evidence {
  engine: EngineId;
  question: string;
  answer: string;
  brandMentioned: boolean;
  explicitUnknown: boolean;
  judged: "observed" | "explicit_unknown" | "missing";
  round: number;
}

/** 引擎运行状态（面板徽标用） */
export interface EngineRuntimeStatus {
  engine: EngineId;
  name: string;
  /** configured = 有 key；unconfigured = 没配 key（不是失败） */
  status: "ok" | "error" | "skipped" | "unconfigured";
  calls: number;
  ok: number;
  failed: number;
  errorCode: EngineErrorCode | null;
}

export interface CostEstimate {
  /** 付费直连调用数（= 有效调用，按 token 计费） */
  aiCalls: number;
  /** 参与链路的引擎数 */
  chains: number;
  note: string;
}

/** 提交诊断的请求 */
export interface DiagnosisRequest {
  brandName: string;
  /** 品牌别名（可选，逗号分隔由调用方拆好）：AI 回答里可能用简称/英文名，靠它补判定 */
  aliases?: string[];
  /**
   * 关键事实（可选）：价格带 / 资质 / 服务范围。
   * 只用于「品牌防御」题的核对——AI 提到你时有没有讲到这些事实，不代表它在编造。
   */
  facts?: string[];
  officialSite?: string;
  industry?: string;
  /** 品类词（问题模板里的占位替换）；不传则用行业内置表 */
  categoryTerm?: string;
  competitors?: string[];
  sampling?: {
    profile?: SampleSpec["profile"];
    rounds?: number;
    questions?: string[];
  };
}

/** 报告（诊断结果 DTO）—— 页面只读它，页面不再自己算任何数字 */
export interface DiagnosisReport {
  runId: string;
  createdAt: string;
  brandName: string;
  /** 客户没填就是没填，不用空字符串假装填过（报告里显示「未注明」） */
  industry: string | null;
  categoryTerm: string | null;
  /** 采样口径与计数 */
  spec: SampleSpec;
  sample: SampleTally;
  /** 主品牌提及率（分母 = 有效回答） */
  mentionRate: RateStat;
  /**
   * 候选命中率（v2 起）：只在「应该给候选名单」的题面（expectsList=true）上算。
   * 旧报告没有这个字段 → 报告页按 undefined 处理，不显示。
   */
  candidate?: CandidateStat;
  /** 题集指纹：冻结后复测必须同 hash，改题即新基线 */
  questionSet?: QuestionSetFingerprint;
  /** 首位提及排名（v2.1 起）：你在答案里是第几个被点到的 */
  firstMention?: FirstMentionStat;
  /** 品牌防御核对（客户填了关键事实才算）：这些事实在防御题里被 AI 讲到了几条 */
  factCoverage?: FactCoverageRow[];
  byEngine: EngineRate[];
  citationDomains: CitationDomainRow[];
  citationDomainMeta: CitationDomainMeta;
  competitorMentions: CompetitorMention[];
  gate: GateVerdict;
  evidence: Evidence[];
  engineStatus: EngineRuntimeStatus[];
  cost: CostEstimate;
  /** 口径提示：这份报告测了什么、没测什么 */
  warnings: string[];
  /** 能力边界（写死在代码里，不靠人记） */
  limits: string[];
}

/** 候选命中率：分母只算 expectsList=true 的有效回答 */
export interface CandidateStat {
  rate: RateStat;
  /** 参与计算的格子数（expectsList=true 且 status=ok） */
  cells: number;
  /** 其中被列入候选（candidateMention / brandMentioned）的格子数 */
  mentions: number;
  /** 分平台候选率：平台来源生态差异极大，合算会掩盖问题 */
  byEngine: Array<{ engine: EngineId; name: string; rate: RateStat; cells: number }>;
}

export interface QuestionSetFingerprint {
  /** 例：standard-v2 / baseline-v2 */
  id: string;
  version: number;
  /** 题面文本排序后拼接的 sha256 */
  sha256: string;
}

/** 首位提及排名统计：只统计"提到了品牌且能算出排名"的格子 */
export interface FirstMentionStat {
  /** 参与统计的格子数（提到了品牌） */
  ranked: number;
  /** 排名第 1（在竞品之前被点到）的格子数 */
  first: number;
  /** 平均排名（保留 2 位小数） */
  avgRank: number | null;
}

/** 一条关键事实在防御题里的覆盖情况 */
export interface FactCoverageRow {
  fact: string;
  /** 检查过的防御题有效回答数 */
  cells: number;
  /** 讲到这条事实的回答数 */
  hits: number;
}

export type JobStatus = "queued" | "running" | "succeeded" | "failed";
export type StageName = "collect" | "stats" | "gate";
export type StageStatus = "pending" | "running" | "succeeded" | "failed" | "skipped";

export interface StageState {
  status: StageStatus;
  startedAt: string | null;
  finishedAt: string | null;
  attempt: number;
  error: string | null;
  /** 一句话说明（skipped 时要写清为什么跳过） */
  note: string | null;
}

export interface DiagnosisJob {
  id: string;
  createdAt: string;
  updatedAt: string;
  status: JobStatus;
  request: DiagnosisRequest;
  stages: Record<StageName, StageState>;
  report: DiagnosisReport | null;
  error: { code: string; message: string } | null;
  /**
   * 是否已成功归档到云端（作业收官时写穿透成功后置 true）。
   *
   * 存在的理由：报告页要对客户说「重启也不影响访问」，这句话必须基于事实而不是
   * 「配置里填了地址」。推送失败时它保持 false，页面就该说「重启后会失效」。
   */
  cloudArchived?: boolean;
}

/** 历史列表用的精简视图：表格只用这几列，没必要把整份报告（含全部回答原文）序列化给浏览器 */
export interface JobSummary {
  id: string;
  brandName: string;
  industry: string | null;
  categoryTerm: string | null;
  status: JobStatus;
  /** 报告不存在或未测时为 null（不是 0） */
  mentionRate: number | null;
  valid: number;
  hasReport: boolean;
  createdAt: string;
  updatedAt: string;
  /** 带签名的报告地址（服务端签好，客户端不拼 URL） */
  href: string;
}

/** 能力边界：这些是设计上的取舍，不是 bug，报告里要说出来 */
export const REPORT_LIMITS: readonly string[] = [
  "只测 AI 回答层：报告里每个数字都来自 AI 平台对本次题面的真实回答，不含内容平台语料、不含联网检索、不含第三方扫描。",
  "单次快照：回答是「此刻这个模型这样回答」，模型版本、温度、上下文都会让它漂移；不给时间序列结论。",
  "文本出现 ≠ 被推荐：提及率只统计品牌文本是否出现，不判推荐位次、不判情感、不判事实准确性。",
  "不做主体消歧：同名不同主体（如「苹果」公司 vs 水果）仍需人工复核，报告只给可回溯原文。",
  "未测就是未测：没有有效回答时显示「未测」，不显示 0%，也不用历史数据顶替。",
];
