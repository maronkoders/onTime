/**
 * WhatsApp Provider Configuration
 * Switches between Baileys (lightweight WebSocket), Twilio, and WhatsApp Web (Puppeteer)
 *
 * Set WHATSAPP_PROVIDER=baileys, twilio, or whatsapp-web in .env
 */

const logger = require('../utils/logger');

const RAW_PROVIDER = (process.env.WHATSAPP_PROVIDER || 'baileys').trim().toLowerCase();

const VALID_PROVIDERS = ['baileys', 'twilio', 'whatsapp-web'];

if (!VALID_PROVIDERS.includes(RAW_PROVIDER)) {
  logger.warn(`Invalid WHATSAPP_PROVIDER: ${RAW_PROVIDER}. Falling back to 'baileys'`);
}

const provider = VALID_PROVIDERS.includes(RAW_PROVIDER) ? RAW_PROVIDER : 'baileys';

const config = {
  provider,
  isBaileys: provider === 'baileys',
  isTwilio: provider === 'twilio',
  isWhatsAppWeb: provider === 'whatsapp-web',
};

logger.info(`WhatsApp provider configured: ${config.provider}`);

module.exports = config;
