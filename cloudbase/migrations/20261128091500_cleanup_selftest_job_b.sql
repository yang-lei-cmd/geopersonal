-- 20261128091500_cleanup_selftest_job_b
-- 清掉 api-job 联调时写入的合成任务，后台只保留真实诊断记录

DELETE FROM geo_app_jobs WHERE run_id = 'job-selftest-1';
