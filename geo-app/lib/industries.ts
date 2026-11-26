// ============================================================
// 内置行业表（离线可用）
//
// 为什么要有它：行业 id 现在只服务一件事 —— 给深度诊断的题面模板提供品类词
// {cat}（如「新能源汽车」）。这条能力不该依赖内容平台代理：
// 代理停用或不可达时，下拉与品类词都必须照常工作。
//
// 与 redfox-proxy/industries.json 的关系：
//   - 那份表的 baselineTerm / keywords 是给「平台内密度」用的，本产品口径已停用；
//   - 这里只保留 id / name / categoryTerm 三个离线必需字段；
//   - 表内容以 industries.json 为准，改那份时请同步这里（lib/industries.test 之外的
//     一致性由 tests/ai-only.test.mts 的清单比对兜底）。
// ============================================================

export interface BuiltinIndustry {
  id: string;
  name: string;
  /** 深度诊断题面里的品类词；null = 用兜底词「这类产品」 */
  categoryTerm: string | null;
}

export const BUILTIN_INDUSTRIES: readonly BuiltinIndustry[] = [
  { id: "auto", name: "自动识别", categoryTerm: null },
  { id: "auto-mobile", name: "汽车 / 新能源车", categoryTerm: "新能源汽车" },
  { id: "beauty", name: "美妆 / 护肤", categoryTerm: "护肤品" },
  { id: "3c", name: "手机 / 3C 数码", categoryTerm: "手机" },
  { id: "ai", name: "AI / 软件 / SaaS", categoryTerm: "AI 工具" },
  { id: "food", name: "食品 / 饮料 / 餐饮", categoryTerm: "零食" },
  { id: "apparel", name: "服饰 / 运动户外", categoryTerm: "运动鞋" },
  { id: "home", name: "家电 / 家居", categoryTerm: "家电" },
  { id: "finance", name: "金融 / 保险 / 理财", categoryTerm: "理财产品" },
  { id: "travel", name: "旅游 / 酒店 / 出行", categoryTerm: "旅游产品" },
  { id: "game", name: "游戏 / 动漫 / 二次元", categoryTerm: "手游" },
  { id: "health", name: "医疗 / 健康", categoryTerm: "体检服务" },
  { id: "edu", name: "教育 / 培训", categoryTerm: "培训机构" },
  { id: "b2b", name: "B2B / 工业 / 企业服务", categoryTerm: "工业设备" },
  { id: "realestate", name: "房产 / 家装", categoryTerm: "楼盘" },
];

/** 按 id 或显示名查品类词；查不到返回 null（题面退兜底词，不编造） */
export function builtinCategoryTerm(industry: string | undefined | null): string | null {
  const key = (industry ?? "").trim();
  if (!key) return null;
  const hit = BUILTIN_INDUSTRIES.find((item) => item.id === key || item.name === key);
  return hit ? hit.categoryTerm : null;
}
