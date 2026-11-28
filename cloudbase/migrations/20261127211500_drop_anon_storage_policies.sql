-- 20261127211500_drop_anon_storage_policies
-- 导出已改走 COS 直链；清理排查阶段给 anon 放行的 4 条策略

DROP POLICY IF EXISTS exports_anon_select ON storage.objects;
DROP POLICY IF EXISTS exports_anon_insert ON storage.objects;
DROP POLICY IF EXISTS exports_anon_update ON storage.objects;
DROP POLICY IF EXISTS exports_anon_delete ON storage.objects;
