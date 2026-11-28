"use client";

// ============================================================
// 打印专用报告单（PDF 版）
//
// 为什么不用服务端生成 PDF：容器里没有 Chromium，Node 端要生成**含中文**的 PDF
// 必须嵌入 CJK 字体，而仓库里没有字体文件。这里的做法是浏览器打印为 PDF：
// 本组件把「打印友好」的一整份报告渲染进一个只在打印时可见的容器，
// 由 DownloadReportButton 调 window.print()，用户在打印对话框里选「另存为 PDF」。
//
// 与页面共用同一份判定来源（buildDiagnosisTable），不在这里另算数字；
// 内部的「别拿出去汇报」类话术统一走 stripInternalWording()，与 Markdown 导出同一条清理路径。
//
// 这份单子是**独立的纸面文档**，不复用结果页 DOM：结果页的「证据清单」是默认折叠的
// <details>，直接打印会把所有回答原文漏掉（客户看到的就是一份没有证据的报告）。
// ============================================================
import { buildDiagnosisTable, GATE_LABEL, VERDICT_LABEL } from "@/lib/diagnosis-table";
import { stripInternalWording } from "@/lib/export-markdown";
import type { DiagnosisReport, EngineRate } from "@/lib/types";

/** 引擎状态枚举是内部词，纸上给客户看中文。 */
const ENGINE_STATUS_TEXT: Record<EngineRate["status"], string> = {
  ok: "正常",
  error: "失败",
  skipped: "跳过",
  unconfigured: "未配置",
};

function pct(value: number | null): string {
  // 与页面同一口径：未测写「未测」，不写 0%。
  return value === null ? "未测" : `${(value * 100).toFixed(1)}%`;
}

function ciText(stat: { ci95: [number, number] | null }): string {
  if (!stat.ci95) return "区间未计算";
  return `95% CI ${pct(stat.ci95[0])} – ${pct(stat.ci95[1])}`;
}

