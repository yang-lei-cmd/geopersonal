"use client";

// ============================================================
// 留资表单（报告之后的自愿动作）
//
// 设计原则（来自 free-audit 的教训）：**先给价值，再要联系方式**。
// 表单放在报告最底部，不遮挡下载，不填也能拿走全部结论。
// 提交成功后就地变成「已提交」，不跳转、不再骚扰。
// ============================================================
import { useState } from "react";
import Link from "next/link";

export interface LeadCopy {
  perIpMax: number;
}

export function LeadForm({ jobId, token, privacyVersion }: { jobId: string; token: string; privacyVersion: string }) {
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [phone, setPhone] = useState("");
  const [question, setQuestion] = useState("");
  const [privacyAcknowledged, setPrivacyAcknowledged] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errors, setErrors] = useState<string[]>([]);
  const [done, setDone] = useState(false);
  const contactFilled = Boolean(email.trim() || phone.trim());

  async function submit(): Promise<void> {
    setBusy(true);
    setErrors([]);
    try {
      const res = await fetch(`/api/lead?t=${encodeURIComponent(token)}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ jobId, name, email, phone, question, privacyAcknowledged }),
      });
      const data = await res.json();
      if (!res.ok) {
        setErrors(Array.isArray(data.details) ? data.details : [data.error ?? "提交失败"]);
        return;
      }
      setDone(true);
    } catch (error) {
      setErrors([(error as Error).message]);
    } finally {
      setBusy(false);
    }
  }

  if (done) {
    return (
      <p className="note note--ok" role="status">
        已收到，我们会按你留下的邮箱或手机联系。联系人信息不会进入模型，也不会出现在公开报告里。
      </p>
    );
  }

  return (
    <div>
      <p className="muted" style={{ margin: "0 0 12px", fontSize: 13 }}>
        想进一步拆解修复顺序，可以自愿留下联系方式。邮箱或手机号填一项即可，默认 {privacyVersion} 版本隐私说明，90 天后自动删除。
      </p>
      <div className="row">
        <div className="field">
          <label htmlFor="lead-name">姓名</label>
          <input id="lead-name" type="text" value={name} onChange={(event) => setName(event.target.value)} maxLength={80} />
        </div>
        <div className="field">
          <label htmlFor="lead-email">工作邮箱（选填）</label>
          <input
            id="lead-email"
            type="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            placeholder="name@company.com"
            maxLength={254}
          />
        </div>
        <div className="field">
          <label htmlFor="lead-phone">手机号（选填）</label>
          <input
            id="lead-phone"
            type="tel"
            inputMode="numeric"
            value={phone}
            onChange={(event) => setPhone(event.target.value)}
            placeholder="11 位手机号"
            maxLength={20}
          />
        </div>
      </div>
      <div className="field">
        <label htmlFor="lead-question">最想解决的问题（选填）</label>
        <textarea
          id="lead-question"
          value={question}
          onChange={(event) => setQuestion(event.target.value)}
          maxLength={1000}
          placeholder="例如：先修哪一项？如何安排复测？"
        />
      </div>
      {errors.length > 0 && (
        <ul className="err">
          {errors.map((message, index) => (
            <li key={index}>{message}</li>
          ))}
        </ul>
      )}
      <div className="field">
        <label className="checkbox" htmlFor="lead-privacy">
          <input
            id="lead-privacy"
            type="checkbox"
            checked={privacyAcknowledged}
            onChange={(event) => setPrivacyAcknowledged(event.target.checked)}
          />
          <span>
            我已阅读并同意 <Link href="/privacy">隐私政策</Link>（{privacyVersion}），同意本服务按该政策处理上述信息。
          </span>
        </label>
      </div>
      <button onClick={submit} disabled={busy || !name.trim() || !contactFilled || !privacyAcknowledged}>
        {busy ? "提交中…" : "提交联系方式"}
      </button>
    </div>
  );
}
