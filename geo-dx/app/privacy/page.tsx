// ============================================================
// 隐私政策（对外正文页）
//
// 为什么必须有正文：config.ts 里的 PRIVACY_VERSION 只是一个版本号字符串，
// 不是"告知"。我们收集了姓名/邮箱/手机号，就必须让来访者能读到：
//   收集什么、为什么收集、存多久、怎么删除、找谁。
// 这一页是那个"能读到"的地方。
//
// 内容与代码口径必须一致：报告 30 天、留资 90 天（见 lib/config.ts 的
// REPORT_TTL_DAYS / LEAD_TTL_DAYS），改一处这里要同步。
// ============================================================
import Link from "next/link";
import {
  LEAD_TTL_DAYS,
  OPERATOR_CONTACT_EMAIL,
  OPERATOR_CONTACT_PHONE,
  OPERATOR_NAME,
  PRIVACY_VERSION,
  PUBLIC_BRAND_NAME,
  REPORT_TTL_DAYS,
} from "@/lib/config";

export const metadata = {
  title: "隐私政策 · AI 可见度诊断",
  description: "我们收集哪些信息、为什么收集、保存多久、如何删除，以及如何联系我们。",
};

export default function PrivacyPage(): React.ReactElement {
  return (
    <main className="shell shell--narrow">
      <div className="topbar">
        <div className="brandmark">
          geo<span>·</span>dx
        </div>
        <Link href="/" className="pill">
          返回首页
        </Link>
      </div>

      <h1>隐私政策</h1>
      <p className="lede">
        本政策说明 {PUBLIC_BRAND_NAME}（以下简称"本服务"）在提供 AI 可见度诊断时，如何收集、使用、保存与删除你的信息。
        当前版本：<strong>{PRIVACY_VERSION}</strong>
      </p>

      <section className="card">
        <h2>一、运营主体与联系方式</h2>
        {OPERATOR_NAME ? (
          <p>
            运营主体：<strong>{OPERATOR_NAME}</strong>
          </p>
        ) : (
          <p className="note note--warn">运营主体信息待公示。</p>
        )}
        {OPERATOR_CONTACT_EMAIL ? (
          <p>
            联系方式：<a href={`mailto:${OPERATOR_CONTACT_EMAIL}`}>{OPERATOR_CONTACT_EMAIL}</a>
          </p>
        ) : (
          <p className="note note--warn">联系邮箱待公示。</p>
        )}
        {OPERATOR_CONTACT_PHONE ? <p>电话：{OPERATOR_CONTACT_PHONE}</p> : null}
        <p className="muted">
          你可以通过上述方式要求查询、更正、删除你的信息，或撤回本政策项下的处理同意。
        </p>
      </section>

      <section className="card">
        <h2>二、我们收集哪些信息</h2>
        <ul className="plain">
          <li>
            <strong>邮箱（必填，用于免费体检）</strong>：提交前需要完成一次邮箱验证码校验，用于确认你能接收邮件、
            防止他人冒用邮箱消耗免费额度。
          </li>
          <li>
            <strong>品牌名、官网、行业、品类词、竞品、别名与关键事实（选填）</strong>：这些是诊断的输入，
            决定"问 AI 什么问题"和"怎么判定有没有提到你"。
          </li>
          <li>
            <strong>姓名、邮箱或手机号（选填，仅在报告底部自愿留资时收集）</strong>：用于我们回访与提供后续服务。
          </li>
          <li>
            <strong>技术信息</strong>：请求来源 IP、请求时间、引擎调用结果。用于限流、防刷与排障。
          </li>
        </ul>
        <p className="note">
          本服务<strong>不收集</strong>身份证号、支付信息、精确位置、通讯录，也<strong>不接入任何内容平台</strong>的账号数据。
        </p>
      </section>

      <section className="card">
        <h2>三、我们如何使用这些信息</h2>
        <ul className="plain">
          <li>邮箱：完成免费体检的邮箱校验、防止滥用与重复占用额度。</li>
          <li>诊断输入与回答原文：生成并保存你的诊断报告，让你随时回看与下载。</li>
          <li>留资信息：仅用于我们主动联系你，提供后续的可见度优化建议。</li>
          <li>技术信息：限流、防刷、故障排查与安全审计。</li>
        </ul>
        <p className="note">
          你的留资信息<strong>不会</strong>用于训练模型，也<strong>不会</strong>出现在任何公开页面或可分享的报告里。
        </p>
      </section>

      <section className="card">
        <h2>四、保存期限与删除</h2>
        <ul className="plain">
          <li>诊断报告（含回答原文）：自生成起保留 <strong>{REPORT_TTL_DAYS} 天</strong>，到期自动删除，链接同时失效。</li>
          <li>留资信息（姓名、邮箱、手机号、问题描述）：自提交起保留 <strong>{LEAD_TTL_DAYS} 天</strong>，到期自动删除。</li>
          <li>邮箱校验记录：用于防止同一邮箱重复占用免费额度，按内部风控需要保留，最长不超过报告保留期。</li>
        </ul>
        <p>
          你可以随时通过{" "}
          {OPERATOR_CONTACT_EMAIL ? (
            <a href={`mailto:${OPERATOR_CONTACT_EMAIL}`}>{OPERATOR_CONTACT_EMAIL}</a>
          ) : (
            <span>联系邮箱（待公示）</span>
          )}{" "}
          要求提前删除你的留资或报告；我们会在收到请求后尽快处理。
        </p>
      </section>

      <section className="card">
        <h2>五、共享与委托处理</h2>
        <ul className="plain">
          <li>AI 平台调用：我们会把你的问题文本发送给各家 AI 平台（DeepSeek、智谱等）以获取回答，回答原文用于生成报告。</li>
          <li>云服务：数据存放在腾讯云 CloudBase（云托管 + PostgreSQL），用于承载服务与数据归档。</li>
          <li>除上述必要场景外，我们不出售、不向第三方提供你的个人信息。</li>
        </ul>
      </section>

      <section className="card">
        <h2>六、你的权利</h2>
        <ul className="plain">
          <li>查阅与复制：请求查看我们持有的你的信息。</li>
          <li>更正：发现信息有误时要求更正。</li>
          <li>删除：要求删除留资与报告。</li>
          <li>撤回同意：撤回留资的自愿提供，或撤回继续接收联系。</li>
        </ul>
      </section>

      <section className="card">
        <h2>七、本政策更新</h2>
        <p>
          本政策版本号会随内容变化更新（当前 {PRIVACY_VERSION}）。版本变化时，报告页与留资表单会同步展示最新版本号。
        </p>
      </section>

      <p className="muted" style={{ marginTop: 24 }}>
        <Link href="/">返回首页</Link>
      </p>
    </main>
  );
}
