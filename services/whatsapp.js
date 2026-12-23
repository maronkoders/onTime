/**
 * WhatsApp Service Provider Factory
 * Automatically switches between Baileys (recommended lightweight provider),
 * Twilio, and legacy WhatsApp Web (Puppeteer) based on WHATSAPP_PROVIDER env var.
 */

const provider = require('../config/whatsappProvider');
const logger = require('../utils/logger');

let activeService = null;

function getProviderService() {
  if (activeService) return activeService;

  if (provider.isBaileys) {
    activeService = require('./whatsappBaileys');
  } else if (provider.isWhatsAppWeb) {
    activeService = require('./whatsappWeb');
  } else {
    activeService = require('./whatsappTwilio');
  }
  return activeService;
}

/**
 * Send a WhatsApp message using the configured provider
 */
async function sendMessage(to, body) {
  return getProviderService().sendMessage(to, body);
}

/**
 * Send an image with caption (falls back to text message if provider doesn't support media)
 */
async function sendImage(to, buffer, caption = '', mimetype = 'image/jpeg') {
  const svc = getProviderService();
  if (typeof svc.sendImage === 'function') {
    return svc.sendImage(to, buffer, caption, mimetype);
  }
  return svc.sendMessage(to, caption);
}

/**
 * Send a document with caption (falls back to text message if provider doesn't support media)
 */
async function sendDocument(to, buffer, fileName = 'proof_of_payment.pdf', caption = '', mimetype = 'application/pdf') {
  const svc = getProviderService();
  if (typeof svc.sendDocument === 'function') {
    return svc.sendDocument(to, buffer, fileName, caption, mimetype);
  }
  return svc.sendMessage(to, caption);
}

/**
 * Initialize the WhatsApp provider (for Baileys and WhatsApp Web)
 */
function initialize(onMessageReceived) {
  if (provider.isBaileys) {
    logger.info('Initializing lightweight Baileys WhatsApp provider...');
    getProviderService().initialize(onMessageReceived);
  } else if (provider.isWhatsAppWeb) {
    logger.info('Initializing WhatsApp Web provider...');
    getProviderService().initialize(onMessageReceived);
  } else {
    logger.info('Using Twilio provider (no initialization needed)');
  }
}

/**
 * Get provider status
 */
function getStatus() {
  if (provider.isBaileys || provider.isWhatsAppWeb) {
    return {
      provider: provider.provider,
      ...getProviderService().getStatus(),
    };
  }
  return {
    provider: 'twilio',
    ready: true,
  };
}

/**
 * Get the latest QR code string (if awaiting scan)
 */
function getLatestQr() {
  if (provider.isBaileys || provider.isWhatsAppWeb) {
    return getProviderService().getLatestQr();
  }
  return null;
}

/**
 * Get the connected bot phone number (E.164), if available from the active provider
 */
function getConnectedPhone() {
  if (provider.isBaileys) {
    const svc = getProviderService();
    return typeof svc.getConnectedPhone === 'function' ? svc.getConnectedPhone() : null;
  }
  return process.env.BOT_PHONE_NUMBER || process.env.TWILIO_WHATSAPP_NUMBER || null;
}

/**
 * Destroy session (and clear stored credentials) to force a fresh QR code
 */
async function resetSession(onMessageReceived) {
  const svc = getProviderService();
  if (provider.isBaileys) {
    await svc.destroy({ clearAuth: true });
    svc.initialize(onMessageReceived);
  } else if (provider.isWhatsAppWeb) {
    await svc.destroy();
    svc.initialize(onMessageReceived);
  }
}

module.exports = {
  sendMessage,
  sendImage,
  sendDocument,
  initialize,
  getStatus,
  getLatestQr,
  getConnectedPhone,
  resetSession,
  provider,
};
