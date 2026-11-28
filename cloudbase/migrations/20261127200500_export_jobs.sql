-- 20261127200500_export_jobs
-- 异步大文件导出：任务表 + 分块表（避免单次云函数超时/超大响应）

CREATE TABLE IF NOT EXISTS export_jobs (
  id         uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  status     varchar(16) NOT NULL DEFAULT 'pending' CHECK (status IN ('pending','running','done','failed')),
  filters    jsonb NOT NULL DEFAULT '{}'::jsonb,
  total      integer NOT NULL DEFAULT 0,
  processed  integer NOT NULL DEFAULT 0,
  file_name  text,
  error      text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_export_jobs_creator_created
  ON export_jobs (created_by, created_at DESC);

CREATE TABLE IF NOT EXISTS export_chunks (
  id        bigserial PRIMARY KEY,
  job_id    uuid NOT NULL REFERENCES export_jobs(id) ON DELETE CASCADE,
  seq       integer NOT NULL,
  content   text NOT NULL,
  row_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (job_id, seq)
);

CREATE INDEX IF NOT EXISTS idx_export_chunks_job_seq
  ON export_chunks (job_id, seq);

CREATE TRIGGER trg_export_jobs_updated_at
  BEFORE UPDATE ON export_jobs
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();
