-- 20261128160000_enable_rls_public_tables
-- 纵深防御：在「已收回 anon/authenticated 表权限」之上，再把 public 表默认设为 RLS 拒绝。
-- 说明：
--   * 不加 FORCE，表属主（迁移角色）仍可读写，便于运维查询；
--   * service_role 带 BYPASSRLS（已验证），云函数不受影响；
--   * 无策略 = 对非属主/非 service_role 一律拒绝，符合当前「只有云函数访问」的形态。

ALTER TABLE public.users ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.contents ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.operation_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.geo_app_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.export_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.export_chunks ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.geo_dx_jobs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.geo_dx_leads ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.rate_limits ENABLE ROW LEVEL SECURITY;
