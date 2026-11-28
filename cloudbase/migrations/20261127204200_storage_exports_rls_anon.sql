-- 20261127204200_storage_exports_rls_anon
-- 云函数侧无用户上下文时存储服务会以 anon 身份执行，这里同样只对 exports 桶放行

CREATE POLICY exports_anon_select ON storage.objects
  FOR SELECT TO anon
  USING (bucket_id = 'exports');

CREATE POLICY exports_anon_insert ON storage.objects
  FOR INSERT TO anon
  WITH CHECK (bucket_id = 'exports');

CREATE POLICY exports_anon_update ON storage.objects
  FOR UPDATE TO anon
  USING (bucket_id = 'exports')
  WITH CHECK (bucket_id = 'exports');

CREATE POLICY exports_anon_delete ON storage.objects
  FOR DELETE TO anon
  USING (bucket_id = 'exports');
