create or replace function geo_dx_list_jobs(limit_n int default 100)
returns json
language sql
stable
as $$
  select coalesce(json_agg(t order by t.created_at desc), '[]'::json)
  from (
    select run_id as id,
           payload #>> '{request,brandName}'   as brand_name,
           payload #>> '{request,industry}'    as industry,
           payload #>> '{request,categoryTerm}' as category_term,
           payload ->> 'status'                as status,
           nullif(payload #>> '{report,mentionRate,p}', '')::float8 as mention_rate,
           nullif(payload #>> '{report,sample,valid}', '')::int      as valid,
           (payload -> 'report') is not null   as has_report,
           saved_at                            as created_at
    from geo_dx_jobs
    order by saved_at desc
    limit greatest(1, least(coalesce(limit_n, 100), 500))
  ) t
$$;

comment on function geo_dx_list_jobs(int) is 'geo-dx 历史列表：云函数代查，供 /history 与 /admin 合并云端作业';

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
