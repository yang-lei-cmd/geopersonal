/**
 * 深度诊断：意图覆盖矩阵（5×7）+ 语义对齐度。
 *
 * 设计约束（和 review 结论对齐，绝不为了「有数字」而造数字）：
 *  1) 问题集是**冻结**的、**不含品牌名**的品类问题，{cat} 用行业品类词替换；
 *     含品牌名的问题会把品牌直接喂进提示词，测出来的「提及」是提示词回声，不是可见度。
 *  2) 抽样是**确定性的**（不随机、不随运行漂移），未抽到的格子保持 null，
 *     前端显示「未测」，绝不补 0 也不补估算值。
 *  3) 语义对齐度是 **LLM-as-judge 的二次调用**：独立判定「回答是否切题」，
 *     判不出来（解析失败/调用失败）就记 null 并从分母里剔除，不猜。
 *  4) 每次调用都有超时与整体预算，超预算就停手并把剩余格子留在 null。
 */
import { assertEgressAllowed } from "./egress";
import type { DeepAnalysisMeta, DeepProbe, EvidenceItem } from "./types";
import { SCENE_DIMS, INTENT_DIMS } from "./types";

/**
 * 冻结问题集：[意图][场景] → 问题模板。
 * 行序必须与 INTENT_DIMS 一致，列序必须与 SCENE_DIMS 一致（有单测守护）。
 */
export const DEEP_QUESTIONS: readonly (readonly string[])[] = [
  // 了解品牌
  [
    "{cat}有哪些值得关注的品牌？",
    "{cat}主要看哪些功能和参数？",
    "{cat}哪个品牌口碑比较好？",
    "{cat}一般什么价位？",
    "除了常见大牌，还有哪些{cat}品牌值得看？",
    "{cat}怎么挑选？新手怎么入门？",
    "在哪里能看到{cat}品牌的官方信息和参数？",
  ],
  // 对比选择
  [
    "{cat}品牌之间怎么对比？",
    "{cat}不同品牌的功能差异大吗？",
    "{cat}哪个牌子好评更多？",
    "同价位的{cat}怎么选？",
    "想找{cat}的替代品牌，有哪些？",
    "{cat}选购对比要看哪些指标？",
    "{cat}品牌的官方对比参数在哪看？",
  ],
  // 购买决策
  [
    "买{cat}推荐哪个品牌？",
    "{cat}哪些功能是必须的？",
    "{cat}买了之后容易后悔吗？",
    "预算有限怎么买{cat}？",
    "{cat}有没有更划算的替代方案？",
    "第一次买{cat}要注意什么？",
    "{cat}的官方购买渠道有哪些？",
  ],
  // 使用场景
  [
    "{cat}适合什么场景使用？",
    "{cat}在特定场景下表现如何？",
    "{cat}实际使用体验怎么样？",
    "高频使用{cat}值得多花钱吗？",
    "换个场景用{cat}，有别的选择吗？",
    "{cat}怎么用效果更好？",
    "{cat}的官方使用说明在哪？",
  ],
  // 售后信任
  [
    "{cat}哪个品牌售后好？",
    "{cat}的质保和售后政策怎么查？",
    "{cat}售后口碑怎么样？",
    "{cat}维修保养贵吗？",
    "担心售后，{cat}有更省心的品牌吗？",
    "{cat}出问题怎么报修？",
    "{cat}品牌的官方售后入口在哪？",
  ],
];

export const DEEP_CELLS_TOTAL = INTENT_DIMS.length * SCENE_DIMS.length;

/** 单次引擎调用的最大输出 token：矩阵只要「提没提」，判别只要一行 JSON */
const ANSWER_MAX_TOKENS = 900;
const JUDGE_MAX_TOKENS = 80;

function clampInt(value: number, min: number, max: number, fallback: number): number {
  if (!Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(value)));
}

