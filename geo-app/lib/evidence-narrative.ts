// ============================================================
// 证据解读（Evidence Narrative）
//
// 把一份 DiagnosisResult 翻成客户能读懂的四段话：基本信息 / 发生了什么 / 怎么理解 / 下一步。
//
// 三条硬约束（写进 tests/evidence-narrative.test.mts）：
//   1. 只由 report 字段推导，**不调用任何模型**——文案可以稳定复现，也可以被审。
//   2. 「测到的」与「推断的」在结构上分开：含推断的段落必须 inferred=true，正文自带推断措辞。
//   3. 引用来源为空时只说「未回传」，绝不说「没有信源」（直连通道多数不回传 sources）。
//
// 设计口径见 E:\geo\deliverables\AI问答证据解读_模板.md（四段结构 + 动作库）。
// ============================================================
import type { DiagnosisResult, EvidenceItem } from "./types";
import { ENGINES } from "./types";

export interface NarrativeSection {
  title: string;
  /** 段落数组，一段一句或几句；渲染时逐段输出 */
  body: string[];
  /** true = 本段含推断，UI 需显示推断标记 */
  inferred: boolean;
}

export interface EvidenceNarrative {
  /** 一句话摘要，放报告顶部 */
  headline: string;
  /** 基本信息（可测，无推断） */
  facts: NarrativeSection;
  /** 发生了什么（可测） */
  observed: NarrativeSection;
  /** 怎么理解（推断） */
  reading: NarrativeSection;
  /** 下一步（建议） */
  next: NarrativeSection;
  /** 末尾能力边界，一句话 */
  caveat: string;
}

/** 引擎 id → 中文名 */
function engineName(id: string): string {
  const hit = ENGINES.find((e) => e.id === id);
  return hit ? hit.name : id;
}

/** 参与出结果的引擎（status=ok） */
function okEngines(result: DiagnosisResult): string[] {
  return Object.entries(result.engineStatus)
    .filter(([, s]) => s === "ok")
    .map(([id]) => engineName(id));
}

/** 未启用/失败的引擎（用于如实说明覆盖范围） */
function missingEngines(result: DiagnosisResult): string[] {
  return Object.entries(result.engineStatus)
    .filter(([, s]) => s !== "ok")
    .map(([id]) => engineName(id));
}

/** 取第一条命中品牌的证据作为"这次回答里有什么"的样本 */
function firstMentioned(evidence: readonly EvidenceItem[]): EvidenceItem | null {
  return evidence.find((e) => e.brandMentioned) ?? null;
}

