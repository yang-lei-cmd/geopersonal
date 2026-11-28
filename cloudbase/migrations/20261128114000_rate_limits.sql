-- 20261128114000_rate_limits
-- 持久化限流计数器：容器冷启动/多实例都能共享同一窗口（原来只有进程内 Map）

CREATE TABLE IF NOT EXISTS rate_limits (
  bucket text PRIMARY KEY,
  window_start timestamptz NOT NULL DEFAULT now(),
  count integer NOT NULL DEFAULT 0
);

CREATE OR REPLACE FUNCTION bump_rate(p_bucket text, p_window_seconds integer, p_limit integer)
RETURNS TABLE(allowed boolean, current_count integer, reset_at timestamptz)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  w_start timestamptz;
  c integer;
BEGIN
  INSERT INTO rate_limits AS r (bucket, window_start, count)
  VALUES (p_bucket, now(), 1)
  ON CONFLICT (bucket) DO UPDATE
    SET count = CASE
                  WHEN r.window_start < now() - make_interval(secs => p_window_seconds) THEN 1
                  ELSE r.count + 1
                END,
        window_start = CASE
                  WHEN r.window_start < now() - make_interval(secs => p_window_seconds) THEN now()
                  ELSE r.window_start
                END
  RETURNING r.count, r.window_start INTO c, w_start;

  RETURN QUERY SELECT (c <= p_limit), c, (w_start + make_interval(secs => p_window_seconds));
END;
$$;

REVOKE EXECUTE ON FUNCTION bump_rate(text, integer, integer) FROM PUBLIC;
REVOKE EXECUTE ON FUNCTION bump_rate(text, integer, integer) FROM anon;
REVOKE EXECUTE ON FUNCTION bump_rate(text, integer, integer) FROM authenticated;
GRANT EXECUTE ON FUNCTION bump_rate(text, integer, integer) TO service_role;
