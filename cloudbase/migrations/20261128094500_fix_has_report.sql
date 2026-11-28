-- jsonb 里的 JSON null 是 'null'::jsonb，不是 SQL NULL；
-- 原来的 `(payload -> 'report') is not null` 会把 "report": null 判成 true，
-- 于是 /history 给没有报告的作业签发 ?t= 链接、/admin 的「有报告」计数虚高。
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
