// ============================================================
// 诊断表：把一份 report 翻成「用户能拿去开会」的六行结论
//
// 这一层只做翻译，不再算指标——所有数字都从 report 原样取，分母只有一个来源（lib/stages/stats.ts）。
// 三条产品纪律写在测试里（tests/diagnosis-table.test.mts）：
//   1. n = 0 说「不可判」，绝不说 0%；null 不是 0；
//   2. 每一行都必须带「依据」和「下一步动作」——只给分数不给动作的表是废表；
//   3. 不可判的维度显式进 unknowns，不许从表里悄悄消失。
//
// 阈值是给「普通读者」看的档位，不是统计显著性：n < 6 一律不下强弱结论。
// ============================================================
import { CSV_BOM, toCsv } from "./csv";
import type { DiagnosisReport } from "./types";

/** 少于这么多条有效回答，只给方向不给档位（95% 区间会有几十个百分点宽）。 */
export const DIAGNOSIS_MIN_N = 6;

/** 可见度：≥60% 强，≥30% 中。 */
export const VISIBILITY_STRONG = 0.6;
export const VISIBILITY_MEDIUM = 0.3;

/** 覆盖广度：每家引擎至少这么多条回答，才算「一家」——1 条回答里出现 1 次就是 100%，不能算覆盖。 */
export const COVERAGE_MIN_ENGINE_N = 2;

/** 覆盖广度：能看到你的引擎占 2/3 以上算「中」。 */
export const COVERAGE_MEDIUM_RATIO = 2 / 3;

/** 竞品对比：绝对差 ≥10 个百分点才算领先/落后，差距之内一律算胶着。 */
export const COMPETITION_MIN_GAP = 0.1;

/** 竞品样本门槛：n 太少的竞品不参与判定，否则 1/1 的竞品能把你判成落后。 */
export const COMPETITION_MIN_N = DIAGNOSIS_MIN_N;

/** 稳定性：闸口通过、但两组都不足 4 条时只给「中」——Jaccard 门槛本身只有 0.15。 */
export const STABILITY_MIN_GROUP = 4;

/** 信源：被引用回答占比 ≥50% 强，≥20% 中。 */
export const SOURCES_STRONG = 0.5;
export const SOURCES_MEDIUM = 0.2;

/** 样本：有效/计划 ≥80% 强，≥50% 中。 */
export const SAMPLE_STRONG = 0.8;
export const SAMPLE_MEDIUM = 0.5;

export type DiagnosisVerdict = "strong" | "medium" | "weak" | "unknown";

export const VERDICT_LABEL: Record<DiagnosisVerdict, string> = {
  strong: "强",
  medium: "中",
  weak: "弱",
  unknown: "不可判",
};

export type DiagnosisRowKey = "visibility" | "coverage" | "competition" | "stability" | "sources" | "sample";

export interface DiagnosisRow {
  key: DiagnosisRowKey;
  /** 行标题，例如「AI 可见度」 */
  label: string;
  /** 实测值（带分母），例如「62.5%（n = 8 条有效回答）」 */
  metric: string;
  verdict: DiagnosisVerdict;
  /** 一句话人话结论 */
  conclusion: string;
  /** 为什么这么判：分母、区间、口径 */
  basis: string;
  /** 下一步做什么——不能空 */
  action: string;
  /** 只在这行不可判时出现：一句话说明「为什么给不出结论」，供 unknowns 逐条列出 */
  unknownReason?: string;
}

export interface DiagnosisTable {
  brandName: string;
  runId: string;
  verdict: DiagnosisVerdict;
  headline: string;
  rows: DiagnosisRow[];
  /** 不可判的维度与原因，逐条列出 */
  unknowns: string[];
}

function pct(value: number | null): string {
  return value === null ? "不可判" : `${(value * 100).toFixed(1)}%`;
}

function verdictOf(value: number, strong: number, medium: number): DiagnosisVerdict {
  if (value >= strong) return "strong";
  if (value >= medium) return "medium";
  return "weak";
}


// ---------- 六行 ----------

