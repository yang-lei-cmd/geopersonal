-- 20261127185001_seed_admin
-- 初始化 admin 账号：优先使用 pgcrypto 的 bcrypt (crypt + gen_salt('bf',10))

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 初始 admin 口令：不再写死明文（写死会随迁移账本泄露）。
-- 这里用随机口令 + bcrypt；部署后请用控制台/管理员重置流程设置真正口令。
INSERT INTO users (username, password_hash, display_name, role, status)
VALUES ('admin', crypt(encode(gen_random_bytes(12), 'hex'), gen_salt('bf', 10)), '管理员', 'admin', 'active')
ON CONFLICT (username) DO NOTHING;
