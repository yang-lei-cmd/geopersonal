// ============================================================
// 管理后台首页（服务端渲染）
//
// 这一页是「本机的全部作业 + 全部留资」，所以它是后台里最该设防的一屏：
//   1) 未配置 GEO_ADMIN_TOKEN → 直接给一张说明卡，不白屏、也不降级成「公开可见」；
//   2) 配了但没会话 → redirect 到 /admin/login；
//   3) 通过之后才读盘。
// 顺序不能倒：先读盘再鉴权，等于把客户名单先搬进内存再问「你有凭据吗」。
//
// 页面只读 buildAdminOverview 的输出，自己不算任何数字——统计口径只能有一处，
// 否则后台显示的和报告里的对不上，谁也不知道该信哪个。
// ============================================================
import Link from "next/link";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { buildAdminOverview } from "@/lib/admin-overview";
import { isAdminConfigured, isAdminSession } from "@/lib/admin-session";
import { listLeads, type Lead } from "@/lib/leads";
import { listVerifiedEmails, listCloudVerifiedEmails, type VerifiedEmail } from "@/lib/verified-emails";
import { listCloudJobs, listCloudLeads } from "@/lib/persist";
import { cloudRowToAdminJob, normalizeStatus } from "@/lib/cloud-to-local";
import { queueState } from "@/lib/queue";
import { dataDir, listJobs } from "@/lib/store";
import type { JobStatus } from "@/lib/types";
import AdminJobActions from "@/components/AdminJobActions";
import AdminToolbar from "@/components/AdminToolbar";

export const dynamic = "force-dynamic";

// 后台不该被搜索引擎收录，也不该被中间缓存存下来
export const metadata: Metadata = {
  title: "管理后台 · geo·dx",
  robots: { index: false, follow: false, nocache: true },
};

const RECENT_LIMIT = 20;
const LEAD_LIMIT = 10;
const VERIFIED_LIMIT = 10;

const STATUS_LABEL: Record<JobStatus, string> = {
  queued: "排队中",
  running: "运行中",
  succeeded: "已完成",
  failed: "失败",
};

const STATUS_CLASS: Record<JobStatus, string> = {
  queued: "pill--warn",
  running: "pill--warn",
  succeeded: "pill--ok",
  failed: "pill--bad",
};

/** 作业号前段是时间戳、后段才是随机位；截断时留尾巴，否则每行看起来都一样 */
function shortId(id: string): string {
  return id.length <= 20 ? id : `${id.slice(0, 12)}…${id.slice(-6)}`;
}

// buildAdminOverview 里已经乘过 100（0–100 的数），这里只补单位和精度，不能再乘一次
function fmtRate(rate: number | null): string {
  return rate === null ? "—" : `${rate.toFixed(1)}%`;
}

function fmtTime(iso: string): string {
  return new Date(iso).toLocaleString("zh-CN");
}