/**
 * 确定性抽样：把 n 个格子摊到 5 个意图行上（每行至少 1 格），行内按列等距取，
 * 且每行的列起点随行号轮转——否则 n=10 会在 7 列里只落在同样的两列上，
 * 矩阵只剩两根竖向条纹，看上去像「只测了两种问法」。
 * 同一组参数多次运行抽到的格子完全一致（可比、可复现），未抽到的保持 null。
 */
export function selectDeepCells(sampleMax: number): { row: number; col: number }[] {
  const n = clampInt(sampleMax, 1, DEEP_CELLS_TOTAL, 10);
  const rows = INTENT_DIMS.length;
  const cols = SCENE_DIMS.length;
  // 先每行 1 格，余下的按行序逐行 +1，保证总数恰好等于 n
  const perRow = new Array<number>(rows).fill(0);
  for (let i = 0; i < Math.min(n, rows); i++) perRow[i] = 1;
  let extra = n - Math.min(n, rows);
  for (let i = 0; extra > 0; i = (i + 1) % rows, extra--) perRow[i] += 1;

  const cells: { row: number; col: number }[] = [];
  for (let row = 0; row < rows; row++) {
    const count = perRow[row];
    if (count <= 0) continue;
    const stride = cols / count;
    // 行内起点轮转（+2 与 7 互质，n=10 时两行之间列不重复）
    const offset = (row * 2) % cols;
    const used = new Set<number>();
    for (let k = 0; k < count; k++) {
      let col = (offset + Math.floor(k * stride + stride / 2)) % cols;
      while (used.has(col)) col = (col + 1) % cols;
      used.add(col);
      cells.push({ row, col });
    }
  }
  return cells;
}

/** 把模板里的 {cat} 换成行业品类词；品类词缺失时返回 null（调用方据此跳过） */
export function renderDeepQuestion(row: number, col: number, categoryTerm: string | null): string | null {
  const cat = String(categoryTerm ?? "").trim();
  if (!cat) return null;
  const tpl = DEEP_QUESTIONS[row]?.[col];
  if (!tpl) return null;
  return tpl.replaceAll("{cat}", cat);
}

export interface DeepEngineCreds {
  id: string;
  base: string;
  model: string;
  key: string;
}

export interface DeepAnalysisInput {
  brandName: string;
  categoryTerm: string | null;
  engine: DeepEngineCreds | null;
  sampleMax: number;
  /** 单次引擎调用超时 */
  callTimeoutMs: number;
  /** 整个深度诊断的预算 */
  budgetMs: number;
  /** 明确未测能力的说明，命中即追加到结果里 */
  measurementLimits?: string[];
}

export interface DeepAnalysisOutput {
  intentCoverage: (0 | 1 | null)[][];
  semanticAlignment: number | null;
  deepMeta: DeepAnalysisMeta;
  deepProbes: DeepProbe[];
  warnings: string[];
  measurementLimits: string[];
}

/** 判「回答是否点名提到了品牌」：与主扫描同一口径（拒绝/未确认不算命中） */
function brandTextMentioned(answer: string, brand: string): boolean {
  const a = String(answer ?? "");
  const b = String(brand ?? "").trim();
  if (!a || !b) return false;
  // 明确的「我不知道 / 无法确认」句式，即使里面出现了品牌字样也不算可见
  const refusal =
    /(无法确认|不能确认|无法确定|没有(?:找到|检索到|查到|获取到)|未找到|资料不足|信息不足|缺乏可靠|无法核实|无法提供|不了解|不掌握)/;
  if (refusal.test(a) && !/推荐|建议|值得|优势|特点|口碑/.test(a)) return false;
  const idx = a.indexOf(b);
  if (idx < 0) return false;
  // 出现在「不是/并非」否定语境里不算
  const before = a.slice(Math.max(0, idx - 12), idx);
  return !/(不是|并非|不属于|非)\s*$/.test(before);
}

