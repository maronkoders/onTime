const crypto = require('crypto');

const MAX_BULK_SERVICES = 50;
const SETUP_TOKEN_TTL_MS = 24 * 60 * 60 * 1000; // 24 hours

// Curated starter menus for Harare salons (all editable before saving)
const STARTER_TEMPLATES = {
  hair: {
    label: 'Hairdresser / Braider',
    services: [
      { name: 'Knotless Braids', duration_minutes: 180, price: 25 },
      { name: 'Box Braids', duration_minutes: 180, price: 20 },
      { name: 'Cornrows / Lines', duration_minutes: 90, price: 10 },
      { name: 'Wash & Blowdry', duration_minutes: 45, price: 10 },
      { name: 'Silk Press', duration_minutes: 90, price: 20 },
      { name: 'Wig Install', duration_minutes: 90, price: 15 },
      { name: 'Retouch / Relaxer', duration_minutes: 90, price: 12 },
    ],
  },
  nails: {
    label: 'Nail Tech',
    services: [
      { name: 'Gel Polish Overlay', duration_minutes: 45, price: 8 },
      { name: 'BIAB / Builder Gel', duration_minutes: 75, price: 15 },
      { name: 'Acrylic Full Set', duration_minutes: 90, price: 20 },
      { name: 'Acrylic Refill', duration_minutes: 60, price: 12 },
      { name: 'Classic Pedicure', duration_minutes: 60, price: 12 },
      { name: 'Soak Off', duration_minutes: 30, price: 5 },
    ],
  },
  barber: {
    label: 'Barbershop',
    services: [
      { name: 'Skin Fade', duration_minutes: 30, price: 5 },
      { name: 'Classic Haircut', duration_minutes: 30, price: 4 },
      { name: 'Kids Haircut', duration_minutes: 25, price: 3 },
      { name: 'Beard Trim & Lineup', duration_minutes: 20, price: 3 },
      { name: 'Haircut + Beard Combo', duration_minutes: 45, price: 7 },
      { name: 'Dye / Black Mask', duration_minutes: 30, price: 5 },
    ],
  },
};

function getTemplateByKeyword(input) {
  const key = String(input || '').trim().toLowerCase();
  if (['hair', 'hairdresser', 'braids', 'braider', 'salon'].includes(key)) {
    return STARTER_TEMPLATES.hair;
  }
  if (['nails', 'nail', 'nail tech', 'nailtech'].includes(key)) {
    return STARTER_TEMPLATES.nails;
  }
  if (['barber', 'barbershop', 'barbers'].includes(key)) {
    return STARTER_TEMPLATES.barber;
  }
  return null;
}

/**
 * Infer a sensible default duration in minutes from common salon service names
 * when the owner didn't explicitly include a duration.
 */
function inferDurationMinutes(serviceName, fallback = 60) {
  const n = String(serviceName || '').toLowerCase();
  if (/\b(knotless|box\s*braid|faux\s*loc|butterfly\s*loc|soft\s*loc|dreadloc|weave|sew[\s-]*in|micro\s*braid)\b/.test(n)) {
    return 180;
  }
  if (/\b(braid|cornrow|twist|wig\s*install|install|crochet|fulani|tribal|passion\s*twist)\b/.test(n)) {
    return 120;
  }
  if (/\b(acrylic|biab|polygel|gel[\s-]*x|full\s*set|silk\s*press|relaxer|retouch|keratin|coloring|colour|highlights)\b/.test(n)) {
    return 90;
  }
  if (/\b(manicure|pedicure|gel\s*polish|blow\s*dry|blowdry|wash|treatment|steam|refill|overlay|combo)\b/.test(n)) {
    return 45;
  }
  if (/\b(fade|haircut|cut|trim|shave|beard|line[\s-]*up|lineup|shape[\s-]*up|soak[\s-]*off|wax|brow|threading|dye)\b/.test(n)) {
    return 30;
  }
  return fallback;
}

function clampDuration(minutes) {
  const num = Math.round(Number(minutes));
  if (!Number.isFinite(num)) return 60;
  return Math.max(5, Math.min(480, num));
}

/**
 * Extract duration from a text line and return { durationMinutes, cleanedLine }.
 * Supports formats like: "1h30m", "1.5 hrs", "2h", "90 min", "45m", "(60 mins)".
 */
