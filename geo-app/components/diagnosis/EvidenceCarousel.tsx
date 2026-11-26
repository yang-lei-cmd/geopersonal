import { useCallback, useEffect, useState } from "react";
import { EvidenceItem, ENGINES } from "@/lib/types";
import Badge from "@/components/ui/Badge";

function isTypingTarget(el: EventTarget | null): boolean {
  if (!(el instanceof HTMLElement)) return false;
  const tag = el.tagName;
  return tag === "INPUT" || tag === "TEXTAREA" || el.isContentEditable;
}

export default function EvidenceCarousel({
  evidence,
}: {
  evidence: EvidenceItem[];
}) {
  const [index, setIndex] = useState(0);

  const count = evidence.length;

  const goPrev = useCallback(() => {
    if (count === 0) return;
    setIndex((i) => (i - 1 + count) % count);
  }, [count]);

  const goNext = useCallback(() => {
    if (count === 0) return;
    setIndex((i) => (i + 1) % count);
  }, [count]);

  // 依赖 count：只有换了一批证据才需要重绑键盘事件；
  // 并且忽略输入框里的方向键，避免在表单里打字时误翻页


  // 证据数量变化时把索引夹回合法范围
  useEffect(() => {
    if (count === 0) {
      setIndex(0);
      return;
    }
    setIndex((i) => Math.min(i, count - 1));
  }, [count]);

  if (count === 0) {
    return (
      <div className="py-2 text-sm text-[#94A3B8]">
        本次没有可展示的原始回答（没有引擎成功返回内容）。
      </div>
    );
  }

  const current = evidence[Math.min(index, count - 1)];
  if (!current) return null;

  const engineName =
    ENGINES.find((e) => e.id === current.engine)?.name ?? current.engine;

  return (
    <div className="relative flex flex-col gap-3" tabIndex={0} aria-label="回答证据轮播，聚焦后可用左右方向键切换" onKeyDown={(e) => {
      if (e.key === "ArrowLeft") { e.preventDefault(); goPrev(); }
      if (e.key === "ArrowRight") { e.preventDefault(); goNext(); }
    }}>
      {/* 箭头 */}
      <button
        onClick={goPrev}
        aria-label="上一条"
        className="absolute -left-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full border border-[#E2E8F0] bg-white text-[#475569] hover:bg-slate-50"
      >
        ←
      </button>
      <button
        onClick={goNext}
        aria-label="下一条"
        className="absolute -right-2 top-1/2 flex h-8 w-8 -translate-y-1/2 items-center justify-center rounded-full border border-[#E2E8F0] bg-white text-[#475569] hover:bg-slate-50"
      >
        →
      </button>

      <div className="mx-2 flex flex-col gap-2 border-l-4 border-[#3B82F6] bg-[#F8FAFC] p-4">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-sm font-medium text-[#0F172A]">
            {engineName}
          </span>
          <Badge tone={(current.brandMentioned ?? current.cited) ? "positive" : "negative"}>
            {(current.brandMentioned ?? current.cited) ? "出现品牌文本" : "未确认品牌"}
          </Badge>
          {current.source && (
            <span className="text-xs text-[#94A3B8]">来源：{current.source}</span>
          )}
          <span className="text-xs text-[#64748B]" aria-live="polite">
            {index + 1} / {count}
          </span>
        </div>
        {current.question && (
          <div className="text-xs text-[#94A3B8]">提问：{current.question}</div>
        )}
        <blockquote className="max-h-64 overflow-y-auto border-l-2 border-[#E2E8F0] pl-3 text-sm text-[#475569]">
          {current.answer}
        </blockquote>
      </div>

      {/* dots */}
      <div className="flex flex-wrap justify-center gap-1.5">
        {evidence.map((item, i) => (
          <button
            key={`${item.engine}-${i}`}
            onClick={() => setIndex(i)}
            aria-label={`第 ${i + 1} 页`}
            className={`h-6 w-6 rounded-full p-2 transition-colors ${
              i === index ? "bg-[#3B82F6]" : "bg-[#CBD5E1]"
            }`}
          />
        ))}
      </div>
    </div>
  );
}
