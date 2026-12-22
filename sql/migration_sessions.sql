-- Persistent PostgreSQL session storage for WhatsApp conversations and Super Admin dashboard

CREATE TABLE IF NOT EXISTS user_sessions (
    phone VARCHAR(32) PRIMARY KEY,
    session_data JSONB NOT NULL,
    expires_at TIMESTAMP NOT NULL,
    updated_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_user_sessions_expires_at ON user_sessions(expires_at);

CREATE TABLE IF NOT EXISTS admin_sessions (
    sid VARCHAR NOT NULL COLLATE "default",
    sess JSON NOT NULL,
    expire TIMESTAMP(6) NOT NULL,
    CONSTRAINT admin_sessions_pkey PRIMARY KEY (sid)
);

CREATE INDEX IF NOT EXISTS idx_admin_sessions_expire ON admin_sessions(expire);
