-- Add email login & OTP verification columns to super_admins (non-destructive)
ALTER TABLE super_admins
  ADD COLUMN IF NOT EXISTS email VARCHAR(255),
  ADD COLUMN IF NOT EXISTS email_otp_hash VARCHAR(255),
  ADD COLUMN IF NOT EXISTS email_otp_expires_at TIMESTAMP,
  ADD COLUMN IF NOT EXISTS email_otp_attempts INTEGER DEFAULT 0;

CREATE UNIQUE INDEX IF NOT EXISTS idx_super_admins_email_lower
  ON super_admins (LOWER(email))
  WHERE email IS NOT NULL;
