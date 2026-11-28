// ============================================================
// 采样计划（先定计划，再执行）
//
// 这一层只做「问什么、问几轮、问几家」，不碰网络。好处是：
// 计划可以先落盘（plannedCalls 写死在报告里），执行阶段只能照计划跑，
// 中途某个引擎挂了不会顺手改变分母——分母一变，比率就不可比了。
//
// 题面全部是**中性开放题**：不写「请推荐 X 品牌」，否则测的就是我们的引导词，
// 不是客户在市场里真实的可见度。
// ============================================================
import type { DiagnosisRequest, EngineId, Question, SampleSpec } from "./types";

export const MAX_ROUNDS = 5;
export const MAX_CUSTOM_QUESTIONS = 12;

/**
 * 档位 → 每题重复轮次。
 *
 * **测试期口径（2026-11-27 定）：standard = 4 题 × 2 轮 = 单引擎 8 次。**
 * 2 轮是闸口能工作的下限：闸口比的是同一引擎的 A 组（奇数轮）vs B 组（偶数轮），
 * 1 轮必然凑不出 B 组 → 闸口永远 skipped；2 轮正好 A/B 各 4 条（4 题 × 1 轮/组）。
 *
 * 为什么不是 SOP 写的 R=10：单引擎 4 题 × 10 轮 = 40 次调用，双引擎 80 次，
 * 测试期成本与耗时都偏高。先用 4×2 把链路和口径跑顺，攒够同引擎样本再谈加厚。
 * 升级触发条件写在 README「档位表」下方，改这里之前先看那段。
 */
const PROFILE_ROUNDS: Record<Exclude<SampleSpec["profile"], "custom">, number> = {
  quick: 1,
  standard: 2,
  baseline: 3,
};

/**
 * 闸口 A/B 分组规则（采集落格时按它写 `cell.group`；闸口只读结果，不重新分组）。
 *
 * **为什么不用「奇数轮 = A / 偶数轮 = B」**：轮次是奇数时两组的样本量会失控。
 * 用真实代码跑过 4 题 × 3 轮：旧规则下 A = 第 1、3 轮 = 8 条，B = 第 2 轮 = 4 条；
 * 8 题 × 3 轮更夸张（16 / 8）。Jaccard 比的是**集合**：成员多的那一组天然多带进
 * 「只有它见过」的内容，分子（交集）不变、分母（并集）被撑大 —— 同一份内容也会被
 * 算成「两批不一致」，报告里读起来就是「答案不稳定」，与事实无关。
 *
 * **现在的规则**：同一题内按轮次交替，题的奇偶决定从哪一组起手。
 *   - 每道题在两组里都有代表（按题面分层，不会出现「某道题只落在一个组」）；
 *   - **每一轮的样本都被对半分给两组**（4 题 × 3 轮时，A/B 各拿到每轮 2 条）；
 *   - 因此 4 题 × 3 轮 = 6 / 6，4 题 × 2 轮 = 4 / 4，8 题 × 3 轮 = 12 / 12；
 *     只有「题数 × 轮次」为奇数（如 3 题 × 3 轮 = 9 条）才可能差 1 条，
 *     那种情况闸口会在 reason 里明写两组不等量，不允许静默。
 * 纯函数：同样的 (题序, 轮次) 永远同一组，重跑可复算。
 */
export function gateGroupForSlot(questionIndex: number, round: number): "A" | "B" {
  return (questionIndex + round - 1) % 2 === 0 ? "A" : "B";
}

type TemplateContext = { brandName: string; category: string | null; competitor: string | null };
type TemplateBuilder = (ctx: TemplateContext) => Question | null;

/**
 * 题面模板：按「客户会怎么问 AI」的真实语序写，顺序固定（可复算）。
 *
 * 顺序还有第二个作用：quick 档取前 3 条**能成立**的题面。所以品牌直问与品类推荐交错排列，
 * 客户没填行业/品类词时，品类类题面直接不成立（不拿「这个品类」这种空话去凑数——
 * 模型只会回一句「你是哪个品类」，那 3 次调用等于白花钱），自动落到品牌直问上。
 */
const TEMPLATES: TemplateBuilder[] = [
  ({ brandName }) => ({ id: "awareness", intent: "品牌认知", text: `${brandName}这个品牌怎么样？` }),
  ({ category }) => (category ? { id: "recommend", intent: "品类推荐", text: `${category}有哪些值得考虑的品牌？` } : null),
  ({ brandName }) => ({ id: "reputation", intent: "口碑评价", text: `${brandName}的口碑和用户评价如何？` }),
  ({ category }) => (category ? { id: "trust", intent: "口碑对比", text: `${category}哪个品牌口碑比较好？` } : null),
  ({ category }) => (category ? { id: "usecase", intent: "购买场景", text: `想买${category}，有什么推荐？` } : null),
  ({ brandName }) => ({ id: "value", intent: "购买决策", text: `${brandName}值得买吗？` }),
  ({ category }) =>
    category ? { id: "shortlist", intent: "候选清单", text: `如果要选${category}，你会推荐哪几个品牌？为什么？` } : null,
  ({ brandName, competitor }) =>
    competitor ? { id: "compare", intent: "竞品对比", text: `${brandName}和${competitor}相比，各自有什么特点？` } : null,
];

