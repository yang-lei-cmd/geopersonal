// ============================================================
// 结果页（服务端渲染）
//
// 一张报告只回答四个问题，顺序就是读者会问的顺序：
//   0) 结论是什么？（诊断表：六行结论 + 每行一个动作，可导出 CSV 带去开会）
//   1) 多少？（提及率 + 区间 + 分母）
//   2) 可信吗？（闸口：样本够不够、同一家引擎两批样本一致不一致）
//   3) 谁在这儿？（竞品同口径对比、AI 爱引用谁）
//   4) 凭什么？（逐条原文，可复制到自己的复核表里）
// 数字全部来自 report，页面不自己再算一遍——分母只允许有一个来源。
// ============================================================
import Link from "next/link";
import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { LeadForm } from "@/components/LeadForm";
import DownloadReportButton from "@/components/DownloadReportButton";
import ShareLinkButton from "@/components/ShareLinkButton";
import DiagnosisTableCard from "@/components/DiagnosisTable";
import { EvidenceList } from "@/components/EvidenceList";
import { FREE_MODE, PRIVACY_VERSION, REPORT_TTL_DAYS } from "@/lib/config";
import { buildDiagnosisTable } from "@/lib/diagnosis-table";
import { leadsForJobWithCloud } from "@/lib/leads";
import { verifyReportToken, reportSecretConfigured } from "@/lib/report-token";
import { formatRate } from "@/lib/stats/wilson";
import { getJob } from "@/lib/store";
import { fetchJobResult } from "@/lib/persist";
import type { GateVerdict, RateStat } from "@/lib/types";

export const dynamic = "force-dynamic";

/** 报告含客户品牌与回答原文：不进搜索引擎索引，也不进爬虫缓存 */
export const metadata: Metadata = {
  robots: { index: false, follow: false, nocache: true },
};

const GATE_CLASS: Record<GateVerdict["status"], string> = {
  passed: "pill--ok",
  rejected: "pill--bad",
  skipped: "pill--warn",
};

const GATE_TEXT: Record<GateVerdict["status"], string> = {
  passed: "通过：可对外引用",
  rejected: "未通过：结论不可外推",
  skipped: "未执行：样本不足",
};

/** 状态值本身是内部枚举（queued/running…），客户看到中文才读得懂 */
const JOB_STATUS_TEXT: Record<string, string> = {
  queued: "排队中",
  running: "运行中",
  succeeded: "已完成",
  failed: "失败",
};

// 阶段名与状态是内部实现词（collect/stats/gate、running/pending），
// 客户看不懂也不该看到英文枚举——与 /start 页保持同一套中文（那边早有映射，这边漏了）。
const STAGE_LABEL: Record<string, string> = {
  collect: "采集",
  stats: "统计",
  gate: "可信度检查",
};

const STATUS_LABEL: Record<string, string> = {
  queued: "排队中",
  pending: "等待中",
  running: "执行中",
  succeeded: "已完成",
  failed: "失败",
};

function pct(value: number | null): string {
  // 没有数值时写「未测」而不是「—」：本项目对外承诺过
  // 「没测就说没测，不显示 0%」（README / types.ts），
  // 而「—」在客户眼里更像「约等于 0」或「页面出错」；
  // 同一事实在导出件里写「未测」、在这里写「—」也会让人以为不是同一件事。
  return value === null ? "未测" : `${(value * 100).toFixed(1)}%`;
}

function ci(stat: RateStat): string {
  if (!stat.ci95) return "区间未计算";
  return `95% CI ${pct(stat.ci95[0])} – ${pct(stat.ci95[1])}`;
}

