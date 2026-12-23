/**
 * Twilio WhatsApp Service
 * Original implementation using Twilio API
 */

const twilioClient = require('../config/twilio');
const logger = require('../utils/logger');
const { formatPhoneForWhatsApp } = require('../utils/helpers');
const messageEmitter = require('./messageEmitter');

const WHATSAPP_FROM = process.env.TWILIO_WHATSAPP_NUMBER
  ? `whatsapp:${process.env.TWILIO_WHATSAPP_NUMBER}`
  : null;

async function sendMessage(to, body) {
  const toFormatted = to.startsWith('whatsapp:') ? to : formatPhoneForWhatsApp(to);

  // Always emit for the web simulator
  messageEmitter.emit('outgoing', { to: toFormatted, body, timestamp: new Date().toISOString() });

  if (!twilioClient || !WHATSAPP_FROM) {
    logger.info(`[SIMULATOR] Message to ${toFormatted}: ${body}`);
    return null;
  }

  try {
    const message = await twilioClient.messages.create({
      from: WHATSAPP_FROM,
      to: toFormatted,
      body,
    });
    logger.info(`Twilio message sent to ${toFormatted}: SID ${message.sid}`);
    return message;
  } catch (err) {
    logger.error(`Failed to send Twilio message to ${toFormatted}: ${err.message}`);
    throw err;
  }
}

async function sendImage(to, buffer, caption = '', mimetype = 'image/jpeg') {
  const toFormatted = to.startsWith('whatsapp:') ? to : formatPhoneForWhatsApp(to);
  const imageDataUrl = buffer ? `data:${mimetype};base64,${buffer.toString('base64')}` : null;

  messageEmitter.emit('outgoing', {
    to: toFormatted,
    body: caption || '[Proof of Payment image]',
    imageDataUrl,
    timestamp: new Date().toISOString(),
  });

  if (!twilioClient || !WHATSAPP_FROM) {
    logger.info(`[SIMULATOR] Image to ${toFormatted}: ${caption}`);
    return null;
  }

  return sendMessage(to, caption || '[Proof of Payment image received]');
}

async function sendDocument(to, buffer, fileName = 'proof_of_payment.pdf', caption = '') {
  return sendMessage(to, caption || `[Proof of Payment document: ${fileName}]`);
}

module.exports = { sendMessage, sendImage, sendDocument };
