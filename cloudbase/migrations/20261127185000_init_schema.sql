-- 20261127185000_init_schema
-- CloudBase PG 初始化：用户管理 / 内容管理 / 操作日志

-- 1) users
CREATE TABLE IF NOT EXISTS users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  username      varchar(64)  NOT NULL UNIQUE,
  password_hash text         NOT NULL,
  display_name  varchar(128),
  role          varchar(16)  NOT NULL DEFAULT 'viewer' CHECK (role IN ('admin','editor','viewer')),
  email         varchar(255),
  phone         varchar(32),
  status        varchar(16)  NOT NULL DEFAULT 'active' CHECK (status IN ('active','disabled')),
  last_login_at timestamptz,
  created_at    timestamptz  NOT NULL DEFAULT now(),
  updated_at    timestamptz  NOT NULL DEFAULT now()
);

-- 2) contents
CREATE TABLE IF NOT EXISTS contents (
  id           uuid PRIMARY KEY,
  title        varchar(255) NOT NULL,
  body         text,
  category     varchar(64),
  tags         jsonb        DEFAULT '[]'::jsonb,
  status       varchar(16)  NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','published','archived')),
  author_id    uuid REFERENCES users(id) ON DELETE SET NULL,
  published_at timestamptz,
  created_at   timestamptz  NOT NULL DEFAULT now(),
  updated_at   timestamptz  NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_contents_status_created
  ON contents (status, created_at DESC);

-- 3) operation_logs
CREATE TABLE IF NOT EXISTS operation_logs (
  id          bigserial PRIMARY KEY,
  actor_id    uuid REFERENCES users(id) ON DELETE SET NULL,
  action      varchar(64) NOT NULL,
  target_type varchar(64),
  target_id   text,
  detail      jsonb,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_operation_logs_actor_created
  ON operation_logs (actor_id, created_at DESC);
