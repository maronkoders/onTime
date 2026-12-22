/**
 * Lightweight WhatsApp Provider using @whiskeysockets/baileys (No Chromium/Puppeteer)
 *
 * Uses ~50-80 MB RAM (fits easily inside Render Free 512 MB / GCP e2-micro / Neon)
 * and persists multi-device auth state in PostgreSQL so restarts never require
 * re-scanning the QR code.
 */

const pino = require('pino');
const qrcodeTerminal = require('qrcode-terminal');
const logger = require('../utils/logger');
const { normalizePhone } = require('../utils/helpers');
const messageEmitter = require('./messageEmitter');
const { usePostgresAuthState, clearPostgresAuthState } = require('./baileysAuthPostgres');

let sock = null;
let isReady = false;
let isInitializing = false;
let latestQr = null;
let connectedPhone = null;
let messageHandler = null;
let reconnectTimer = null;
let reconnectAttempts = 0;

function extractPhoneFromJid(rawId) {
  if (!rawId) return null;
  const digits = String(rawId).split('@')[0].split(':')[0].replace(/[^\d]/g, '');
  return digits ? `+${digits}` : null;
}

// Map normalized phone (+263...) -> original JID (@s.whatsapp.net or @lid) for accurate replies
const pendingReplies = new Map();

function extractTextFromMessage(message) {
  if (!message) return '';
  if (message.conversation) return message.conversation;
  if (message.extendedTextMessage?.text) return message.extendedTextMessage.text;
  if (message.imageMessage?.caption) return message.imageMessage.caption;
  if (message.videoMessage?.caption) return message.videoMessage.caption;
  if (message.buttonsResponseMessage?.selectedDisplayText) {
    return message.buttonsResponseMessage.selectedDisplayText;
  }
  if (message.listResponseMessage?.title) {
    return message.listResponseMessage.title;
  }
  if (message.ephemeralMessage?.message) {
    return extractTextFromMessage(message.ephemeralMessage.message);
  }
  if (message.viewOnceMessage?.message) {
    return extractTextFromMessage(message.viewOnceMessage.message);
  }
  return '';
}

async function connectSocket() {
  if (isInitializing) return;
  isInitializing = true;

  try {
    const baileys = await import('@whiskeysockets/baileys');
    const makeWASocket = baileys.makeWASocket || baileys.default;
    const { DisconnectReason, fetchLatestBaileysVersion, Browsers } = baileys;

    let version;
    try {
      const latest = await fetchLatestBaileysVersion();
      version = latest.version;
      logger.info(`Baileys using WhatsApp Web version: ${version.join('.')}`);
    } catch (verErr) {
      logger.warn(`Could not fetch latest Baileys WA version, using bundled default: ${verErr.message}`);
    }

    const { state, saveCreds } = await usePostgresAuthState(baileys);
    if (state?.creds?.me?.id) {
      connectedPhone = extractPhoneFromJid(state.creds.me.id);
    }

    const socketOptions = {
      auth: state,
      logger: pino({ level: process.env.BAILEYS_LOG_LEVEL || 'silent' }),
      browser: Browsers.ubuntu('OnTime Bot'),
      syncFullHistory: false,
      markOnlineOnConnect: false,
      connectTimeoutMs: 60000,
      defaultQueryTimeoutMs: 60000,
      keepAliveIntervalMs: 25000,
    };
    if (version) socketOptions.version = version;

    const newSock = makeWASocket(socketOptions);
    sock = newSock;

    newSock.ev.on('creds.update', async () => {
      try {
        if (state?.creds?.me?.id) {
          connectedPhone = extractPhoneFromJid(state.creds.me.id);
        }
        await saveCreds();
      } catch (err) {
        logger.error(`Failed saving Baileys creds: ${err.message}`);
      }
    });

    newSock.ev.on('connection.update', async (update) => {
      const { connection, lastDisconnect, qr } = update;

      if (qr) {
        latestQr = qr;
        isReady = false;
        logger.info('='.repeat(50));
        logger.info('BAILEYS WHATSAPP QR CODE RECEIVED — Open /qr to scan');
        logger.info('='.repeat(50));
        if (process.env.NODE_ENV !== 'production') {
          qrcodeTerminal.generate(qr, { small: true });
        }
      }

      if (connection === 'open') {
        isReady = true;
        latestQr = null;
        reconnectAttempts = 0;
        connectedPhone = extractPhoneFromJid(newSock.user?.id || state?.creds?.me?.id) || connectedPhone;
        logger.info(`Baileys WhatsApp client is connected and ready${connectedPhone ? ` (phone: ${connectedPhone})` : ''}`);
      }

      if (connection === 'close') {
        isReady = false;
        const statusCode =
          lastDisconnect?.error?.output?.statusCode ||
          lastDisconnect?.error?.statusCode;
        const reason = lastDisconnect?.error?.message || `code ${statusCode}`;
        logger.warn(`Baileys WhatsApp connection closed: ${reason}`);

        const isLoggedOut =
          statusCode === DisconnectReason.loggedOut ||
          statusCode === 401;

        if (isLoggedOut) {
          logger.warn('Baileys session logged out — clearing stored auth state and generating fresh QR');
          sock = null;
          latestQr = null;
          try {
            await clearPostgresAuthState();
          } catch (_) {}
          scheduleReconnect(2000);
        } else {
          // Transient disconnect / restartRequired (515) / network hiccup
          const delayMs = Math.min(30000, 1500 * Math.pow(2, reconnectAttempts));
          reconnectAttempts++;
          logger.info(`Reconnecting Baileys in ${delayMs}ms (attempt ${reconnectAttempts})...`);
          scheduleReconnect(delayMs);
        }
      }
    });

    newSock.ev.on('messages.upsert', async ({ messages, type }) => {
      if (type !== 'notify') return;

      for (const msg of messages) {
        try {
          if (!msg.message || msg.key.fromMe) continue;

          const remoteJid = msg.key.remoteJid || '';
          // Ignore groups, status broadcasts, newsletters
          if (
            !remoteJid ||
            remoteJid === 'status@broadcast' ||
            remoteJid.endsWith('@g.us') ||
            remoteJid.endsWith('@newsletter')
          ) {
            continue;
          }

          const body = extractTextFromMessage(msg.message).trim();
          if (!body) continue;

          // Prefer phone JID (remoteJidAlt when remoteJid is @lid in Baileys v7)
          const phoneSourceJid =
            remoteJid.endsWith('@lid') && msg.key.remoteJidAlt
              ? msg.key.remoteJidAlt
              : remoteJid;

          const phone = normalizePhone(phoneSourceJid);
          pendingReplies.set(phone, remoteJid);

          logger.info(`Baileys incoming message from ${phone} (jid: ${remoteJid}): ${body}`);

          messageEmitter.emit('incoming', {
            from: phone,
            body,
            timestamp: new Date().toISOString(),
          });

          if (messageHandler) {
            await messageHandler(phone, body);
          }
        } catch (err) {
          logger.error(`Error handling Baileys message: ${err.message}`, { stack: err.stack });
        }
      }
    });
  } catch (err) {
    logger.error(`Failed to initialize Baileys client: ${err.message}`, { stack: err.stack });
    scheduleReconnect(5000);
  } finally {
    isInitializing = false;
  }
}

