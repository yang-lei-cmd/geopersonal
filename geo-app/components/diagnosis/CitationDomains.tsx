import { CitationDomainMeta, CitationDomainRow } from "@/lib/types";

const PALETTE = ["#2563EB", "#7C3AED", "#0891B2", "#059669", "#D97706", "#DC2626", "#4F46E5"];

/**
 * AI 回答引用的域名分布。
 *
 * 口径（与 lib/stats/citations.ts 一致，页面必须把这个分母说清楚）：
 *   分母 = 至少给出一个可解析域名的有效回答数，不是总回答数；
 *   同一条回答可引用多个域名 ⇒ 各行占比之和可能大于 100%，这是多标签占比。
 */
export default function CitationDomains({
  rows,
  meta,
}: {
  rows: CitationDomainRow[];
  meta?: CitationDomainMeta | null;
}) {
  const cited = meta?.citedAnswers ?? 0;
  const total = meta?.totalAnswers ?? 0;

  if (!rows?.length) {
    return (
      <div className="py-2 text-sm text-[#64748B]">
        本次回答都没有给出可解析的引用域名（{total} 条有效回答）。这表示「回答没带链接」，
        不等于「没有信源」，也不代表任何域名缺席。
      </div>
    );
  }

  const max = Math.max(...rows.map((r) => r.share ?? 0), 0.0001);

  return (
    <div className="flex flex-col gap-3">
      {rows.map((row, index) => {
        const pct = row.share === null ? null : Math.round(row.share * 100);
        const width = row.share === null ? 0 : (row.share / max) * 100;
        return (
          <div key={row.domain} className="flex flex-wrap items-center gap-2 sm:flex-nowrap sm:gap-3">
            <div className="w-40 shrink-0 truncate text-sm text-[#334155]" title={row.domain}>
              {row.domain}
            </div>
            <div className="h-2.5 min-w-16 flex-1 bg-[#E2E8F0]">
              <div
                className="h-2.5"
                style={{ width: `${width}%`, backgroundColor: PALETTE[index % PALETTE.length] }}
              />
            </div>
            <div className="w-full text-right text-xs text-[#64748B] sm:w-44 sm:shrink-0">
              {pct === null ? (
                <span>未测</span>
              ) : (
                <>
                  {pct}% <span className="ml-1">({row.answers} 条回答)</span>
                </>
              )}
              {row.urls > 1 ? <span className="ml-1 text-[#94A3B8]">· {row.urls} 个链接</span> : null}
            </div>
          </div>
        );
      })}
      <p className="text-xs text-[#64748B]">
        口径：分母是「给出引用域名的回答数」{cited > 0 ? `（${cited} / ${total} 条有效回答）` : ""}
        ；同一回答可引用多个域名，各行占比之和可能大于 100%。
        引用只来自 AI 回答自身，不经过任何外部检索或平台语料；本图不是平台内容量，也不是信源权威度排序。
        {meta && meta.distinctDomains > rows.length
          ? ` 仅展示前 ${rows.length} 个域名（共 ${meta.distinctDomains} 个）。`
          : ""}
      </p>
    </div>
  );
}
