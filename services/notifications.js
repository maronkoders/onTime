const cron = require('node-cron');
const tenantModel = require('../models/tenant');
const appointmentModel = require('../models/appointment');
const { sendMessage } = require('./whatsapp');
const { formatEmojiNumber } = require('../utils/helpers');
const { todayHarare, toHarareTime, formatTime, formatDateLong, HARARE_OFFSET_HOURS } = require('../utils/time');
const logger = require('../utils/logger');

function startDailyNotifications() {
  // Owner daily schedule: 05:00 Harare time (Africa/Harare, UTC+2).
  // The explicit timezone makes this independent of the server's clock/TZ (Render runs in UTC).
  cron.schedule('0 5 * * *', async () => {
    logger.info('Running daily owner schedule notifications (05:00 Africa/Harare)...');
    await sendDailySchedules();
  }, {
    timezone: 'Africa/Harare',
  });

  // Client day-before reminders stay at 12:00 Harare time so clients are not messaged at dawn.
  cron.schedule('0 12 * * *', async () => {
    logger.info('Running client appointment reminders (12:00 Africa/Harare)...');
    await sendClientReminders();
  }, {
    timezone: 'Africa/Harare',
  });

  logger.info('Daily notification cron jobs scheduled (owner schedule 05:00, client reminders 12:00 Africa/Harare)');
}

async function sendDailySchedules() {
  try {
    const tenants = await tenantModel.getAll();

    for (const tenant of tenants) {
      try {
        // Get today's date in Harare time, then convert to UTC for query
        const harareDateStr = todayHarare();

        // Convert Harare midnight to UTC for query
        const utcDate = new Date(`${harareDateStr}T00:00:00Z`);
        utcDate.setUTCHours(utcDate.getUTCHours() - HARARE_OFFSET_HOURS);
        const utcDateStr = utcDate.toISOString().split('T')[0];

        // Query for Harare "today" may span two UTC dates
        let appointments = await appointmentModel.findByTenantAndDate(tenant.id, utcDateStr);

        const nextUtcDate = new Date(utcDate);
        nextUtcDate.setUTCDate(nextUtcDate.getUTCDate() + 1);
        const nextUtcDateStr = nextUtcDate.toISOString().split('T')[0];
        if (nextUtcDateStr !== utcDateStr) {
          const moreAppts = await appointmentModel.findByTenantAndDate(tenant.id, nextUtcDateStr);
          appointments = appointments.concat(moreAppts);
        }

        // Filter to only those in the Harare "today" window
        const harareStart = new Date(`${harareDateStr}T00:00:00Z`);
        harareStart.setUTCHours(harareStart.getUTCHours() - HARARE_OFFSET_HOURS);
        const harareEnd = new Date(harareStart);
        harareEnd.setUTCDate(harareEnd.getUTCDate() + 1);

        appointments = appointments.filter((a) => {
          const st = new Date(a.start_time).getTime();
          return st >= harareStart.getTime() && st < harareEnd.getTime();
        });

        appointments.sort(
          (a, b) => new Date(a.start_time).getTime() - new Date(b.start_time).getTime()
        );

        let message;
        if (appointments.length === 0) {
          message = `📋 *${tenant.name}* - Daily Schedule\n\nNo appointments scheduled for today.\n\nShare your booking link with clients to get more bookings!`;
        } else {
          const lines = appointments.map((a, i) => {
            const hTime = toHarareTime(a.start_time);
            const time = formatTime(hTime);
            return `${formatEmojiNumber(i + 1)} ${time} - ${a.service_name || 'Service'} (${a.client_name})`;
          });
          message = `📋 *${tenant.name}* - Today's Appointments\n\n${lines.join('\n')}\n\nTotal: ${appointments.length} appointment(s)`;
        }

        await sendMessage(tenant.owner_phone, message);
        logger.info(`Daily notification sent to ${tenant.name} (${tenant.owner_phone})`);
      } catch (err) {
        logger.error(`Failed to send daily notification to tenant ${tenant.id}: ${err.message}`);
      }
    }
  } catch (err) {
    logger.error(`Failed to run daily notifications: ${err.message}`);
  }
}

