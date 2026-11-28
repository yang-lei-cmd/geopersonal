-- 20261128171000_code_take_json
-- 踩坑：geo_dx_code_take 原来 RETURNS text，PostgREST 会把标量当纯文本回，
-- Supabase SDK 再 JSON.parse('ok') 直接抛 SyntaxError，函数体已经执行（码被删）但接口 500。
-- 改成 RETURNS jsonb，PostgREST 就回合法 JSON 对象。

DROP FUNCTION IF EXISTS geo_dx_code_take(text, text);

CREATE FUNCTION geo_dx_code_take(p_email text, p_hash text)
RETURNS jsonb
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
    RETURN jsonb_build_object('result', 'missing');
  END IF;
  IF r.attempts >= 5 THEN
    DELETE FROM geo_dx_verify_codes WHERE email = key;
    RETURN jsonb_build_object('result', 'too_many');
  END IF;
  IF r.expires_at < now() THEN
    DELETE FROM geo_dx_verify_codes WHERE email = key;
    RETURN jsonb_build_object('result', 'expired');
  END IF;
  IF r.code_hash = p_hash THEN
    DELETE FROM geo_dx_verify_codes WHERE email = key;
    RETURN jsonb_build_object('result', 'ok');
  END IF;
  UPDATE geo_dx_verify_codes SET attempts = r.attempts + 1 WHERE email = key;
  RETURN jsonb_build_object('result', 'wrong');
END;
$$;

REVOKE EXECUTE ON FUNCTION geo_dx_code_take(text, text) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION geo_dx_code_take(text, text) FROM anon;
REVOKE EXECUTE ON FUNCTION geo_dx_code_take(text, text) FROM authenticated;
GRANT EXECUTE ON FUNCTION geo_dx_code_take(text, text) TO service_role;
