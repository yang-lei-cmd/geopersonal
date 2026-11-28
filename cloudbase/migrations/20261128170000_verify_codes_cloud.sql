-- 20261128170000_verify_codes_cloud
-- 邮箱验证码落库：容器发版/重启会丢掉 data/ 里的内存与文件，用户正在验证时会拿到 CODE_MISSING。
-- 这里把「码 + 过期 + 错次」放云端，原子取码用 PG 函数（FOR UPDATE），并发只会有一次成功。

CREATE TABLE IF NOT EXISTS geo_dx_verify_codes (
  email text PRIMARY KEY,
  code_hash text NOT NULL,
  expires_at timestamptz NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

REVOKE ALL ON TABLE geo_dx_verify_codes FROM anon;
REVOKE ALL ON TABLE geo_dx_verify_codes FROM authenticated;
ALTER TABLE geo_dx_verify_codes ENABLE ROW LEVEL SECURITY;

CREATE OR REPLACE FUNCTION geo_dx_code_put(p_email text, p_hash text, p_expires timestamptz)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  INSERT INTO geo_dx_verify_codes (email, code_hash, expires_at, attempts, created_at)
  VALUES (lower(btrim(p_email)), p_hash, p_expires, 0, now())
  ON CONFLICT (email) DO UPDATE
    SET code_hash = EXCLUDED.code_hash,
        expires_at = EXCLUDED.expires_at,
        attempts = 0,
        created_at = now();
$$;

CREATE OR REPLACE FUNCTION geo_dx_code_take(p_email text, p_hash text)
RETURNS text
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r geo_dx_verify_codes%ROWTYPE;
  key text := lower(btrim(p_email));
BEGIN
  SELECT * INTO r FROM geo_dx_verify_codes WHERE email = key FOR UPDATE;
  IF NOT FOUND THEN
    RETURN 'missing';
  END IF;
  IF r.attempts >= 5 THEN
    DELETE FROM geo_dx_verify_codes WHERE email = key;
    RETURN 'too_many';
  END IF;
  IF r.expires_at < now() THEN
    DELETE FROM geo_dx_verify_codes WHERE email = key;
    RETURN 'expired';
  END IF;
  IF r.code_hash = p_hash THEN
    DELETE FROM geo_dx_verify_codes WHERE email = key;
    RETURN 'ok';
  END IF;
  UPDATE geo_dx_verify_codes SET attempts = r.attempts + 1 WHERE email = key;
  RETURN 'wrong';
END;
$$;

CREATE OR REPLACE FUNCTION geo_dx_code_del(p_email text)
RETURNS void
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  DELETE FROM geo_dx_verify_codes WHERE email = lower(btrim(p_email));
$$;

REVOKE EXECUTE ON FUNCTION geo_dx_code_put(text, text, timestamptz) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION geo_dx_code_take(text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION geo_dx_code_del(text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION geo_dx_code_put(text, text, timestamptz) FROM anon;
REVOKE EXECUTE ON FUNCTION geo_dx_code_take(text, text) FROM anon;
REVOKE EXECUTE ON FUNCTION geo_dx_code_del(text) FROM anon;
REVOKE EXECUTE ON FUNCTION geo_dx_code_put(text, text, timestamptz) FROM authenticated;
REVOKE EXECUTE ON FUNCTION geo_dx_code_take(text, text) FROM authenticated;
REVOKE EXECUTE ON FUNCTION geo_dx_code_del(text) FROM authenticated;
GRANT EXECUTE ON FUNCTION geo_dx_code_put(text, text, timestamptz) TO service_role;
GRANT EXECUTE ON FUNCTION geo_dx_code_take(text, text) TO service_role;
GRANT EXECUTE ON FUNCTION geo_dx_code_del(text) TO service_role;
