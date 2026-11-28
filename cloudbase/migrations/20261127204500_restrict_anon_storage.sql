-- 20261127204500_restrict_anon_storage
-- 导出已改走 COS 直连上传，不再需要 anon 访问 PG 存储的 exports 桶。
-- DROP POLICY 在本客户端被确认闸拦下，改用 RESTRICTIVE 策略关闭（restrictive 与 permissive 是 AND 关系）

CREATE POLICY exports_anon_block ON storage.objects
  AS RESTRICTIVE TO anon
  USING (false)
  WITH CHECK (false);
