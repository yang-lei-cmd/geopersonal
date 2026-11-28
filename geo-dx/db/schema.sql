-- 本文件从 E:\geo\cloudfunctions\geo-persist\schema.sql 复制进仓库，作为云端兜底的 DDL 基线。
-- 为什么放这里：geo_dx_jobs / geo_dx_leads 与两个函数是整套可用性的最后一道保险，
-- 但此前 DDL 只在仓库外，换环境重建时没人知道列名（lib/persist.ts 的 CloudJobRow 是唯一线索）。

-- ============================================================
-- geo-persist 云函数的依赖对象（PostgreSQL）
--
-- 为什么单独存一份：表与函数此前只存在于线上，仓库里没有任何 DDL。
-- 换环境部署时列名/函数名对不上，云端行会**静默**退化成「（未知品牌）/失败」，
-- 不会报错——这种失败最难查。
--
-- 部署顺序：
--   1) 执行本文件（表 + 函数）
--   2) 给云函数配 PERSIST_TOKEN / PERSIST_PREFIX 等环境变量
--   3) 部署 geo-persist，再用 ?ping=1 与一次真实读写验证
--
-- 与应用的对应关系：
--   geo_dx_jobs  ←→ lib/persist.ts 的 job 通道（runId / job）
--   geo_dx_leads ←→ 留资通道（kind=lead / kind=leads）
--   geo_dx_list_jobs → GET ?kind=list
--   geo_dx_purge     → POST {kind:"purge"}
-- ============================================================

-- ---------- 表 ----------

create table if not exists geo_dx_jobs (
  run_id   text primary key,
  payload  jsonb not null,
  saved_at timestamptz not null default now()
);

create index if not exists geo_dx_jobs_saved_at_idx on geo_dx_jobs (saved_at desc);

comment on table geo_dx_jobs is 'geo-dx 报告持久化：云函数代写，容器发版清库后回源用';

create table if not exists geo_dx_leads (
  id         text primary key,
  job_id     text not null,
  payload    jsonb not null,
  created_at timestamptz not null default now()
);

create index if not exists geo_dx_leads_job_idx on geo_dx_leads (job_id);

comment on table geo_dx_leads is 'geo-dx 留资持久化：云函数代写，容器发版清库后回源用';

-- ---------- 函数 ----------

-- 历史列表。注意 has_report 用 jsonb_typeof 判断：
-- jsonb 里的 JSON null 是 'null'::jsonb，不是 SQL NULL，`(payload -> 'report') is not null`
-- 会把 "report": null 判成 true，于是给没有报告的作业签发 ?t= 链接。
create or replace function geo_dx_list_jobs(limit_n int default 100)
returns json
language sql
stable
as $$
  select coalesce(json_agg(t order by t.created_at desc), '[]'::json)
  from (
    select run_id as id,
           payload #>> '{request,brandName}'    as brand_name,
           payload #>> '{request,industry}'     as industry,
           payload #>> '{request,categoryTerm}' as category_term,
           payload ->> 'status'                 as status,
           nullif(payload #>> '{report,mentionRate,p}', '')::float8 as mention_rate,
           nullif(payload #>> '{report,sample,valid}', '')::int      as valid,
           jsonb_typeof(payload -> 'report') = 'object'              as has_report,
           saved_at                             as created_at
    from geo_dx_jobs
    order by saved_at desc
    limit greatest(1, least(coalesce(limit_n, 100), 500))
  ) t
$$;

comment on function geo_dx_list_jobs(int) is 'geo-dx 历史列表：云函数代查，供 /history 与 /admin 合并云端作业';

-- 保留期清理：报告 30 天、留资 90 天。返回删掉的行数。
create or replace function geo_dx_purge(job_days int default 30, lead_days int default 90)
returns json
language plpgsql
as $$
declare
  j int := 0;
  l int := 0;
begin
  delete from geo_dx_jobs
   where saved_at < now() - make_interval(days => greatest(1, coalesce(job_days, 30)));
  get diagnostics j = row_count;

  delete from geo_dx_leads
   where created_at < now() - make_interval(days => greatest(1, coalesce(lead_days, 90)));
  get diagnostics l = row_count;

  return json_build_object('jobs', j, 'leads', l);
end
$$;

comment on function geo_dx_purge(int, int) is 'geo-dx 云端保留期清理：报告 30 天、留资 90 天';