async function sendClientReminders() {
  try {
    const todayStr = todayHarare();
    const todayDate = new Date(todayStr + 'T12:00:00Z');
    todayDate.setUTCDate(todayDate.getUTCDate() + 1);
    const tomorrowStr = todayDate.toISOString().split('T')[0];

    logger.info(`Running client reminders for date ${tomorrowStr}...`);

    const appointments = await appointmentModel.findConfirmedAppointmentsForDate(tomorrowStr);
    logger.info(`Found ${appointments.length} confirmed appointments for client reminders on ${tomorrowStr}`);

    for (const appt of appointments) {
      if (appt.send_customer_reminders !== false) {
        try {
          const hTime = toHarareTime(appt.start_time);
          const timeStr = formatTime(hTime);
          const formattedDate = formatDateLong(tomorrowStr);

          const clientPhone = appt.client_phone;
          const clientName = appt.client_name;
          const serviceName = appt.service_name || 'Service';
          const salonName = appt.salon_name;
          const location = appt.salon_location ? `\n📍 Location: *${appt.salon_location}*` : '';

          const message = `⏰ *Appointment Reminder*\n\n` +
            `Hello *${clientName}*! 👋\n` +
            `This is a friendly reminder that you have an upcoming appointment tomorrow at *${salonName}*:\n\n` +
            `💇 Service: *${serviceName}*\n` +
            `📅 Date: *${formattedDate}*\n` +
            `🕐 Time: *${timeStr}*` +
            location + `\n\n` +
            `We look forward to seeing you! If you need to cancel or view your appointment details, reply with *HELP* or *1* (My appointment) anytime. 🎉`;

          await sendMessage(clientPhone, message);
          logger.info(`Client reminder sent to ${clientName} (${clientPhone}) for appointment #${appt.id}`);
        } catch (err) {
          logger.error(`Failed to send reminder for appointment #${appt.id} to client: ${err.message}`);
        }
      } else {
        logger.info(`Skipped reminder for appointment #${appt.id}: tenant ${appt.tenant_id} has customer reminders disabled`);
      }
    }
  } catch (err) {
    logger.error(`Failed to run client reminders: ${err.message}`);
  }
}

// Track whether any pending_payment holds exist in memory so Neon Postgres can sleep when idle
let hasPendingPaymentHolds = false;

function trackPendingPaymentHold() {
  hasPendingPaymentHolds = true;
}

async function processExpiredPendingPayments() {
  try {
    const expired = await appointmentModel.expireStalePendingPayments();
    for (const appt of expired) {
      try {
        const hTime = toHarareTime(appt.start_time);
        const dateStr = hTime.toISOString().split('T')[0];
        const timeStr = formatTime(hTime);
        await sendMessage(
          appt.client_phone,
          `⏳ *Booking Hold Expired*\n\n` +
          `Hi *${appt.client_name}*, your reservation for *${appt.service_name}* at *${appt.salon_name}* on *${formatDateLong(dateStr)}* at *${timeStr}* has expired because Proof of Payment was not received in time.\n\n` +
          `The time slot has been released. If you'd still like to book, simply tap the salon's booking link to choose a new slot! 💕`
        );
        logger.info(`Expired unpaid booking hold #${appt.id} for ${appt.client_phone}`);
      } catch (notifyErr) {
        logger.error(`Failed notifying client of expired hold #${appt.id}: ${notifyErr.message}`);
      }
    }

    const remaining = await appointmentModel.countActivePendingPayments();
    hasPendingPaymentHolds = remaining > 0;
  } catch (err) {
    logger.error(`Pending payment expiry sweep failed: ${err.message}`);
  }
}

function startPendingPaymentExpiryJob() {
  // Check once shortly after boot to catch any holds created before a restart
  setTimeout(async () => {
    try {
      const count = await appointmentModel.countActivePendingPayments();
      hasPendingPaymentHolds = count > 0;
      if (hasPendingPaymentHolds) {
        await processExpiredPendingPayments();
      }
    } catch (err) {
      logger.warn(`Initial pending-payment check skipped: ${err.message}`);
    }
  }, 10000).unref();

  // Check every 5 minutes, querying DB ONLY if pending holds are active
  cron.schedule('*/5 * * * *', async () => {
    if (!hasPendingPaymentHolds) return;
    await processExpiredPendingPayments();
  });

  logger.info('Pending payment expiry monitor started (idle-DB friendly)');
}

module.exports = {
  startDailyNotifications,
  startPendingPaymentExpiryJob,
  trackPendingPaymentHold,
  processExpiredPendingPayments,
  sendDailySchedules,
  sendClientReminders,
};