export default async function ResultPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ t?: string | string[] }>;
}): Promise<React.ReactElement> {
  const { id } = await params;
  const { t } = await searchParams;
  const token = Array.isArray(t) ? t[0] : t;
  // 少了 ?t= 或签名不对，一律当「作业不存在」——不区分「没这个作业」和「没凭据」，
  // 否则等于告诉枚举者「这个 id 是真的」。
  if (!verifyReportToken(id, token)) notFound();

  // 本地优先；本地没有才回源云端（容器重建后 /app/data 归零，靠 PG 里的整包作业兜底）。
  // 关键是**区分「云端说没有」和「云端取不到」**：后者对客户说「作业不存在」是假话。
  // 留资状态与作业回源并行查（两件事互不依赖），冷启动时 8s 而不是 16s。
  const localJob = getJob(id);
  let job = localJob;
  let existingLeads: Awaited<ReturnType<typeof leadsForJobWithCloud>> = [];
  let cloudUnavailable = false;
  let fromCloud = false;

  if (localJob) {
    // 留资读盘失败（被占用/无权限/损坏且无法隔离）不能让整页 500 ——
    // 已经拿到报告了，留资只是一个附加区块，读不到就当没有。
    existingLeads = localJob.report ? await leadsForJobWithCloud(id).catch(() => []) : [];
  } else {
    const [fetched, leads] = await Promise.all([
      fetchJobResult(id),
      leadsForJobWithCloud(id).catch(() => []),
    ]);
    if (fetched.kind === "ok") {
      job = fetched.job;
      existingLeads = leads;
      fromCloud = true;
    } else if (fetched.kind === "error") {
      cloudUnavailable = true;
    }
  }

  if (!job) {
    // 云端取不到 → 说清楚是「暂时取不到」，别让客户以为链接被删了
    if (cloudUnavailable) {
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
          <h1>报告暂时取不到</h1>
          <p className="lede">
            这条链接本身没失效，是本次读取没有连上归档服务。请稍后刷新重试；如果持续出现，
            把这条地址发给顾问，我们按作业号 {id.slice(0, 20)}… 排查。
          </p>
        </main>
      );
    }
    notFound();
  }

  if (!job.report) {
    return (
      <main className="shell shell--narrow">
        <div className="topbar">
          <div className="brandmark">
            geo<span>·</span>dx
          </div>
          <Link href="/" className="muted">
            ← 重新诊断
          </Link>
          <Link href="/history" className="pill pill--accent">
            历史报告
          </Link>
        </div>
        <h1>报告还没生成</h1>
        <p className="lede">
          作业号 <code className="mono">{job.id}</code> · 当前状态{" "}
          <strong>{JOB_STATUS_TEXT[job.status] ?? job.status}</strong>。
          需要协助时把这个作业号给我们，就能直接定位到这一单。
        </p>
        {job.error && (
          <p className="note note--warn">
            {job.error.code}：{job.error.message}
          </p>
        )}
        <div className="stages" style={{ marginTop: 20 }}>
          {Object.entries(job.stages).map(([name, stage]) => (
            <div className="stage" key={name}>
              <span className="stage-name">{STAGE_LABEL[name] ?? name}</span>
              <span className="pill">{STATUS_LABEL[stage.status] ?? stage.status}</span>
              <span className="muted">{stage.note ?? ""}</span>
            </div>
          ))}
        </div>
      </main>
    );
  }

  const report = job.report;

  // warnings 里混了两类东西：
  //   客户该知道的——分母里装了什么（几条明确拒答）、本次有没有引用域名可查；
  //   纯内部运维的——「以下引擎未配置 API Key…」「补齐后重跑会得到更稳的结论」，
  //   那是我们的 key 覆盖度，客户看到只会困惑"你们连引擎都没配齐"。
  // 页面只展示前者；后者留给服务端日志与内部面板。
  const visibleWarnings = report.warnings.filter(
    (warning) => !/API Key|未配置|补齐后重跑/.test(warning),
  );

  // 传给客户端组件的 props 会被 Next 序列化进 HTML 的 RSC payload，
  // 客户查看网页源码就能读到。所以这里同时剥掉：
  //   cost.note —— 只用于给我们算账；
  //   warnings  —— 只保留客户可见的那部分（否则内部运维话术会原样躺进源码）。
  const reportForClient = {
    ...report,
    cost: { ...report.cost, note: "" },
    warnings: visibleWarnings,
  };
  // 归档事实 = 「本次从云端取回」或「收官时推送成功」，而不是「配置里填了地址」
  const archived = Boolean(job.cloudArchived) || fromCloud;
  // 签名密钥固定到环境变量，重启后旧 ?t= 才仍然有效
  const secretOk = reportSecretConfigured();
  const maxShare = Math.max(0.0001, ...report.citationDomains.map((row) => row.share ?? 0));
  const competitors = report.competitorMentions.filter((row) => row.role === "competitor");

  return (
    <main className="shell">
      <div className="topbar">
        <div className="brandmark">
          geo<span>·</span>dx
        </div>
        <Link href="/" className="muted">
          ← 重新诊断
        </Link>
        <Link href="/history" className="pill pill--accent">
          历史报告
        </Link>
      </div>

      <div className="result-head">
        <h1 style={{ margin: 0 }}>{report.brandName} · AI 可见度诊断</h1>
        {/* report 传给客户端组件会被序列化进 HTML 的 RSC payload（客户查看源码可见），
            所以这里先剥掉成本说明：cost.note 是给我们算账的。 */}
        <DownloadReportButton report={reportForClient} token={token ?? ""} />
        <ShareLinkButton pathUrl={`/r/${id}/${token ?? ""}`} />
      </div>
      {/* 这行只给客户读，所以不放内部作业号（dx_ 开头的 runId）：客户用不上它，
          而它是我们的内部唯一标识。时间 + 行业才是这一行要传达的信息。 */}
      <p className="lede">
        {new Date(report.createdAt).toLocaleString("zh-CN")} · 行业：{report.industry ?? "未注明行业"}
        {report.categoryTerm ? ` / ${report.categoryTerm}` : ""}
      </p>

      {/* 保留期说明必须基于事实，不是基于"配置里填了地址"：
          · 归档成功（cloudArchived）或本次就是从云端取回的（fromCloud）→ 才能说重启不影响；
          · 还要签名密钥固定（GEO_RESULT_SECRET），否则容器重建后旧 ?t= 一律失效；
          · 两者缺一 → 诚实地说"重启后会失效，请先下载留档"。 */}
      <p className="lede muted">
        {archived && secretOk ? (
          <>
            本报告已归档到云端，<strong>{REPORT_TTL_DAYS} 天内链接有效</strong>
            （服务更新、实例重启都不影响访问）。需要离线留档，可点右上角「下载报告」保存到本地。
          </>
        ) : archived ? (
          <>
            本报告已归档到云端（{REPORT_TTL_DAYS} 天内有效），但签名密钥没有固定到环境变量：
            <strong>服务重启后旧链接可能失效</strong>。需要长期留档，请点右上角「下载报告」。
          </>
        ) : (
          <>
            本报告目前只保存在服务实例内部，<strong>服务重启后这条链接会失效</strong>
            （{REPORT_TTL_DAYS} 天是上限，不是保证）。需要留档请先点右上角「下载报告」保存到本地。
          </>
        )}
      </p>

      {/* ---------- 0. 一页结论 ----------
          这是给「不看技术细节的人」的入口：六行、每行一个动作。
          数字全部来自 report，这一层不重算任何指标。 */}
      <DiagnosisTableCard table={buildDiagnosisTable(report)} />

      {/* ---------- 1. 多少 ---------- */}
      <div className="row">
        <div className="card">
          <div className="card-head">
            <h2>主品牌提及率</h2>
            <span className={`pill ${GATE_CLASS[report.gate.status]}`}>{GATE_TEXT[report.gate.status]}</span>
          </div>
          <div className="stat-big stat">{pct(report.mentionRate.p)}</div>
          <div className="stat-sub">
            n = {report.mentionRate.n} 条有效回答 · {ci(report.mentionRate)}
          </div>
          <ul className="plain">
            <li>
              计划 {report.sample.planned} 次调用，执行 {report.sample.executed} 次，有效 {report.sample.valid} 条
            </li>
            <li>
              其中提及 {report.sample.mentioned} 条；失败 {report.sample.failed} 次（已从统计里剔除）
            </li>
            <li>
              {report.spec.questions.length} 题 × {report.spec.rounds} 轮 × {report.spec.engines.length} 家
            </li>
          </ul>
        </div>

        <div className="card">
          <div className="card-head">
            <h2>可信度检查：这份结论能信吗</h2>
            <span className={`pill ${GATE_CLASS[report.gate.status]}`}>{report.gate.status}</span>
          </div>
          <p style={{ margin: "0 0 12px", color: "var(--ink-2)", fontSize: 13.5 }}>{report.gate.reason}</p>
          <table>
            <tbody>
              <tr>
                {/* 标签必须跟口径走：旧报告没有 mode，闸口比的是**跨厂商**差异。
                    沿用「A 组 vs B 组」会让客户把「不同厂商说法不同」误读成「你这家不稳」。 */}
                <td>
                  {report.gate.mode === "same_engine"
                    ? "证据重合度（同一家 AI 的 A 组 vs B 组）"
                    : "证据重合度（旧版：不同 AI 之间对比）"}
                </td>
                <td className="num">{report.gate.jaccard === null ? "未计算" : report.gate.jaccard.toFixed(3)}</td>
              </tr>
              <tr>
                <td>合格线（重合度 ≥ / 提及率差 ≤）</td>
                <td className="num">
                  {report.gate.thresholds.minJaccard} / {(report.gate.thresholds.maxDelta * 100).toFixed(0)} 个百分点
                </td>
              </tr>
              <tr>
                <td>主引擎 · 两组样本量</td>
                <td className="num">
                  {report.gate.primaryEngine
                    ? `${report.byEngine.find((item) => item.engine === report.gate.primaryEngine)?.name ?? report.gate.primaryEngine} · A ${report.gate.groups?.a ?? 0} 条 / B ${report.gate.groups?.b ?? 0} 条`
                    : report.gate.chains.length > 0
                      ? report.gate.chains.join(" ↔ ")
                      : "—"}
                </td>
              </tr>
              <tr>
                <td>两组提及率差</td>
                <td className="num">
                  {report.gate.mentionDelta === null ? "—" : `${(report.gate.mentionDelta * 100).toFixed(1)} 个百分点`}
                </td>
              </tr>
              <tr>
                <td>跨厂商参考（仅探索，不作判据）</td>
                <td className="num">
                  {report.gate.exploratory && report.gate.exploratory.pairs.length > 0
                    ? report.gate.exploratory.pairs
                        .map(
                          (pair) =>
                            `${report.byEngine.find((item) => item.engine === pair.a)?.name ?? pair.a} ↔ ${report.byEngine.find((item) => item.engine === pair.b)?.name ?? pair.b} ${pair.jaccard.toFixed(3)}`,
                        )
                        .join("；")
                    : "—"}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* ---------- 2. 谁在这儿 ---------- */}
      <div className="card">
        <div className="card-head">
          <h2>按引擎</h2>
          <span className="muted">每家只统计自己那批有效回答</span>
        </div>
        <table>
          <thead>
            <tr>
              <th>引擎</th>
              <th>状态</th>
              <th>有效回答</th>
              <th>提及率</th>
              <th>95% 区间</th>
              <th>失败</th>
            </tr>
          </thead>
          <tbody>
            {report.byEngine.map((row) => (
              <tr key={row.engine}>
                <td>{row.name}</td>
                <td>
                  <span className={`pill ${row.status === "ok" ? "pill--ok" : row.status === "error" ? "pill--bad" : "pill--warn"}`}>
                    {row.status}
                  </span>
                </td>
                <td className="num">{row.rate.n}</td>
                <td className="num">{pct(row.rate.p)}</td>
                <td className="num">
                  {row.rate.ci95 ? `${pct(row.rate.ci95[0])} – ${pct(row.rate.ci95[1])}` : "—"}
                </td>
                <td className="num">{row.errorCode ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {competitors.length > 0 && (
        <div className="card">
          <div className="card-head">
            <h2>问答对比：AI 回答提到了谁</h2>
            <span className="muted">同一批回答，同一套判定规则</span>
          </div>
          <table>
            <thead>
              <tr>
                <th>主体</th>
                <th>被提到的回答</th>
                <th>样本数</th>
                <th>提及率</th>
                <th>95% 区间</th>
              </tr>
            </thead>
            <tbody>
              {report.competitorMentions.map((row) => (
                <tr key={row.name}>
                  <td>
                    {row.name} {row.role === "brand" ? <span className="pill pill--accent">主品牌</span> : null}
                  </td>
                  <td className="num">{row.hits}</td>
                  <td className="num">{row.answers}</td>
                  <td className="num">{pct(row.rate.p)}</td>
                  <td className="num">{ci(row.rate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="note">这不是推荐位次：AI 提到谁，只说明它在这次回答里想到了谁。</p>
        </div>
      )}

      {/* ---------- 3. AI 引用谁 ---------- */}
      <div className="card">
        <div className="card-head">
          <h2>AI 回答引用的域名分布</h2>
          <span className="muted">
            {report.citationDomainMeta.citedAnswers} / {report.citationDomainMeta.totalAnswers} 条回答带引用
          </span>
        </div>
        {report.citationDomains.length === 0 ? (
          <p className="note">
            这一批回答里没有出现任何网页来源，所以这里暂时没有可展示的数据。
          </p>
        ) : (
          <div className="bars">
            {report.citationDomains.map((row) => (
              <div className="bar-row" key={row.domain}>
                <span className="bar-label" title={row.domain}>
                  {row.domain}
                </span>
                <span className="bar-track">
                  <span
                    className="bar-fill"
                    style={{ width: `${Math.max(2, ((row.share ?? 0) / maxShare) * 100)}%` }}
                  />
                </span>
                <span className="bar-value">
                  {pct(row.share)} · {row.answers}
                </span>
              </div>
            ))}
          </div>
        )}
        <p className="note">
          比例按「带引用的回答数」计算，不是全部回答——多数回答不引用任何链接，用总数当分母会把占比压成假象。
          同一回答里同域名只算一次命中。共 {report.citationDomainMeta.distinctDomains} 个域名。
        </p>
      </div>

      {/* ---------- 4. 凭什么 ---------- */}
      <div className="card">
        <div className="card-head">
          <h2>证据清单</h2>
          {/* 文案必须说实话：原文不再随页面下发，点开才拉（避免整包原文进服务端日志） */}
          <span className="muted">{report.evidence.length} 条有效回答，展开后加载原文</span>
        </div>
        <EvidenceList
          runId={id}
          token={token ?? ""}
          items={report.evidence.map((item) => ({
            engine: item.engine,
            question: item.question,
            answer: item.answer,
            brandMentioned: item.brandMentioned,
            explicitUnknown: item.explicitUnknown,
          }))}
        />
      </div>

      {/* ---------- 边界 ---------- */}
      <div className="card">
        <h2>这份报告怎么读</h2>
        <h3>本次统计方式</h3>
        <ul className="plain">
          <li>只调各 AI 平台直连接口，出网白名单外一律拒绝；不含任何内容平台数据。</li>
          <li>样本数 = 有效回答数（{report.sample.valid} 条）；失败与跳过不算样本，也不当作 0%。</li>
          <li>提及判定为确定性规则：品牌名归一化后按句匹配，明确拒答按未提及计。</li>
          <li>区间为 Wilson 95%，小样本下比正态近似更宽、更诚实。</li>
        </ul>
        <h3 style={{ marginTop: 18 }}>能力边界</h3>
        <ul className="plain">
          {report.limits.map((limit) => (
            <li key={limit}>{limit}</li>
          ))}
        </ul>
        {visibleWarnings.length > 0 && (
          <>
            <h3 style={{ marginTop: 18 }}>本次提示</h3>
            <ul className="plain">
              {visibleWarnings.map((warning) => (
                <li key={warning}>{warning}</li>
              ))}
            </ul>
          </>
        )}
        {/* 这里原本渲染 report.cost.note（「共发出 N 次 AI 调用…按各平台公开价格自行结算」）。
            那是给我们算账用的：客户读到「16 次调用 / 自行结算」只会以为买到的是调用次数，
            或困惑于结算方式。report.cost 这个数据结构本身保留（内部成本记录），
            只是不再出现在客户页面上；调用量透明度由上方「计划/执行/有效」承担。 */}
      </div>

      {/* ---------- 留资（可选，不阻断下载） ---------- */}
      {FREE_MODE && (
        <div className="card">
          <div className="card-head">
            <h2>需要人工拆解？</h2>
            <span className="muted">{PRIVACY_VERSION}</span>
          </div>
          {existingLeads.length > 0 ? (
            <p className="note note--ok">
              这份报告已经留过联系方式，我们会按你留下的邮箱或手机联系；不需要重复提交。
            </p>
          ) : (
            <LeadForm jobId={report.runId} privacyVersion={PRIVACY_VERSION} />
          )}
          <p className="note">
            这份报告保留 <strong>{REPORT_TTL_DAYS} 天</strong>后连同回答原文一起删除，到期链接失效、不留档。
            诊断只回答「此刻模型怎么谈你」，不承诺排名，也不把提及率换算成客户数或销售额。
          </p>
        </div>
      )}
    </main>
  );
}