export default function PrintReportSheet({
  report,
  missing,
}: {
  report: DiagnosisReport;
  /** 未能取回原文的回答条数：> 0 时必须在纸面上写明，不能假装完整 */
  missing: number;
}): React.ReactElement {
  const diagnosis = buildDiagnosisTable(report);
  const engineName = new Map<string, string>(report.byEngine.map((row) => [row.engine, row.name]));
  const competitors = report.competitorMentions.filter((row) => row.role === "competitor");
  const explicitUnknown = report.evidence.filter((cell) => cell.judged === "explicit_unknown").length;

  return (
    // display:none 是内联的：屏幕上这份单子永远不出现；打印时由 @media print 里的
    // display:block !important 覆盖（!important 能压过内联样式）。
    <div className="print-sheet" style={{ display: "none" }}>
      <header className="print-head">
        <h1>{report.brandName} · AI 可见度诊断</h1>
        <p className="print-meta">
          {new Date(report.createdAt).toLocaleString("zh-CN")} · 行业：
          {report.industry ?? "未注明行业"}
          {report.categoryTerm ? ` / ${report.categoryTerm}` : ""}
        </p>
        <p className="print-meta">
          整表判定：{VERDICT_LABEL[diagnosis.verdict]} · 有效回答 {report.sample.valid} 条（本报告中所有比率的分母）
        </p>
      </header>

      {missing > 0 ? (
        <p className="print-note print-note--warn">
          <strong>警示：</strong>本 PDF 有 {missing} 条回答的原文未能取回（云端归档暂时不可用），
          原文位置以空行代替；请回到报告页逐条展开确认，或联系顾问重新导出。
        </p>
      ) : null}

      <section className="print-section">
        <h2>一、诊断表（六行结论）</h2>
        <p className="print-headline">{stripInternalWording(diagnosis.headline)}</p>
        <table className="print-table">
          <thead>
            <tr>
              <th scope="col">维度</th>
              <th scope="col">实测</th>
              <th scope="col">判定</th>
              <th scope="col">结论</th>
              <th scope="col">依据</th>
              <th scope="col">建议动作</th>
            </tr>
          </thead>
          <tbody>
            {diagnosis.rows.map((row) => (
              <tr key={row.key}>
                <th scope="row">{row.label}</th>
                <td>{row.metric}</td>
                <td>{VERDICT_LABEL[row.verdict]}</td>
                <td>{stripInternalWording(row.conclusion)}</td>
                <td>{stripInternalWording(row.basis)}</td>
                <td>{stripInternalWording(row.action)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {diagnosis.unknowns.length > 0 ? (
          <>
            <p className="print-note">
              <strong>这几项给不出结论：</strong>
            </p>
            <ul className="print-list">
              {diagnosis.unknowns.map((item) => (
                <li key={item}>{stripInternalWording(item)}</li>
              ))}
            </ul>
          </>
        ) : null}
        <p className="print-foot">口径：分母一律是有效回答数；n = 0 记「不可判」，不记 0%。</p>
      </section>

      <section className="print-section">
        <h2>二、主品牌提及率</h2>
        <p>
          提及率 <strong>{pct(report.mentionRate.p)}</strong>（n = {report.mentionRate.n} 条有效回答 ·{" "}
          {ciText(report.mentionRate)}）
        </p>
        {report.candidate ? (
          <p>
            候选命中率 <strong>{pct(report.candidate.rate.p)}</strong>（在"要推荐/选型"类提问里被点到：{" "}
            {report.candidate.mentions} / {report.candidate.cells} 条）
          </p>
        ) : null}
        {report.firstMention && report.firstMention.ranked > 0 ? (
          <p>
            被第一个点到 <strong>{report.firstMention.first}</strong> 条（共 {report.firstMention.ranked} 条提到你，
            平均第 {report.firstMention.avgRank ?? "—"} 位）
          </p>
        ) : null}
        <ul className="print-list">
          <li>模式：标准模式</li>
          <li>
            有效回答 {report.sample.valid} 条，其中提到你 {report.sample.mentioned} 条
          </li>
          {report.questionSet ? (
            <li>
              题集 {report.questionSet.id} · 指纹 {report.questionSet.sha256.slice(0, 8)}（复测须同指纹）
            </li>
          ) : null}
        </ul>
        {report.factCoverage && report.factCoverage.length > 0 ? (
          <>
            <p>关键事实核对（只统计"这家公司靠谱吗"这类问题，字面命中可当场核对）：</p>
            <table className="print-table">
              <thead>
                <tr>
                  <th scope="col">你填写的事实</th>
                  <th scope="col">讲到的回答</th>
                  <th scope="col">检查的回答</th>
                </tr>
              </thead>
              <tbody>
                {report.factCoverage.map((row) => (
                  <tr key={row.fact}>
                    <td>{row.fact}</td>
                    <td>{row.hits}</td>
                    <td>{row.cells}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </>
        ) : null}
      </section>

      <section className="print-section">
        <h2>三、可信度检查</h2>
        <p>
          状态：<strong>{GATE_LABEL[report.gate.status]}</strong> ·{" "}
          {stripInternalWording(report.gate.reason)}
        </p>
        <table className="print-table print-table--kv">
          <tbody>
            <tr>
              <th scope="row">
                {report.gate.mode === "same_engine"
                  ? "证据重合度（同一家 AI 的 A 组 vs B 组）"
                  : "证据重合度（旧版：不同 AI 之间对比）"}
              </th>
              <td>{report.gate.jaccard === null ? "未计算" : report.gate.jaccard.toFixed(3)}</td>
            </tr>
            <tr>
              <th scope="row">合格线（重合度 ≥ / 提及率差 ≤）</th>
              <td>
                {report.gate.thresholds.minJaccard} / {(report.gate.thresholds.maxDelta * 100).toFixed(0)} 个百分点
              </td>
            </tr>
            <tr>
              <th scope="row">主引擎 · 两组样本量</th>
              <td>
                {report.gate.primaryEngine
                  ? `${engineName.get(report.gate.primaryEngine) ?? report.gate.primaryEngine} · A ${
                      report.gate.groups?.a ?? 0
                    } 条 / B ${report.gate.groups?.b ?? 0} 条`
                  : report.gate.chains.length > 0
                    ? report.gate.chains.map((chain) => engineName.get(chain) ?? chain).join(" ↔ ")
                    : "—"}
              </td>
            </tr>
            <tr>
              <th scope="row">两组提及率差</th>
              <td>
                {report.gate.mentionDelta === null
                  ? "—"
                  : `${(report.gate.mentionDelta * 100).toFixed(1)} 个百分点`}
              </td>
            </tr>
            <tr>
              <th scope="row">跨厂商参考（仅探索，不作判据）</th>
              <td>
                {report.gate.exploratory && report.gate.exploratory.pairs.length > 0
                  ? report.gate.exploratory.pairs
                      .map(
                        (pair) =>
                          `${engineName.get(pair.a) ?? pair.a} ↔ ${engineName.get(pair.b) ?? pair.b} ${pair.jaccard.toFixed(3)}`,
                      )
                      .join("；")
                  : "—"}
              </td>
            </tr>
          </tbody>
        </table>
      </section>

      <section className="print-section">
        <h2>四、按引擎</h2>
        <table className="print-table">
          <thead>
            <tr>
              <th scope="col">引擎</th>
              <th scope="col">状态</th>
              <th scope="col">有效回答</th>
              <th scope="col">提及率</th>
              <th scope="col">候选率</th>
              <th scope="col">95% 区间</th>
              <th scope="col">失败</th>
            </tr>
          </thead>
          <tbody>
            {report.byEngine.map((row) => (
              <tr key={row.engine}>
                <td>{row.name}</td>
                <td>{ENGINE_STATUS_TEXT[row.status] ?? row.status}</td>
                <td>{row.rate.n}</td>
                <td>{pct(row.rate.p)}</td>
                <td>
                  {(() => {
                    const candidateRow = report.candidate?.byEngine.find((item) => item.engine === row.engine);
                    return candidateRow && candidateRow.cells > 0 ? pct(candidateRow.rate.p) : "—";
                  })()}
                </td>
                <td>{row.rate.ci95 ? `${pct(row.rate.ci95[0])} – ${pct(row.rate.ci95[1])}` : "—"}</td>
                <td>{row.errorCode ?? "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      {competitors.length > 0 ? (
        <section className="print-section">
          <h2>五、问答对比：AI 回答提到了谁</h2>
          <table className="print-table">
            <thead>
              <tr>
                <th scope="col">主体</th>
                <th scope="col">被提到的回答</th>
                <th scope="col">样本数</th>
                <th scope="col">提及率</th>
                <th scope="col">95% 区间</th>
              </tr>
            </thead>
            <tbody>
              {report.competitorMentions.map((row) => (
                <tr key={row.name}>
                  <td>
                    {row.name}
                    {row.role === "brand" ? "（主品牌）" : ""}
                  </td>
                  <td>{row.hits}</td>
                  <td>{row.answers}</td>
                  <td>{pct(row.rate.p)}</td>
                  <td>{ciText(row.rate)}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <p className="print-foot">这不是推荐位次：AI 提到谁，只说明它在这次回答里想到了谁。</p>
        </section>
      ) : null}

      <section className="print-section">
        <h2>{competitors.length > 0 ? "六" : "五"}、AI 回答引用的域名分布</h2>
        {report.citationDomains.length === 0 ? (
          <p>这一批回答里没有出现任何网页来源，所以这里暂时没有可展示的数据。</p>
        ) : (
          <table className="print-table">
            <thead>
              <tr>
                <th scope="col">域名</th>
                <th scope="col">被引用回答</th>
                <th scope="col">占比</th>
              </tr>
            </thead>
            <tbody>
              {report.citationDomains.map((row) => (
                <tr key={row.domain}>
                  <td>{row.domain}</td>
                  <td>{row.answers}</td>
                  <td>{pct(row.share)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
        <p className="print-foot">
          比例按「带引用的回答数」计算（{report.citationDomainMeta.citedAnswers} /{" "}
          {report.citationDomainMeta.totalAnswers} 条回答带引用，共 {report.citationDomainMeta.distinctDomains} 个域名），
          不是全部回答——多数回答不引用任何链接，用总数当分母会把占比压成假象。
        </p>
      </section>

      <section className="print-section">
        <h2>{competitors.length > 0 ? "七" : "六"}、证据清单（{report.evidence.length} 条有效回答）</h2>
        {report.evidence.map((cell, index) => (
          <div className="print-evidence" key={`${cell.engine}-${index}`}>
            <p className="print-evidence-meta">
              [{engineName.get(cell.engine) ?? cell.engine}] 第 {cell.round} 轮 ·{" "}
              {cell.brandMentioned ? "提及" : "未提及"}
              {cell.judged === "explicit_unknown" ? " · 明确拒答" : ""}
            </p>
            <p className="print-evidence-question">{cell.question}</p>
            {cell.answer.length > 0 ? (
              <p className="print-answer">{cell.answer}</p>
            ) : (
              <p className="print-answer print-answer--empty">
                {cell.judged === "explicit_unknown"
                  ? "（AI 表示不了解该品牌，回答原文已按规则省略）"
                  : "（本条回答原文未能取回）"}
              </p>
            )}
          </div>
        ))}
      </section>

      <section className="print-section">
        <h2>{competitors.length > 0 ? "八" : "七"}、口径与边界</h2>
        <ul className="print-list">
          {report.limits.map((limit) => (
            <li key={limit}>{stripInternalWording(limit)}</li>
          ))}
        </ul>
        <p className="print-foot">
          本次统计：有效回答 {report.sample.valid} 条（所有比率的分母）· 跳过 {report.sample.skipped} 次 ·
          失败 {report.sample.failed} 次（不计入分母；「没测到」不等于「没声量」）
          {explicitUnknown > 0
            ? ` · 其中 ${explicitUnknown} 条回答表示不了解该品牌，按「未提及」计入分母`
            : ""}
          。
        </p>
        <p className="print-foot">
          geo-dx · 本报告由浏览器打印生成（打印对话框中选择「另存为 PDF」）· 生成时间{" "}
          {new Date(report.createdAt).toLocaleString("zh-CN")}
        </p>
      </section>
    </div>
  );
}