function visibilityRow(report: DiagnosisReport): DiagnosisRow {
  const { p, n, ci95 } = report.mentionRate;
  const label = "AI 可见度";

  if (p === null || n === 0) {
    return {
      key: "visibility",
      label,
      metric: "不可判（n = 0，没有有效回答）",
      verdict: "unknown",
      conclusion: "这次一条有效回答都没拿到，无从判断 AI 会不会提到你",
      basis: `计划 ${report.sample.planned} 次调用：失败 ${report.sample.failed} 次，跳过 ${report.sample.skipped} 次`,
      action: "先确认至少一家引擎能通（key / 额度 / 出网白名单），再重跑一次",
      unknownReason: "一条有效回答都没有（n = 0），没有分母就没有结论",
    };
  }

  const ciText = ci95 ? `，95% 区间 ${pct(ci95[0])}–${pct(ci95[1])}` : "";
  const metric = `${pct(p)}（n = ${n} 条有效回答${ciText}）`;
  // 分母里混着「品牌直问」（「X 怎么样」这类题面必然带品牌名），所以它是提及率，不是主动推荐率。
  const wording = `分母 = ${n} 条有效回答，其中含品牌直问（题面里写了「${report.brandName}」），因此这是「提及率」而不是「主动推荐率」`;

  if (n < DIAGNOSIS_MIN_N) {
    return {
      key: "visibility",
      label,
      metric,
      verdict: "unknown",
      conclusion: `样本只有 ${n} 条有效回答，先看方向，别当结论`,
      basis: `n < ${DIAGNOSIS_MIN_N} 时区间太宽，换个题面就可能翻盘；当前提及率 ${pct(p)}`,
      action: "加轮次或加引擎（基线档 8 题 × 3 轮）再跑一次，再下判断",
      unknownReason: `有效回答只有 ${n} 条（低于 ${DIAGNOSIS_MIN_N} 条下限），提及率 ${pct(p)} 只能看方向`,
    };
  }

  const scored = verdictOf(p, VISIBILITY_STRONG, VISIBILITY_MEDIUM);
  // 区间下界也过中档线，才敢说「强」：n = 8、5/8 的 95% 区间下界只有 30.6%，那种样本撑不起「多数」。
  const ciFloorMiss = scored === "strong" && (ci95 === null || ci95[0] < VISIBILITY_MEDIUM);
  const verdict: DiagnosisVerdict = ciFloorMiss ? "medium" : scored;

  const conclusion =
    verdict === "strong"
      ? "这批问题里 AI 多数会提到你——注意这是「提及率」，不是「主动推荐」"
      : verdict === "medium"
        ? "AI 有时会提到你、有时不提——取决于问题怎么问"
        : "大多数问题里 AI 不会提到你：目前你在 AI 答案里基本不可见";

  const action =
    verdict === "strong"
      ? "守住优势：把已被引用的页面按月复测，别让竞品在同样题面上反超"
      : verdict === "medium"
        ? "补「被问到但不提你」的题面：选型对比、价格与适用场景、常见误区各一篇"
        : "先解决「有没有」：围绕品类词做可被引用的结构化内容（对比表、报价区间、案例页）";

  return {
    key: "visibility",
    label,
    metric,
    verdict,
    conclusion,
    basis: ciFloorMiss
      ? `${wording}；区间下界 ${pct(ci95![0])} 低于 ${pct(VISIBILITY_MEDIUM)}，不足以判「强」`
      : wording,
    action,
  };
}

