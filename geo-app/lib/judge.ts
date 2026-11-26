// ============================================================
// 品牌文本判定（口径唯一实现）
//
// 只回答一个问题：这段回答里是否出现了该主体的品牌文本？
// 明确排除「无法确认 / 没有资料」这类拒答——把拒答当成「提及」
// 会把「AI 不认识你」记成「AI 提到你」，方向正好相反。
//
// 不做的事（写成注释是防止后来的人往里加）：
//  - 不判情感（负面提及也是提及）
//  - 不判推荐位次（文本出现 ≠ 被推荐，更 ≠ 第 1 位）
//  - 不判事实准确性
// 主体消歧（同名不同主体）留人工，正则做不到。
// ============================================================

export interface BrandTextJudgement {
  brandMentioned: boolean;
  mentionJudgement: "observed" | "explicit_unknown";
}

/** 仅排除「明确无法确认主体/无资料」的反例；不把简单关键词当情感或事实判定。 */
export function judgeBrandText(answer: string, brandName: string): BrandTextJudgement {
  const normalized = answer.normalize("NFKC").toLowerCase();
  const brand = brandName.normalize("NFKC").trim().toLowerCase();
  const explicitUnknown = /(无法确认|不能确认|不了解|不知道|没有(?:找到|掌握|可靠|足够)|未找到|查不到|无可靠资料|资料不足|信息有限|没有相关(?:信息|资料)|并不存在|无法核实)/.test(normalized);
  // 拒答（明确说不了解/查不到）不算提及：把拒答记成提及，方向正好相反。
  const brandMentioned = normalized.includes(brand) && !explicitUnknown;
  // 三态语义：observed = 已判定（含「判定为未出现」）；explicit_unknown = 回答明确表示无法确认；
  // unjudged 只留给「没有可用回答」（采集失败/空串），不在本函数产生。
  const mentionJudgement: BrandTextJudgement["mentionJudgement"] = explicitUnknown ? "explicit_unknown" : "observed";
  return { brandMentioned, mentionJudgement };
}
