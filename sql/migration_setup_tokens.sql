-- Short expiring setup tokens for 1-tap mobile web salon setup (/s/<token>)

CREATE TABLE IF NOT EXISTS setup_tokens (
    token VARCHAR(32) PRIMARY KEY,
    tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
    expires_at TIMESTAMP NOT NULL,
    created_at TIMESTAMP DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_setup_tokens_expires_at ON setup_tokens(expires_at);
CREATE INDEX IF NOT EXISTS idx_setup_tokens_tenant_id ON setup_tokens(tenant_id);
