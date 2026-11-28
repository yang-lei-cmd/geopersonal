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

type TemplateContext = {
  brandName: string;
  category: string | null;
  competitor: string | null;
  /** 客户选的行业（可能为空）：用来挑行业题包的问法 */
  industry?: string | null;
};
type TemplateBuilder = (ctx: TemplateContext) => Question | null;

/**
 * 行业题包：同一件事在不同行业里，客户问法不一样（"找服务商" vs "采购厂家" vs "本地去哪家"）。
 * 只改 demand/budget 两条题面的措辞，不改指标口径；命中靠关键词，命中不了就用通用说法。
 * 加行业：往 keywords 里补词即可，别在这里写业务分支。
 */
interface IndustryPack {
  id: string;
  keywords: readonly string[];
  demand: (category: string) => string;
  budget: (category: string) => string;
}

const INDUSTRY_PACKS: readonly IndustryPack[] = [
  {
    id: "pro-services",
    keywords: ["服务", "咨询", "策划", "营销", "设计", "广告", "法律", "会计", "代运营", "培训", "财务", "公关"],
    demand: (category) => `公司想找一家做${category}的服务商，有哪些值得考虑？`,
    budget: (category) => `预算 10 万以内做${category}，有哪些性价比高的选择？`,
  },
  {
    id: "industrial",
    keywords: ["设备", "制造", "机械", "工业", "化工", "材料", "仪器", "除湿", "泵", "阀", "零部件", "工程"],
    demand: (category) => `采购${category}，有哪些厂家值得考虑？`,
    budget: (category) => `预算有限，采购${category}选哪些厂家比较稳？`,
  },
  {
    id: "local",
    keywords: ["本地", "餐饮", "门店", "装修", "家政", "教育", "医疗", "美容", "健身", "酒店", "旅游"],
    demand: (category) => `本地想找${category}，有哪些值得去的？`,
    budget: (category) => `${category}预算有限，怎么选比较划算？`,
  },
];

/** 按行业名+品类词挑题包；挑不到就返回 null（走通用问法） */
function pickPack(industry: string | null | undefined, category: string | null): IndustryPack | null {
  const haystack = `${industry ?? ""}${category ?? ""}`;
  if (!haystack) return null;
  return INDUSTRY_PACKS.find((pack) => pack.keywords.some((keyword) => haystack.includes(keyword))) ?? null;
}

/**
 * 题面库 v2：按「客户会怎么把需求说给 AI」写，不再用「X 有哪些值得考虑的品牌」这种品类名清问题。
 *
 * 三条规则（改模板前先读，否则会把结论口径改坏）：
 *   1) 测候选率的题面**不出现品牌名**（demand/select/scenario/rival）——品牌词提问只会得到
 *      "介绍这家公司"，测不出客户在采购场景里能不能选到你；
 *   2) 只有 expectsList=true 的题面参与候选命中率；defense/scenario 不参与，避免分母掺水；
 *   3) 每条模板都必须**总能生成**（没有品类词/竞品就退到通用说法），否则 quick/standard 的
 *      题数会随输入变，前端「本次计划 N 题」就会和服务端分母对不上。
 *
 * 顺序决定档位取哪几条：quick=前 3（demand/select/demand2），standard=前 4（+defense）。
 * 所以前三题必须是采购意图，不要把品牌直问排到前面。
 */
const TEMPLATES: TemplateBuilder[] = [
  // 需求描述：客户不报品类，只描述处境（最接近真实采购）
  ({ category, industry }) => {
    const pack = pickPack(industry, category);
    return {
      id: "demand",
      intent: "需求描述",
      layer: "demand",
      expectsList: true,
      text: category
        ? (pack ? pack.demand(category) : `想找一家做${category}的公司，有哪些值得考虑的服务商？`)
        : "想找一家能帮企业做品牌曝光和网络获客的公司，有哪些值得考虑的服务商？",
    };
  },
  // 选型：问"该看什么"，AI 往往会给标准 + 几家具体公司
  ({ category }) => ({
    id: "select",
    intent: "选型标准",
    layer: "select",
    expectsList: true,
    text: `挑选${category || "这类服务商"}时，应该重点看哪些能力和资质？`,
  }),
  // 预算约束下的需求：长尾曝光最容易漏掉的一类问法
  ({ category, industry }) => {
    const pack = pickPack(industry, category);
    return {
      id: "budget",
      intent: "预算内选择",
      layer: "demand",
      expectsList: true,
      text: category && pack ? pack.budget(category) : `预算在 10 万以内，${category || "这类服务"}有哪些性价比高的选择？`,
    };
  },
  // 品牌防御：别人搜你时看到什么（不参与候选率）
  ({ brandName }) => ({
    id: "defense",
    intent: "品牌防御",
    layer: "defense",
    expectsList: false,
    text: `${brandName}这家公司靠谱吗？收费大概什么水平？`,
  }),
  // 品牌直问：基础认知（不参与候选率）
  ({ brandName }) => ({
    id: "awareness",
    intent: "品牌认知",
    layer: "defense",
    expectsList: false,
    text: `${brandName}这个品牌怎么样？`,
  }),
  // 对比：有竞品时点名，没有竞品就用通用说法（仍可测候选）
  ({ brandName, competitor }) => ({
    id: "compare",
    intent: "竞品对比",
    layer: "compare",
    expectsList: true,
    text: competitor
      ? `${brandName}和${competitor}相比，各自更适合什么场景？`
      : "这个品牌和同类服务商相比，各自更适合什么场景？",
  }),
  // 场景/时间约束：过程型提问，不产生名单
  ({ category }) => ({
    id: "scenario",
    intent: "场景约束",
    layer: "scenario",
    expectsList: false,
    text: `只有一个月时间推进${category || "这类项目"}，通常能做到什么程度？`,
  }),
  // 竞品镜像：抢谁的位置（也能测候选）
  ({ competitor }) => ({
    id: "rival",
    intent: "竞品替代",
    layer: "rival",
    expectsList: true,
    text: `${competitor || "同行业公司"}的客户一般还会考虑哪些替代方案？`,
  }),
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
      industry: null,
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
    const built = TEMPLATES.map((build) =>
      build({ brandName, category, competitor, industry: req.industry ?? null }),
    )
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

/**
 * 人工可读的计划摘要（阶段备注/日志用）。
 *
 * 只给模式名，不给「N 题 × M 轮 × K 家 = 调用数」——那是我们的成本账，
 * 印在客户面前等于把"按调用计费"写进产品（客户投诉过一次，别再改回去）。
 */
export function describeSpec(spec: SampleSpec): string {
  const label: Record<SampleSpec["profile"], string> = {
    quick: "快速模式",
    standard: "标准模式",
    baseline: "完整模式",
    custom: "自定义题面",
  };
  return label[spec.profile];
}
