-- Persistent WhatsApp Baileys auth state stored in PostgreSQL
-- Prevents losing WhatsApp QR pairing on ephemeral filesystems (Render, Koyeb, etc.)

CREATE TABLE IF NOT EXISTS whatsapp_auth_state (
    key_type VARCHAR(64) NOT NULL,
    key_id TEXT NOT NULL,
    value TEXT NOT NULL,
    updated_at TIMESTAMP DEFAULT NOW(),
    PRIMARY KEY (key_type, key_id)
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_auth_state_type ON whatsapp_auth_state(key_type);