export function buildEvidenceNarrative(
  result: DiagnosisResult,
  brandName: string
): EvidenceNarrative {
  const valid = result.sample?.valid ?? 0;
  const ok = okEngines(result);
  const missing = missingEngines(result);
  const mentionedItems = result.evidence.filter((e) => e.brandMentioned);
  const mentioned = mentionedItems.length;
  const citedAnswers = result.citationDomainMeta?.citedAnswers ?? 0;
  const domainCount = result.citationDomainMeta?.distinctDomains ?? 0;
  const sample = firstMentioned(result.evidence);

  // ── 基本信息（全部可测） ─────────────────────────────
  const factBody: string[] = [];
  factBody.push(
    `本次用 ${ok.length > 0 ? ok.join(" / ") : "（无引擎成功返回）"} 提问，有效回答 ${valid} 条` +
      `${mentioned > 0 ? `，其中 ${mentioned} 条出现了「${brandName}」` : `，没有一条出现「${brandName}」`}。`
  );
  if (missing.length > 0) {
    factBody.push(`另有 ${missing.join(" / ")} 本次未参与（未配置密钥或调用失败），报告只覆盖实际返回的引擎。`);
  }

  // ── 发生了什么（可测，只描述原文里真实存在的） ─────────
  const observedBody: string[] = [];
  if (sample) {
    // 题面里通常已经带「品牌」引号，外面不再套一层
    observedBody.push(`提问是：${sample.question}`);
    if (sample.mentionJudgement === "explicit_unknown") {
      observedBody.push(
        `回答里出现了「${brandName}」，但模型同时说明自己没有关于该主体的资料，属于「提到了名字、没接下去讲」这一类。`
      );
    } else {
      observedBody.push(`回答里出现了「${brandName}」。是否有具体评价、案例或数据，以报告末尾的原始回答为准。`);
    }
  } else {
    observedBody.push(
      `这一轮 ${valid} 条回答里都没有出现「${brandName}」，模型给的是这一品类的通用答案。`
    );
  }
  if (citedAnswers === 0) {
    observedBody.push(`所有回答都没有给出可解析的引用链接，因此「AI 从哪儿读到的」这一层本次看不到。`);
  } else {
    observedBody.push(
      `共 ${citedAnswers} 条回答给出了可解析的引用，涉及 ${domainCount} 个域名（分布见报告「引用域名分布」）。`
    );
  }

  // ── 怎么理解（推断，必须自带推断措辞） ─────────────────
  const readingBody: string[] = [];
  if (citedAnswers === 0) {
    readingBody.push(`引用来源没有回传，是这套直连测量的盲区，不等于这家品牌没有公开信息。`);
  }
  if (mentioned > 0 && citedAnswers === 0) {
    readingBody.push(
      `从这次表现看，模型手上可能缺少关于「${brandName}」的可引用材料：没有能引用的报道或页面，也没有具体的案例与团队信息，于是只把名字重复一遍，再退回通用建议。`
    );
  } else if (mentioned > 0) {
    readingBody.push(
      `从这次表现看，模型能读到与「${brandName}」相关的内容，但引用集中在 ${domainCount} 个域名上；这些来源是否能支撑品牌的关键卖点，需要人工看一遍引用列表。`
    );
  } else {
    readingBody.push(
      `从这次表现看，模型在这一品类的回答里没有联想到「${brandName}」，可能是该品牌在可检索语料里的出现频次还不够。`
    );
  }
  readingBody.push(`以上是从单次回答倒推的解释，属于推断，不是测量结论。`);

  // ── 下一步（动作库，按现象选 3 条） ────────────────────
  const nextBody: string[] = [];
  if (mentioned === 0) {
    nextBody.push(`先把品牌的基本事实做成可被引用的结构化页面：卖点、案例、团队、联系方式，写具体到行业与交付周期。`);
    nextBody.push(`再补外部痕迹：行业媒体、垂直平台的稿件或收录，让品牌在官网之外也有可查记录。`);
    nextBody.push(`用同一批问题复测，看的是「有没有开始被提到」。`);
  } else if (citedAnswers === 0) {
    nextBody.push(`先把「能被引用」的材料补齐：做过什么项目、服务过哪个行业、交付周期与预算区间，写成可检索的页面。`);
    nextBody.push(`再铺外部信源：行业媒体、垂直平台的报道或收录，让模型有据可引。`);
    nextBody.push(`用同一批问题复测，看的是「被提到之后有没有内容」，不是「有没有被提到」。`);
  } else {
    nextBody.push(`看一下这次被引用的 ${domainCount} 个域名是谁：自有官网、行业媒体还是社区帖子，缺哪一类补哪一类。`);
    nextBody.push(`把回答里没有出现的核心卖点，补进最常被引用的那几篇内容里。`);
    nextBody.push(`用同一批问题复测，比对引用域名与提及内容是否变多。`);
  }

  const headline =
    mentioned > 0
      ? `本次 ${ok.length} 家引擎、${valid} 条有效回答中，${mentioned} 条出现了「${brandName}」；引用来源${citedAnswers > 0 ? `来自 ${domainCount} 个域名` : "未回传"}。`
      : `本次 ${ok.length} 家引擎、${valid} 条有效回答中，没有出现「${brandName}」；引用来源${citedAnswers > 0 ? `来自 ${domainCount} 个域名` : "未回传"}。`;

  return {
    headline,
    facts: { title: "基本情况", body: factBody, inferred: false },
    observed: { title: "这次回答里有什么", body: observedBody, inferred: false },
    reading: { title: "怎么看这件事", body: readingBody, inferred: true },
    next: { title: "建议的下一步", body: nextBody, inferred: false },
    caveat:
      "本次观察只代表这一次提问下的回答，模型版本与上下文变化都会让结果漂移；文本出现不等于被推荐，本报告不判推荐位次、不判情感、不判事实准确性。",
  };
}
