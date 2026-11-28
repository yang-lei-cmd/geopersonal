create table if not exists geo_dx_jobs (
  run_id   text primary key,
  payload  jsonb not null,
  saved_at timestamptz not null default now()
);

create index if not exists geo_dx_jobs_saved_at_idx on geo_dx_jobs (saved_at desc);

comment on table geo_dx_jobs is 'geo-dx 报告持久化：云函数代写，容器发版清库后回源用';