function truncate(text: string, max: number = 60): string {
  if (text.length === 0) return "—";
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

export default async function AdminPage({
  searchParams,
}: {
  searchParams: Promise<{ note?: string | string[] }>;
}): Promise<React.ReactElement> {
  const { note } = await searchParams;
  // 「只删本地」的结果提示走 URL 而不是组件 state：
  // 那条记录删除后行会被 router.refresh() 换掉、组件卸载，存在组件里的提示必然丢；
  // 写成查询参数由服务端渲染，刷新/转发都还在。读完不自动清（用户能一直看到原因）。
  const noteText =
    (Array.isArray(note) ? note[0] : note) === "localOnlyRetained"
      ? "上一次操作只删了本地记录：云端归档仍然保留，所以那条作业会以「仅云端」继续出现在列表里。要彻底删除，等云端恢复后对它再执行一次删除。"
      : null;
  const configured = await isAdminConfigured();
  if (!configured) {
    return (
      <main className="shell shell--narrow">
        <div className="topbar">
          <div className="brandmark">
            geo<span>·</span>dx
          </div>
          <span className="muted">管理后台</span>
        </div>

        <h1>管理后台未启用</h1>
        <div className="card">
          <p className="note note--warn" style={{ marginTop: 0 }}>
            在环境变量里设置 <code className="mono">GEO_ADMIN_TOKEN=&lt;长随机串&gt;</code> 后重启服务，
            再用这枚凭据登录。没配置之前，这一页不会打开。
          </p>
          <p className="muted">
            这是有意的默认值：后台会列出所有客户品牌和留资，宁可这一页不可用，也不把名单挂在公网上。
          </p>
          <p className="muted" style={{ marginTop: 16 }}>
            <Link href="/">← 返回填写页</Link>
          </p>
        </div>
      </main>
    );
  }

  const ok = await isAdminSession();
  if (!ok) redirect("/admin/login");

  // 本地 + 云端合并：容器重建后本地列表为空，但云端还归档着作业。
  // 云端只有摘要（不带回答原文），转换集中在 lib/cloud-to-local.ts：
  // 那里做状态归一（避免 byStatus 变 NaN）与时间归一（避免两种时间写法混排）。
  const localJobs = listJobs();
  const localIds = new Set(localJobs.map((job) => job.id));
  const localLeads = listLeads();
  const localLeadIds = new Set(localLeads.map((lead) => lead.id));
  const localVerified = listVerifiedEmails();
  const localVerifiedIds = new Set(localVerified.map((record) => record.id));
  // 作业 / 留资 / 邮箱校验并行取：三者互不依赖，串行会让后台首屏白等三倍时间
  const [cloudRows, cloudLeadRows, cloudVerifiedRows] = await Promise.all([
    listCloudJobs(200),
    listCloudLeads(200),
    listCloudVerifiedEmails(200),
  ]);
  const cloudJobs = (cloudRows ?? [])
    .filter((row) => !localIds.has(row.id))
    .map(cloudRowToAdminJob);
  // 留资同理：本地为空（容器重建）时后台仍要能看到云端记录，否则管理员会以为「没人留资」
  const cloudLeads: Lead[] = (cloudLeadRows ?? [])
    .filter((lead) => !localLeadIds.has(lead.id))
    .map((lead) => ({
      id: lead.id,
      jobId: lead.jobId,
      name: lead.name,
      // 邮箱与手机号都可选：旧数据只有 email，新数据可能只有 phone
      email: lead.email ?? "",
      phone: lead.phone ?? "",
      question: lead.question,
      createdAt: lead.createdAt,
    }));
  // 邮箱校验同理：校验完没提交体检的人，本地与云端各存一份，按 id 去重（本地优先）
  const cloudVerified: VerifiedEmail[] = (cloudVerifiedRows ?? [])
    .filter((record) => !localVerifiedIds.has(record.id))
    .map((record) => ({
      id: record.id,
      email: record.email,
      emailMasked: record.emailMasked,
      ip: record.ip ?? "",
      jobId: record.jobId ?? "",
      createdAt: record.createdAt,
    }));
  const verifiedMerged = [...localVerified, ...cloudVerified].sort((a, b) => {
    const diff = Date.parse(b.createdAt) - Date.parse(a.createdAt);
    return Number.isFinite(diff) ? diff : 0;
  });
  const verifiedEmails = verifiedMerged.slice(0, VERIFIED_LIMIT);
  // 行内动作要知道"这条只在云端"：那种行没有本地作业可重跑，删除也只删归档
  const cloudIds = new Set(cloudJobs.map((job) => job.id));

  // 两路云端调用分开记：只有一路失败时，笼统说"只统计本机"会和实际表格矛盾
  const jobsUnavailable = cloudRows === null;
  const leadsUnavailable = cloudLeadRows === null;
  const verifiedUnavailable = cloudVerifiedRows === null;
  // 概览卡片的告警文案只覆盖作业/留资两路；邮箱校验单独在自己的卡片里说，
  // 否则一句「只统计本机」会和下面表格里的云端行互相矛盾。
  const cloudUnavailable = jobsUnavailable || leadsUnavailable;
  if (cloudUnavailable) {
    console.error("[admin] 云端列表不可用，本屏只显示本机数据（不代表云端数据丢失）");
  }
  const unknownStatuses = (cloudRows ?? [])
    .map((row) => normalizeStatus(row.status).unknown)
    .filter((value): value is string => Boolean(value));
  if (unknownStatuses.length > 0) {
    console.error(`[admin] 云端作业出现未知状态（已按失败计）：${unknownStatuses.join(", ")}`);
  }

  const overview = buildAdminOverview({
    jobs: [...localJobs, ...cloudJobs],
    leads: [...localLeads, ...cloudLeads],
    queue: queueState(),
    dataDir: dataDir(),
  });

  const rows = overview.recent.slice(0, RECENT_LIMIT);
  const leads = overview.leads.slice(0, LEAD_LIMIT);
  const inFlight = (overview.totals.byStatus.queued ?? 0) + (overview.totals.byStatus.running ?? 0);
  const queueBusy = overview.queue.running !== null || overview.queue.waiting.length > 0;

  const stats: Array<{ key: string; label: string; value: number }> = [
    { key: "jobs", label: "作业总数", value: overview.totals.jobs },
    { key: "inflight", label: "进行中", value: inFlight },
    { key: "succeeded", label: "已成功", value: overview.totals.byStatus.succeeded ?? 0 },
    { key: "failed", label: "失败", value: overview.totals.byStatus.failed ?? 0 },
    { key: "reports", label: "有报告", value: overview.totals.reports },
    { key: "leads", label: "线索数", value: overview.totals.leads },
  ];

  return (
    <main className="shell">
      <div className="topbar" style={{ flexWrap: "wrap" }}>
        <div className="brandmark">
          geo<span>·</span>dx
        </div>
        <span className="muted">管理后台</span>
        <AdminToolbar />
      </div>

      <h1>管理后台</h1>
      <p className="lede">
        本机与云端归档的全部诊断作业和留资（合并去重）。标「仅云端」的行本机已无记录、不可重跑；
        若你刚用「只删本地」删过它，这就是它——云端归档还在，等云端恢复后可以再删一次。
      </p>

      {/* 「只删本地」的结果提示（来自 ?note=localOnlyRetained） */}
      {noteText !== null && (
        <div className="card">
          <p className="note note--warn" role="status">
            {noteText}
          </p>
        </div>
      )}

      {/* 云端取不到 ≠ 云端为空：这一屏的数字会少，必须说出来，否则管理员会以为数据丢了。
          两路分别失败时也要说清是哪一路，否则文案会和表格对不上。 */}
      {cloudUnavailable && (
        <div className="card">
          <p className="muted">
            {jobsUnavailable && leadsUnavailable
              ? `云端列表暂不可用，本屏只统计本机数据（${localJobs.length} 条作业）。`
              : jobsUnavailable
                ? "云端作业列表暂不可用：作业数与「有报告」只含本机，留资已含云端。"
                : "云端留资列表暂不可用：留资只含本机，作业已含云端。"}
            稍后刷新重试即可；这不代表云端归档丢失。
          </p>
        </div>
      )}

      {/* ---------- 概览 ---------- */}
      <section className="card">
        <div className="card-head">
          <h2>概览</h2>
          <span className="pill">快照</span>
        </div>

        <div className="admin-grid">
          {stats.map((item) => (
            <div className="stat" key={item.key}>
              <span className="stat-num">{item.value}</span>
              <span className="stat-label">{item.label}</span>
            </div>
          ))}
        </div>

        <p className="muted" style={{ margin: "14px 0 0" }}>
          数据目录 <code className="mono">{overview.dataDir}</code> · 报告保留{" "}
          {overview.ttl.reportTtlDays} 天 / 线索保留 {overview.ttl.leadTtlDays} 天
        </p>
      </section>

      {/* ---------- 队列 ---------- */}
      <section className="card">
        <div className="card-head">
          <h2>队列</h2>
          <span className={`pill ${queueBusy ? "pill--warn" : "pill--ok"}`}>
            {queueBusy ? "有任务" : "空闲"}
          </span>
        </div>

        {overview.queue.running !== null && (
          <p className="muted" style={{ margin: 0 }}>
            正在跑：<code className="mono">{overview.queue.running}</code>
          </p>
        )}
        {overview.queue.waiting.length > 0 && (
          <p className="muted" style={{ margin: 0 }}>
            排队 {overview.queue.waiting.length} 个：
            {overview.queue.waiting.map((id, index) => (
              <span key={id}>
                {index > 0 ? "、" : ""}
                <code className="mono">{id}</code>
              </span>
            ))}
          </p>
        )}
        {!queueBusy && (
          <p className="muted" style={{ margin: 0 }}>
            队列空闲。队列只在当前进程内有效，重启后不会自动续跑，状态仍是诚实的。
          </p>
        )}
      </section>

      {/* ---------- 作业表 ---------- */}
      <section className="card">
        <div className="card-head">
          <h2>最近作业</h2>
          <span className="pill">{overview.totals.jobs} 条</span>
        </div>

        <div className="table-scroll">
          <table>
            <caption className="sr-only">最近诊断作业（最多 20 条）</caption>
            <thead>
              <tr>
                <th scope="col">作业号</th>
                <th scope="col">品牌</th>
                <th scope="col">状态</th>
                <th scope="col">提及率</th>
                <th scope="col">有效数</th>
                <th scope="col">创建时间</th>
                <th scope="col">操作</th>
              </tr>
            </thead>
            <tbody>
              {rows.length === 0 && (
                <tr>
                  <td colSpan={7}>
                    <span className="muted">还没有作业。去填写页提交一次诊断，这里就会出现记录。</span>
                  </td>
                </tr>
              )}
              {rows.map((row) => (
                <tr key={row.id}>
                  <td>
                    <code className="mono" title={row.id}>
                      {shortId(row.id)}
                    </code>
                  </td>
                  <td>
                    {row.brandName}
                    {/* 来源标记：本机没有、只有云端归档。没有它，「只删本地」之后行又出现就成了灵异事件 */}
                    {cloudIds.has(row.id) && (
                      <span
                        className="pill pill--warn"
                        style={{ marginLeft: 8 }}
                        title="本机没有这条作业，只有云端归档；不可重跑，删除会直接删云端"
                      >
                        仅云端
                      </span>
                    )}
                  </td>
                  <td>
                    <span className={`pill ${STATUS_CLASS[row.status]}`}>{STATUS_LABEL[row.status]}</span>
                  </td>
                  <td className="num">{fmtRate(row.mentionRate)}</td>
                  <td className="num">{row.valid}</td>
                  <td className="num">{fmtTime(row.createdAt)}</td>
                  <td>
                    <AdminJobActions
                      id={row.id}
                      hasReport={row.hasReport}
                      href={row.href}
                      running={row.status === "running" || overview.queue.running === row.id}
                      source={cloudIds.has(row.id) ? "cloud" : "local"}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
            {overview.totals.jobs > rows.length && (
              <tfoot>
                <tr>
                  <td colSpan={7}>
                    <span className="muted">仅显示最近 {RECENT_LIMIT} 条，共 {overview.totals.jobs} 条</span>
                  </td>
                </tr>
              </tfoot>
            )}
          </table>
        </div>
      </section>

      {/* ---------- 留资 ---------- */}
      <section className="card">
        <div className="card-head">
          <h2>最近留资</h2>
          <span className="pill">{overview.totals.leads} 条</span>
        </div>

        {leads.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            暂无留资。
          </p>
        ) : (
          <div className="table-scroll">
            <table>
              <caption className="sr-only">最近留资（最多 10 条）</caption>
              <thead>
                <tr>
                  <th scope="col">时间</th>
                  <th scope="col">姓名</th>
                  <th scope="col">邮箱</th>
                  <th scope="col">手机号</th>
                  <th scope="col">关联作业</th>
                  <th scope="col">问题</th>
                </tr>
              </thead>
              <tbody>
                {leads.map((lead) => (
                  <tr key={lead.id}>
                    <td className="num">{fmtTime(lead.createdAt)}</td>
                    <td>{lead.name}</td>
                    <td>
                      {lead.email ? <a href={`mailto:${lead.email}`}>{lead.email}</a> : <span className="muted">—</span>}
                    </td>
                    <td>
                      {lead.phone ? <a href={`tel:${lead.phone}`}>{lead.phone}</a> : <span className="muted">—</span>}
                    </td>
                    <td>
                      <code className="mono" title={lead.jobId}>
                        {shortId(lead.jobId)}
                      </code>
                    </td>
                    <td>{truncate(lead.question)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* ---------- 邮箱校验 ---------- */}
      {/* 这一屏的意义：校验完就走的访客既不提交体检也不留资，按留资口径完全看不见。
          所以后台必须能单独看到这批人，哪怕只有一条记录。 */}
      <section className="card">
        <div className="card-head">
          <h2>最近邮箱校验</h2>
          <span className="pill">{verifiedMerged.length} 条</span>
        </div>

        {verifiedUnavailable && (
          <p className="muted" style={{ margin: 0 }}>
            云端记录暂不可用，仅显示本机
          </p>
        )}

        {verifiedEmails.length === 0 ? (
          <p className="muted" style={{ margin: 0 }}>
            暂无邮箱校验记录。校验发生在免费体检之前，没提交体检的也会记在这里。
          </p>
        ) : (
          <div className="table-scroll">
            <table>
              <caption className="sr-only">最近邮箱校验（最多 10 条）</caption>
              <thead>
                <tr>
                  <th scope="col">时间</th>
                  <th scope="col">邮箱</th>
                  <th scope="col">关联作业</th>
                  <th scope="col">状态</th>
                </tr>
              </thead>
              <tbody>
                {verifiedEmails.map((record) => (
                  <tr key={record.id}>
                    <td className="num">{fmtTime(record.createdAt)}</td>
                    <td>
                      <a href={`mailto:${record.email}`}>{record.email}</a>
                    </td>
                    <td>
                      {record.jobId ? (
                        <code className="mono" title={record.jobId}>
                          {shortId(record.jobId)}
                        </code>
                      ) : (
                        <span className="muted">—</span>
                      )}
                    </td>
                    <td>
                      <span className={`pill ${record.jobId ? "pill--ok" : "pill--warn"}`}>
                        {record.jobId ? "已提交体检" : "仅校验"}
                      </span>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <p className="muted" style={{ marginTop: 28 }}>
        后台只对持有 <code className="mono">GEO_ADMIN_TOKEN</code> 的人开放；凭据不会出现在任何页面或日志里。
      </p>
    </main>
  );
}
