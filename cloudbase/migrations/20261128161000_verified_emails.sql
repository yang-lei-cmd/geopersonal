-- 20261128161000_verified_emails
-- 免费体检前的邮箱校验记录：后台要能看到「谁校验了邮箱」（即使他没留资/没提交）

CREATE TABLE IF NOT EXISTS geo_dx_verified_emails (
  id text PRIMARY KEY,
  email text NOT NULL,
  ip text,
  job_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  payload jsonb NOT NULL DEFAULT '{}'::jsonb
);

CREATE INDEX IF NOT EXISTS idx_geo_dx_verified_emails_created
  ON geo_dx_verified_emails (created_at DESC);

REVOKE ALL ON TABLE geo_dx_verified_emails FROM anon;
REVOKE ALL ON TABLE geo_dx_verified_emails FROM authenticated;
ALTER TABLE geo_dx_verified_emails ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION geo_dx_list_verified(limit_n integer DEFAULT 100)
RETURNS TABLE(id text, email text, job_id text, created_at timestamptz)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT v.id, v.email, v.job_id, v.created_at
  FROM geo_dx_verified_emails v
  ORDER BY v.created_at DESC
  LIMIT greatest(1, least(500, limit_n));
$$;

REVOKE EXECUTE ON FUNCTION geo_dx_list_verified(integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION geo_dx_list_verified(integer) FROM anon;
REVOKE EXECUTE ON FUNCTION geo_dx_list_verified(integer) FROM authenticated;
GRANT EXECUTE ON FUNCTION geo_dx_list_verified(integer) TO service_role;
