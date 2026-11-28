-- 20261128134500_rate_limits_revoke
-- 补漏：20261128114000_rate_limits 建表时只回收了 bump_rate 的函数执行权，
-- 没有回收 rate_limits 的表级授权。CloudBase PG 新建表默认向 anon/authenticated
-- 授权，结果 anon 可以 SELECT 整张限流表（IP 指纹 + 计数），authenticated 更是全权。
--
-- 为什么可以安全全部回收：
--   * 唯一调用方是云函数 api-job（db.rpc('bump_rate', ...)），走 service_role；
--   * bump_rate 是 SECURITY DEFINER，且迁移里已 REVOKE 掉 PUBLIC/anon/authenticated 的
--     EXECUTE、只 GRANT 给 service_role，definer 以属主身份写入，不需要调用者的表权限；
--   * 浏览器端不直接读写 rate_limits（限流在服务端完成）。
--
-- 与其余 public 表的口径对齐：service_role + 属主之外一律无权。

REVOKE ALL ON TABLE public.rate_limits FROM anon;
REVOKE ALL ON TABLE public.rate_limits FROM authenticated;
