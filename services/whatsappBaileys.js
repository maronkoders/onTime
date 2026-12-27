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

function isLidJid(jid) {
  return typeof jid === 'string' && jid.endsWith('@lid');
}

function isPnJid(jid) {
  return typeof jid === 'string' && (
    jid.endsWith('@s.whatsapp.net') ||
    jid.endsWith('@c.us') ||
    jid.endsWith('@hosted')
  );
}

async function resolveInboundPhone(msg) {
  const remoteJid = msg?.key?.remoteJid || '';
  const remoteJidAlt = msg?.key?.remoteJidAlt || '';

  if (isPnJid(remoteJid)) {
    return extractPhoneFromJid(remoteJid);
  }

  if (isPnJid(remoteJidAlt)) {
    return extractPhoneFromJid(remoteJidAlt);
  }

  if (isLidJid(remoteJid)) {
    try {
      const lidMapping = sock?.signalRepository?.lidMapping;
      const pnJid = lidMapping?.getPNForLID
        ? await lidMapping.getPNForLID(remoteJid)
        : null;
      if (pnJid) {
        return extractPhoneFromJid(pnJid);
      }
    } catch (err) {
      logger.warn(`Failed resolving LID ${remoteJid} to phone number: ${err.message}`);
    }
  }

  return extractPhoneFromJid(remoteJid);
}

// Map normalized phone (+263...) -> original JID (@s.whatsapp.net or @lid) for accurate replies
const pendingReplies = new Map();

const MAX_MEDIA_BYTES = 10 * 1024 * 1024; // 10 MB safety cap

function unwrapMessage(message) {
  if (!message) return null;
  if (message.ephemeralMessage?.message) return unwrapMessage(message.ephemeralMessage.message);
  if (message.viewOnceMessage?.message) return unwrapMessage(message.viewOnceMessage.message);
  if (message.viewOnceMessageV2?.message) return unwrapMessage(message.viewOnceMessageV2.message);
  return message;
}

function extractTextFromMessage(message) {
  const inner = unwrapMessage(message);
  if (!inner) return '';
  if (inner.conversation) return inner.conversation;
  if (inner.extendedTextMessage?.text) return inner.extendedTextMessage.text;
  if (inner.imageMessage?.caption) return inner.imageMessage.caption;
  if (inner.videoMessage?.caption) return inner.videoMessage.caption;
  if (inner.documentMessage?.caption) return inner.documentMessage.caption;
  if (inner.buttonsResponseMessage?.selectedDisplayText) {
    return inner.buttonsResponseMessage.selectedDisplayText;
  }
  if (inner.listResponseMessage?.title) {
    return inner.listResponseMessage.title;
  }
  return '';
}

function extractLocationMeta(message) {
  const inner = unwrapMessage(message);
  if (!inner) return null;
  const loc = inner.locationMessage || inner.liveLocationMessage;
  if (!loc) return null;
  const lat = Number(loc.degreesLatitude);
  const lng = Number(loc.degreesLongitude);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return {
    type: 'location',
    latitude: lat,
    longitude: lng,
    name: loc.name || null,
    address: loc.address || null,
  };
}

function extractMediaMeta(message) {
  const inner = unwrapMessage(message);
  if (!inner) return null;
  if (inner.imageMessage) {
    return {
      type: 'image',
      mimetype: inner.imageMessage.mimetype || 'image/jpeg',
      fileLength: Number(inner.imageMessage.fileLength || 0),
      fileName: 'proof_of_payment.jpg',
    };
  }
  if (inner.documentMessage) {
    const mime = inner.documentMessage.mimetype || 'application/octet-stream';
    if (mime.startsWith('image/') || mime === 'application/pdf') {
      return {
        type: mime.startsWith('image/') ? 'image' : 'document',
        mimetype: mime,
        fileLength: Number(inner.documentMessage.fileLength || 0),
        fileName: inner.documentMessage.fileName || 'proof_of_payment.pdf',
      };
    }
  }
  return null;
}

