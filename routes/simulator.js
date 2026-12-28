const express = require('express');
const path = require('path');
const messageEmitter = require('../services/messageEmitter');
const sessionService = require('../services/session');
const { normalizePhone } = require('../utils/helpers');
const logger = require('../utils/logger');

const router = express.Router();

// Serve the simulator UI
router.get('/', (req, res) => {
  res.sendFile(path.join(__dirname, '..', 'public', 'simulator.html'));
});

// Clear the active WhatsApp user session for a phone number (staging/dev testing helper)
router.post('/session/clear', express.json(), async (req, res) => {
  const { phone } = req.body || {};
  if (!phone || !String(phone).trim()) {
    return res.status(400).json({ error: 'phone is required' });
  }
  try {
    const normalizedPhone = normalizePhone(String(phone).trim());
    await sessionService.clearSession(normalizedPhone);
    logger.info(`Simulator session cleared for ${normalizedPhone}`);
    return res.json({ ok: true, phone: normalizedPhone });
  } catch (err) {
    logger.error(`Failed clearing simulator session: ${err.message}`);
    return res.status(500).json({ error: err.message });
  }
});

// SSE endpoint — streams outgoing bot messages (including simulated POP images) to the web UI
router.get('/events', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });

  const onMessage = (data) => {
    res.write(`data: ${JSON.stringify(data)}\n\n`);
  };

  messageEmitter.on('outgoing', onMessage);

  req.on('close', () => {
    messageEmitter.off('outgoing', onMessage);
  });
});

// Recent server/simulator logs (JSON, gated behind Super Admin in server.js)
router.get('/logs', (req, res) => {
  const level = req.query.level || 'all';
  const limit = parseInt(req.query.limit, 10) || 100;
  const logs = logger.getRecentLogs({ level, limit });
  const counts = logger.getLogCounts();
  res.json({ logs, ...counts });
});

// Clear in-memory log buffer before a fresh test run
router.post('/logs/clear', (req, res) => {
  logger.clearLogs();
  res.json({ ok: true });
});

// SSE endpoint — streams live server logs (info/warn/error) to the simulator UI
router.get('/log-events', (req, res) => {
  res.writeHead(200, {
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache',
    Connection: 'keep-alive',
  });

  const onLog = (entry) => {
    res.write(`data: ${JSON.stringify(entry)}\n\n`);
  };

  logger.logEmitter.on('log', onLog);

  req.on('close', () => {
    logger.logEmitter.off('log', onLog);
  });
});

// Receives text or image POP messages from the web UI and routes straight to webhook.routeMessage
router.post('/send', express.json({ limit: '12mb' }), async (req, res) => {
  const { phone, message, imageDataUrl, fileName } = req.body || {};
  const text = (message || '').trim();

  if (!phone || (!text && !imageDataUrl)) {
    return res.status(400).json({ error: 'phone and message (or image) are required' });
  }

  try {
    let media = null;
    if (imageDataUrl && typeof imageDataUrl === 'string') {
      const match = imageDataUrl.match(/^data:([^;]+);base64,(.+)$/);
      if (match) {
        const mimetype = match[1];
        const buffer = Buffer.from(match[2], 'base64');
        media = {
          type: mimetype.startsWith('image/') ? 'image' : 'document',
          mimetype,
          buffer,
          fileName: fileName || 'proof_of_payment.jpg',
          caption: text,
        };
      }
    }

    const { routeMessage } = require('../controllers/webhook');
    const normalizedPhone = normalizePhone(phone);
    logger.info(`Simulator incoming message from ${normalizedPhone}: ${text || '[media]'}`);
    await routeMessage(normalizedPhone, text, media);

    res.json({ ok: true });
  } catch (err) {
    logger.error(`Simulator error: ${err.message}`, { stack: err.stack });
    res.status(500).json({ error: err.message });
  }
});

module.exports = router;
