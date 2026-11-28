-- 20261128092000_geo_app_job_summary_view
-- 列表页只需要摘要列：避免把整包 payload（含各引擎长答）拉进云函数

CREATE OR REPLACE VIEW geo_app_job_summary AS
SELECT run_id,
       brand_name,
       status,
       created_at,
       updated_at,
       payload->'request'->>'phone'                       AS phone,
       payload->'request'->>'industry'                    AS industry,
       payload->'result'->'sample'                        AS sample,
       payload->>'error'                                  AS error,
       NULLIF(payload->'result'->>'mentionRate', '')::numeric AS mention_rate
FROM geo_app_jobs;

COMMENT ON VIEW geo_app_job_summary IS '诊断记录列表摘要（不含长文本证据）';
