"use client";

// 证据解读：把 report 翻成「基本情况 / 这次回答里有什么 / 怎么看 / 下一步」四段。
// 文案全部来自 lib/evidence-narrative.ts 的纯规则，不由模型自由发挥；
// 含推断的段落带「推断」标记，避免把解释当测量结论。
import type { DiagnosisResult } from "@/lib/types";
import { buildEvidenceNarrative } from "@/lib/evidence-narrative";

export default function EvidenceNarrative({
  result,
  brandName,
}: {
  result: DiagnosisResult;
  brandName: string;
}) {
  const n = buildEvidenceNarrative(result, brandName);
  const sections = [n.facts, n.observed, n.reading, n.next];

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm font-medium text-[#0F172A]">{n.headline}</p>

      {sections.map((s) => (
        <div key={s.title} className="flex flex-col gap-1">
          <div className="flex items-center gap-2">
            <span className="text-xs font-semibold text-[#334155]">{s.title}</span>
            {s.inferred && (
              <span className="border border-[#FCD34D] bg-[#FFFBEB] px-1.5 py-0.5 text-[10px] leading-none text-[#92400E]">
                推断
              </span>
            )}
          </div>
          {s.body.map((p, i) => (
            <p key={`${s.title}-${i}`} className="text-xs leading-6 text-[#475569]">
              {p}
            </p>
          ))}
        </div>
      ))}

      <p className="border-t border-[#E2E8F0] pt-3 text-[11px] leading-5 text-[#94A3B8]">
        {n.caveat}
      </p>
    </div>
  );
}
