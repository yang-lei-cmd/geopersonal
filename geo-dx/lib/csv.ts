// ============================================================
// CSV：一处生成，两处消费（历史页导出、诊断表导出）
//
// 两条硬规矩：
//   1. 用 Excel 打开中文不乱的唯一办法是开头带 BOM（UTF-8 BOM）；
//   2. 单元格以 = + - @ 开头时会被 Excel 当公式执行（CSV 注入），必须在前面加单引号打掉。
//      这是「把客户填的品牌名导出成 CSV」必然踩到的坑，不是理论风险。
// ============================================================

/** Excel 认的 UTF-8 标记。少了它，中文在 Excel 里是乱码。 */
export const CSV_BOM = "\uFEFF";

/** 一个单元格：先打掉公式，再按需加引号。 */
export function csvCell(value: string | number | null | undefined): string {
  let text = value === null || value === undefined ? "" : String(value);
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  if (/[",\r\n]/.test(text)) return `"${text.replace(/"/g, '""')}"`;
  return text;
}

/** 行 → CSV 文本（CRLF，Excel 与 Windows 都认）。不含 BOM。 */
export function toCsv(rows: ReadonlyArray<ReadonlyArray<string | number | null | undefined>>): string {
  return rows.map((row) => row.map(csvCell).join(",")).join("\r\n");
}
