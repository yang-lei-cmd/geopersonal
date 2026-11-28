// ============================================================
// 404 兜底页（中文）
//
// 之前没有这个文件，`notFound()` 会落到 Next 的英文默认页：
// 客户看到 "This page could not be found." 与一大段技术文案，
// 既不知道自己该重试还是该找顾问，也不知道报告是有保留期的。
//
// 这里只做三件事：说清可能原因、给一条能继续走的路、不暴露作业号是否存在。
// ============================================================
import Link from "next/link";
import { REPORT_TTL_DAYS } from "@/lib/config";

export default function NotFound(): React.ReactElement {
  return (
    <main className="shell shell--narrow">
      <div className="topbar">
        <div className="brandmark">
          geo<span>·</span>dx
        </div>
        <Link href="/" className="muted">
          ← 重新诊断
        </Link>
      </div>

      <h1>这个页面打不开</h1>
      <p className="lede">
        常见原因有三种：链接不完整（少了签名参数 <code className="mono">?t=</code>）、
        报告已超过 {REPORT_TTL_DAYS} 天保留期并被自动删除、或者地址写错了。
      </p>
      <p className="muted">
        如果是别人转发的链接：让对方在报告页点「复制链接」重新发一次——复制出来的链接形如
        <code className="mono">/r/&lt;报告&gt;/&lt;签名&gt;</code>，比带 <code className="mono">?t=</code> 的地址更不容易在转发时被截断。
      </p>
      <p className="muted">
        如果你手上是完整链接且刚拿到不久，可以把这条地址发给顾问，我们按作业号排查；
        也可以直接重新做一次诊断（约 1 分钟）。
      </p>
      <p style={{ marginTop: 20 }}>
        <Link href="/" className="pill pill--accent">
          重新做一次诊断
        </Link>
      </p>
    </main>
  );
}