function coverageRow(report: DiagnosisReport): DiagnosisRow {
  const label = "覆盖广度";
  const usable = report.byEngine.filter((row) => row.status === "ok" && row.rate.n > 0);

  if (usable.length === 0) {
    return {
      key: "coverage",
      label,
      metric: "不可判（没有一家引擎返回成功）",
      verdict: "unknown",
      conclusion: "没有可用的引擎样本，无法判断「几家 AI 能看到你」",
      basis: `配置了 ${report.byEngine.length} 家：成功且拿到回答 0 家`,
      action: "先修通引擎连通性（见状态页/日志里的 errorCode），再重跑",
      unknownReason: "一家引擎都没返回成功，没有可统计的对象",
    };
  }

  // 1 条回答说「看到了」不是覆盖，是掷硬币——先把样本太薄的引擎剔掉。
  const counted = usable.filter((row) => row.rate.n >= COVERAGE_MIN_ENGINE_N);
  if (counted.length === 0) {
    return {
      key: "coverage",
      label,
      metric: `不可判（${usable.length} 家引擎都有回答，但每家不足 ${COVERAGE_MIN_ENGINE_N} 条）`,
      verdict: "unknown",
      conclusion: "每家只有一两条回答：这个样本说不了「几家 AI 能看到你」",
      basis: `门槛 = 每家引擎 ≥${COVERAGE_MIN_ENGINE_N} 条有效回答；当前 ${usable.map((row) => `${row.name} n=${row.rate.n}`).join(" · ")}`,
      action: "加轮次重跑（至少 2 轮），让每家引擎拿到 ≥2 条回答",
      unknownReason: `每家引擎样本都不足 ${COVERAGE_MIN_ENGINE_N} 条，覆盖率算出来只是噪声`,
    };
  }

  const seen = counted.filter((row) => row.rate.p !== null && row.rate.p > 0);
  const ratio = seen.length / counted.length;
  const detail = counted.map((row) => `${row.name} ${pct(row.rate.p)}（n=${row.rate.n}）`).join(" · ");
  const metric = `${seen.length}/${counted.length} 家有足够样本的引擎能看到你（${detail}）`;

  // 只有一家引擎时谈不上「覆盖」：封顶到「中」，不给 strong。
  // 但**这一家根本没看到你**时必须是 weak，不是 medium——
  // 否则会出现「0/1 家有足够样本的引擎能看到你」+「能说明这一家看得到你」自相矛盾
  // （真实报告 dx_20261126014226_0tnscg 就是 0/1 + medium + 看得到你）。
  const verdict: DiagnosisVerdict =
    seen.length === 0 || counted.length === 0
      ? "weak"
      : counted.length === 1
        ? "medium"
        : ratio >= 1
          ? "strong"
          : ratio >= COVERAGE_MEDIUM_RATIO
            ? "medium"
            : "weak";

  const conclusion =
    verdict === "strong"
      ? "每家 AI 的回答里都能看到你，不是某一家平台的偶然"
      : counted.length === 0
        ? "本次没有可用的引擎样本，覆盖情况无法判断"
        : seen.length === 0
          ? `本次测到的 ${counted.length} 家引擎里都没有看到你（${detail}）：用户在这些平台问起时不会遇到你`
          : counted.length === 1
            ? `只测了 1 家引擎（${counted[0].name}）：能说明这一家看得到你，谈不上「覆盖」`
            : verdict === "medium"
              ? "多数 AI 能看到你，但存在明显的平台盲区"
              : "只有少数 AI 能看到你：用户换个平台就找不到你了";

  const action =
    verdict === "strong"
      ? "保持题面一致，按季度复测；注意新上线的平台要补测"
      : counted.length === 1
        ? "再接一家引擎（如通义 / 豆包）重跑，用两家以上才能判断是不是「平台偏好」"
        : verdict === "medium"
          ? `针对看不见你的平台补内容（${counted
              .filter((row) => !seen.includes(row))
              .map((row) => row.name)
              .join("、")} 的引用源偏好不同）`
          : "先把主力平台做到「能看见」，再横向复制到其他平台——别同时铺开";

  const dropped = usable.length - counted.length;
  return {
    key: "coverage",
    label,
    metric,
    verdict,
    conclusion,
    basis: `分母 = 有 ≥${COVERAGE_MIN_ENGINE_N} 条有效回答的 ${counted.length} 家引擎（成功返回 ${usable.length} 家${dropped > 0 ? `，剔除样本过薄 ${dropped} 家` : ""}；配置 ${report.byEngine.length} 家）`,
    action,
  };
}

