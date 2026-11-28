// ============================================================
// 历史报告列表页（服务端渲染 + 客户端过滤/导出）
//
// 列出本机已跑过的全部诊断作业，按创建时间降序排列；
// 客户端支持按品牌 / 行业 / 状态过滤，并可导出 CSV。
//
// 两条纪律：
//   1) 传给浏览器的只有 JobSummary（几列展示用字段），不是整个 DiagnosisJob：
//      后者带着每一条回答原文，而表格一个字都不显示——没必要把客户原文送进前端内存。
//   2) 这一页是**客户名单**，必须先过管理员闸门（GEO_ADMIN_TOKEN）。
//      它同时还是「签名发放点」：为每一行签 ?t= 链接。无鉴权地批量发凭据，
//      等于把签名机制让给了任何人（审计 P1-8）。
// ============================================================
import Link from "next/link";
import { adminGateMessage, adminTokenMatches } from "@/lib/admin-gate";
import { isAdminSession } from "@/lib/admin-session";
import { listJobs } from "@/lib/store";
import { listCloudJobs } from "@/lib/persist";
import { mergeSummaries } from "@/lib/cloud-to-local";
import { reportHref } from "@/lib/report-token";
import { maybeSweep } from "@/lib/ttl";
import HistoryTable from "@/components/HistoryTable";
import type { JobSummary } from "@/lib/types";

export const dynamic = "force-dynamic";

function firstValue(value: string | string[] | undefined): string | null {
  if (Array.isArray(value)) return value[0] ?? null;
  return value ?? null;
}

/** 本地作业 → 列表行 */
function toSummary(job: ReturnType<typeof listJobs>[number]): JobSummary {
  const hasReport = job.report !== null;
  return {
    id: job.id,
    brandName: job.request.brandName,
    industry: job.request.industry ?? null,
    categoryTerm: job.request.categoryTerm ?? null,
    status: job.status,
    mentionRate: job.report?.mentionRate.p ?? null,
    valid: job.report?.sample.valid ?? 0,
    hasReport,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    // 只有真的有报告才签链接：凭据不该发给打不开的东西
    href: hasReport ? reportHref(job.id) : "",
  };
}

export default async function HistoryPage({
  searchParams,
}: {
  searchParams: Promise<{ token?: string | string[] }>;
}): Promise<React.ReactElement> {
  const { token } = await searchParams;
  // 两种凭据都要认：?token= 便于外部直达；后台 cookie 让管理员点顶栏就能进来。
  // 只认前者时，登录 /admin 后点「历史报告」会被拒，只能手工拼 URL。
  const allowed = adminTokenMatches(firstValue(token)) || (await isAdminSession());

  // 本地 + 云端合并：容器重建后本地为空，但云端还有作业；
  // 同一 id 以本地为准（本地带完整 report、状态更新）。
  let rows: JobSummary[] = [];
  let cloudUnavailable = false;
  if (allowed) {
    // 有人来看历史 = 一次自然打扫机会（带 10 分钟节流）。
    // 放在鉴权之后：匿名请求不该触发全量写盘与云端删除。
    maybeSweep();

    const merged = mergeSummaries(listJobs().map(toSummary), await listCloudJobs(200), 200);
    rows = merged.rows;
    cloudUnavailable = merged.cloudUnavailable;
    if (merged.unknownStatuses.length > 0) {
      console.error(`[history] 云端作业出现未知状态：${merged.unknownStatuses.join(", ")}`);
    }
  }

  return (
    <main className="shell">
      <div className="topbar">
        <div className="brandmark">
          geo<span>·</span>dx
        </div>
        <Link href="/" className="muted">
          ← 重新诊断
        </Link>
        <Link href="/history" className="pill pill--accent" aria-current="page">
          历史报告
        </Link>
      </div>

      <h1>历史报告</h1>
      <p className="lede">
        列出已跑过的诊断作业（最多显示最近 200 条），点击「查看报告」打开详细报告。
        报告保留 30 天、过期自动删除；链接带签名，作业 id 本身无法直接打开报告。
      </p>

      {!allowed && (
        <div className="card">
          {/* 这里是客户也能点到的入口：文案只用 customer 档，不出现 /admin、env 名、?token=。
              管理模式的技术提示由 adminGateMessage("admin") 负责，不走这一页。 */}
          <p className="muted">{adminGateMessage("customer")}</p>
          <p className="muted">
            这一页集中展示历次诊断记录与报告入口（含其他客户的诊断信息），因此需要授权才能查看。
            如果您是这份报告的委托方，请联系我们开通查看权限。
          </p>
        </div>
      )}

      {/* 云端取不到 ≠ 云端为空：后者是"真的没有"，前者要明确告诉管理员「这份清单不完整」，
          否则一次云端抖动会被读成"数据都没了"。 */}
      {allowed && cloudUnavailable && (
        <div className="card">
          <p className="muted">
            云端列表暂不可用，下面只显示本机记录（{rows.length} 条）。稍后刷新重试即可；
            这不代表云端数据丢失。
          </p>
        </div>
      )}

      {allowed && rows.length === 0 && (
        <div className="card">
          <p className="muted">暂无历史报告。去首页做一次诊断，这里就会出现记录。</p>
        </div>
      )}

      {allowed && rows.length > 0 && <HistoryTable initialJobs={rows} />}
    </main>
  );
}
