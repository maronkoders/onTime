-- Per-salon booking deposit configuration & appointment Proof of Payment (POP) lifecycle

ALTER TABLE tenants ADD COLUMN IF NOT EXISTS deposit_required BOOLEAN DEFAULT FALSE;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS deposit_type VARCHAR(16) DEFAULT 'fixed';
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS deposit_amount DECIMAL(10,2) DEFAULT 0;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS payment_method VARCHAR(150);
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS payment_number VARCHAR(50);
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS payment_account_name VARCHAR(150);
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS deposit_policy TEXT;
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS deposit_hold_minutes INTEGER DEFAULT 60;

ALTER TABLE appointments ADD COLUMN IF NOT EXISTS deposit_amount DECIMAL(10,2) DEFAULT 0;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS payment_expires_at TIMESTAMP;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS pop_reference TEXT;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS pop_submitted_at TIMESTAMP;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS payment_verified_at TIMESTAMP;
ALTER TABLE appointments ADD COLUMN IF NOT EXISTS rejection_reason TEXT;

CREATE INDEX IF NOT EXISTS idx_appointments_pending_expiry ON appointments(status, payment_expires_at);
CREATE INDEX IF NOT EXISTS idx_appointments_tenant_status ON appointments(tenant_id, status);