function competitionRow(report: DiagnosisReport): DiagnosisRow {
  const label = "竞争位次";
  const brandRow = report.competitorMentions.find((row) => row.role === "brand");
  const brand = brandRow?.rate ?? report.mentionRate;
  // 竞品样本太薄时不参与比较：1 条回答里出现 1 次就是 100%，能把 n=8 的你判成落后。
  const rivals = report.competitorMentions.filter(
    (row) => row.role === "competitor" && row.rate.p !== null && row.rate.n >= COMPETITION_MIN_N,
  );

  if (rivals.length === 0) {
    const provided = report.competitorMentions.filter((row) => row.role === "competitor");
    return {
      key: "competition",
      label,
      metric: "不可判（没有可比的竞品样本）",
      verdict: "unknown",
      conclusion: "没填竞品，就没有参照系——单看自己的数字容易被高估",
      basis:
        provided.length === 0
          ? "本次请求未提供竞品"
          : `提供了 ${provided.length} 个竞品，但没有一家的有效回答达到 ${COMPETITION_MIN_N} 条：${provided
              .map((row) => `${row.name} n=${row.rate.n}`)
              .join(" · ")}`,
      action: "填 1–3 个真实竞品（客户选型时真的会一起比较的那种）并跑够轮次，再看位次",
      unknownReason: `竞品样本都不足 ${COMPETITION_MIN_N} 条，算出的倍数不可比`,
    };
  }

  const best = rivals.reduce((top, row) => ((row.rate.p ?? 0) > (top.rate.p ?? 0) ? row : top), rivals[0]);
  const bestRate = best.rate.p ?? 0;
  const brandRate = brand.p;

  if (brandRate === null) {
    return {
      key: "competition",
      label,
      metric: `不可判（竞品最高 ${best.name} ${pct(bestRate)}，你没有有效样本）`,
      verdict: "unknown",
      conclusion: "竞品有样本、你没有，这个对比不成立",
      basis: "分母不一致的对比会误导，宁可不给",
      action: "重跑时确保品牌在至少 6 条有效回答里出现",
      unknownReason: "竞品有样本、品牌没有有效样本，分母不一致",
    };
  }

  const ranking = rivals
    .slice()
    .sort((a, b) => (b.rate.p ?? 0) - (a.rate.p ?? 0))
    .map((row) => `${row.name} ${pct(row.rate.p)}`)
    .join(" > ");
  // ── 题面 priming ─────────────────────────────────────────────
  // standard 档 4 题里有 2 题题面自带品牌名（「X 这个品牌怎么样 / 口碑如何」）。
  // 这种题问谁都会提到品牌——把这份"白送"算进竞品对比，领先幅度会被放大约 4 倍：
  // 实测 1jvwdk 全量 16/16 vs 8/16 = 领先 50pp；只看不含品牌名的题面是 8/8 vs 7/8 = 12.5pp。
  // 竞品行必须把这层说清楚，否则客户会拿一个虚高的数字去汇报。
  const primedQuestions = new Set(
    report.spec.questions
      .map((item) => item.text)
      .filter((text) => report.brandName.length > 0 && text.includes(report.brandName)),
  );
  const totalCells = report.evidence.length;
  const primedCells = report.evidence.filter((cell) => primedQuestions.has(cell.question)).length;
  const nonPrimedCells = totalCells - primedCells;
  const primingShare = totalCells > 0 ? primedCells / totalCells : 0;

  const nonPrimedQuestions = report.spec.questions.length - primedQuestions.size;
  const brandCleanHits = report.evidence.filter(
    (cell) => !primedQuestions.has(cell.question) && cell.brandMentioned,
  ).length;
  const brandRateClean = nonPrimedCells > 0 ? brandCleanHits / nonPrimedCells : null;
  const bestCleanHits = best.hitQuestions.filter((question) => !primedQuestions.has(question)).length;
  const bestRateClean = nonPrimedQuestions > 0 ? bestCleanHits / nonPrimedQuestions : null;

  // 一半以上题面自带品牌名时，用「不含品牌名的题面」重算——否则领先幅度是题面送的。
  const useClean = primingShare >= 0.5 && brandRateClean !== null && bestRateClean !== null;
  const effBrandRate = useClean ? (brandRateClean as number) : brandRate;
  const effBestRate = useClean ? (bestRateClean as number) : bestRate;
  const primingNote =
    primedCells > 0
      ? `；${primedCells}/${totalCells} 条回答的题面自带品牌名，${useClean ? "已按不含品牌名的题面重算" : "占比不足一半，未单独剔除"}`
      : "";

  const metric = `你 ${pct(effBrandRate)} vs 竞品最高 ${best.name} ${pct(effBestRate)}（n = ${useClean ? nonPrimedCells : brand.n}${primingNote}）`;
  const gap = effBrandRate - effBestRate;

  if (brandRate === 0 && bestRate === 0) {
    return {
      key: "competition",
      label,
      metric,
      verdict: "medium",
      conclusion: "你和竞品都没被提到——更可能是题面没打到真实选购场景",
      basis: "全零不是「打平」，是题面失效的信号",
      action: "换更贴近客户原话的提问（预算、场景、行业限制）再测",
    };
  }

  // 只看倍数会把「12.5% vs 0%」吹成领先，也会让 58% vs 60% 变成碾压；
  // 所以判领先要同时满足「绝对差 ≥ 10 个百分点」和「你自己至少到中档」。
  // 比较用整数百分点：0.6 - 0.7 在浮点里是 -0.099999…，直接比阈值会把「落后」判成「胶着」。
  const gapPp = Math.round((effBrandRate - effBestRate) * 100);
  const minGapPp = Math.round(COMPETITION_MIN_GAP * 100);
  const verdict: DiagnosisVerdict =
    effBrandRate >= VISIBILITY_MEDIUM && gapPp >= minGapPp ? "strong" : gapPp > -minGapPp ? "medium" : "weak";

  const conclusion =
    verdict === "strong"
      ? `在同一批问题里你领先竞品 ${(gap * 100).toFixed(1)} 个百分点（${ranking}）`
      : verdict === "medium"
        ? effBrandRate > 0
          ? // 差距已经超过阈值、只是自身可见度还没到中档 → 不能叫「胶着」。
            // 之前的实现把「20 个百分点」写成「接近/胶着」，是自相矛盾的表述。
            Math.abs(gapPp) >= minGapPp
            ? `你被提到的频率比竞品高 ${gapPp} 个百分点，但自身可见度仍偏低（没到中档），所以暂不判「领先」（${ranking}）`
            : `你和竞品被提到的频率接近（差 ${Math.abs(gapPp)} 个百分点），属于胶着（${ranking}）`
          : `竞品也没被提到，但你自己同样几乎没出现（${ranking}）：这不是领先，是都没被看见`
        : `竞品比你更容易被提到 ${(-gap * 100).toFixed(1)} 个百分点（${ranking}）——客户在选型时更可能先看到他们`;

  const action =
    verdict === "strong"
      ? "把竞品被引用的页面拆一遍，找你没有的论据（价格、案例、第三方评测）"
      : verdict === "medium"
        ? "盯住差距最小的那个竞品：在它出现而你缺失的题面各补一篇"
        : `先对标 ${best.name}：它的内容结构、被引来源、覆盖的问题类型，逐项对照补齐`;

  return {
    key: "competition",
    label,
    metric,
    verdict,
    conclusion,
    basis: `绝对差 ${(gap * 100).toFixed(1)} 个百分点（门槛 ±${(COMPETITION_MIN_GAP * 100).toFixed(0)}）· 竞品只取有效回答 ≥${COMPETITION_MIN_N} 条的那些，与你的分母同口径${
      primedCells > 0
        ? `。注意：${primedCells}/${totalCells} 条回答的题面直接写了品牌名（"${[...primedQuestions][0]?.slice(0, 24) ?? ""}…" 这类），这类题谁都会被提到；${
            useClean
              ? `已剔除后重算（不含品牌名的题面 ${nonPrimedCells} 条）`
              : "本次只占少数，未单独剔除"
          }`
        : ""
    }`,
    action,
  };
}