function extractDuration(line) {
  let working = line;
  let durationMinutes = null;

  // Match compound hours + minutes: e.g. "1h30m", "2 hrs 15 min", "1hr 30"
  const compoundMatch = working.match(
    /\(?\b(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)\s*(\d+)\s*(?:minutes?|mins?|m)?\b\)?/i
  );
  if (compoundMatch) {
    durationMinutes = parseFloat(compoundMatch[1]) * 60 + parseInt(compoundMatch[2], 10);
    working = working.replace(compoundMatch[0], ' ');
    return { durationMinutes: clampDuration(durationMinutes), cleanedLine: working };
  }

  // Match hours only: e.g. "2 hrs", "1.5h", "3 hours"
  const hoursMatch = working.match(/\(?\b(\d+(?:\.\d+)?)\s*(?:hours?|hrs?|h)\b\)?/i);
  if (hoursMatch) {
    durationMinutes = parseFloat(hoursMatch[1]) * 60;
    working = working.replace(hoursMatch[0], ' ');
    return { durationMinutes: clampDuration(durationMinutes), cleanedLine: working };
  }

  // Match minutes: e.g. "45 min", "60mins", "30m"
  const minsMatch = working.match(/\(?\b(\d+)\s*(?:minutes?|mins?|m)\b\)?/i);
  if (minsMatch) {
    durationMinutes = parseInt(minsMatch[1], 10);
    working = working.replace(minsMatch[0], ' ');
    return { durationMinutes: clampDuration(durationMinutes), cleanedLine: working };
  }

  return { durationMinutes: null, cleanedLine: working };
}

/**
 * Parse a single line into { name, price, duration_minutes } or null if no valid service found.
 * Handles formats:
 *   "Knotless Braids - $25 - 180"
 *   "Wash & Blowdry $10 45min"
 *   "Gel Polish, 10, 45"
 *   "1. Skin Fade - USD 5 (30m)"
 *   "Acrylic Full Set | $20"
 */
function parseServiceLine(rawLine, defaultDuration = 60) {
  if (!rawLine || typeof rawLine !== 'string') return null;

  // Strip leading bullets, numbering ("1.", "2)", "•", "-", "*")
  let line = rawLine
    .trim()
    .replace(/^(?:[\u2022\u25CF\u25AA\-\*]+|\d+[\.\)\:])\s*/, '')
    .trim();

  if (!line || line.length < 3) return null;

  // Step 1: Extract explicit unit-tagged duration ("45min", "2h", "1h30m")
  let { durationMinutes, cleanedLine } = extractDuration(line);

  // Step 2: Check structured delimiter format (comma or pipe): "Name, price[, duration]"
  const delimParts = cleanedLine.split(/[|,]/).map((p) => p.trim()).filter(Boolean);
  if (delimParts.length >= 2) {
    const rawName = delimParts[0].replace(/[\s\-–—:@|]+$/g, '').trim();
    const priceMatch = delimParts[1].match(/(?:\$|usd\s*)?(\d+(?:\.\d{1,2})?)/i);
    if (rawName.length >= 2 && priceMatch) {
      const price = parseFloat(priceMatch[1]);
      if (Number.isFinite(price) && price >= 0 && price <= 10000) {
        if (durationMinutes === null && delimParts[2]) {
          const durNum = parseInt(delimParts[2].replace(/[^\d]/g, ''), 10);
          if (!isNaN(durNum) && durNum >= 5 && durNum <= 480) {
            durationMinutes = durNum;
          }
        }
        return {
          name: rawName.substring(0, 200),
          price,
          duration_minutes: durationMinutes !== null
            ? clampDuration(durationMinutes)
            : inferDurationMinutes(rawName, defaultDuration),
        };
      }
    }
  }

  // Step 3: Match explicit currency price ("$25", "USD 25", "25$", "US$25.50")
  let price = null;
  const currencyMatch = cleanedLine.match(
    /(?:(?:us)?\$\s*(\d+(?:\.\d{1,2})?)|usd\s*(\d+(?:\.\d{1,2})?)|(\d+(?:\.\d{1,2})?)\s*\$)/i
  );

  if (currencyMatch) {
    price = parseFloat(currencyMatch[1] || currencyMatch[2] || currencyMatch[3]);
    const idx = cleanedLine.indexOf(currencyMatch[0]);
    const beforePrice = cleanedLine.slice(0, idx);
    const afterPrice = cleanedLine.slice(idx + currencyMatch[0].length);

    // If a trailing bare number follows the price (e.g. "Braids - $25 - 180"), treat it as minutes
    if (durationMinutes === null) {
      const trailingDur = afterPrice.match(/[\s\-–—\/(]*(\d{1,3})\b/);
      if (trailingDur) {
        const candidate = parseInt(trailingDur[1], 10);
        if (candidate >= 5 && candidate <= 480) {
          durationMinutes = candidate;
        }
      }
    }

    const name = beforePrice
      .replace(/[\s\-–—:@|]+$/g, '')
      .replace(/\s+/g, ' ')
      .trim();

    if (name.length >= 2 && Number.isFinite(price) && price >= 0 && price <= 10000) {
      return {
        name: name.substring(0, 200),
        price,
        duration_minutes: durationMinutes !== null
          ? clampDuration(durationMinutes)
          : inferDurationMinutes(name, defaultDuration),
      };
    }
  }

  // Step 4: Fallback for lines without "$" like "Wash & Blowdry - 10" or "Skin Fade 5 30"
  const fallbackMatch = cleanedLine.match(
    /^(.+?)[\s\-–—:]+(\d+(?:\.\d{1,2})?)(?:[\s\-–—\/]+(\d{1,3}))?\s*$/
  );
  if (fallbackMatch) {
    const name = fallbackMatch[1].replace(/[\s\-–—:@|]+$/g, '').replace(/\s+/g, ' ').trim();
    const parsedPrice = parseFloat(fallbackMatch[2]);
    const trailingNum = fallbackMatch[3] ? parseInt(fallbackMatch[3], 10) : null;

    if (name.length >= 2 && /[a-zA-Z]/.test(name) && Number.isFinite(parsedPrice) && parsedPrice >= 0 && parsedPrice <= 10000) {
      if (durationMinutes === null && trailingNum && trailingNum >= 5 && trailingNum <= 480) {
        durationMinutes = trailingNum;
      }
      return {
        name: name.substring(0, 200),
        price: parsedPrice,
        duration_minutes: durationMinutes !== null
          ? clampDuration(durationMinutes)
          : inferDurationMinutes(name, defaultDuration),
      };
    }
  }

  return null;
}

