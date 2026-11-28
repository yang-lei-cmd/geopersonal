-- 20261128103000_claim_pending_jobs
-- 原子认领：UPDATE ... RETURNING + FOR UPDATE SKIP LOCKED，避免两个实例重复跑同一任务。
-- 认领方式 = 把 saved_at 推到 now()（既是租约，也符合现有 staleness 口径）。

CREATE OR REPLACE FUNCTION claim_pending_jobs(
  p_limit integer DEFAULT 5,
  p_cutoff_seconds integer DEFAULT 300
)
RETURNS TABLE(run_id text, payload jsonb)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  RETURN QUERY
  WITH picked AS (
    SELECT j.run_id
    FROM geo_app_jobs j
    WHERE j.status IN ('queued', 'scanning')
      AND j.saved_at < (now() - make_interval(secs => p_cutoff_seconds))
    ORDER BY j.saved_at ASC
    LIMIT p_limit
    FOR UPDATE SKIP LOCKED
  )
  UPDATE geo_app_jobs g
     SET saved_at = now()
    FROM picked
   WHERE g.run_id = picked.run_id
  RETURNING g.run_id, g.payload;
END;
$$;

COMMENT ON FUNCTION claim_pending_jobs(integer, integer) IS '原子认领静默任务；saved_at 作为租约时间戳';
