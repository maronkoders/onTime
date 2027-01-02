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

const NON_BOOKING_CODE_WORDS = new Set([
  'a', 'an', 'the', 'my', 'me', 'in', 'at', 'on', 'for', 'to', 'with', 'this', 'that',
  'now', 'here', 'today', 'tomorrow', 'please', 'pls', 'plz',
  'appointment', 'appointments', 'booking', 'bookings', 'slot', 'slots', 'time',
  'salon', 'barber', 'hair', 'haircut', 'braids', 'nails', 'service', 'services',
  'code', 'id', 'link', 'help', 'info', 'start', 'session',
]);

function encodeWhatsAppText(text) {
  return encodeURIComponent(String(text || ''))
    .replace(/[!'()*]/g, (ch) => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`);
}

function buildBookingPrefillText(bookingCode) {
  const code = String(bookingCode || '').trim().toUpperCase();
  return `To get started, send this message to start booking - BOOK ${code}`;
}

function buildRegisterPrefillText() {
  return 'To get started, send this message to register your business on OnTime - REGISTER';
}

function generateBookingLink(botPhone, bookingCode) {
  const resolved = resolveBotPhone(botPhone);
  // Keep digits only for wa.me link
  const phone = resolved.replace(/[^\d]/g, '');
  if (!phone) {
    return `Booking Code: ${bookingCode}`;
  }
  const prefillText = buildBookingPrefillText(bookingCode);
  return `https://wa.me/${phone}?text=${encodeWhatsAppText(prefillText)}`;
}

function generateRegisterLink(botPhone) {
  const resolved = resolveBotPhone(botPhone);
  const phone = resolved.replace(/[^\d]/g, '');
  if (!phone) {
    return 'Type *REGISTER*';
  }
  return `https://wa.me/${phone}?text=${encodeWhatsAppText(buildRegisterPrefillText())}`;
}

function generateEditServicesLink(botPhone) {
  const resolved = resolveBotPhone(botPhone);
  const phone = resolved.replace(/[^\d]/g, '');
  if (!phone) {
    return 'Type *edit_services*';
  }
  return `https://wa.me/${phone}?text=edit_services`;
}

function extractBookingCode(body, { allowBareCommand = true } = {}) {
  const raw = String(body || '').trim();
  if (!raw) return null;

  // 1. Explicit delimited CTA marker anywhere in message, e.g.:
  //    "To get started, send this message to start booking - BOOK 7K9P"
  //    "Send this message: BOOK 7K9P" / "Tap Send (BOOK 7K9P)"
  //    Use the LAST match in case earlier text contains the word "book".
  const delimitedRegex = /(?:[-—–:(]\s*)\bbook[\s:=-]+#?([A-Za-z0-9]{3,20})\b/gi;
  let lastDelimited = null;
  let match;
  while ((match = delimitedRegex.exec(raw)) !== null) {
    if (!NON_BOOKING_CODE_WORDS.has(match[1].toLowerCase())) {
      lastDelimited = match[1];
    }
  }
  if (lastDelimited) return lastDelimited;

  // 2. Natural CTA phrase, e.g. "to get started text this message book 7K9P to start booking"
  const ctaPhraseMatch = raw.match(/\bbook[\s:=-]+#?([A-Za-z0-9]{3,20})\s+to\s+(?:start\s+)?book(?:ing)?\b/i);
  if (ctaPhraseMatch && !NON_BOOKING_CODE_WORDS.has(ctaPhraseMatch[1].toLowerCase())) {
    return ctaPhraseMatch[1];
  }

  // 3. Explicit uppercase BOOK <CODE> (resilient if user removes the "-" delimiter from the CTA)
  const trailingUpperBook = raw.match(/\bBOOK[\s:=-]+#?([A-Z0-9]{3,20})[.!?,]*$/);
  if (trailingUpperBook && !NON_BOOKING_CODE_WORDS.has(trailingUpperBook[1].toLowerCase())) {
    return trailingUpperBook[1];
  }
  const uppercaseAlnumCode = raw.match(/\bBOOK[\s:=-]+#?([A-Z0-9]*\d[A-Z0-9]{2,19})\b/);
  if (uppercaseAlnumCode) {
    return uppercaseAlnumCode[1];
  }

  // 4. Standalone legacy command (optionally preceded by a short greeting or followed by "please")
  //    e.g. "book 7K9P", "BOOK 7K9P.", "Hi, book 7K9P", "book ZZZZ"
  if (allowBareCommand) {
    const standaloneMatch = raw.match(
      /^(?:(?:hi|hello|hey|hie)[,!\s]+)?book[\s:=-]+#?([A-Za-z0-9]{2,20})(?:\s+(?:please|pls))?[.!?,]*$/i
    );
    if (standaloneMatch && !NON_BOOKING_CODE_WORDS.has(standaloneMatch[1].toLowerCase())) {
      return standaloneMatch[1];
    }
  }

  return null;
}

function isRegisterCommand(body, { hasActiveSession = false } = {}) {
  const raw = String(body || '').trim();
  if (!raw) return false;

  // 1. Standalone legacy command (with optional short greeting / business noun / punctuation)
  if (/^(?:(?:hi|hello|hey|hie)[,!\s]+)?register(?:\s+(?:my|our)?\s*(?:salon|business|shop|studio|barber|barbershop))?[.!?,]*$/i.test(raw)) {
    return true;
  }

  // 2. Structured CTA link message (e.g. "To get started, send this message to register your business on OnTime - REGISTER")
  if (/(?:[-—–:(]\s*)\bregister\b\s*\)?[.!?,]*$/i.test(raw)) {
    return true;
  }
  if (/\b(?:to\s+get\s+started|(?:send|text)\s+this\s+message)\b[\s\S]*\bregister\b/i.test(raw)) {
    return true;
  }

  // 3. Natural newcomer phrasing when not currently inside a multi-step session
  if (!hasActiveSession) {
    if (/\b(?:want|would\s+like|like|need)\s+to\s+register\b/i.test(raw)) {
      return true;
    }
    if (/\bregister\s+(?:my|our|a)\s+(?:salon|business|shop|studio|barber|barbershop|spa|clinic)\b/i.test(raw)) {
      return true;
    }
  }

  return false;
}

function buildShareableBookingCard(tenant, bookingLink) {
  const name = (tenant && tenant.name) || 'our business';
  const locationLine = tenant && tenant.location ? `📍 ${tenant.location}\n\n` : '\n';
  const codeLine = tenant && tenant.booking_code ? `\n\n_(Booking Code: *${tenant.booking_code}*)_` : '';
  return (
    `📅 *Book your appointment at ${name}!*\n` +
    locationLine +
    `📲 *How to book (takes 30 seconds):*\n` +
    `1️⃣ Tap the link below\n` +
    `2️⃣ *Just press Send* on the pre-filled message _(no need to erase or edit it)_\n` +
    `3️⃣ Pick your service, date & time — instant confirmation!\n\n` +
    `👉 ${bookingLink}${codeLine}`
  );
}

function buildWelcomeMessage(botPhone) {
  const registerLink = generateRegisterLink(botPhone);
  return (
    `👋 Welcome to *OnTime* — your automated WhatsApp booking assistant!\n\n` +
    `*For Clients:*\n` +
    `👉 Did you tap a booking link from your salon, hairdresser, or barber? Tap their link again and *press Send without erasing the pre-filled message*.\n` +
    `📅 Or type *BOOK <CODE>* using their 4-character booking ID (e.g. *BOOK 7K9P*) to see services, prices & open time slots.\n` +
    `📋 *My appointment* — View your upcoming bookings\n` +
    `🔄 *Reschedule* — Change your appointment date or time\n` +
    `❌ *Cancel <id>* — Cancel a booking\n\n` +
    `*For Salon & Business Owners:*\n` +
    `🏪 Want clients to book with you 24/7 on WhatsApp? Type *REGISTER* (or tap the link below and just press *Send*) to set up your business in ~2 minutes — we'll ask for your name, location, working hours, and services, then give you your own booking link to share with clients:\n` +
    `${registerLink}\n\n` +
    `Get started now!`
  );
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
  encodeWhatsAppText,
  buildBookingPrefillText,
  buildRegisterPrefillText,
  generateBookingLink,
  generateRegisterLink,
  generateEditServicesLink,
  extractBookingCode,
  isRegisterCommand,
  buildShareableBookingCard,
  buildWelcomeMessage,
};
