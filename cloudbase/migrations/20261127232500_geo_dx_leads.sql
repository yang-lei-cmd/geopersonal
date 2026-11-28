create table if not exists geo_dx_leads (
  id         text primary key,
  job_id     text not null,
  payload    jsonb not null,
  created_at timestamptz not null default now()
);

create index if not exists geo_dx_leads_job_idx on geo_dx_leads (job_id);

comment on table geo_dx_leads is 'geo-dx 留资持久化：云函数代写，容器发版清库后回源用';
