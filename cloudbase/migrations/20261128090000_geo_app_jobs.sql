-- 20261128090000_geo_app_jobs
-- geo-app 诊断任务落库（对齐 geo-dx 的 geo_dx_jobs），容器重启/缩容不再丢结果

CREATE TABLE IF NOT EXISTS geo_app_jobs (
  run_id     text PRIMARY KEY,
  payload    jsonb NOT NULL,
  status     text,
  brand_name text,
  created_at timestamptz,
  updated_at timestamptz,
  saved_at   timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_geo_app_jobs_updated ON geo_app_jobs (updated_at DESC NULLS LAST);
CREATE INDEX IF NOT EXISTS idx_geo_app_jobs_status  ON geo_app_jobs (status, updated_at DESC);

-- 与 geo-dx 相同的只读视图，便于统一查询（可选）
CREATE INDEX IF NOT EXISTS idx_geo_app_jobs_brand ON geo_app_jobs (brand_name);
