"use client";

// ============================================================
// 证据清单（客户端）
//
// 为什么要在客户端：报告页的「回答原文」不再跟页面一起下发。
// 云函数默认返回的 job 骨架里 evidence[].answer 是空串——因为 SCF 会把完整响应体
// 记进 CLS 日志，整包原文等于把客户报告抄进日志（见 docs/CLOUDRUN.md §4.1.1）。
// 所以这里改成「点开哪条拉哪条」：默认不产生任何原文请求。
//
// 失败时也如实显示（不显示空框）：客户看不出"没加载"和"原文就是空的"的区别时，
// 会以为报告坏了。
// ============================================================
import { useState } from "react";

export interface EvidenceItem {
  engine: string;
  question: string;
  answer: string;
  brandMentioned: boolean;
  explicitUnknown: boolean;
}

interface Props {
  runId: string;
  token: string;
  items: EvidenceItem[];
}

export function EvidenceList({ runId, token, items }: Props): React.ReactElement {
  // 预置：如果传进来的 answer 本身有内容（本地开发、或将来又改回整包下发），
  // 就直接用它，不要再去拉一次——否则本地没有云端兜底时会显示「原文取不到」，
  // 把本来已有的原文判成缺失。
  const [answers, setAnswers] = useState<Record<number, string>>(() => {
    const seed: Record<number, string> = {};
    items.forEach((item, index) => {
      if (typeof item.answer === "string" && item.answer.length > 0) seed[index] = item.answer;
    });
    return seed;
  });
  const [errors, setErrors] = useState<Record<number, string>>({});
  const [loading, setLoading] = useState<Record<number, boolean>>({});

  const load = async (index: number): Promise<void> => {
    if (answers[index] !== undefined || loading[index]) return;
    setLoading((prev) => ({ ...prev, [index]: true }));
    try {
      const res = await fetch(
        `/api/answer/${encodeURIComponent(runId)}?index=${index}&t=${encodeURIComponent(token)}`,
        { cache: "no-store" },
      );
      const data = (await res.json().catch(() => null)) as { answer?: unknown; error?: unknown } | null;
      if (!res.ok || typeof data?.answer !== "string") {
        setErrors((prev) => ({
          ...prev,
          [index]:
            typeof data?.error === "string" ? data.error : `原文取不到（HTTP ${res.status}）`,
        }));
        return;
      }
      setAnswers((prev) => ({ ...prev, [index]: data.answer as string }));
    } catch {
      setErrors((prev) => ({ ...prev, [index]: "网络错误，没能取到原文" }));
    } finally {
      setLoading((prev) => ({ ...prev, [index]: false }));
    }
  };

  return (
    <>
      {items.map((item, index) => {
        // 「明确拒答」的原文对客户没有价值：AI 说的是「我没有可靠资料」，
        // 展开只看到一段"我不知道"，既不能证明什么、也不提供可行动信息。
        // 所以这类只给结论、不给展开（客户要的是"它怎么说你"，不是"它怎么拒绝"）。
        // 「未提及」保留展开：那批回答里有 AI 实际推荐了谁，对客户有参考价值。
        if (item.explicitUnknown) {
          return (
            <div key={`${item.engine}-${index}`} className="evidence-flat">
              <span className="pill pill--warn">明确拒答</span>
              <span className="muted mono">{item.engine}</span>
              <span style={{ fontSize: 13 }}>{item.question}</span>
              <span className="muted evidence-flat-note">AI 表示不了解该品牌，原文无参考价值</span>
            </div>
          );
        }
        return (
          <details
            key={`${item.engine}-${index}`}
            onToggle={(event) => {
              // 展开时才去拉原文；收起不重复请求（answers 里已有就不会再发）
              if (event.currentTarget.open) void load(index);
            }}
          >
            <summary>
              <span className={`pill ${item.brandMentioned ? "pill--ok" : ""}`}>
                {item.brandMentioned ? "提及" : "未提及"}
              </span>
              <span className="muted mono">{item.engine}</span>
              <span style={{ fontSize: 13 }}>{item.question}</span>
            </summary>
            <div className="answer">
              {answers[index] !== undefined ? (
                answers[index]
              ) : errors[index] !== undefined ? (
                <span className="muted">{errors[index]}</span>
              ) : loading[index] ? (
                <span className="muted">加载中…</span>
              ) : (
                <span className="muted">展开后加载回答原文…</span>
              )}
            </div>
          </details>
        );
      })}
    </>
  );
}
