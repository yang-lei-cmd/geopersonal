-- 20261128112000_least_privilege_public_schema
-- 1) 收回 anon / authenticated 对 public 全部表与序列的权限
--    （此前 anon 可 SELECT users/leads/geo_app_jobs/operation_logs —— 含 password_hash 与 PII）
-- 2) claim_pending_jobs 收回 PUBLIC/anon/authenticated 的 EXECUTE，仅 service_role 可调
-- 3) 认领查询补部分索引；status 补 CHECK 约束

REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM authenticated;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM authenticated;

REVOKE EXECUTE ON FUNCTION claim_pending_jobs(integer, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION claim_pending_jobs(integer, integer) FROM anon;
REVOKE EXECUTE ON FUNCTION claim_pending_jobs(integer, integer) FROM authenticated;
GRANT EXECUTE ON FUNCTION claim_pending_jobs(integer, integer) TO service_role;

CREATE INDEX IF NOT EXISTS idx_geo_app_jobs_claim
  ON geo_app_jobs (saved_at)
  WHERE status IN ('queued', 'scanning');

ALTER TABLE geo_app_jobs
  ADD CONSTRAINT geo_app_jobs_status_check
  CHECK (status IN ('queued', 'scanning', 'completed', 'failed')) NOT VALID;

ALTER TABLE geo_app_jobs VALIDATE CONSTRAINT geo_app_jobs_status_check;