function scheduleReconnect(delayMs) {
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectSocket();
  }, delayMs);
}

function initialize(onMessageReceived) {
  messageHandler = onMessageReceived;
  if (sock || isInitializing) {
    logger.warn('Baileys client already initialized or initializing');
    return;
  }
  logger.info('Starting lightweight Baileys WhatsApp client...');
  connectSocket();
}

async function sendMessage(to, body) {
  const toFormatted = to.startsWith('whatsapp:') ? to.replace('whatsapp:', '') : to;

  // Always emit for the web simulator
  messageEmitter.emit('outgoing', {
    to: toFormatted,
    body,
    timestamp: new Date().toISOString(),
  });

  if (!sock || !isReady) {
    logger.warn(`[BAILEYS NOT READY] Message to ${toFormatted}: ${body}`);
    return null;
  }

  try {
    const storedJid = pendingReplies.get(toFormatted);
    let jid;
    if (storedJid) {
      jid = storedJid;
    } else if (toFormatted.includes('@')) {
      jid = toFormatted;
    } else {
      jid = `${toFormatted.replace(/[^\d]/g, '')}@s.whatsapp.net`;
    }

    const result = await sock.sendMessage(jid, { text: body });
    logger.info(`Baileys message sent to ${toFormatted} (jid: ${jid})`);
    return result;
  } catch (err) {
    logger.error(`Failed to send Baileys message to ${toFormatted}: ${err.message}`);
    throw err;
  }
}

function getStatus() {
  return {
    initialized: !!sock || isInitializing,
    ready: isReady,
  };
}

function getLatestQr() {
  return latestQr;
}

function getConnectedPhone() {
  return extractPhoneFromJid(sock?.user?.id) || connectedPhone || null;
}

async function destroy({ clearAuth = false } = {}) {
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (sock) {
    try {
      sock.ev.removeAllListeners();
      sock.end(new Error('Manual reset'));
    } catch (_) {}
    sock = null;
  }
  isReady = false;
  latestQr = null;
  isInitializing = false;
  if (clearAuth) {
    await clearPostgresAuthState();
  }
  logger.info('Baileys WhatsApp client destroyed');
}

module.exports = {
  initialize,
  sendMessage,
  getStatus,
  getLatestQr,
  getConnectedPhone,
  destroy,
};
