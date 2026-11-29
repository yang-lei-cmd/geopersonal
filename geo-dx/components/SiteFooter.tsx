// ============================================================
// 站点页脚：对外合规信息（主体全称 + ICP 备案 + 联系方式 + 隐私政策入口）
//
// 为什么必须有（个人信息保护法第 17 条 / 网络安全法第 21、48 条）：
// 收集姓名/邮箱/手机号的页面，必须让来访者知道"谁在收、怎么联系、隐私政策在哪"。
// 没有运营主体与备案号的对外页面，等于没有告知义务。
//
// 信息从环境变量来（见 lib/config.ts）；未配置时显示"待公示"而不是留白——
// 留白等于"没有"，而这正是合规缺口本身，要显式暴露出来。
// ============================================================
import Link from "next/link";
import {
  OPERATOR_CONTACT_EMAIL,
  OPERATOR_CONTACT_PHONE,
  OPERATOR_ICP,
  OPERATOR_NAME,
  PUBLIC_BRAND_NAME,
} from "@/lib/config";

export function SiteFooter(): React.ReactElement {
  const hasOperator = Boolean(OPERATOR_NAME);
  // 备案号链接到工信部查询站：这是页面上给客户的**跳转链接**，不是本服务出网请求
  // （服务端不会去请求它），所以不属于 egress 白名单管制的范围。
  // egress-allow: 备案查询外链（仅客户端跳转，服务端不出网）
  const icpLink = OPERATOR_ICP ? "https://beian.miit.gov.cn/" : null;

  return (
    <footer className="site-footer">
      <div className="site-footer-inner">
        <div className="site-footer-col">
          <span className="site-footer-brand">{PUBLIC_BRAND_NAME}</span>
          {hasOperator ? (
            <span>运营主体：{OPERATOR_NAME}</span>
          ) : (
            <span className="site-footer-pending">运营主体信息待公示</span>
          )}
        </div>

        <div className="site-footer-col">
          {OPERATOR_ICP ? (
            icpLink ? (
              <a href={icpLink} target="_blank" rel="noopener noreferrer nofollow">
                ICP 备案号：{OPERATOR_ICP}
              </a>
            ) : (
              <span>ICP 备案号：{OPERATOR_ICP}</span>
            )
          ) : (
            <span className="site-footer-pending">ICP 备案号待公示</span>
          )}
          <Link href="/privacy">隐私政策</Link>
        </div>

        <div className="site-footer-col">
          {OPERATOR_CONTACT_EMAIL ? (
            <a href={`mailto:${OPERATOR_CONTACT_EMAIL}`}>联系邮箱：{OPERATOR_CONTACT_EMAIL}</a>
          ) : (
            <span className="site-footer-pending">联系邮箱待公示</span>
          )}
          {OPERATOR_CONTACT_PHONE ? <span>电话：{OPERATOR_CONTACT_PHONE}</span> : null}
        </div>
      </div>
    </footer>
  );
}
