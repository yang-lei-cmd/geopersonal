-- 20261127204000_storage_exports_rls
-- 只对 exports 桶放行 PG 存储的读写（云函数侧上传 + 签名直链），不影响其他桶

CREATE POLICY exports_rw_select ON storage.objects
  FOR SELECT TO cloudbase_storage_admin_postgres_e8d2xde6, cloudbase_functions_admin_postgres_e8d2xde6, service_role, authenticated
  USING (bucket_id = 'exports');

CREATE POLICY exports_rw_insert ON storage.objects
  FOR INSERT TO cloudbase_storage_admin_postgres_e8d2xde6, cloudbase_functions_admin_postgres_e8d2xde6, service_role, authenticated
  WITH CHECK (bucket_id = 'exports');

CREATE POLICY exports_rw_update ON storage.objects
  FOR UPDATE TO cloudbase_storage_admin_postgres_e8d2xde6, cloudbase_functions_admin_postgres_e8d2xde6, service_role, authenticated
  USING (bucket_id = 'exports')
  WITH CHECK (bucket_id = 'exports');

CREATE POLICY exports_rw_delete ON storage.objects
  FOR DELETE TO cloudbase_storage_admin_postgres_e8d2xde6, cloudbase_functions_admin_postgres_e8d2xde6, service_role, authenticated
  USING (bucket_id = 'exports');
