const crypto = require('crypto');

// 32 unambiguous characters (excludes 0/O/1/I/L) -> 32^4 = 1,048,576 unique 4-char codes
const BOOKING_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

function generateBookingCode(length = 4) {
  const bytes = crypto.randomBytes(length);
  let code = '';
  for (let i = 0; i < length; i++) {
    code += BOOKING_CODE_ALPHABET[bytes[i] & 31];
  }
  return code;
}

function normalizePhone(phone) {
  // Remove whatsapp: prefix if present (Twilio format)
  let cleaned = phone.replace(/^whatsapp:/, '');
  // Remove WhatsApp Web ID suffixes (@c.us, @g.us, @lid, etc.)
  cleaned = cleaned.replace(/@[\w.]+$/, '');
  // Remove spaces, dashes, parentheses
  cleaned = cleaned.replace(/[\s\-\(\)]/g, '');
  // Ensure it starts with +
  if (!cleaned.startsWith('+')) {
    cleaned = '+' + cleaned;
  }
  return cleaned;
}

function formatPhoneForWhatsApp(phone) {
  const normalized = normalizePhone(phone);
  return `whatsapp:${normalized}`;
}

function escapeMessage(text) {
  // Basic sanitization for message content
  return text.replace(/[<>]/g, '');
}

function truncate(str, maxLength = 1000) {
  if (str.length <= maxLength) return str;
  return str.substring(0, maxLength) + '...';
}

function parseCommandArgs(body) {
  const trimmed = body.trim();
  const parts = trimmed.split(/\s+/);
  const command = parts[0].toLowerCase();
  const args = parts.slice(1).join(' ').trim();
  return { command, args, parts };
}

function formatCurrency(amount) {
  return `$${parseFloat(amount).toFixed(2)}`;
}

const KEYCAP_DIGITS = ['0️⃣', '1️⃣', '2️⃣', '3️⃣', '4️⃣', '5️⃣', '6️⃣', '7️⃣', '8️⃣', '9️⃣'];

function formatEmojiNumber(n) {
  return String(n)
    .split('')
    .map((ch) => (ch >= '0' && ch <= '9' ? KEYCAP_DIGITS[Number(ch)] : ch))
    .join('');
}

function formatSalonName(name) {
  return String(name || '')
    .trim()
    .replace(/\b\w/g, (ch) => ch.toUpperCase());
}

function formatInvalidOptionMessage(maxOptions, extraHint = '') {
  const max = Number(maxOptions);
  const rangeText = Number.isInteger(max) && max > 1
    ? `a number (1-${max})`
    : Number.isInteger(max) && max === 1
      ? '*1*'
      : 'a valid number';
  const suffix = extraHint ? `\n${extraHint}` : '';
  return `❌ *_Invalid option._*\nPlease type ${rangeText} or *HELP* for options.${suffix}`;
}

function formatServiceTable(services) {
  const rows = services.map((s, i) => ({
    num: formatEmojiNumber(i + 1),
    name: s.name,
    dur: `${s.duration_minutes}`,
    price: parseFloat(s.price).toFixed(2),
  }));

  const nameW = Math.max(7, ...rows.map((r) => r.name.length));
  const durW = Math.max(14, ...rows.map((r) => r.dur.length));

  const pad = (str, w) => str + ' '.repeat(Math.max(0, w - str.length));

  const header = `#   ${pad('Service', nameW)}  ${pad('Duration (min)', durW)}  Price ($)`;
  const divider = '-'.repeat(header.length);

  const lines = rows.map((r) => `${r.num} ${pad(r.name, nameW)}  ${pad(r.dur, durW)}  ${r.price}`);

  return '```\n' + header + '\n' + divider + '\n' + lines.join('\n') + '\n```';
}

const DEFAULT_BOT_PHONE = '263781439668';

function resolveBotPhone(botPhone) {
  if (botPhone && String(botPhone).trim()) return String(botPhone).trim();
  if (process.env.BOT_PHONE_NUMBER && process.env.BOT_PHONE_NUMBER.trim()) {
    return process.env.BOT_PHONE_NUMBER.trim();
  }
  if (process.env.TWILIO_WHATSAPP_NUMBER && process.env.TWILIO_WHATSAPP_NUMBER.trim()) {
    return process.env.TWILIO_WHATSAPP_NUMBER.trim();
  }
  try {
    const whatsappService = require('../services/whatsapp');
    if (typeof whatsappService.getConnectedPhone === 'function') {
      const connected = whatsappService.getConnectedPhone();
      if (connected) return connected;
    }
  } catch (_) {}
  return DEFAULT_BOT_PHONE;
}

function generateBookingLink(botPhone, bookingCode) {
  const resolved = resolveBotPhone(botPhone);
  // Keep digits only for wa.me link
  const phone = resolved.replace(/[^\d]/g, '');
  if (!phone) {
    return `Booking Code: ${bookingCode}`;
  }
  return `https://wa.me/${phone}?text=book%20${encodeURIComponent(bookingCode)}`;
}

function generateEditServicesLink(botPhone) {
  const resolved = resolveBotPhone(botPhone);
  const phone = resolved.replace(/[^\d]/g, '');
  if (!phone) {
    return 'Type *edit_services*';
  }
  return `https://wa.me/${phone}?text=edit_services`;
}

module.exports = {
  generateBookingCode,
  normalizePhone,
  formatPhoneForWhatsApp,
  escapeMessage,
  truncate,
  parseCommandArgs,
  formatCurrency,
  formatEmojiNumber,
  formatInvalidOptionMessage,
  formatSalonName,
  formatServiceTable,
  generateBookingLink,
  generateEditServicesLink,
};
