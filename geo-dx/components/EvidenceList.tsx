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

/**
 * 判断一条回答是不是「泛泛的品牌/媒体清单」：多行、列表符号或编号开头、条数 ≥4。
 * 这类答案对采购决策没有价值（列的是同类名字，不指向真实采购场景），需要提示客户换问法。
 */
function looksLikeGenericList(answer: string): boolean {
  if (!answer) return false;
  const lines = answer
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  const bullets = lines.filter((line) => /^([-*•]|\d+[.、)]|[（(]\d+[）)])/.test(line));
  return bullets.length >= 4;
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
        // 所以这类只给结论 + 商业解读，不给展开。
        if (item.explicitUnknown) {
          return (
            <div key={`${item.engine}-${index}`} className="evidence-flat">
              <span className="pill pill--warn">AI 说不太了解</span>
              <span className="muted mono">{item.engine}</span>
              <span style={{ fontSize: 13 }}>{item.question}</span>
              <span className="muted evidence-flat-note">
                它没有材料可讲你的品牌——公开信息太少，补上权威内容后 AI 才有东西可引用。
              </span>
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
                {item.brandMentioned ? "提到你" : "没提到你"}
              </span>
              <span className="muted mono">{item.engine}</span>
              <span style={{ fontSize: 13 }}>{item.question}</span>
            </summary>
            <div className="answer">
              {/* 企业主视角一句话解读：直接说「这说明什么、该做什么」，不谈检索/统计 */}
              <p className="note" style={{ margin: "0 0 8px" }}>
                {item.brandMentioned
                  ? "AI 这次答到了你：你已经进入它的答案范围。但一次出现不等于稳定，下面这些问题值得持续经营。"
                  : "AI 这次没答到你：这就是可以抢的位置——客户问的正是这个场景，而答案里没有你的名字。"}
              </p>
              {answers[index] !== undefined ? (
                <>
                  <div className="mono" style={{ whiteSpace: "pre-wrap" }}>{answers[index]}</div>
                  {/* 泛泛的品牌清单对采购决策没有价值：把「品类词太宽」这件事讲清楚并给出下一步，
                      否则客户只会看到一堆同类名字，不知道跟自己有什么关系。 */}
                  {!item.brandMentioned && looksLikeGenericList(answers[index]) ? (
                    <p className="note note--warn" style={{ margin: "8px 0 0" }}>
                      这条答案是一份泛泛的品牌清单，说明问题问得太宽。把它换成客户真实会搜的一句需求
                      （例如「成都品牌策划公司」「工业除湿机厂家」）再测一次，才能看出你在真实采购场景里有没有被推荐。
                    </p>
                  ) : null}
                </>
              ) : errors[index] !== undefined ? (
                <span className="muted">{errors[index]}</span>
              ) : loading[index] ? (
                <span className="muted">加载中…</span>
              ) : (
                <span className="muted">点开看 AI 原话…</span>
              )}
            </div>
          </details>
        );
      })}
      <p className="note" style={{ marginTop: 12 }}>
        想把「没提到你」变成「主动推荐你」？在页面下方留下联系方式，我们按这些回答给出一份可执行的补内容清单。
      </p>
    </>
  );
}