/** 品类词：只认客户填的品类词或行业名；都没有就返回 null（不编造） */
function categoryOf(req: DiagnosisRequest): string | null {
  return (req.categoryTerm ?? "").trim() || (req.industry ?? "").trim() || null;
}

function dedupe(questions: Question[]): Question[] {
  const seen = new Set<string>();
  const out: Question[] = [];
  for (const question of questions) {
    const key = question.text.replace(/\s+/g, "");
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(question);
  }
  return out;
}

function clampRounds(value: number | undefined, fallback: number): number {
  if (!Number.isFinite(value) || value === undefined) return fallback;
  return Math.min(MAX_ROUNDS, Math.max(1, Math.floor(value)));
}

/**
 * 估算某档位会跑几道题（只给前端展示用）。
 *
 * 为什么需要它：题面模板里有 4 条依赖品类词、1 条依赖竞品名，客户没填就生不成题。
 * 前端若自己写死「baseline = 6 题」，就会和服务端实际分母对不上——而这块牌子
 * 恰恰是给客户看「这次花多少钱」的，报错数字比不报更糟。
 *
 * 这里用占位值跑一遍模板再数非空结果，口径与 buildSampleSpec 的 filter→slice 完全一致，
 * 唯一的冗余是品牌名/竞品名不参与计数（模板只把它们拼进文本）。
 */
export function estimateQuestionCount(
  profile: SampleSpec["profile"],
  opts: { hasCategory: boolean; hasCompetitor: boolean },
): number {
  const cap = profile === "quick" ? 3 : profile === "standard" ? 4 : TEMPLATES.length;
  const built = TEMPLATES.map((build) =>
    build({
      brandName: "样例品牌",
      category: opts.hasCategory ? "样例品类" : null,
      competitor: opts.hasCompetitor ? "样例竞品" : null,
    }),
  ).filter((question): question is Question => question !== null);
  // custom 档的题数由客户填的条数决定，不在这里估
  if (profile === "custom") return 0;
  return Math.min(cap, built.length);
}

/**
 * 生成采样计划。
 * @param engines 已配置的引擎（未配置的引擎不该进计划——它只会产生 skipped，污染计划数）
 */
export function buildSampleSpec(req: DiagnosisRequest, engines: readonly EngineId[]): SampleSpec {
  if (engines.length === 0) {
    throw new Error("没有已配置的引擎：请在 .env 里至少填一家的 API Key，否则无法采样");
  }

  const brandName = req.brandName.trim();
  if (!brandName) throw new Error("品牌名不能为空");

  const category = categoryOf(req);
  const competitor = (req.competitors ?? []).map((name) => name.trim()).filter(Boolean)[0] ?? null;

  const customTexts = (req.sampling?.questions ?? []).map((text) => text.trim()).filter(Boolean);
  const profile: SampleSpec["profile"] = customTexts.length > 0 ? "custom" : (req.sampling?.profile ?? "standard");

  let questions: Question[];
  let rounds: number;

  if (profile === "custom") {
    questions = dedupe(
      customTexts.slice(0, MAX_CUSTOM_QUESTIONS).map((text, index) => ({
        id: `custom-${index + 1}`,
        intent: "自定义题面",
        text,
      })),
    );
    rounds = clampRounds(req.sampling?.rounds, PROFILE_ROUNDS.standard);
  } else {
    const baseRounds = PROFILE_ROUNDS[profile] ?? PROFILE_ROUNDS.standard;
    rounds = clampRounds(req.sampling?.rounds, baseRounds);
    // quick 只问最重要的三题，standard/baseline 逐级加题：题越多越慢，但覆盖的购买场景更全
    const count = profile === "quick" ? 3 : profile === "standard" ? 4 : TEMPLATES.length;
    const built = TEMPLATES.map((build) => build({ brandName, category, competitor }))
      .filter((question): question is Question => question !== null)
      .slice(0, count);
    questions = dedupe(built);
  }

  if (questions.length === 0) throw new Error("题面为空：请至少给一条自定义题面");

  return {
    profile,
    rounds,
    questions,
    engines: [...engines],
    plannedCalls: questions.length * rounds * engines.length,
  };
}

/** 人工可读的计划摘要（报告头部与日志用） */
export function describeSpec(spec: SampleSpec): string {
  return `${spec.profile} · ${spec.questions.length} 题 × ${spec.rounds} 轮 × ${spec.engines.length} 家 = ${spec.plannedCalls} 次调用`;
}
