-- 20261128162000_email_used_once
-- 「同一邮箱只能免费体检一次」：以 job_id 是否已绑定为准（绑定 = 真的提交过作业）

CREATE OR REPLACE FUNCTION geo_dx_email_used(p_email text)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1
    FROM geo_dx_verified_emails v
    WHERE lower(v.email) = lower(btrim(p_email))
      AND v.job_id IS NOT NULL
      AND btrim(v.job_id) <> ''
  );
$$;

REVOKE EXECUTE ON FUNCTION geo_dx_email_used(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION geo_dx_email_used(text) FROM anon;
REVOKE EXECUTE ON FUNCTION geo_dx_email_used(text) FROM authenticated;
GRANT EXECUTE ON FUNCTION geo_dx_email_used(text) TO service_role;
