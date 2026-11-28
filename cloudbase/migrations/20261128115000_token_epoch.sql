-- 20261128115000_token_epoch
-- 服务端 token 吊销：users.token_epoch 递增后，旧 token（ep 不匹配）立即失效。
-- 改密只影响 pv；主动登出/强制下线用这里。

ALTER TABLE users ADD COLUMN IF NOT EXISTS token_epoch integer NOT NULL DEFAULT 0;
