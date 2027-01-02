const cron = require('node-cron');
const subscriptionModel = require('../models/subscription');
const subscriptionFeeModel = require('../models/subscriptionFee');
const { sendMessage } = require('../services/whatsapp');
const logger = require('../utils/logger');

function calculateDaysRemaining(expiryDate, now = new Date()) {
  const diffMs = new Date(expiryDate) - now;
  return Math.ceil(diffMs / (1000 * 60 * 60 * 24));
}

async function runExpiryReminderCheck({ daysBeforeExpiry = 7, now = new Date() } = {}) {
  logger.info('Running expiry reminder job...');

  try {
    if (typeof subscriptionModel.reconcileWithTenants === 'function') {
      try {
        const reconciled = await subscriptionModel.reconcileWithTenants();
        if (reconciled > 0) {
          logger.info(`Reconciled ${reconciled} subscription record(s) with tenant expiry dates`);
        }
      } catch (syncErr) {
        logger.warn(`Subscription reconciliation warning: ${syncErr.message}`);
      }
    }

    // Get all subscriptions expiring within the configured window (authoritative from tenants)
    const expiringSubs = await subscriptionModel.getExpiringSubscriptions(daysBeforeExpiry);

    logger.info(`Found ${expiringSubs.length} subscriptions expiring within ${daysBeforeExpiry} days`);

    let sentCount = 0;
    for (const sub of expiringSubs) {
      try {
        const daysRemaining = calculateDaysRemaining(sub.expiry_date, now);
        if (daysRemaining <= 0 || daysRemaining > daysBeforeExpiry) {
          continue;
        }

        // Send reminder message to salon owner
        const plansText = await subscriptionFeeModel.formatPlansForWhatsApp();
        const reminderMessage = buildReminderMessage(sub, daysRemaining, plansText);

        await sendMessage(sub.owner_phone, reminderMessage);

        // Mark reminder as sent (and keep subscriptions row synced if needed)
        await subscriptionModel.markReminderSent(sub.id, {
          tenantId: sub.tenant_id,
          expiryDate: sub.expiry_date,
          subscriptionStatus: sub.subscription_status,
        });

        sentCount++;
        logger.info(`Sent expiry reminder to ${sub.tenant_name} (${sub.owner_phone}) - ${daysRemaining} days remaining`);
      } catch (err) {
        logger.error(`Failed to send reminder for subscription ${sub.id || `tenant:${sub.tenant_id}`}: ${err.message}`);
      }
    }

    return sentCount;
  } catch (err) {
    logger.error(`Expiry reminder job failed: ${err.message}`);
    return 0;
  }
}

// Run daily at 9 AM Harare time
function startExpiryReminderJob() {
  // Reconcile any drifted subscription records shortly after startup (non-blocking)
  if (typeof subscriptionModel.reconcileWithTenants === 'function') {
    subscriptionModel.reconcileWithTenants()
      .then((count) => {
        if (count > 0) {
          logger.info(`Startup reconciliation synced ${count} subscription record(s) with tenant expiry dates`);
        }
      })
      .catch((err) => logger.warn(`Startup subscription reconciliation skipped: ${err.message}`));
  }

  cron.schedule('0 9 * * *', async () => {
    await runExpiryReminderCheck();
  }, {
    timezone: 'Africa/Harare'
  });

  logger.info('Expiry reminder cron job started - runs daily at 9:00 AM Harare time');
}

function buildReminderMessage(sub, daysRemaining, plansText) {
  const expiryDate = new Date(sub.expiry_date).toLocaleDateString('en-US', {
    weekday: 'long',
    year: 'numeric',
    month: 'long',
    day: 'numeric',
    timeZone: 'Africa/Harare',
  });

  const urgencyEmoji = daysRemaining <= 3 ? '🚨' : daysRemaining <= 7 ? '⏰' : '📅';
  const urgencyText = daysRemaining <= 3 ? 'URGENT' : 'Reminder';

  return `${urgencyEmoji} *Subscription ${urgencyText}*\n\n` +
    `Hi ${sub.tenant_name},\n\n` +
    `Your ${sub.subscription_status} subscription expires in *${daysRemaining} day${daysRemaining !== 1 ? 's' : ''}* on ${expiryDate}.\n\n` +
    `💡 *Don't lose your clients!*\n` +
    `Your booking link will stop accepting appointments after this date.\n\n` +
    `📦 *Renewal Options:*\n` +
    `${plansText}\n\n` +
    `💳 *Payment Methods:*\n` +
    `• Innbucks / Ecocash: *0775635191*\n` +
    `  (Brian H Thomas)\n\n` +
    `✅ *To renew:*\n` +
    `1️⃣ Make payment using above details\n` +
    `2️⃣ Reply with: *PAID <amount> <method>*\n` +
    `   Example: *PAID 10 ecocash*\n\n` +
    `Thank you for using OnTime! 🎉`;
}

module.exports = {
  startExpiryReminderJob,
  runExpiryReminderCheck,
  buildReminderMessage,
  calculateDaysRemaining,
};
