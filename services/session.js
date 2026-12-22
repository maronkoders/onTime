const db = require('../config/db');
const logger = require('../utils/logger');

const SESSION_TTL_SECONDS = 1800; // 30 minutes

// In-memory fallback if PostgreSQL is temporarily unreachable
const fallbackSessions = new Map();
let tableEnsured = false;

async function ensureSessionsTable() {
  if (tableEnsured) return;
  await db.query(`
    CREATE TABLE IF NOT EXISTS user_sessions (
      phone VARCHAR(32) PRIMARY KEY,
      session_data JSONB NOT NULL,
      expires_at TIMESTAMP NOT NULL,
      updated_at TIMESTAMP DEFAULT NOW()
    )
  `);
  await db.query('CREATE INDEX IF NOT EXISTS idx_user_sessions_expires_at ON user_sessions(expires_at)');
  tableEnsured = true;
}

// Periodically clean up expired sessions (every 30 minutes)
const cleanupInterval = setInterval(async () => {
  const now = Date.now();
  for (const [phone, entry] of fallbackSessions.entries()) {
    if (now > entry.expiresAt) {
      fallbackSessions.delete(phone);
    }
  }
  try {
    if (tableEnsured) {
      await db.query('DELETE FROM user_sessions WHERE expires_at <= NOW()');
    }
  } catch (err) {
    logger.debug(`Session cleanup skipped: ${err.message}`);
  }
}, 30 * 60 * 1000);
if (cleanupInterval.unref) cleanupInterval.unref();

async function getSession(phone) {
  try {
    await ensureSessionsTable();
    const res = await db.query(
      'SELECT session_data FROM user_sessions WHERE phone = $1 AND expires_at > NOW()',
      [phone]
    );
    if (!res.rows[0]) return null;
    return res.rows[0].session_data;
  } catch (err) {
    logger.error(`Failed to get PG session for ${phone} (using fallback): ${err.message}`);
    const entry = fallbackSessions.get(phone);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      fallbackSessions.delete(phone);
      return null;
    }
    return entry.data;
  }
}

async function setSession(phone, sessionData) {
  const expiresAtDate = new Date(Date.now() + SESSION_TTL_SECONDS * 1000);
  fallbackSessions.set(phone, {
    data: sessionData,
    expiresAt: expiresAtDate.getTime(),
  });

  try {
    await ensureSessionsTable();
    await db.query(
      `INSERT INTO user_sessions (phone, session_data, expires_at, updated_at)
       VALUES ($1, $2::jsonb, $3, NOW())
       ON CONFLICT (phone)
       DO UPDATE SET session_data = EXCLUDED.session_data,
                     expires_at = EXCLUDED.expires_at,
                     updated_at = NOW()`,
      [phone, JSON.stringify(sessionData), expiresAtDate.toISOString()]
    );
  } catch (err) {
    logger.error(`Failed to set PG session for ${phone} (stored in fallback): ${err.message}`);
  }
}

async function updateSession(phone, updates) {
  const session = (await getSession(phone)) || {};
  const merged = { ...session, ...updates };
  if (updates.context) {
    merged.context = { ...(session.context || {}), ...updates.context };
  }
  await setSession(phone, merged);
  return merged;
}

async function clearSession(phone) {
  fallbackSessions.delete(phone);
  try {
    await ensureSessionsTable();
    await db.query('DELETE FROM user_sessions WHERE phone = $1', [phone]);
  } catch (err) {
    logger.error(`Failed to clear PG session for ${phone}: ${err.message}`);
  }
}

module.exports = {
  getSession,
  setSession,
  updateSession,
  clearSession,
};