/** 闸口三态的中文标签：页面、CSV、Markdown 导出共用，别在各自文件里再抄一份。 */
export const GATE_LABEL: Record<DiagnosisReport["gate"]["status"], string> = {
  passed: "通过",
  rejected: "未通过",
  skipped: "未执行",
};

function stabilityRow(report: DiagnosisReport): DiagnosisRow {
  const label = "答案稳定性";
  const gate = report.gate;
  // mode 缺失 = 旧报告（生产 7 份里 5 份没有 mode）。
  // 旧口径是**跨厂商**比对，绝不能拿「同一家引擎 A 组 vs B 组」去解释它：
  // 真实案例 dx_20261126143235_d1zvgr —— 跨厂商 jaccard 0.1121 被判 rejected，
  // 而同一批 evidence 按同引擎 A/B 重算是 0.3038（应当 passed）。
  // 用新标签描述旧结论，就是让客户以为「答案不稳」，与事实相反。
  const sameEngine = gate.mode === "same_engine";
  const groups = gate.groups
    ? `A 组 ${gate.groups.a} 条 / B 组 ${gate.groups.b} 条`
    : sameEngine
      ? "未分组"
      : "未分组（旧口径）";
  const numbers = [
    gate.jaccard !== null ? `重叠度 ${gate.jaccard.toFixed(2)}` : null,
    gate.mentionDelta !== null ? `提及率差 ${pct(gate.mentionDelta)}` : null,
  ]
    .filter((item): item is string => item !== null)
    .join(" · ");
  const metric = `${GATE_LABEL[gate.status]}（${groups}${numbers ? ` · ${numbers}` : ""}）`;
  const scopeNote = sameEngine
    ? "同引擎 A/B 两批样本"
    : "旧口径：跨厂商比对（不是同引擎重跑）";

  if (gate.status === "passed") {
    const minGroup = gate.groups ? Math.min(gate.groups.a, gate.groups.b) : 0;
    if (minGroup > 0 && minGroup < STABILITY_MIN_GROUP) {
      return {
        key: "stability",
        label,
        metric,
        verdict: "medium",
        conclusion: "闸口通过了，但两组各有样本偏少：一致性证据只算初步",
        basis: `每组最少 ${minGroup} 条（门槛 ${STABILITY_MIN_GROUP}），而闸口 Jaccard 门槛本身只有 ${gate.thresholds.minJaccard}——小组样本很容易凑到「通过」`,
        action: "把轮次加到 3 轮、每组做到 ≥4 条，再复测一次，稳定性结论才站得住",
      };
    }
    return {
      key: "stability",
      label,
      metric,
      verdict: sameEngine ? "strong" : "medium",
      conclusion: sameEngine
        ? "同一家引擎换一批样本，答案基本一致——这个数字可以对外引用"
        : "旧口径（跨厂商）闸口通过，但这不等于「同引擎重跑也稳」；要对外承诺稳定性，需按同引擎 A/B 重算",
      basis: `${scopeNote}：${gate.reason}`,
      action: sameEngine
        ? "同引擎的这份结论可以直接引用；跨厂商重叠度属于另一个口径，引用时请分开标注，两者不能互相替代"
        : "用当前版本重跑一次（会按同引擎 A/B 分组），拿到同引擎对比的结论后，稳定性才适合引用",
    };
  }
  if (gate.status === "rejected") {
    return {
      key: "stability",
      label,
      metric,
      verdict: "weak",
      conclusion: sameEngine
        ? "同一家引擎两批样本对不上：单次结果不能当结论用"
        : "旧口径（跨厂商）判定不通过——它比的是不同厂商的说法差异，**不能当作「答案不稳定」**；同引擎 A/B 尚未重算",
      basis: `${scopeNote}：${gate.reason}`,
      action: sameEngine
        ? "加大轮次（≥3 轮）重跑；若仍对不上，说明该题面本身不稳定，换题面"
        : "用当前版本重跑一次（按同引擎 A/B），再判断是不是题面不稳定",
    };
  }
  return {
    key: "stability",
    label,
    metric,
    verdict: "unknown",
    conclusion: "样本不足以做交叉校验，稳定性未经验证",
    basis: `闸口未执行：${gate.reason}`,
    action: "跑基线档（8 题 × 3 轮）拿到两组各 ≥2 条样本，才能判稳不稳",
    unknownReason: `闸口未执行（${gate.reason}），没有可比的第二组样本`,
  };
}