/**
 * Parse a multi-line message into an array of services.
 * Returns { services, skippedLines }.
 */
function parseBulkServices(text, defaultDuration = 60) {
  if (!text || typeof text !== 'string') {
    return { services: [], skippedLines: [] };
  }

  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const services = [];
  const skippedLines = [];

  for (const line of lines) {
    if (services.length >= MAX_BULK_SERVICES) break;
    const parsed = parseServiceLine(line, defaultDuration);
    if (parsed) {
      services.push(parsed);
    } else {
      skippedLines.push(line);
    }
  }

  return { services, skippedLines };
}

/**
 * Apply quick inline duration overrides like "1 180, 3 45" or "2 90" to a draft services array.
 * Returns { updatedCount, services } or null if the message does not match override syntax.
 */
function applyDurationOverrides(input, services) {
  if (!input || !Array.isArray(services) || services.length === 0) return null;
  const parts = input.split(/[,;\n]+/).map((p) => p.trim()).filter(Boolean);
  if (parts.length === 0) return null;

  const cloned = services.map((s) => ({ ...s }));
  let updatedCount = 0;

  for (const part of parts) {
    const m = part.match(/^#?(\d+)\s*(?:[:=\-\s]+)\s*(\d+(?:\.\d+)?)\s*(hours?|hrs?|h|minutes?|mins?|m)?$/i);
    if (!m) return null; // Not a pure override command

    const idx = parseInt(m[1], 10) - 1;
    if (idx < 0 || idx >= cloned.length) return null;

    let mins = parseFloat(m[2]);
    const unit = (m[3] || '').toLowerCase();
    if (unit.startsWith('h')) {
      mins *= 60;
    }
    if (mins < 5 || mins > 480) return null;

    cloned[idx].duration_minutes = Math.round(mins);
    updatedCount++;
  }

  return updatedCount > 0 ? { updatedCount, services: cloned } : null;
}

// --- Signed Stateless Tokens for 1-Tap Mobile Web Service Editor ---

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
  MAX_BULK_SERVICES,
  STARTER_TEMPLATES,
  getTemplateByKeyword,
  inferDurationMinutes,
  parseServiceLine,
  parseBulkServices,
  applyDurationOverrides,
  createSetupToken,
  verifySetupToken,
  getPublicBaseUrl,
  generateServiceSetupLink,
};
