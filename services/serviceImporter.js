const crypto = require('crypto');

const SETUP_TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

function getTokenSecret() {
  return process.env.SESSION_SECRET || 'ontime-super-admin-secret-key';
}

function createSetupToken(tenantId, ttlMs = SETUP_TOKEN_TTL_MS) {
  const payload = Buffer.from(
    JSON.stringify({
      tid: Number(tenantId),
      exp: Date.now() + ttlMs,
    })
  ).toString('base64url');

  const sig = crypto
    .createHmac('sha256', getTokenSecret())
    .update(payload)
    .digest('base64url');

  return `${payload}.${sig}`;
}

function verifySetupToken(token) {
  if (!token || typeof token !== 'string' || !token.includes('.')) {
    return null;
  }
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
    if (!decoded.tid || !decoded.exp || Date.now() > decoded.exp) {
      return null;
    }
    return { tenantId: Number(decoded.tid), expiresAt: decoded.exp };
  } catch (_) {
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

function generateServiceSetupLink(tenantId) {
  const token = createSetupToken(tenantId);
  return `${getPublicBaseUrl()}/setup/${token}`;
}

module.exports = {
  createSetupToken,
  verifySetupToken,
  getPublicBaseUrl,
  generateServiceSetupLink,
};