function sourcesRow(report: DiagnosisReport): DiagnosisRow {
  const label = "信源结构";
  const meta = report.citationDomainMeta;
  const top = report.citationDomains.slice().sort((a, b) => b.answers - a.answers)[0];

  if (meta.totalAnswers === 0) {
    return {
      key: "sources",
      label,
      metric: "不可判（没有有效回答）",
      verdict: "unknown",
      conclusion: "没有回答就看不出 AI 引用谁，谈不上抢信源",
      basis: "分母 = 有效回答数，为 0 时覆盖率无意义",
      action: "先拿到有效回答（见「AI 可见度」一行）",
      unknownReason: "有效回答为 0，引用覆盖率没有分母",
    };
  }

  const coverage = meta.citedAnswers / meta.totalAnswers;
  const topText = top ? `${top.domain}（${top.answers} 条回答引用）` : "无";
  const metric = `被引用回答 ${meta.citedAnswers}/${meta.totalAnswers}（${pct(coverage)}）· ${meta.distinctDomains} 个域名`;

  if (coverage === 0) {
    // 直连通道经常不回传引用来源（lib/types.ts 里写明「不是没有信源，是没有回传」）。
    // 把「我们看不见」写成「AI 在凭印象答」是编故事，这里只能判不可判。
    return {
      key: "sources",
      label,
      metric,
      verdict: "unknown",
      conclusion: "这次一条引用都没回传：多半是通道不回传来源，属于测量盲区，不等于 AI 没引用",
      basis: `被引用回答 0/${meta.totalAnswers} · 最大引用域名：${topText} · 直连通道的 sources 为空数组是「没有回传」，不是「没有信源」`,
      action: "换带回传的通道，或人工抽 3–5 条回答看它引用了谁；拿到来源再谈抢信源",
      unknownReason: `${meta.totalAnswers} 条有效回答里一条来源都没回传，属于测量盲区`,
    };
  }

  const verdict = verdictOf(coverage, SOURCES_STRONG, SOURCES_MEDIUM);

  const conclusion =
    verdict === "strong"
      ? "AI 回答带有可查来源，谁在这些来源上占位，谁就更容易被引用"
      : verdict === "medium"
        ? "部分回答带来源，引用结构还没成型"
        : "少数回答才带来源：抢信源的空间还很大";

  const action =
    verdict === "strong"
      ? `守住最大引用源 ${topText}，同时别把内容只押在一个域名上`
      : verdict === "medium"
        ? "把「AI 已引用的站点」列成清单，逐站补内容，优先攻引用次数最多的"
        : "先做 3–5 个高权重站的落地页（知乎问答、行业媒体稿、官网对比页），再看覆盖率";

  return { key: "sources", label, metric, verdict, conclusion, basis: `最大引用域名：${topText}`, action };
}

