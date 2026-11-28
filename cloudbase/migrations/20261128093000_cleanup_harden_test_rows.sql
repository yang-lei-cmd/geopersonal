-- 20261128093000_cleanup_harden_test_rows
-- 清掉加固联调时写入的合成数据（MCP 侧写到了别的目录，这里保留一份对齐 E:\geo 的账本）

DELETE FROM leads WHERE external_id = 'harden-1';
DELETE FROM geo_app_jobs WHERE run_id = 'harden-job-1';
