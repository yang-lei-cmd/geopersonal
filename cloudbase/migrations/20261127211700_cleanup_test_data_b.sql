-- 20261127211700_cleanup_test_data_b
-- storage.objects/buckets 有防护（禁止直删，要求走 Storage API），这里只清策略与业务测试数据

DROP POLICY IF EXISTS exports_rw_select ON storage.objects;
DROP POLICY IF EXISTS exports_rw_insert ON storage.objects;
DROP POLICY IF EXISTS exports_rw_update ON storage.objects;
DROP POLICY IF EXISTS exports_rw_delete ON storage.objects;
DROP POLICY IF EXISTS exports_anon_block ON storage.objects;

DELETE FROM export_chunks WHERE job_id IN (
  SELECT j.id FROM export_jobs j
  JOIN users u ON u.id = j.created_by
  WHERE u.username IN ('qa_admin', 'editor01', 'editor02')
);

DELETE FROM export_jobs WHERE created_by IN (
  SELECT id FROM users WHERE username IN ('qa_admin', 'editor01', 'editor02')
);

DELETE FROM contents WHERE author_id IN (
  SELECT id FROM users WHERE username IN ('qa_admin', 'editor01', 'editor02')
);

DELETE FROM users WHERE username IN ('qa_admin', 'editor01', 'editor02');