function sampleRow(report: DiagnosisReport): DiagnosisRow {
  const label = "样本可信度";
  const { planned, valid, failed, skipped, executed } = report.sample;

  if (planned === 0) {
    return {
      key: "sample",
      label,
      metric: "不可判（计划调用数为 0）",
      verdict: "unknown",
      conclusion: "这次没有真正发起调用",
      basis: "计划 0 次：通常是档位/题面校验没过",
      action: "检查提交参数后重跑",
      unknownReason: "计划调用数为 0，没有样本可言",
    };
  }

  const ratio = valid / planned;
  const metric = `有效 ${valid}/${planned}（${pct(ratio)}）· 执行 ${executed} · 失败 ${failed} · 跳过 ${skipped}`;
  const scored = verdictOf(ratio, SAMPLE_STRONG, SAMPLE_MEDIUM);
  // 3/3 = 100% 只说明「没失败」，不说明「样本够」：有效回答不足 6 条一律不许说「可以当结论用」。
  const verdict: DiagnosisVerdict = scored === "strong" && valid < DIAGNOSIS_MIN_N ? "medium" : scored;
  const tooFew = valid < DIAGNOSIS_MIN_N;

  const conclusion =
    verdict === "strong"
      ? "样本完整，这张表可以当结论用"
      : verdict === "medium"
        ? tooFew
          ? `有效回答只有 ${valid} 条（低于 ${DIAGNOSIS_MIN_N} 条下限）：方向可信，数字要打折扣`
          : "样本有缺口：结论方向可信，具体数字要打折扣"
        : "样本塌了超过一半：这张表只能当线索，不能当结论";

  const action =
    verdict === "strong"
      ? "存档 `samples.jsonl` 与 `evidence.md`，便于复核与复算"
      : verdict === "medium"
        ? tooFew
          ? `加轮次或加题面，把有效回答做到 ≥${DIAGNOSIS_MIN_N} 条，再对外引用具体数字`
          : "看看失败/跳过集中在哪家引擎，修通后重跑一次再对外"
        : "先修失败原因（引擎连通性 / 额度 / 超时），否则再跑也是同样结果";

  return {
    key: "sample",
    label,
    metric,
    verdict,
    conclusion,
    basis: `分母 = 计划调用数 ${planned}（不是执行数，执行数会被失败掩盖）`,
    action,
    ...(verdict === "unknown" ? { unknownReason: `有效回答 ${valid}/${planned}，样本塌了超过一半` } : {}),
  };
}

// ---------- 汇总 ----------

const RANK: Record<Exclude<DiagnosisVerdict, "unknown">, number> = { weak: 1, medium: 2, strong: 3 };
const BY_RANK: Record<number, DiagnosisVerdict> = { 1: "weak", 2: "medium", 3: "strong" };

/**
 * 整表结论：可见度不可判 → 整表不可判（核心数字都没有，不能靠别的维度凑结论）。
 * 稳定性没验证 → 最多给「中」：没校验过的结论不能算「强」。
 * 其余按「两维取更差、但允许差距一档」的老规矩。
 */
function overallOf(visibility: DiagnosisVerdict, stability: DiagnosisVerdict): DiagnosisVerdict {
  if (visibility === "unknown") return "unknown";
  const a = RANK[visibility];
  const b = stability === "unknown" ? Math.min(a, 2) : RANK[stability];
  return BY_RANK[Math.max(Math.min(a, b), Math.max(a, b) - 1)] ?? "unknown";
}