/** 从 judge 返回文本里抠出 {aligned,reason}；抠不出/不合法返回 null（不猜） */
export function parseJudgeVerdict(text: string): { aligned: 0 | 1; reason: string } | null {
  const raw = String(text ?? "");
  const start = raw.indexOf("{");
  const end = raw.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw.slice(start, end + 1));
  } catch {
    return null;
  }
  if (!parsed || typeof parsed !== "object") return null;
  const obj = parsed as Record<string, unknown>;
  const v = obj.aligned;
  const aligned = v === 1 || v === "1" || v === true ? 1 : v === 0 || v === "0" || v === false ? 0 : null;
  if (aligned === null) return null;
  const reason = typeof obj.reason === "string" ? obj.reason.slice(0, 40) : "";
  return { aligned, reason };
}

async function callChat(
  engine: DeepEngineCreds,
  messages: { role: "system" | "user"; content: string }[],
  maxTokens: number,
  timeoutMs: number,
  signal?: AbortSignal
): Promise<string> {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), Math.max(1000, timeoutMs));
  const onAbort = () => ctrl.abort();
  signal?.addEventListener("abort", onAbort, { once: true });
  try {
    // 出网闸门：与主链路同一份白名单（见 lib/egress.ts）
    const target = assertEgressAllowed(
      `${engine.base.replace(/\/+$/, "")}/chat/completions`,
      "深度诊断直连"
    ).toString();
    const res = await fetch(target, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${engine.key}`,
      },
      body: JSON.stringify({
        model: engine.model,
        messages,
        temperature: 0.2,
        max_tokens: maxTokens,
      }),
      signal: ctrl.signal,
    });
    if (!res.ok) throw new Error(`engine http ${res.status}`);
    const data = (await res.json()) as {
      choices?: { message?: { content?: unknown } }[];
    };
    const content = data?.choices?.[0]?.message?.content;
    return typeof content === "string" ? content : "";
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  }
}

/**
 * 跑深度诊断。永不抛错：任何失败都退化成「未测 + 原因」，让主报告照常出。
 */
export async function runDeepAnalysis(input: DeepAnalysisInput): Promise<DeepAnalysisOutput> {
  const limits = [...(input.measurementLimits ?? [])];
  const warnings: string[] = [];
  const cells: (0 | 1 | null)[][] = INTENT_DIMS.map(() => SCENE_DIMS.map(() => null));
  const probes: DeepProbe[] = [];
  const started = Date.now();
  const sampleMax = clampInt(input.sampleMax, 1, DEEP_CELLS_TOTAL, 10);

  const baseMeta = (): DeepAnalysisMeta => ({
    engine: input.engine?.id ?? null,
    asked: probes.length,
    planned: sampleMax,
    cellsTotal: DEEP_CELLS_TOTAL,
    sampleMax,
    judged: 0,
    aligned: 0,
    elapsedMs: Date.now() - started,
    truncated: false,
  });

  const categoryTerm = String(input.categoryTerm ?? "").trim();
  if (!categoryTerm) {
    const reason = "未匹配到行业品类词，深度诊断未执行（避免把品牌名塞进问题模板）";
    warnings.push(reason);
    return {
      intentCoverage: cells,
      semanticAlignment: null,
      deepMeta: { ...baseMeta(), skippedReason: reason, planned: 0 },
      deepProbes: [],
      warnings,
      measurementLimits: limits,
    };
  }
  if (!input.engine) {
    const reason = "本次没有可用引擎凭证，深度诊断未执行";
    warnings.push(reason);
    return {
      intentCoverage: cells,
      semanticAlignment: null,
      deepMeta: { ...baseMeta(), skippedReason: reason, planned: 0 },
      deepProbes: [],
      warnings,
      measurementLimits: limits,
    };
  }

  const targets = selectDeepCells(sampleMax);
  let judged = 0;
  let aligned = 0;
  let truncated = false;
  let failures = 0;

  for (const cell of targets) {
    if (Date.now() - started > input.budgetMs) {
      truncated = true;
      break;
    }
    const question = renderDeepQuestion(cell.row, cell.col, categoryTerm);
    if (!question) break;

    let answer = "";
    try {
      answer = await callChat(
        input.engine,
        [
          {
            role: "system",
            content:
              "你是中文问答助手。请针对用户问题给出实用、具体的回答；不确定的信息要说明不确定，不要编造。",
          },
          { role: "user", content: question },
        ],
        ANSWER_MAX_TOKENS,
        input.callTimeoutMs
      );
    } catch {
      failures++;
      continue; // 这一格保持 null：调用失败不是「未提及」
    }
    if (!answer.trim()) {
      failures++;
      continue;
    }

    const mentioned = brandTextMentioned(answer, input.brandName);
    cells[cell.row][cell.col] = mentioned ? 1 : 0;

    // 语义对齐：独立判定这次回答有没有真的回答问题
    let verdict: 0 | 1 | null = null;
    let verdictReason = "";
    try {
      const judgeText = await callChat(
        input.engine,
        [
          {
            role: "system",
            content:
              '你是严格的口径审核员。判断【回答】是否切题回答了【问题】。只输出 JSON：{"aligned":0,"reason":"不超过20字"}。' +
              "aligned=1 表示回答切题且有可用信息；aligned=0 表示拒答、声明无法确认、跑题、或没有提供任何可用信息。",
          },
          { role: "user", content: `【问题】${question}\n【回答】${answer.slice(0, 3000)}` },
        ],
        JUDGE_MAX_TOKENS,
        Math.min(input.callTimeoutMs, 20000)
      );
      const parsed = parseJudgeVerdict(judgeText);
      if (parsed) {
        verdict = parsed.aligned;
        verdictReason = parsed.reason;
      }
    } catch {
      verdict = null;
    }
    if (verdict !== null) {
      judged++;
      if (verdict === 1) aligned++;
    }

    probes.push({
      intent: INTENT_DIMS[cell.row],
      scene: SCENE_DIMS[cell.col],
      question,
      engine: input.engine.id,
      brandMentioned: mentioned,
      aligned: verdict,
      judgeReason: verdictReason || undefined,
      answerChars: answer.length,
      excerpt: answer.replace(/\s+/g, " ").slice(0, 160),
    });
  }

  if (truncated) {
    warnings.push(
      `深度诊断达到时间上限，已测 ${probes.length}/${targets.length} 个问题，剩余格子标记为「未测」`
    );
  }
  if (failures > 0) {
    warnings.push(`深度诊断有 ${failures} 个问题调用失败，对应格子标记为「未测」（不是未提及）`);
  }
  if (probes.length > 0 && probes.length < targets.length && !truncated) {
    warnings.push(`深度诊断只完成 ${probes.length}/${targets.length} 个问题，未完成的格子保持「未测」`);
  }
  limits.push(
    `意图覆盖矩阵为确定性抽样：计划 ${targets.length} 格 / 共 ${DEEP_CELLS_TOTAL} 格，未测格子不参与任何计算`,
    "矩阵数值只表示「回答文本里是否出现品牌名」，不是推荐位次，也不代表模型会推荐该品牌",
    "语义对齐度由同模型二次判定（LLM-as-judge），只衡量回答是否切题，不是第三方人工标注"
  );

  return {
    intentCoverage: cells,
    semanticAlignment: judged > 0 ? Math.round((aligned / judged) * 1000) / 1000 : null,
    deepMeta: {
      engine: input.engine.id,
      asked: probes.length,
      planned: targets.length,
      cellsTotal: DEEP_CELLS_TOTAL,
      sampleMax,
      judged,
      aligned,
      elapsedMs: Date.now() - started,
      truncated,
    },
    deepProbes: probes,
    warnings,
    measurementLimits: limits,
  };
}

/** 深度问题是否切题，供测试与调用方复用 */
export function deepQuestionCells(): { intent: string; scene: string; template: string }[] {
  const out: { intent: string; scene: string; template: string }[] = [];
  for (let r = 0; r < INTENT_DIMS.length; r++) {
    for (let c = 0; c < SCENE_DIMS.length; c++) {
      out.push({ intent: INTENT_DIMS[r], scene: SCENE_DIMS[c], template: DEEP_QUESTIONS[r][c] });
    }
  }
  return out;
}

export type { EvidenceItem };
