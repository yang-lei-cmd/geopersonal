import { SourceData, SourceMeta } from "@/lib/types";
const PALETTE = ["#2563EB", "#7C3AED", "#0891B2", "#059669", "#D97706", "#DC2626", "#4F46E5"];
const STATUS_LABEL: Record<string, string> = { sampled: "样本口径·未计入占比", empty: "本次零命中", error: "取数失败·非零命中", quota: "额度不足·非零命中", ratelimit: "限流·非零命中", config: "配置错误" };

export default function SourceDistribution({ sources, meta }: { sources: SourceData[]; meta?: SourceMeta | null }) {
  if (!sources?.length) return <div className="py-2 text-sm text-[#64748B]">本次未取到各平台的品牌内容量数据，此项暂不展示。</div>;
  return <div className="flex flex-col gap-3">
    {sources.map((s, i) => {
      const excluded = s.includedInShare === false || s.status !== "ok";
      const pct = Math.round(s.share * 100);
      return <div key={s.source} className="flex flex-wrap items-center gap-2 sm:flex-nowrap sm:gap-3">
        <div className="w-16 shrink-0 text-sm text-[#475569]">{s.source}</div>
        <div className="h-2.5 min-w-16 flex-1 bg-[#E2E8F0]"><div className="h-2.5" style={{ width: excluded ? "0%" : `${pct}%`, backgroundColor: PALETTE[i % PALETTE.length] }} /></div>
        <div className="w-full text-right text-xs text-[#64748B] sm:w-48 sm:shrink-0">
          {excluded ? <span>{s.mentionCount.toLocaleString()} 条 · {STATUS_LABEL[s.status ?? ""] ?? "未计入占比"}</span> : <>{pct}% <span className="ml-1">({s.mentionCount.toLocaleString()})</span></>}
        </div>
      </div>;
    })}
    <p className="text-xs text-[#64748B]">
      {meta?.weightMode === "density" ? "口径：仅对品牌与行业基线均取得真实总数的平台，按（品牌量÷基线量）归一。" : "口径：真实总数平台的 log1p(品牌条数) 归一权重；不是实际声量百分比或平台渗透率，不能据此比较跨平台强弱。"}
      样本平台只显示当前页条数；失败不等于零命中；本图不是 AI 回答引用来源分布。
    </p>
  </div>;
}
