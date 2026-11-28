-- 20261128083000_leads_table
-- 线索表：承接 geo-app 提交与 geo-dx 留资，统一进管理后台

CREATE TABLE IF NOT EXISTS leads (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source       varchar(32) NOT NULL DEFAULT 'geo-app',
  external_id  text,
  brand_name   varchar(255),
  contact_name varchar(128),
  phone        varchar(32),
  email        varchar(255),
  industry     varchar(128),
  question     text,
  detail       jsonb,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT leads_source_check CHECK (source IN ('geo-app', 'geo-dx'))
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_leads_source_external
  ON leads (source, external_id) WHERE external_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_leads_created ON leads (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_leads_source_created ON leads (source, created_at DESC);

CREATE TRIGGER trg_leads_updated_at
  BEFORE UPDATE ON leads
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- 回填已有 geo-dx 留资（external_id 用其自身 id，保证幂等）
INSERT INTO leads (source, external_id, contact_name, email, question, brand_name, detail, created_at)
SELECT 'geo-dx',
       l.payload->>'id',
       l.payload->>'name',
       l.payload->>'email',
       l.payload->>'question',
       j.payload->'request'->>'brandName',
       l.payload,
       COALESCE(NULLIF(l.payload->>'createdAt', '')::timestamptz, l.created_at)
FROM geo_dx_leads l
LEFT JOIN geo_dx_jobs j ON j.run_id = l.payload->>'jobId'
ON CONFLICT DO NOTHING;
