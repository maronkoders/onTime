const db = require('../config/db');
const bcrypt = require('bcryptjs');

const MAX_OTP_ATTEMPTS = 5;

async function findById(id) {
  const result = await db.query('SELECT * FROM super_admins WHERE id = $1', [id]);
  return result.rows[0] || null;
}

async function findByUsername(username) {
  const result = await db.query('SELECT * FROM super_admins WHERE username = $1', [username]);
  return result.rows[0] || null;
}

async function findByEmail(email) {
  const normalized = String(email || '').trim().toLowerCase();
  if (!normalized) return null;
  const result = await db.query('SELECT * FROM super_admins WHERE LOWER(email) = $1', [normalized]);
  return result.rows[0] || null;
}

async function findByIdentifier(identifier) {
  const trimmed = String(identifier || '').trim();
  if (!trimmed) return null;
  const result = await db.query(
    'SELECT * FROM super_admins WHERE LOWER(email) = LOWER($1) OR username = $1 LIMIT 1',
    [trimmed]
  );
  return result.rows[0] || null;
}

async function create({ username, password, email = null }) {
  const passwordHash = await bcrypt.hash(password, 10);
  const cleanEmail = email ? String(email).trim().toLowerCase() : null;
  const result = await db.query(
    'INSERT INTO super_admins (username, password_hash, email) VALUES ($1, $2, $3) RETURNING *',
    [username, passwordHash, cleanEmail]
  );
  return result.rows[0];
}

async function verifyPassword(admin, password) {
  if (!admin || !admin.password_hash) return false;
  return await bcrypt.compare(password, admin.password_hash);
}

async function updatePassword(username, newPassword) {
  const passwordHash = await bcrypt.hash(newPassword, 10);
  const result = await db.query(
    'UPDATE super_admins SET password_hash = $1, updated_at = NOW() WHERE username = $2 RETURNING *',
    [passwordHash, username]
  );
  return result.rows[0];
}

async function updateEmail(username, email) {
  const cleanEmail = String(email || '').trim().toLowerCase();
  if (cleanEmail && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleanEmail)) {
    throw new Error('Please enter a valid email address');
  }
  const result = await db.query(
    'UPDATE super_admins SET email = $1, updated_at = NOW() WHERE username = $2 RETURNING *',
    [cleanEmail || null, username]
  );
  return result.rows[0];
}

async function setLoginOtp(adminId, otpCode, ttlMinutes = 10) {
  const otpHash = await bcrypt.hash(String(otpCode), 10);
  const expiresAt = new Date(Date.now() + ttlMinutes * 60 * 1000);
  const result = await db.query(
    `UPDATE super_admins
     SET email_otp_hash = $1,
         email_otp_expires_at = $2,
         email_otp_attempts = 0,
         updated_at = NOW()
     WHERE id = $3
     RETURNING id, username, email, email_otp_expires_at`,
    [otpHash, expiresAt.toISOString(), adminId]
  );
  return result.rows[0] || null;
}

async function verifyLoginOtp(adminId, otpCode) {
  const admin = await findById(adminId);
  if (!admin || !admin.email_otp_hash || !admin.email_otp_expires_at) {
    return { valid: false, reason: 'No active verification code. Please request a new code.' };
  }

  if (new Date(admin.email_otp_expires_at).getTime() < Date.now()) {
    await clearLoginOtp(adminId);
    return { valid: false, reason: 'Verification code has expired. Please request a new code.' };
  }

  const attempts = admin.email_otp_attempts || 0;
  if (attempts >= MAX_OTP_ATTEMPTS) {
    await clearLoginOtp(adminId);
    return { valid: false, reason: 'Too many invalid attempts. Please sign in again to get a new code.' };
  }

  const isMatch = await bcrypt.compare(String(otpCode || '').trim(), admin.email_otp_hash);
  if (!isMatch) {
    await db.query(
      'UPDATE super_admins SET email_otp_attempts = COALESCE(email_otp_attempts, 0) + 1 WHERE id = $1',
      [adminId]
    );
    const remaining = Math.max(0, MAX_OTP_ATTEMPTS - (attempts + 1));
    return {
      valid: false,
      reason: remaining > 0
        ? `Invalid verification code (${remaining} ${remaining === 1 ? 'attempt' : 'attempts'} remaining).`
        : 'Too many invalid attempts. Please sign in again to get a new code.',
    };
  }

  await clearLoginOtp(adminId);
  return { valid: true, admin };
}

async function clearLoginOtp(adminId) {
  await db.query(
    `UPDATE super_admins
     SET email_otp_hash = NULL,
         email_otp_expires_at = NULL,
         email_otp_attempts = 0
     WHERE id = $1`,
    [adminId]
  );
}

module.exports = {
  findById,
  findByUsername,
  findByEmail,
  findByIdentifier,
  create,
  verifyPassword,
  updatePassword,
  updateEmail,
  setLoginOtp,
  verifyLoginOtp,
  clearLoginOtp,
  MAX_OTP_ATTEMPTS,
};
