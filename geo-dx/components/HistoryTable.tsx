"use client";

import { useMemo, useState } from "react";
import Link from "next/link";
import { CSV_BOM, toCsv } from "@/lib/csv";
import type { JobSummary } from "@/lib/types";

const STATUS_LABEL: Record<string, string> = {
  succeeded: "已完成",
  failed: "失败",
  queued: "排队中",
  running: "运行中",
};

const STATUS_CLASS: Record<string, string> = {
  succeeded: "pill--ok",
  failed: "pill--bad",
  queued: "pill--warn",
  running: "pill--warn",
};

function statusPill(status: string): React.ReactElement {
  return (
    <span className={`pill ${STATUS_CLASS[status] ?? "pill"}`}>
      {STATUS_LABEL[status] ?? status}
    </span>
  );
}

function fmtTime(iso: string): string {
  return new Date(iso).toLocaleString("zh-CN", {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function fmtRate(rate: number | null): string {
  // 与报告页/导出件保持同一句话：没测就是「未测」，不是「—」也不是 0%
  return rate === null ? "未测" : `${(rate * 100).toFixed(1)}%`;
}

function mentionRate(row: JobSummary): string {
  const rate = fmtRate(row.mentionRate);
  return row.hasReport ? `${rate} (n=${row.valid})` : "—";
}

/**
 * CSV 转义。
 * 除了标准的双引号翻倍，还要挡公式注入：以 = + - @ 开头的单元格会被 Excel 当公式执行，
 * 品牌名是用户可控输入，必须防。实现收在 `lib/csv.ts`（历史页与诊断表共用一份，别抄第二份）。
 */

function exportCsv(rows: JobSummary[]): void {
  const header = [
    "作业 ID",
    "品牌",
    "行业",
    "品类词",
    "状态",
    "提及率",
    "有效回答",
    "创建时间",
    "更新时间",
    "有报告",
  ];
  const body = rows.map((row) => [
    row.id,
    row.brandName,
    row.industry ?? "",
    row.categoryTerm ?? "",
    STATUS_LABEL[row.status] ?? row.status,
    fmtRate(row.mentionRate),
    row.valid,
    fmtTime(row.createdAt),
    fmtTime(row.updatedAt),
    row.hasReport ? "是" : "否",
  ]);
  const blob = new Blob([CSV_BOM + toCsv([header, ...body])], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = `geo-dx-历史报告-${new Date().toISOString().slice(0, 10)}.csv`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

export default function HistoryTable({ initialJobs }: { initialJobs: JobSummary[] }): React.ReactElement {
  const [filter, setFilter] = useState({ brand: "", industry: "", status: "全部" });

  const filtered = useMemo(
    () =>
      initialJobs.filter((row) => {
        if (filter.brand && !row.brandName.toLowerCase().includes(filter.brand.toLowerCase())) return false;
        if (filter.industry && !(row.industry ?? "").toLowerCase().includes(filter.industry.toLowerCase()))
          return false;
        if (filter.status !== "全部" && STATUS_LABEL[row.status] !== filter.status) return false;
        return true;
      }),
    [initialJobs, filter],
  );

  return (
    <div className="card">
      <div style={{ display: "flex", flexWrap: "wrap", gap: 10, alignItems: "center", marginBottom: 14 }}>
        <input
          className="pill"
          placeholder="按品牌过滤"
          value={filter.brand}
          onChange={(e) => setFilter({ ...filter, brand: e.target.value })}
          style={{ padding: "4px 10px", fontSize: 13, border: "1px solid var(--line-strong)", borderRadius: 999, background: "#fff" }}
        />
        <input
          className="pill"
          placeholder="按行业过滤"
          value={filter.industry}
          onChange={(e) => setFilter({ ...filter, industry: e.target.value })}
          style={{ padding: "4px 10px", fontSize: 13, border: "1px solid var(--line-strong)", borderRadius: 999, background: "#fff" }}
        />
        <select
          value={filter.status}
          onChange={(e) => setFilter({ ...filter, status: e.target.value })}
          style={{ padding: "5px 10px", fontSize: 13, border: "1px solid var(--line-strong)", borderRadius: 999, background: "#fff" }}
        >
          <option value="全部">全部状态</option>
          <option value="已完成">已完成</option>
          <option value="失败">失败</option>
          <option value="排队中">排队中</option>
          <option value="运行中">运行中</option>
        </select>
        <button
          onClick={() => exportCsv(filtered)}
          className="pill pill--accent"
          style={{ cursor: "pointer", marginLeft: "auto" }}
        >
          导出 CSV
        </button>
        <span className="muted" style={{ marginLeft: "auto", marginRight: 10 }}>
          共 {filtered.length} / {initialJobs.length} 条
        </span>
      </div>

      {filtered.length === 0 ? (
        <p className="muted">没有符合条件的作业。调整过滤条件再试，或去首页做一次新诊断。</p>
      ) : (
        <table>
          <thead>
            <tr>
              <th>作业 ID</th>
              <th>品牌</th>
              <th>行业</th>
              <th>状态</th>
              <th>提及率</th>
              <th>创建时间</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((row) => (
              <tr key={row.id}>
                <td className="mono">{row.id}</td>
                <td>{row.brandName}</td>
                <td className="muted">{row.industry ?? "—"}</td>
                <td>{statusPill(row.status)}</td>
                <td className="num">{mentionRate(row)}</td>
                <td className="muted">{fmtTime(row.createdAt)}</td>
                <td>
                  {row.hasReport ? (
                    <Link href={row.href} className="pill">
                      查看报告
                    </Link>
                  ) : (
                    <span className="muted">报告未生成</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </div>
  );
}
