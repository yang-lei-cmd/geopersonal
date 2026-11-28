-- 20261128113000_view_hardening_and_indexes
-- 1) geo_app_job_summary：mentionRate 非数字不再炸整页（正则守卫）；视图改 security_invoker
-- 2) export_jobs 补 (status, created_at) 索引（定时推进按这两个字段扫）
-- 3) 删掉与唯一约束完全重复的 idx_export_chunks_job_seq
-- 4) geo_app_jobs 时间列补默认值（避免空 updated_at 让排序/索引退化）

CREATE OR REPLACE VIEW geo_app_job_summary AS
SELECT run_id,
       brand_name,
       status,
       created_at,
       updated_at,
       (payload -> 'request') ->> 'phone' AS phone,
       (payload -> 'request') ->> 'industry' AS industry,
       (payload -> 'result') -> 'sample' AS sample,
       payload ->> 'error' AS error,
       CASE
         WHEN COALESCE(payload -> 'result' ->> 'mentionRate', '') ~ '^[0-9]+(\.[0-9]+)?$'
           THEN (payload -> 'result' ->> 'mentionRate')::numeric
         ELSE NULL
       END AS mention_rate
FROM geo_app_jobs;

ALTER VIEW geo_app_job_summary SET (security_invoker = true);

CREATE INDEX IF NOT EXISTS idx_export_jobs_status_created ON export_jobs (status, created_at);
DROP INDEX IF EXISTS idx_export_chunks_job_seq;

ALTER TABLE geo_app_jobs ALTER COLUMN created_at SET DEFAULT now();
ALTER TABLE geo_app_jobs ALTER COLUMN updated_at SET DEFAULT now();
