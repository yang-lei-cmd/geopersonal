// ============================================================
// 内置行业表
//
// 只做一件事：把客户选的行业翻译成「品类词」，用于题面里的品类推荐类问题
// （「<品类>有哪些值得考虑的品牌？」）。品类词错了，问出来的就是别的市场。
//
// 这份表是内置的、可离线工作的：不联网、不依赖任何数据服务。
// 长尾行业留空（categoryTerm=null）由客户自己填品类词——比我们瞎猜一个更诚实。
// ============================================================

export interface BuiltinIndustry {
  id: string;
  name: string;
  /** 品类词；null = 该行业没有通用品类词，请客户自填 */
  categoryTerm: string | null;
}

export const BUILTIN_INDUSTRIES: readonly BuiltinIndustry[] = [
  { id: "auto", name: "汽车", categoryTerm: null },
  { id: "auto-mobile", name: "新能源汽车", categoryTerm: "新能源汽车" },
  { id: "beauty", name: "美妆护肤", categoryTerm: "护肤品" },
  { id: "3c", name: "3C 数码", categoryTerm: "手机" },
  { id: "ai", name: "AI 工具", categoryTerm: "AI 工具" },
  { id: "food", name: "食品饮料", categoryTerm: "零食" },
  { id: "apparel", name: "服饰鞋包", categoryTerm: "运动鞋" },
  { id: "home", name: "家居家电", categoryTerm: "家电" },
  { id: "finance", name: "金融理财", categoryTerm: "理财产品" },
  { id: "travel", name: "旅游出行", categoryTerm: "旅游产品" },
  { id: "game", name: "游戏", categoryTerm: "手游" },
  { id: "health", name: "医疗健康", categoryTerm: "体检服务" },
  { id: "edu", name: "教育培训", categoryTerm: "培训机构" },
  { id: "b2b", name: "企业服务", categoryTerm: "工业设备" },
  { id: "realestate", name: "房产家居", categoryTerm: "楼盘" },
];

/** 按 id 或中文名命中 */
export function builtinCategoryTerm(industry: string | null | undefined): string | null {
  const key = (industry ?? "").trim();
  if (!key) return null;
  const found = BUILTIN_INDUSTRIES.find((item) => item.id === key || item.name === key);
  return found?.categoryTerm ?? null;
}
