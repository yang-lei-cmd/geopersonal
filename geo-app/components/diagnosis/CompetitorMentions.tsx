import { CompetitorMention } from "@/lib/types";

/**
 * 「同一批问题里，AI 回答提到了谁」对比表（主品牌在首位）。
 *
 * 口径（与 lib/stats/mentions.ts 一致）：
 *   分母相同（同一批有效回答），判据相同（lib/judge.ts 的唯一实现），所以主品牌与竞品可直接比。
 *   明确不做：推荐位次、情感、事实准确性、主体消歧 —— 文本出现 ≠ 被推荐。
 */
export default function CompetitorMentions({ rows }: { rows: CompetitorMention[] }) {
  if (!rows?.length) {
    return <div className="py-2 text-sm text-[#64748B]">本次没有可用于对比的回答，此项暂不展示。</div>;
  }

  const answers = rows[0]?.answers ?? 0;

  return (
    <div className="flex flex-col gap-3">
      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-sm">
          <thead>
            <tr className="border-b border-[#E2E8F0]">
              <th className="py-2 pr-3 text-left text-xs font-medium text-[#94A3B8]">主体</th>
              <th className="px-2 py-2 text-right text-xs font-medium text-[#94A3B8]">被提到的回答</th>
              <th className="px-2 py-2 text-right text-xs font-medium text-[#94A3B8]">提及率</th>
              <th className="px-2 py-2 text-right text-xs font-medium text-[#94A3B8]">95% 区间</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => (
              <tr key={`${row.role}-${row.name}`} className="border-b border-[#F1F5F9]">
                <td className="py-2 pr-3">
                  <span className={row.role === "brand" ? "font-medium text-[#0F172A]" : "text-[#475569]"}>
                    {row.name}
                  </span>
                  {row.role === "brand" ? (
                    <span className="ml-2 rounded-sm bg-[#EFF6FF] px-1.5 py-0.5 text-[10px] text-[#1D4ED8]">
                      主品牌
                    </span>
                  ) : null}
                </td>
                <td className="px-2 py-2 text-right text-[#475569]">
                  {row.hits} / {row.answers}
                </td>
                <td className="px-2 py-2 text-right font-medium text-[#0F172A]">
                  {row.rate.p === null ? "未测" : `${Math.round(row.rate.p * 100)}%`}
                </td>
                <td className="px-2 py-2 text-right text-xs text-[#64748B]">
                  {row.rate.ci95
                    ? `${Math.round(row.rate.ci95[0] * 100)}%–${Math.round(row.rate.ci95[1] * 100)}%`
                    : "—"}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {rows.some((row) => row.role === "competitor" && row.hitQuestions.length > 0) ? (
        <ul className="flex flex-col gap-1 text-xs text-[#64748B]">
          {rows
            .filter((row) => row.role === "competitor" && row.hitQuestions.length > 0)
            .map((row) => (
              <li key={`q-${row.name}`}>
                <span className="text-[#475569]">{row.name}</span> 命中的题面：
                {row.hitQuestions.map((q) => `「${q}」`).join("、")}
              </li>
            ))}
        </ul>
      ) : null}
      <p className="text-xs text-[#64748B]">
        口径：同一批问题、同一批引擎的 {answers} 条有效回答里，回答正文是否出现该主体的品牌文本；
        主品牌与竞品用同一判据（明确拒答「不了解/查不到」不计为提到）。
        这不是推荐位次——出现品牌不等于被推荐，更不等于排在前面。
      </p>
    </div>
  );
}
