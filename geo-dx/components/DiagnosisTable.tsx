"use client";

import {
  VERDICT_LABEL,
  type DiagnosisTable,
  type DiagnosisVerdict,
} from "@/lib/diagnosis-table";

const VERDICT_CLASS: Record<DiagnosisVerdict, string> = {
  strong: "pill pill--ok",
  medium: "pill pill--warn",
  weak: "pill pill--bad",
  unknown: "pill",
};

/**
 * 诊断表卡片：六行结论 + 整表判定。
 * 这里只做渲染，不做判定——阈值、分母、不可判口径全部来自 lib/diagnosis-table.ts。
 * 不再提供 CSV 导出（客户明确表示不需要；要留档用右上角「下载 PDF」）。
 */
export default function DiagnosisTableCard({ table }: { table: DiagnosisTable }): React.ReactElement {
  return (
    <section className="card diagnosis" aria-labelledby="diagnosis-title">
      <div className="card-head">
        <h2 id="diagnosis-title">诊断表</h2>
        <span className={VERDICT_CLASS[table.verdict]}>整表：{VERDICT_LABEL[table.verdict]}</span>
      </div>

      <p className="diagnosis-headline">{table.headline}</p>

      <div className="table-scroll">
        <table className="diagnosis-table">
          <thead>
            <tr>
              <th scope="col">维度</th>
              <th scope="col">实测</th>
              <th scope="col">判定</th>
              <th scope="col">结论</th>
              <th scope="col">建议动作</th>
            </tr>
          </thead>
          <tbody>
            {table.rows.map((row) => (
              <tr key={row.key} className={`verdict-${row.verdict}`}>
                <th scope="row">{row.label}</th>
                <td className="num">{row.metric}</td>
                <td>
                  <span className={VERDICT_CLASS[row.verdict]}>{VERDICT_LABEL[row.verdict]}</span>
                </td>
                <td>
                  {row.conclusion}
                  <div className="diagnosis-basis">{row.basis}</div>
                </td>
                <td>{row.action}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {table.unknowns.length > 0 ? (
        <>
          <p className="note note--warn">
            <strong>这几项给不出结论：</strong>
          </p>
          <ul className="diagnosis-unknowns">
            {table.unknowns.map((item, index) => (
              <li key={`${item}-${index}`}>{item}</li>
            ))}
          </ul>
        </>
      ) : null}

      {/* 口径是这张表所有数字的自证前提：必须留在 .diagnosis-actions 外面，打印时不能被一起隐藏。 */}
      <p className="diagnosis-foot muted">口径：分母一律是有效回答数；n = 0 记「不可判」，不记 0%。</p>
    </section>
  );
}
