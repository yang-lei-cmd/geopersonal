-- 20261128150000_lockout_index_and_default_privileges
-- 1) 登录锁定查询索引（原来只有 (actor_id, created_at)，每次登录都扫 operation_logs）
-- 2) 最小权限从「一次性快照」改成「默认拒绝」：未来新建表/序列/函数默认不给 anon/authenticated

CREATE INDEX IF NOT EXISTS idx_operation_logs_action_target_created
  ON operation_logs (action, target_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_operation_logs_action_created
  ON operation_logs (action, created_at DESC);

ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM authenticated;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon;
ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM authenticated;
