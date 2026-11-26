import { DiagnosisResult } from "@/lib/types";

export default function MentionGauge({ value, sample }: { value: number | null; sample?: DiagnosisResult["sample"] }) {
  const text = value === null ? "未测得" : `${Math.round(value * 100)}%`;
  // unit=call 才是重复采样口径（多题 × 多条链路 × R 次）；engine 是历史单轮观察
  const repeated = sample?.unit === "call";
  return <div className="flex flex-col items-center gap-2 py-3">
    <div className={`text-4xl font-bold ${value === null ? "text-[#64748B]" : "text-[#0F172A]"}`} aria-label={`本轮品牌文本命中观察值 ${text}`}>{text}</div>
    {sample && <div className="text-center text-sm text-[#475569]">
      命中 {sample.mentioned} / 有效回答 {sample.valid} · 计划 {sample.planned} · 启用 {sample.enabled}<br />
      未启用 {sample.skipped} · 技术失败 {sample.failed}
    </div>}
    <p className="max-w-sm text-center text-xs text-[#64748B]">
      {repeated
        ? "重复采样下的品牌文本命中率（分母只含有效回答，失败与空回答不进分母）；它不是推荐率，也不代表官网引用或事实准确率。"
        : "单轮品牌提示下的文本命中观察值；样本不足，不代表稳定 GEO 基线、推荐率、官网引用或事实准确率。"}
    </p>
  </div>;
}
