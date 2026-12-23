const crypto = require('crypto');
const db = require('../config/db');
const logger = require('../utils/logger');

const SETUP_TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

let tableEnsured = false;

async function ensureSetupTokensTable() {
  if (tableEnsured) return;
  await db.query(`
    CREATE TABLE IF NOT EXISTS setup_tokens (
      token VARCHAR(32) PRIMARY KEY,
      tenant_id INTEGER NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
      expires_at TIMESTAMP NOT NULL,
      created_at TIMESTAMP DEFAULT NOW()
    )
  `);
  tableEnsured = true;
}

function getTokenSecret() {
  return process.env.SESSION_SECRET || 'ontime-super-admin-secret-key';
}

// Legacy stateless token verifier (keeps previously issued /setup/<payload>.<sig> links working)
function verifyLegacyStatelessToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) return null;
  const [payload, sig] = token.split('.');
  if (!payload || !sig) return null;

  const expectedSig = crypto
    .createHmac('sha256', getTokenSecret())
    .update(payload)
    .digest('base64url');

  const sigBuf = Buffer.from(sig);
  const expectedBuf = Buffer.from(expectedSig);
  if (sigBuf.length !== expectedBuf.length || !crypto.timingSafeEqual(sigBuf, expectedBuf)) {
    return null;
  }

  try {
    const decoded = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8'));
    if (!decoded.tid || !decoded.exp || Date.now() > decoded.exp) return null;
    return { tenantId: Number(decoded.tid), expiresAt: decoded.exp };
  } catch (_) {
    return null;
  }
}

/**
 * Create a short 12-character pure alphanumeric (lowercase hex) setup token
 * stored in PostgreSQL with a 24-hour expiry. Contains no underscores, dots,
 * or special characters so WhatsApp never splits or italicizes the URL.
 */
async function createSetupToken(tenantId, ttlMs = SETUP_TOKEN_TTL_MS) {
  const token = crypto.randomBytes(6).toString('hex'); // 12 chars, [0-9a-f]
  const expiresAt = new Date(Date.now() + ttlMs);

  try {
    await ensureSetupTokensTable();
    // Opportunistically prune expired tokens for this tenant
    await db.query(
      'DELETE FROM setup_tokens WHERE expires_at <= NOW()'
    ).catch(() => {});

    await db.query(
      `INSERT INTO setup_tokens (token, tenant_id, expires_at)
       VALUES ($1, $2, $3)`,
      [token, Number(tenantId), expiresAt.toISOString()]
    );
    return token;
  } catch (err) {
    logger.error(`Failed saving short setup token to PG: ${err.message}`);
    throw err;
  }
}

async function verifySetupToken(token) {
  if (!token || typeof token !== 'string') return null;

  // Support legacy dotted tokens seamlessly
  if (token.includes('.')) {
    return verifyLegacyStatelessToken(token);
  }

  if (!/^[a-z0-9]{8,32}$/i.test(token)) return null;

  try {
    await ensureSetupTokensTable();
    const res = await db.query(
      'SELECT tenant_id, expires_at FROM setup_tokens WHERE token = $1 AND expires_at > NOW()',
      [token.toLowerCase()]
    );
    if (!res.rows[0]) return null;
    return {
      tenantId: Number(res.rows[0].tenant_id),
      expiresAt: new Date(res.rows[0].expires_at).getTime(),
    };
  } catch (err) {
    logger.error(`Failed verifying setup token: ${err.message}`);
    return null;
  }
}

function getPublicBaseUrl() {
  const configured =
    process.env.APP_URL ||
    process.env.RENDER_EXTERNAL_URL ||
    `http://localhost:${process.env.PORT || 3000}`;
  return configured.replace(/\/+$/, '');
}

async function generateServiceSetupLink(tenantId) {
  const token = await createSetupToken(tenantId);
  return `${getPublicBaseUrl()}/s/${token}`;
}

module.exports = {
  createSetupToken,
  verifySetupToken,
  getPublicBaseUrl,
  generateServiceSetupLink,
};