async function connectSocket() {
  if (isInitializing) return;
  isInitializing = true;

  try {
    const baileys = await import('@whiskeysockets/baileys');
    const makeWASocket = baileys.makeWASocket || baileys.default;
    const { DisconnectReason, fetchLatestBaileysVersion, Browsers, downloadMediaMessage } = baileys;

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
          const locationMeta = extractLocationMeta(msg.message);
          const mediaMeta = locationMeta ? null : extractMediaMeta(msg.message);
          if (!body && !mediaMeta && !locationMeta) continue;

          const phone = await resolveInboundPhone(msg);
          if (!phone) {
            logger.warn(`Skipping Baileys message with unresolvable sender JID: ${remoteJid}`);
            continue;
          }
          const remoteJidAlt = msg.key.remoteJidAlt || '';
          pendingReplies.set(phone, remoteJid);
          const phoneAliases = [...new Set(
            [remoteJid, remoteJidAlt]
              .map(extractPhoneFromJid)
              .filter(Boolean)
              .filter(alias => alias !== phone)
          )];

          let media = locationMeta || null;
          if (mediaMeta) {
            if (mediaMeta.fileLength > MAX_MEDIA_BYTES) {
              logger.warn(`Skipping oversized media from ${phone}: ${mediaMeta.fileLength} bytes`);
              media = { ...mediaMeta, buffer: null, oversized: true, caption: body };
            } else {
              try {
                const buffer = await downloadMediaMessage(
                  msg,
                  'buffer',
                  {},
                  {
                    logger: pino({ level: 'silent' }),
                    reuploadRequest: newSock.updateMediaMessage,
                  }
                );
                media = { ...mediaMeta, buffer, caption: body };
              } catch (dlErr) {
                logger.error(`Failed downloading Baileys media from ${phone}: ${dlErr.message}`);
                media = { ...mediaMeta, buffer: null, downloadError: true, caption: body };
              }
            }
          }

          logger.info(
            `Baileys incoming ${media ? `[${media.type}] ` : ''}message from ${phone} ` +
            `(jid: ${remoteJid}${remoteJidAlt ? `, alt: ${remoteJidAlt}` : ''}, mode: ${msg.key.addressingMode || 'unknown'}): ${body || '[media]'}`
          );

          messageEmitter.emit('incoming', {
            from: phone,
            body: body || (media ? `[${media.type} attached]` : ''),
            timestamp: new Date().toISOString(),
          });

          if (messageHandler) {
            await messageHandler(phone, body, media, phoneAliases);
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

function resolveTargetJid(toFormatted) {
  const storedJid = pendingReplies.get(toFormatted);
  if (storedJid) return storedJid;
  if (toFormatted.includes('@')) return toFormatted;
  return `${toFormatted.replace(/[^\d]/g, '')}@s.whatsapp.net`;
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
    const jid = resolveTargetJid(toFormatted);
    const result = await sock.sendMessage(jid, { text: body });
    logger.info(`Baileys message sent to ${toFormatted} (jid: ${jid})`);
    return result;
  } catch (err) {
    logger.error(`Failed to send Baileys message to ${toFormatted}: ${err.message}`);
    throw err;
  }
}

async function sendImage(to, buffer, caption = '', mimetype = 'image/jpeg') {
  const toFormatted = to.startsWith('whatsapp:') ? to.replace('whatsapp:', '') : to;

  messageEmitter.emit('outgoing', {
    to: toFormatted,
    body: caption ? `[Image] ${caption}` : '[Image]',
    timestamp: new Date().toISOString(),
  });

  if (!sock || !isReady) {
    logger.warn(`[BAILEYS NOT READY] Image to ${toFormatted}: ${caption}`);
    return null;
  }

  if (!buffer) {
    return sendMessage(to, caption);
  }

  try {
    const jid = resolveTargetJid(toFormatted);
    const result = await sock.sendMessage(jid, { image: buffer, caption, mimetype });
    logger.info(`Baileys image sent to ${toFormatted} (jid: ${jid})`);
    return result;
  } catch (err) {
    logger.error(`Failed to send Baileys image to ${toFormatted}: ${err.message}`);
    return sendMessage(to, caption);
  }
}

async function sendDocument(to, buffer, fileName = 'proof_of_payment.pdf', caption = '', mimetype = 'application/pdf') {
  const toFormatted = to.startsWith('whatsapp:') ? to.replace('whatsapp:', '') : to;

  messageEmitter.emit('outgoing', {
    to: toFormatted,
    body: caption ? `[Document: ${fileName}] ${caption}` : `[Document: ${fileName}]`,
    timestamp: new Date().toISOString(),
  });

  if (!sock || !isReady) {
    logger.warn(`[BAILEYS NOT READY] Document to ${toFormatted}: ${fileName}`);
    return null;
  }

  if (!buffer) {
    return sendMessage(to, caption);
  }

  try {
    const jid = resolveTargetJid(toFormatted);
    const result = await sock.sendMessage(jid, { document: buffer, fileName, caption, mimetype });
    logger.info(`Baileys document sent to ${toFormatted} (jid: ${jid})`);
    return result;
  } catch (err) {
    logger.error(`Failed to send Baileys document to ${toFormatted}: ${err.message}`);
    return sendMessage(to, caption);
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
  sendImage,
  sendDocument,
  getStatus,
  getLatestQr,
  getConnectedPhone,
  destroy,
};
