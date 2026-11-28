-- 20261127203000_export_file_key
-- 异步导出落对象存储后的 fileID（下载改为直链）

ALTER TABLE export_jobs ADD COLUMN IF NOT EXISTS file_key text;
ALTER TABLE export_jobs ADD COLUMN IF NOT EXISTS file_bytes bigint;
