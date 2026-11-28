/**
 * 下载文件名清洗。
 *
 * 品牌名是用户输入，可能带 `/ : * ? " < > |`、制表符或换行：
 * Windows 会直接拒绝写盘，浏览器则会把整段名字吞掉只留默认名。
 * 导出类按钮统一走这里，别各写一份正则。
 */

const UNSAFE = /[\\/:*?"<>|\r\n\t]/g;
const MAX_LENGTH = 60;

/** 只留安全字符；清洗后为空（比如品牌名全是 `***`）时退回 fallback */
export function safeFileName(text: string, fallback = "report"): string {
  const cleaned = text.replace(UNSAFE, "_").trim().slice(0, MAX_LENGTH);
  return cleaned || fallback;
}

/** 报告/诊断表文件名：`geo-dx-<类目>-<品牌>-<runId>.<ext>` */
export function artifactFileName(kind: string, brandName: string, runId: string, ext: string): string {
  return `geo-dx-${safeFileName(kind, "report")}-${safeFileName(brandName)}-${safeFileName(runId, "run")}.${ext}`;
}