function headlineOf(verdict: DiagnosisVerdict, report: DiagnosisReport): string {
  const sampleMedian = report.sample.valid / Math.max(1, report.sample.planned);
  if (verdict === "unknown") {
    if (report.sample.valid < DIAGNOSIS_MIN_N || sampleMedian < SAMPLE_MEDIUM) {
      return `样本不足以给结论：有效回答 ${report.sample.valid}/${report.sample.planned} 条，先补样本再谈可见度`;
    }
    if (report.mentionRate.n < DIAGNOSIS_MIN_N) {
      return `有效回答只有 ${report.mentionRate.n} 条（低于 ${DIAGNOSIS_MIN_N} 条下限），这次只给方向、不给结论`;
    }
    return "这次给不出结论：关键维度不可判（原因见下方清单），先补齐再说";
  }
  if (verdict === "strong") {
    return `AI 已经稳定看见你（${pct(report.mentionRate.p)}，n = ${report.mentionRate.n}）——这版可以直接对外引用`;
  }
  if (verdict === "medium") {
    return "AI 有时能看到你：这份结论够用来排优先级；要对外引用具体数字，建议先把样本补齐再复述";
  }
  // 「弱」有两种：真的看不见，或者看见了但站不住（稳定性/样本拖累）——后者说成看不见就是撒谎。
  if (report.mentionRate.p !== null && report.mentionRate.p >= VISIBILITY_MEDIUM) {
    return "AI 会提到你，但这个结论目前站不住（稳定性或样本不够）：先补上证据，再用于对外引用";
  }
  return "AI 基本看不到你：这是最该先解决的问题，先做「有没有」，再谈「稳不稳」";
}

/**
 * 生成诊断表。纯函数：同一份 report 永远得到同一张表。
 */
export function buildDiagnosisTable(report: DiagnosisReport): DiagnosisTable {
  const rows: DiagnosisRow[] = [
    visibilityRow(report),
    coverageRow(report),
    competitionRow(report),
    stabilityRow(report),
    sourcesRow(report),
    sampleRow(report),
  ];

  const byKey = (key: DiagnosisRowKey): DiagnosisRow => {
    const row = rows.find((item) => item.key === key);
    if (!row) throw new Error(`诊断表缺少 ${key} 行`);
    return row;
  };

  let verdict = overallOf(byKey("visibility").verdict, byKey("stability").verdict);
  const sampleVerdict = byKey("sample").verdict;
  // 样本不可信是「整表不可信」，不是「某一维差一点」——直接降成不可判。
  if (sampleVerdict === "weak" || sampleVerdict === "unknown") verdict = "unknown";

  const unknowns = rows
    .filter((row) => row.verdict === "unknown")
    .map((row) => `${row.label}：${row.unknownReason ?? row.conclusion}`);
  // 样本把整表拖成不可判时，sample 行自己是「弱」不在上面的清单里——
  // 必须补一条，否则 CSV 读者只看到「整表不可判」，不知道为什么。
  if (verdict === "unknown" && sampleVerdict === "weak") {
    unknowns.push(
      `整表：有效回答 ${report.sample.valid}/${report.sample.planned}，样本塌了超过一半，整张表只能当线索`,
    );
  }

  return {
    brandName: report.brandName,
    runId: report.runId,
    verdict,
    headline: headlineOf(verdict, report),
    rows,
    unknowns,
  };
}

/** 导出用 CSV：表头 → 六行 → 空行 → 结论脚注。带 BOM，Excel 直接打开。 */
export function diagnosisCsv(table: DiagnosisTable): string {
  const rows: string[][] = [
    ["维度", "实测", "判定", "结论", "依据", "建议动作"],
    ...table.rows.map((row) => [row.label, row.metric, VERDICT_LABEL[row.verdict], row.conclusion, row.basis, row.action]),
    [],
    // 不写 table.runId：dx_… 是内部作业号，CSV 是客户会下载、转发的东西，带上它没有好处
    [`诊断对象：${table.brandName}`, `整表判定：${VERDICT_LABEL[table.verdict]}`, table.headline],
    ["口径：所有比率的分母都是「有效回答数」；n = 0 记「不可判」，不记 0%。"],
  ];
  return CSV_BOM + toCsv(rows);
}
