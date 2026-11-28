"use client";

import {
  VERDICT_LABEL,
  diagnosisCsv,
  type DiagnosisTable,
  type DiagnosisVerdict,
} from "@/lib/diagnosis-table";
import { artifactFileName } from "@/lib/file-name";

const VERDICT_CLASS: Record<DiagnosisVerdict, string> = {
  strong: "pill pill--ok",
  medium: "pill pill--warn",
  weak: "pill pill--bad",
  unknown: "pill",
};

/**
 * 诊断表卡片：六行结论 + 整表判定 + CSV 导出。
 * 这里只做渲染，不做判定——阈值、分母、不可判口径全部来自 lib/diagnosis-table.ts。
 */
export default function DiagnosisTableCard({ table }: { table: DiagnosisTable }): React.ReactElement {
  const download = (): void => {
    // diagnosisCsv() 自带 UTF-8 BOM：这里不能再加、也不能 trim，否则 Excel 打开中文乱码。
    const blob = new Blob([diagnosisCsv(table)], { type: "text/csv;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    // 品牌名是用户输入：带 / : * ? " < > | 或换行时 Windows 会拒绝落盘、浏览器会吞成默认名，
    // 所以文件名必须走共用清洗，别在这里自己拼。
    a.download = artifactFileName("诊断表", table.brandName, table.runId, "csv");
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
  };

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

      <div className="diagnosis-actions">
        <button type="button" className="pill pill--accent" style={{ cursor: "pointer" }} onClick={download}>
          下载诊断表 CSV
        </button>
      </div>

      {/* 口径是这张表所有数字的自证前提：必须留在 .diagnosis-actions 外面，打印时不能被一起隐藏。 */}
      <p className="diagnosis-foot muted">口径：分母一律是有效回答数；n = 0 记「不可判」，不记 0%。</p>
    </section>
  );
}
