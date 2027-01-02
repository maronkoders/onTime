const tenantModel = require('../models/tenant');
const serviceModel = require('../models/service');
const subscriptionFeeModel = require('../models/subscriptionFee');
const appointmentModel = require('../models/appointment');
const clientModel = require('../models/client');
const systemSettingsModel = require('../models/systemSettings');
const sessionService = require('../services/session');
const scheduler = require('../services/scheduler');
const { sendMessage, sendImage, sendDocument } = require('../services/whatsapp');
const { trackPendingPaymentHold } = require('../services/notifications');
const {
  formatCurrency,
  formatEmojiNumber,
  formatInvalidOptionMessage,
  formatSalonName,
  formatServiceTable,
  generateBookingLink,
  extractBookingCode,
  buildWelcomeMessage,
} = require('../utils/helpers');
const {
  isValidDate,
  isDateInPast,
  getDayOfWeek,
  createUTCDateTime,
  formatDateTime,
  toHarareTime,
  formatTime,
  todayHarare,
  formatDateLong,
  MONTH_NAMES,
} = require('../utils/time');
const logger = require('../utils/logger');

async function handleClientMessage(phone, body, session) {
  const lowerBody = (body || '').toLowerCase().trim().replace(/[.!?,]+$/g, '').trim();

  // Global HELP precedence — never swallow "HELP" as a client name or invalid step input
  if (lowerBody === 'help' && (!session || session.state !== 'menu')) {
    const inFlowNote = session && session.state
      ? `\n\n_You are currently in a booking flow — type *BACK* for the previous step or *CANCEL* to exit._`
      : '';
    return sendMessage(
      phone,
      `📖 *OnTime Client Help*\n\n` +
      `👉 *Have a booking link?* Tap the link from your salon, hairdresser, or barber and *just press Send* without erasing the pre-filled message.\n` +
      `📅 *BOOK <CODE>* — Or manually type their 4-character booking ID (e.g. *BOOK 7K9P*)\n` +
      `📋 *My appointment* — View your upcoming bookings\n` +
      `🔄 *Reschedule* — Change an upcoming booking\n` +
      `❌ *Cancel <id>* — Cancel a booking` +
      inFlowNote
    );
  }

  // Check for "my appointment" command
  if (lowerBody === 'my appointment' || lowerBody === 'my appointments') {
    return showClientAppointments(phone);
  }

  // Check for client cancel command
  if (lowerBody.startsWith('cancel ')) {
    const idStr = body.substring('cancel'.length).trim();
    return cancelClientAppointment(phone, idStr);
  }

  // Check for reschedule command
  if (lowerBody === 'reschedule') {
    return startReschedule(phone);
  }

  // If in menu state (returning client), handle menu selection
  if (session && session.state === 'menu') {
    return handleReturningClientMenu(phone, body, session);
  }

  // If in reschedule flow
  if (session && session.state && session.state.startsWith('reschedule_')) {
    return handleRescheduleState(phone, body, session);
  }

  // If in a booking flow, handle the state
  if (session && session.state) {
    return handleClientState(phone, body, session);
  }

  // If no session and no recognized command, send a context-rich welcome message
  return sendMessage(phone, buildWelcomeMessage(process.env.BOT_PHONE_NUMBER));
}

async function startBooking(phone, bookingCode) {
  const tenant = await tenantModel.findByBookingCode(bookingCode);
  if (!tenant) {
    return sendMessage(
      phone,
      `❌ Sorry, no salon found with code "${bookingCode}".\n\n` +
      `💡 *Tip:* Tap the booking link from your salon, hairdresser, or barber again and *press Send without editing the pre-filled message*, or double-check their 4-character booking ID (e.g. *BOOK 7K9P*).`
    );
  }

  // Check if salon subscription is active
  const subscriptionStatus = tenantModel.getSubscriptionStatus(tenant);
  if (!subscriptionStatus.valid) {
    let message = `⛔ *Booking Unavailable*\n\n`;
    message += `Sorry, *${tenant.name}* is currently not accepting bookings.`;
    if (subscriptionStatus.reason === 'Account deactivated') {
      message += `\n\nThe salon account has been temporarily deactivated.`;
    } else if (subscriptionStatus.trialEnded) {
      message += `\n\n💡 *The salon's free trial has ended.*\n`;
      message += `To continue accepting bookings, the salon owner needs to upgrade.`;
    } else if (subscriptionStatus.subscriptionEnded) {
      message += `\n\n💡 *The salon's subscription has expired.*\n`;
      message += `Renewal is needed to restore booking services.`;
    }
    const plansText = await subscriptionFeeModel.formatPlansForWhatsApp();
    message += `\n\n📦 *Affordable Plans:*\n`;
    message += `${plansText}\n\n`;
    message += `💳 *Payment Methods:*\n`;
    message += `• Innbucks / Ecocash: *0775635191*\n`;
    message += `  (Brian H Thomas)\n\n`;
    message += `Please contact the salon owner directly or share this payment info with them to help them reactivate their booking system! 🙏`;
    return sendMessage(phone, message);
  }

  // Check if this phone is the salon owner
  if (phone === tenant.owner_phone) {
    return sendMessage(phone, `❌ You can't book an appointment at your own salon! Use *today* or *appointments* to manage your schedule.`);
  }

  const services = await serviceModel.findByTenant(tenant.id);
  if (services.length === 0) {
    return sendMessage(phone, `❌ *${tenant.name}* hasn't set up any services yet. Please try again later.`);
  }

  // Check if client already has an active or pending appointment at ANY salon
  const existingAppointment = await appointmentModel.findActiveBookingByClientPhone(phone);
  if (existingAppointment) {
    const hTime = toHarareTime(existingAppointment.start_time);
    const dateStr = hTime.toISOString().split('T')[0];
    const timeStr = formatTime(hTime);

    if (existingAppointment.status === 'pending_payment') {
      return sendMessage(
        phone,
        `⏳ *You already have a slot reserved awaiting payment!*\n\n` +
        `📋 *Reserved Booking (#${existingAppointment.id}):*\n` +
        `   💇 ${existingAppointment.service_name}\n` +
        `   🏪 ${existingAppointment.salon_name}\n` +
        `   📅 ${formatDateLong(dateStr)} at ${timeStr}\n` +
        `   💰 Deposit Required: *${formatCurrency(existingAppointment.deposit_amount || 0)}*\n\n` +
        `📸 Reply right here with your *Proof of Payment screenshot* (or paste your confirmation SMS) to confirm.\n` +
        `❌ Or type *CANCEL ${existingAppointment.id}* to release this slot and book a different one.`
      );
    }

    if (existingAppointment.status === 'pending_approval') {
      return sendMessage(
        phone,
        `🔍 *Your Proof of Payment is Under Review!*\n\n` +
        `📋 *Booking (#${existingAppointment.id}):*\n` +
        `   💇 ${existingAppointment.service_name}\n` +
        `   🏪 ${existingAppointment.salon_name}\n` +
        `   📅 ${formatDateLong(dateStr)} at ${timeStr}\n\n` +
        `*${existingAppointment.salon_name}* is currently verifying your deposit. You'll receive a confirmation message right here once approved!\n\n` +
        `❌ Type *CANCEL ${existingAppointment.id}* if you need to cancel.`
      );
    }

    let message = `❌ *You already have an upcoming appointment!*\n\n`;
    message += `📋 *Existing Appointment:*\n`;
    message += `   💇 ${existingAppointment.service_name}\n`;
    message += `   🏪 ${existingAppointment.salon_name}\n`;
    message += `   📅 ${formatDateLong(dateStr)} at ${timeStr}\n\n`;
    message += `You can only have one active appointment at a time.\n\n`;
    message += `*Options:*\n`;
    message += `1️⃣ *Reschedule* - Change your appointment date/time\n`;
    message += `2️⃣ *Cancel* - Cancel your current appointment\n`;
    message += `3️⃣ *My appointment* - View details\n\n`;
    message += `Type the *NUMBER* to select.`;

    // Set menu state so they can use the options
    await sessionService.setSession(phone, {
      role: 'client',
      state: 'menu',
      tenant_id: existingAppointment.tenant_id,
      context: {
        client_name: existingAppointment.client_name,
        returning_client: true,
        has_upcoming_appointment: true,
        upcoming_appointment: existingAppointment,
        menu_option_count: 3,
      },
    });

    return sendMessage(phone, message);
  }

  // Check if this is a returning client (has any appointments at this salon, past or future)
  const clientAppointments = await appointmentModel.findAllByClientPhone(phone);
  const previousAppointments = clientAppointments.filter(a => a.tenant_id === tenant.id);
  const isReturningClient = previousAppointments.length > 0;

  // Get client name from most recent appointment if returning
  const clientName = isReturningClient ? previousAppointments[0].client_name : null;

  if (isReturningClient && clientName) {
    // Returning client - welcome them back and skip name step
    const table = formatServiceTable(services);

    await sessionService.setSession(phone, {
      role: 'client',
      state: 'awaiting_service',
      tenant_id: tenant.id,
      context: {
        booking_code: bookingCode,
        salon_name: tenant.name,
        client_name: clientName,
        prev_state: 'awaiting_name',
      },
    });

    return sendMessage(
      phone,
      `👋 *Welcome back, ${clientName}!* 💇\n\nGreat to see you again at *${formatSalonName(tenant.name)}*!\n\nPlease choose a service:\n\n${table}\n\nType the *NUMBER* to select.\n_Type *BACK* to change your name_`
    );
  }

  // New client - start with name step
  await sessionService.setSession(phone, {
    role: 'client',
    state: 'awaiting_name',
    tenant_id: tenant.id,
    context: {
      booking_code: bookingCode,
      salon_name: tenant.name,
    },
  });

  return sendMessage(
    phone,
    `Welcome to *${formatSalonName(tenant.name)}*! 💇\n` +
    `📍 ${tenant.location || 'Location not set'}\n\n` +
    `Let's book your appointment in a few quick steps (name → service → date → time).\n` +
    `_(Type *BACK* anytime to edit a previous answer, or *CANCEL* to stop.)_\n\n` +
    `👉 What is your *name*?`
  );
}

async function handleClientState(phone, body, session) {
  const state = session.state;
  const lowerBody = (body || '').trim().toLowerCase().replace(/[.!?,]+$/g, '').trim();

  // Handle 'back' command to go to previous step
  if (lowerBody === 'back') {
    return handleGoBack(phone, session);
  }

  // Handle 'cancel' command to exit booking flow cleanly
  if (lowerBody === 'cancel') {
    await sessionService.clearSession(phone);
    return sendMessage(phone, '❌ Booking cancelled. You can tap the booking link anytime to start again.');
  }

  switch (state) {
    case 'awaiting_name':
      return handleName(phone, body, session);
    case 'awaiting_service':
      return handleServiceSelection(phone, body, session);
    case 'awaiting_date':
      return handleDateSelection(phone, body, session);
    case 'awaiting_time':
      return handleTimeSelection(phone, body, session);
    case 'awaiting_confirmation':
      return handleConfirmation(phone, body, session);
    default:
      await sessionService.clearSession(phone);
      return sendMessage(phone, 'Something went wrong. Please use the booking link to start again.');
  }
}

async function handleName(phone, body, session) {
  const name = body.trim();
  if (name.length < 2) {
    return sendMessage(phone, 'Please provide your name (at least 2 characters).');
  }

  const services = await serviceModel.findByTenant(session.tenant_id);
  if (services.length === 0) {
    await sessionService.clearSession(phone);
    return sendMessage(phone, 'Sorry, this salon has no services available right now.');
  }

  const table = formatServiceTable(services);

  await sessionService.updateSession(phone, {
    state: 'awaiting_service',
    context: {
      client_name: name,
      prev_state: 'awaiting_name',
    },
  });

  return sendMessage(
    phone,
    `Hi *${name}*! 👋\n\nPlease choose a service:\n\n${table}\n\nType the *NUMBER* to select.\n_Type *BACK* to change your name_`
  );
}

async function handleServiceSelection(phone, body, session) {
  const input = body.trim();
  const services = await serviceModel.findByTenant(session.tenant_id);

  let selectedService = null;
  const num = parseInt(input, 10);

  if (!isNaN(num) && num >= 1 && num <= services.length) {
    selectedService = services[num - 1];
  } else {
    // Try matching by name
    selectedService = services.find(
      (s) => s.name.toLowerCase() === input.toLowerCase()
    );
  }

  if (!selectedService) {
    return sendMessage(phone, formatInvalidOptionMessage(services.length));
  }

  // Build list of next 25 open days with available slots for the calendar picker
  const tenant = await tenantModel.findById(session.tenant_id);
  const { available, unavailable } = await buildDateOptions(
    tenant.working_hours,
    10,
    session.tenant_id,
    selectedService.duration_minutes
  );

  await sessionService.updateSession(phone, {
    state: 'awaiting_date',
    context: {
      ...session.context,
      selected_service_id: selectedService.id,
      selected_service_name: selectedService.name,
      selected_service_duration: selectedService.duration_minutes,
      selected_service_price: selectedService.price,
      date_options: available.map(d => d.dateStr),
      prev_state: 'awaiting_service',
    },
  });

  const calendar = formatDateCalendar(available, unavailable);

  return sendMessage(
    phone,
    `You selected: *${selectedService.name}* (${selectedService.duration_minutes} min, ${formatCurrency(selectedService.price)})\n\n📅 *Pick a date:*\n\n${calendar}\n\nType the *NUMBER* to select.\n_Type *BACK* to change your service_`
  );
}

async function handleDateSelection(phone, body, session) {
  let dateStr = body.trim().toLowerCase();
  const dateOptions = session.context.date_options || [];

  // Handle numbered selection from calendar
  const num = parseInt(dateStr, 10);
  if (!isNaN(num) && num >= 1 && num <= dateOptions.length) {
    dateStr = dateOptions[num - 1];
  } else if (dateStr === 'today') {
    dateStr = todayHarare();
  } else if (dateStr === 'tomorrow') {
    const d = new Date(todayHarare() + 'T12:00:00Z');
    d.setUTCDate(d.getUTCDate() + 1);
    dateStr = d.toISOString().split('T')[0];
  }

  if (!isValidDate(dateStr)) {
    return sendMessage(phone, formatInvalidOptionMessage(dateOptions.length));
  }

  if (isDateInPast(dateStr)) {
    return sendMessage(phone, '❌ That date is in the past. Please choose a future date.');
  }

  // Check if salon is open on that day
  const tenant = await tenantModel.findById(session.tenant_id);
  const dayName = getDayOfWeek(dateStr);
  const daySchedule = tenant.working_hours[dayName];

  if (!daySchedule || daySchedule.toLowerCase() === 'closed') {
    return sendMessage(
      phone,
      `❌ Sorry, *${tenant.name}* is closed on *${dayName.charAt(0).toUpperCase() + dayName.slice(1)}*.\nPlease choose another date.`
    );
  }

  // Get available slots
  const slots = await scheduler.getAvailableSlots(
    session.tenant_id,
    dateStr,
    session.context.selected_service_duration
  );

  if (slots.length === 0) {
    return sendMessage(
      phone,
      `❌ No available time slots on *${dateStr}*. Please try another date.`
    );
  }

  // Format slots as vertical numbered list (like dates)
  const slotLines = slots.map((slot, i) => `${formatEmojiNumber(i + 1)} ${slot}`);

  await sessionService.updateSession(phone, {
    state: 'awaiting_time',
    context: {
      ...session.context,
      selected_date: dateStr,
      available_slots: slots,
      prev_state: 'awaiting_date',
    },
  });

  return sendMessage(
    phone,
    `📅 Available slots on *${formatDateLong(dateStr)}* (${dayName}):\n\n${slotLines.join('\n')}\n\nType the *NUMBER* to select.\n_Type *BACK* to change your date_`
  );
}

async function handleTimeSelection(phone, body, session) {
  const input = body.trim();
  const slots = session.context.available_slots || [];

  const num = parseInt(input, 10);

  if (isNaN(num) || num < 1 || num > slots.length) {
    return sendMessage(phone, formatInvalidOptionMessage(slots.length));
  }

  const selectedTime = slots[num - 1];
  const formattedDate = formatDateLong(session.context.selected_date);
  const tenant = await tenantModel.findById(session.tenant_id);
  const requiredDeposit = tenantModel.calculateRequiredDeposit(tenant, session.context.selected_service_price);

  await sessionService.updateSession(phone, {
    state: 'awaiting_confirmation',
    context: {
      ...session.context,
      selected_time: selectedTime,
      required_deposit: requiredDeposit,
      prev_state: 'awaiting_time',
    },
  });

  const depositSummaryLine = requiredDeposit > 0
    ? `💳 Deposit Required: *${formatCurrency(requiredDeposit)}* _(to confirm slot)_\n`
    : '';
  const confirmOptionLabel = requiredDeposit > 0
    ? '1️⃣ *Reserve slot & view payment details*'
    : '1️⃣ *Confirm booking*';

  return sendMessage(
    phone,
    `📋 *Booking Summary*\n\n` +
    `🏪 Salon: *${session.context.salon_name}*\n` +
    `💇 Service: *${session.context.selected_service_name}*\n` +
    `💰 Price: ${formatCurrency(session.context.selected_service_price)}\n` +
    depositSummaryLine +
    `📅 Date: *${formattedDate}*\n` +
    `🕐 Time: *${selectedTime}*\n` +
    `⏱️ Duration: ${session.context.selected_service_duration} min\n\n` +
    `*Options:*\n` +
    `${confirmOptionLabel}\n` +
    `2️⃣ *Cancel booking*\n` +
    `3️⃣ *Go back* - Change time\n\n` +
    `Type the *NUMBER* to select.`
  );
}

async function handleConfirmation(phone, body, session) {
  const input = body.trim();

  if (input === '2') {
    await sessionService.clearSession(phone);
    return sendMessage(phone, 'Booking cancelled. You can start again anytime using the booking link.');
  }

  if (input === '3') {
    // Go back to time selection
    await sessionService.updateSession(phone, {
      state: 'awaiting_time',
    });
    return handleTimeSelection(phone, 'back', session);
  }

  if (input !== '1') {
    return sendMessage(phone, formatInvalidOptionMessage(3));
  }

  const ctx = session.context;

  try {
    const tenant = await tenantModel.findById(session.tenant_id);
    const requiredDeposit = tenantModel.calculateRequiredDeposit(tenant, ctx.selected_service_price);
    const startTimeUTC = createUTCDateTime(ctx.selected_date, ctx.selected_time);
    const endTimeUTC = new Date(startTimeUTC.getTime() + ctx.selected_service_duration * 60 * 1000);

    // --- Deposit Required Path: hold slot as pending_payment until POP is uploaded & approved ---
    if (requiredDeposit > 0 && tenant) {
      const holdMinutes = tenant.deposit_hold_minutes || 60;
      const paymentExpiresAt = new Date(Date.now() + holdMinutes * 60 * 1000);

      const appointment = await appointmentModel.create({
        tenantId: session.tenant_id,
        clientName: ctx.client_name,
        clientPhone: phone,
        serviceId: ctx.selected_service_id,
        startTime: startTimeUTC.toISOString(),
        endTime: endTimeUTC.toISOString(),
        status: 'pending_payment',
        depositAmount: requiredDeposit,
        paymentExpiresAt: paymentExpiresAt.toISOString(),
      });

      trackPendingPaymentHold();
      await clientModel.getOrCreate(phone, ctx.client_name, session.tenant_id);

      await sessionService.setSession(phone, {
        role: 'client',
        state: 'awaiting_pop',
        tenant_id: session.tenant_id,
        context: {
          appointment_id: appointment.id,
          client_name: ctx.client_name,
          salon_name: tenant.name,
        },
      });

      const formattedDate = formatDateLong(ctx.selected_date);
      const paymentMethodLine = tenant.payment_method ? `📱 *Payment Method:* ${tenant.payment_method}\n` : '';
      const paymentNumberLine = tenant.payment_number ? `📞 *Number:* ${tenant.payment_number}\n` : '';
      const accountNameLine = tenant.payment_account_name ? `👤 *Account Name:* ${tenant.payment_account_name}\n` : '';
      const policyBlock = tenant.deposit_policy || tenantModel.DEFAULT_DEPOSIT_POLICY;

      return sendMessage(
        phone,
        `⏳ *Slot Reserved for ${holdMinutes} Minutes!*\n\n` +
        `👤 *Name:* ${ctx.client_name}\n` +
        `📅 *Date:* ${formattedDate}\n` +
        `⏰ *Time:* ${ctx.selected_time}\n` +
        `💇 *Service:* ${ctx.selected_service_name} (${formatCurrency(ctx.selected_service_price)})\n` +
        `🆔 *Booking ID:* #${appointment.id}\n\n` +
        `💰 *Deposit Required:* ${formatCurrency(requiredDeposit)}\n` +
        paymentMethodLine +
        paymentNumberLine +
        accountNameLine +
        `📝 *Reference:* ${ctx.client_name} + ${ctx.selected_service_name}\n\n` +
        `📸 *Kindly send your Proof of Payment screenshot* (or paste your confirmation SMS) right here to confirm your booking ✅\n\n` +
        `⚠️ *Please Note:*\n${policyBlock}\n\n` +
        `We can't wait to have you looking stunning 💕\n` +
        `_Type *CANCEL* to cancel this reservation._`
      );
    }

    // --- Standard Instant Confirmation Path (deposit_required = false) ---
    const appointment = await appointmentModel.create({
      tenantId: session.tenant_id,
      clientName: ctx.client_name,
      clientPhone: phone,
      serviceId: ctx.selected_service_id,
      startTime: startTimeUTC.toISOString(),
      endTime: endTimeUTC.toISOString(),
      status: 'confirmed',
    });

    // Save/update client record for returning client recognition
    await clientModel.getOrCreate(phone, ctx.client_name, session.tenant_id);

    await sessionService.clearSession(phone);

    // Notify the salon owner
    if (tenant) {
      const formattedDate = formatDateLong(ctx.selected_date);
      const cleanPhone = phone.replace(/^\+/, '');
      const waLink = `https://wa.me/${cleanPhone}`;

      // Get subscription info for reminder
      const subscriptionModel = require('../models/subscription');
      const subInfo = await subscriptionModel.getSubscriptionInfo(tenant.id);
      let subscriptionReminder = '';

      if (subInfo.hasActiveSubscription) {
        const dayLabel = subInfo.daysRemaining === 1 ? 'day' : 'days';
        if (subInfo.isExpiringSoon) {
          subscriptionReminder = `\n\n⏰ *Subscription Alert*: ${subInfo.daysRemaining} ${dayLabel} remaining. Renew soon!`;
        } else {
          subscriptionReminder = `\n\n📅 ${subInfo.daysRemaining} ${dayLabel} left on your ${subInfo.status} subscription.`;
        }
      }

      sendMessage(
        tenant.owner_phone,
        `🔔 *New Booking!*\n\n` +
        `Client: ${ctx.client_name}\n` +
        `📱 WhatsApp: ${waLink}\n` +
        `Service: ${ctx.selected_service_name}\n` +
        `Date: ${formattedDate}\n` +
        `Time: ${ctx.selected_time}\n` +
        `Appointment ID: #${appointment.id}` +
        subscriptionReminder
      ).catch((err) => logger.error(`Failed to notify salon owner: ${err.message}`));
    }

    // Set menu state for returning client
    await sessionService.setSession(phone, {
      role: 'client',
      state: 'menu',
      tenant_id: session.tenant_id,
      context: {
        client_name: ctx.client_name,
        returning_client: true,
        has_upcoming_appointment: true,
        upcoming_appointment: appointment,
      },
    });

    return sendMessage(
      phone,
      `✅ *Booking Confirmed!*\n\n` +
      `🏪 ${ctx.salon_name}\n` +
      `💇 ${ctx.selected_service_name}\n` +
      `📅 ${formatDateLong(ctx.selected_date)} at ${ctx.selected_time}\n` +
      `🆔 Appointment #${appointment.id}\n\n` +
      `*What's next?*\n` +
      `1️⃣ *My appointment* - View details\n` +
      `2️⃣ *Reschedule* - Change date/time\n` +
      `3️⃣ *Help* - All options\n\n` +
      `Type the *NUMBER* to select.\n\n` +
      `Thank you! See you then! 🎉`
    );
  } catch (err) {
    logger.error(`Failed to create appointment: ${err.message}`);
    return sendMessage(phone, '❌ Sorry, there was an error creating your booking. Please try again.');
  }
}

async function handlePopSubmission(phone, body, media, pendingAppt) {
  const appointmentPhone = pendingAppt.client_phone || phone;
  const trimmed = (body || '').trim();
  const lower = trimmed.toLowerCase();

  // Allow client to cancel their unpaid hold (optional reason: "CANCEL Running late" or "CANCEL 12 Running late")
  if (lower === 'cancel' || lower === `cancel ${pendingAppt.id}` || lower.startsWith('cancel ')) {
    let reason = '';
    if (lower.startsWith('cancel ')) {
      const rest = trimmed.substring('cancel'.length).trim();
      const parts = rest.split(/\s+/);
      if (parts[0] && parts[0].replace(/^#/, '') === String(pendingAppt.id)) {
        reason = parts.slice(1).join(' ').trim();
      } else {
        reason = rest;
      }
    }
    await appointmentModel.cancelByClient(pendingAppt.id, appointmentPhone, reason || 'Cancelled by client before payment');
    await sessionService.clearSession(phone);
    return sendMessage(
      phone,
      `✅ Your reservation *#${pendingAppt.id}* at *${pendingAppt.salon_name}* has been cancelled and the time slot has been released.`
    );
  }

  // Handle oversized media file
  if (media && media.oversized) {
    return sendMessage(
      phone,
      '❌ That file is too large (max 10 MB). Please send a regular screenshot of your Proof of Payment or paste your EcoCash/InnBucks confirmation SMS.'
    );
  }

  const hasMediaPop = !!(media && (media.type === 'image' || media.type === 'document'));
  const trivialWords = new Set(['hi', 'hello', 'hey', 'hie', 'ok', 'okay', 'yes', 'no', 'help', 'menu', '1', '2', '3', '4']);
  const hasTextPop = trimmed.length >= 6 && !trivialWords.has(lower);

  if (!hasMediaPop && !hasTextPop) {
    const hTime = toHarareTime(pendingAppt.start_time);
    const dateStr = hTime.toISOString().split('T')[0];
    const timeStr = formatTime(hTime);
    return sendMessage(
      phone,
      `⏳ *Awaiting Your Proof of Payment (#${pendingAppt.id})*\n\n` +
      `🏪 ${pendingAppt.salon_name} — *${pendingAppt.service_name}*\n` +
      `📅 ${formatDateLong(dateStr)} at ${timeStr}\n` +
      `💰 Deposit: *${formatCurrency(pendingAppt.deposit_amount || 0)}*\n\n` +
      `📸 Please upload a *screenshot of your Proof of Payment* (or paste your EcoCash/InnBucks confirmation SMS) right here to confirm.\n` +
      `_Type *CANCEL* to cancel this reservation._`
    );
  }

  const popReference = hasMediaPop
    ? (trimmed || `[${media.type === 'document' ? 'PDF' : 'Image'} Proof of Payment]`)
    : trimmed.substring(0, 500);

  const updated = await appointmentModel.submitProofOfPayment(pendingAppt.id, appointmentPhone, popReference);
  if (!updated) {
    await sessionService.clearSession(phone);
    return sendMessage(
      phone,
      `⏳ Sorry, reservation *#${pendingAppt.id}* has already expired or been updated. Please tap the salon's booking link to pick a new slot.`
    );
  }

  await sessionService.clearSession(phone);

  const hTime = toHarareTime(pendingAppt.start_time);
  const dateStr = hTime.toISOString().split('T')[0];
  const timeStr = formatTime(hTime);
  const cleanPhone = phone.replace(/^\+/, '');
  const waLink = `https://wa.me/${cleanPhone}`;

  const refBlock = hasTextPop ? `\n📝 *Client Payment Details:*\n${trimmed.substring(0, 400)}\n` : '';
  const ownerCaption =
    `💸 *Payment Verification Needed — #${pendingAppt.id}*\n\n` +
    `👤 Client: *${pendingAppt.client_name}*\n` +
    `📱 WhatsApp: ${waLink}\n` +
    `💇 Service: *${pendingAppt.service_name}* (${formatCurrency(pendingAppt.price || 0)})\n` +
    `📅 Date: *${formatDateLong(dateStr)}* at *${timeStr}*\n` +
    `💰 Expected Deposit: *${formatCurrency(pendingAppt.deposit_amount || 0)}*` +
    refBlock +
    `\n\n✅ Reply *APPROVE ${pendingAppt.id}* to confirm booking\n` +
    `❌ Reply *REJECT ${pendingAppt.id}* (or *REJECT ${pendingAppt.id} <reason>*) if not received`;

  if (pendingAppt.salon_owner_phone) {
    let notifyPromise;
    if (hasMediaPop && media.buffer && media.type === 'image') {
      notifyPromise = sendImage(pendingAppt.salon_owner_phone, media.buffer, ownerCaption, media.mimetype);
    } else if (hasMediaPop && media.buffer && media.type === 'document') {
      notifyPromise = sendDocument(
        pendingAppt.salon_owner_phone,
        media.buffer,
        media.fileName || 'proof_of_payment.pdf',
        ownerCaption,
        media.mimetype
      );
    } else {
      notifyPromise = sendMessage(pendingAppt.salon_owner_phone, ownerCaption);
    }

    notifyPromise.catch((err) => logger.error(`Failed forwarding POP #${pendingAppt.id} to salon owner: ${err.message}`));
  }

  return sendMessage(
    phone,
    `📩 *Proof of Payment Received!*\n\n` +
    `Thank you, *${pendingAppt.client_name}*! We've sent your Proof of Payment for Booking *#${pendingAppt.id}* to *${pendingAppt.salon_name}* for verification.\n\n` +
    `💇 ${pendingAppt.service_name}\n` +
    `📅 ${formatDateLong(dateStr)} at ${timeStr}\n\n` +
    `You'll receive a confirmation message right here as soon as your deposit is verified! 💕`
  );
}

async function showClientAppointments(phone) {
  const appointments = await appointmentModel.findByClientPhone(phone);

  if (appointments.length === 0) {
    return sendMessage(phone, 'You have no upcoming appointments.');
  }

  const lines = appointments.map((a, i) => {
    logger.info(`[VIEW DEBUG] Raw start_time from DB: ${a.start_time} (type: ${typeof a.start_time})`);

    // PostgreSQL returns Date objects - convert to UTC ISO string first
    let startTimeStr;
    if (a.start_time instanceof Date) {
      // Force UTC interpretation by using toISOString()
      startTimeStr = a.start_time.toISOString();
    } else {
      startTimeStr = String(a.start_time);
    }

    logger.info(`[VIEW DEBUG] startTimeStr for conversion: ${startTimeStr}`);
    const hTime = toHarareTime(startTimeStr);
    logger.info(`[VIEW DEBUG] After toHarareTime: ${hTime.toISOString()}`);
    const dateStr = hTime.toISOString().split('T')[0];
    const timeStr = formatTime(hTime);
    logger.info(`[VIEW DEBUG] Formatted time string: ${timeStr}`);
    const statusBadge =
      a.status === 'pending_payment'
        ? '⏳ Awaiting Proof of Payment'
        : a.status === 'pending_approval'
          ? '🔍 Payment Under Review'
          : '✅ Confirmed';
    return `${formatEmojiNumber(i + 1)} *${a.service_name || 'Service'}* at *${a.salon_name}*\n   📅 ${formatDateLong(dateStr)} at ${timeStr}\n   📌 Status: ${statusBadge}\n   🆔 ID: #${a.id}`;
  });

  return sendMessage(
    phone,
    `📋 *Your Upcoming Appointments*\n\n${lines.join('\n\n')}\n\nTo cancel, type *CANCEL <id> [reason]* (e.g., CANCEL ${appointments[0].id} Running late)`
  );
}

async function cancelClientAppointment(phone, rawArg) {
  const parts = String(rawArg || '').trim().split(/\s+/).filter(Boolean);
  const id = parseInt((parts[0] || '').replace(/^#/, ''), 10);
  const reason = parts.slice(1).join(' ').trim();

  if (isNaN(id)) {
    return sendMessage(phone, '❌ Please provide a valid appointment ID.\nUsage: *CANCEL <id> [reason]*');
  }

  const cancelled = await appointmentModel.cancelByClient(id, phone, reason || null);
  if (!cancelled) {
    return sendMessage(phone, `❌ Appointment #${id} not found or already cancelled.`);
  }

  // Notify salon owner with reason if provided
  const apptDetails = await appointmentModel.findById(id);
  if (apptDetails) {
    const tenant = await tenantModel.findById(apptDetails.tenant_id);
    if (tenant) {
      const reasonLine = reason ? `\n📝 Reason: ${reason}` : '';
      sendMessage(
        tenant.owner_phone,
        `⚠️ *Appointment Cancelled*\n\nAppointment #${id} has been cancelled by the client (${apptDetails.client_name}).${reasonLine}`
      ).catch((err) => logger.error(`Failed to notify salon of cancellation: ${err.message}`));
    }
  }

  return sendMessage(phone, `✅ Appointment #${id} has been cancelled.`);
}

// --- Helpers ---

const DAY_NAMES_SHORT = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

async function buildDateOptions(workingHours, count, tenantId, serviceDuration) {
  const options = [];
  const unavailableDates = [];
  const todayStr = todayHarare();
  const d = new Date(todayStr + 'T12:00:00Z');
  let daysChecked = 0;
  const maxDaysToCheck = 90; // Increased to find enough dates with slots

  while (options.length < count && daysChecked < maxDaysToCheck) {
    const dateStr = d.toISOString().split('T')[0];
    const dayName = getDayOfWeek(dateStr);
    const schedule = workingHours[dayName];
    const isClosed = !schedule || schedule.toLowerCase() === 'closed';

    if (!isClosed && dateStr >= todayStr) {
      const dayOfWeek = DAY_NAMES_SHORT[d.getUTCDay()];
      const dayNum = d.getUTCDate();
      const month = MONTH_NAMES[d.getUTCMonth()];
      let label = `${dayOfWeek}, ${dayNum} ${month}`;

      if (dateStr === todayStr) {
        label = `Today (${dayOfWeek}, ${dayNum} ${month})`;
      } else {
        const tmrw = new Date(todayStr + 'T12:00:00Z');
        tmrw.setUTCDate(tmrw.getUTCDate() + 1);
        if (dateStr === tmrw.toISOString().split('T')[0]) {
          label = `Tomorrow (${dayOfWeek}, ${dayNum} ${month})`;
        }
      }

      // Check if there are available slots for this date
      const slots = await scheduler.getAvailableSlots(tenantId, dateStr, serviceDuration);
      const hasSlots = slots.length > 0;

      if (hasSlots) {
        options.push({ dateStr, label, dayOfWeek, dayNum, month, hasSlots: true });
      } else {
        unavailableDates.push({ dateStr, label, dayOfWeek, dayNum, month, hasSlots: false });
      }
    }

    d.setUTCDate(d.getUTCDate() + 1);
    daysChecked++;
  }

  return { available: options, unavailable: unavailableDates };
}

function formatDateCalendar(availableDates, unavailableDates = []) {
  const lines = [];
  let num = 1;

  // Show available dates with uniform keycap emoji numbers
  availableDates.forEach((opt) => {
    lines.push(`${formatEmojiNumber(num)} ${opt.label}`);
    num++;
  });

  // Show unavailable dates with strikethrough, no number
  unavailableDates.slice(0, 10).forEach((opt) => { // Limit to 10 unavailable dates
    lines.push(`~${opt.label} - no slots available~`);
  });

  return lines.join('\n');
}

async function handleGoBack(phone, session) {
  const prevState = session.context.prev_state;
  const ctx = session.context;

  if (!prevState) {
    return sendMessage(phone, '❌ You are at the first step. Type *CANCEL* to stop the booking.');
  }

  // Restore previous state and remove the "back" tracking
  await sessionService.updateSession(phone, {
    state: prevState,
    context: { ...ctx, prev_state: null },
  });

  // Re-prompt based on previous state
  switch (prevState) {
    case 'awaiting_name': {
      return sendMessage(
        phone,
        `Going back...\n\nWhat is your *name*?`
      );
    }
    case 'awaiting_service': {
      const services = await serviceModel.findByTenant(session.tenant_id);
      const table = formatServiceTable(services);
      return sendMessage(
        phone,
        `Going back...\n\nHi *${ctx.client_name}*! 👋\n\nPlease choose a service:\n\n${table}\n\nType the *NUMBER* to select.\n_Type *BACK* to change your name_`
      );
    }
    case 'awaiting_date': {
      const tenant = await tenantModel.findById(session.tenant_id);
      const serviceDuration = ctx.selected_service_duration || 60;
      const { available, unavailable } = await buildDateOptions(tenant.working_hours, 25, session.tenant_id, serviceDuration);
      const calendar = formatDateCalendar(available, unavailable);

      // Store only available dates for selection
      const availableDateStrs = available.map(d => d.dateStr);
      await sessionService.updateSession(phone, {
        state: 'awaiting_date',
        context: {
          ...ctx,
          date_options: availableDateStrs,
          prev_state: 'awaiting_service',
        },
      });

      return sendMessage(
        phone,
        `Going back...\n\n📅 *Pick a date:*\n\n${calendar}\n\nType the *NUMBER* to select.\n_Type *BACK* to change your service_`
      );
    }
    case 'awaiting_time': {
      const slots = ctx.available_slots || [];
      const slotLines = slots.map((slot, i) => `${formatEmojiNumber(i + 1)} ${slot}`);
      return sendMessage(
        phone,
        `Going back...\n\n📅 Available slots on *${formatDateLong(ctx.selected_date)}*:\n\n${slotLines.join('\n')}\n\nType the *NUMBER* to select.\n_Type *BACK* to change your date_`
      );
    }
    default:
      return sendMessage(phone, '❌ Cannot go back further. Type *CANCEL* to stop.');
  }
}

// --- Returning Client Menu ---

async function showReturningClientMenu(phone, client, hasUpcoming, upcomingAppt) {
  let message = `👋 *Welcome back, ${client.name}!* 🎉\n\n`;

  if (hasUpcoming && upcomingAppt) {
    const hTime = toHarareTime(upcomingAppt.start_time);
    const dateStr = hTime.toISOString().split('T')[0];
    const timeStr = formatTime(hTime);

    const statusLine = upcomingAppt.status === 'pending_approval'
      ? `   📌 Status: 🔍 Payment Under Review\n`
      : upcomingAppt.status === 'pending_payment'
        ? `   📌 Status: ⏳ Awaiting Proof of Payment\n`
        : '';

    message += `📋 *You have an upcoming appointment:*\n`;
    message += `   💇 ${upcomingAppt.service_name}\n`;
    message += `   🏪 ${upcomingAppt.salon_name}\n`;
    message += `   📅 ${formatDateLong(dateStr)} at ${timeStr}\n`;
    message += statusLine + `\n`;
    message += `*What would you like to do?*\n\n`;
    message += `1️⃣ *See my appointment* - View details\n`;
    message += `2️⃣ *Reschedule* - Change date/time\n`;
    message += `3️⃣ *Cancel* - Cancel booking\n`;
    message += `4️⃣ *Book another* - New appointment with ${upcomingAppt.salon_name}\n`;
  } else {
    message += `You have no upcoming appointments.\n\n`;
    message += `*What would you like to do?*\n\n`;

    if (client.preferred_tenant_id) {
      const tenant = await tenantModel.findById(client.preferred_tenant_id);
      if (tenant) {
        const bookingLink = generateBookingLink(process.env.BOT_PHONE_NUMBER, tenant.booking_code);
        message += `1️⃣ *Book appointment with ${tenant.name}*\n`;
        message += `   ${bookingLink}\n\n`;
      }
    }

    message += `Or type a salon booking code to book with a different salon.\n`;
  }

  message += `\nType the *NUMBER* to select.\n_Type *HELP* for more options_`;

  return sendMessage(phone, message);
}

async function handleReturningClientMenu(phone, body, session) {
  const input = body.trim();
  const ctx = session.context || {};
  const maxOptions = ctx.menu_option_count || (ctx.has_upcoming_appointment ? 4 : 1);

  // Help
  if (input.toLowerCase() === 'help') {
    return sendMessage(
      phone,
      `📖 *OnTime Client Help*\n\n` +
      `*Options:*\n` +
      `1️⃣ *See my appointment* - View upcoming appointment\n` +
      `2️⃣ *Reschedule* - Change date/time\n` +
      `3️⃣ *Cancel* - Cancel appointment\n` +
      `4️⃣ *Book another* - Book new appointment\n` +
      `BOOK <code> - Book with a different salon\n\n` +
      `Type the *NUMBER* to select.`
    );
  }

  // Handle booking code input (legacy "BOOK <CODE>" or new CTA pre-filled message)
  const extractedCode = extractBookingCode(body);
  if (extractedCode) {
    return startBooking(phone, extractedCode);
  }

  const num = parseInt(input, 10);
  if (isNaN(num) || String(num) !== input || num < 1 || num > maxOptions) {
    return sendMessage(phone, formatInvalidOptionMessage(maxOptions));
  }

  // Option 1: See my appointment (or Book appointment if no upcoming)
  if (num === 1) {
    if (!ctx.has_upcoming_appointment && session.tenant_id) {
      const tenant = await tenantModel.findById(session.tenant_id);
      if (tenant) return startBooking(phone, tenant.booking_code);
    }
    return showClientAppointments(phone);
  }

  // Option 2: Reschedule
  if (num === 2) {
    return startReschedule(phone);
  }

  // Option 3: Cancel
  if (num === 3) {
    // Get active/pending appointment to cancel
    const upcoming = await appointmentModel.findActiveBookingByClientPhone(phone);
    if (upcoming) {
      return cancelClientAppointment(phone, upcoming.id.toString());
    }
    return sendMessage(phone, '❌ No upcoming appointment to cancel.');
  }

  // Option 4: Book another / Book appointment
  if (num === 4) {
    if (session.tenant_id) {
      const tenant = await tenantModel.findById(session.tenant_id);
      if (tenant) {
        return startBooking(phone, tenant.booking_code);
      }
    }
    return sendMessage(phone, 'Please provide a booking code to book an appointment.\nExample: *BOOK K7M4*');
  }

  return sendMessage(phone, formatInvalidOptionMessage(maxOptions));
}

// --- Rescheduling ---

async function startReschedule(phone) {
  // Check if client has an upcoming appointment
  logger.info(`[RESCHEDULE DEBUG] Looking up appointment for phone: ${phone}`);
  const upcoming = await appointmentModel.findUpcomingByClientPhone(phone);

  logger.info(`[RESCHEDULE DEBUG] Query result: ${JSON.stringify(upcoming)}`);

  if (!upcoming) {
    // Check if there's any appointment at all (regardless of time/status) for debugging
    const allAppointments = await appointmentModel.findByClientPhone(phone);
    logger.info(`[RESCHEDULE DEBUG] All appointments for client: ${JSON.stringify(allAppointments)}`);
    return sendMessage(phone, '❌ You have no upcoming appointments to reschedule.');
  }

  // Check configurable reschedule limit
  const maxReschedules = await systemSettingsModel.getMaxReschedules();
  const rescheduleCount = upcoming.reschedule_count || 0;
  const remainingReschedules = maxReschedules - rescheduleCount;

  if (remainingReschedules <= 0) {
    const limitReason = maxReschedules === 0
      ? 'Rescheduling is currently disabled.'
      : `This appointment has already been rescheduled ${rescheduleCount} ${rescheduleCount === 1 ? 'time' : 'times'} (limit: ${maxReschedules}).`;
    return sendMessage(
      phone,
      `❌ *Reschedule Limit Reached*\n\n` +
      `${limitReason}\n` +
      `You cannot reschedule anymore.\n\n` +
      `*Options:*\n` +
      `1️⃣ *Keep your current appointment*\n` +
      `2️⃣ *Cancel this appointment and book a new one*\n\n` +
      `Type the *NUMBER* to select.`
    );
  }

  const hTime = toHarareTime(upcoming.start_time);
  const dateStr = hTime.toISOString().split('T')[0];
  const timeStr = formatTime(hTime);

  // Get tenant info for building date options
  const tenant = await tenantModel.findById(upcoming.tenant_id);
  if (!tenant) {
    return sendMessage(phone, '❌ Unable to reschedule. Salon not found.');
  }

  // Build date options
  const { available, unavailable } = await buildDateOptions(
    tenant.working_hours,
    25,
    upcoming.tenant_id,
    upcoming.duration_minutes
  );

  const calendar = formatDateCalendar(available, unavailable);

  // Set session for rescheduling
  await sessionService.setSession(phone, {
    role: 'client',
    state: 'reschedule_date',
    tenant_id: upcoming.tenant_id,
    context: {
      reschedule_appointment_id: upcoming.id,
      client_name: upcoming.client_name,
      selected_service_id: upcoming.service_id,
      selected_service_name: upcoming.service_name,
      selected_service_duration: upcoming.duration_minutes,
      selected_service_price: upcoming.price,
      current_date: dateStr,
      current_time: timeStr,
      date_options: available.map(d => d.dateStr),
    },
  });

  return sendMessage(
    phone,
    `📅 *Reschedule Appointment*\n\n` +
    `Current: ${upcoming.service_name} on ${formatDateLong(dateStr)} at ${timeStr}\n` +
    `Reschedules used: ${rescheduleCount}/${maxReschedules}\n\n` +
    `Select a new date:\n${calendar}\n\n` +
    `Type the *NUMBER* to select.`
  );
}

async function handleRescheduleState(phone, body, session) {
  const state = session.state;
  const lowerBody = body.trim().toLowerCase();

  if (lowerBody === 'back' || lowerBody === 'cancel') {
    await sessionService.clearSession(phone);

    // Get client info to show menu again
    const client = await clientModel.findByPhone(phone);
    if (client) {
      const upcoming = await appointmentModel.findUpcomingByClientPhone(phone);
      return showReturningClientMenu(phone, client, !!upcoming, upcoming);
    }
    return sendMessage(phone, 'Rescheduling cancelled. Type *HELP* for options.');
  }

  switch (state) {
    case 'reschedule_date':
      return handleRescheduleDate(phone, body, session);
    case 'reschedule_time':
      return handleRescheduleTime(phone, body, session);
    case 'reschedule_confirm':
      return handleRescheduleConfirm(phone, body, session);
    default:
      await sessionService.clearSession(phone);
      return sendMessage(phone, 'Something went wrong. Please try again.');
  }
}

async function handleRescheduleDate(phone, body, session) {
  let dateStr = body.trim().toLowerCase();
  const dateOptions = session.context.date_options || [];

  // Handle numbered selection from calendar
  const num = parseInt(dateStr, 10);
  if (!isNaN(num) && num >= 1 && num <= dateOptions.length) {
    dateStr = dateOptions[num - 1];
  }

  if (!isValidDate(dateStr)) {
    return sendMessage(phone, formatInvalidOptionMessage(dateOptions.length));
  }

  if (isDateInPast(dateStr)) {
    return sendMessage(phone, '❌ That date is in the past. Please choose a future date.');
  }

  // Check if salon is open on that day
  const tenant = await tenantModel.findById(session.tenant_id);
  const dayName = getDayOfWeek(dateStr);
  const daySchedule = tenant.working_hours[dayName];

  if (!daySchedule || daySchedule.toLowerCase() === 'closed') {
    return sendMessage(
      phone,
      `❌ Sorry, *${tenant.name}* is closed on *${dayName.charAt(0).toUpperCase() + dayName.slice(1)}*.\nPlease choose another date.`
    );
  }

  // Get available slots
  const slots = await scheduler.getAvailableSlots(
    session.tenant_id,
    dateStr,
    session.context.selected_service_duration
  );

  if (slots.length === 0) {
    return sendMessage(
      phone,
      `❌ No available time slots on *${dateStr}*. Please try another date.`
    );
  }

  // Format slots as vertical numbered list
  const slotLines = slots.map((slot, i) => `${formatEmojiNumber(i + 1)} ${slot}`);

  await sessionService.updateSession(phone, {
    state: 'reschedule_time',
    context: {
      ...session.context,
      selected_date: dateStr,
      available_slots: slots,
    },
  });

  return sendMessage(
    phone,
    `📅 Available slots on *${formatDateLong(dateStr)}* (${dayName}):\n\n${slotLines.join('\n')}\n\nType the *NUMBER* to select.\n_Type *BACK* to change date_`
  );
}

async function handleRescheduleTime(phone, body, session) {
  const input = body.trim();
  const slots = session.context.available_slots || [];

  const num = parseInt(input, 10);

  if (isNaN(num) || num < 1 || num > slots.length) {
    return sendMessage(phone, formatInvalidOptionMessage(slots.length));
  }

  const selectedTime = slots[num - 1];
  const formattedDate = formatDateLong(session.context.selected_date);
  const ctx = session.context;

  await sessionService.updateSession(phone, {
    state: 'reschedule_confirm',
    context: {
      ...ctx,
      selected_time: selectedTime,
    },
  });

  return sendMessage(
    phone,
    `📋 *Reschedule Summary*\n\n` +
    `Service: *${ctx.selected_service_name}*\n` +
    `New Date: *${formattedDate}*\n` +
    `New Time: *${selectedTime}*\n\n` +
    `*Options:*\n` +
    `1️⃣ *Confirm reschedule*\n` +
    `2️⃣ *Cancel reschedule*\n\n` +
    `Type the *NUMBER* to select.`
  );
}

async function handleRescheduleConfirm(phone, body, session) {
  const input = body.trim();

  if (input === '2') {
    await sessionService.clearSession(phone);

    // Show menu again
    const client = await clientModel.findByPhone(phone);
    if (client) {
      const upcoming = await appointmentModel.findUpcomingByClientPhone(phone);
      return showReturningClientMenu(phone, client, !!upcoming, upcoming);
    }
    return sendMessage(phone, 'Rescheduling cancelled.');
  }

  if (input !== '1') {
    return sendMessage(phone, '❌ Please type *1* to confirm or *2* to cancel.');
  }

  const ctx = session.context;

  try {
    // Calculate new times
    logger.info(`[RESCHEDULE DEBUG] Input - date: ${ctx.selected_date}, time: ${ctx.selected_time}`);
    logger.info(`[RESCHEDULE DEBUG] HARARE_OFFSET_HOURS: ${require('../utils/time').HARARE_OFFSET_HOURS}`);

    const newStartTimeUTC = createUTCDateTime(ctx.selected_date, ctx.selected_time);
    logger.info(`[RESCHEDULE DEBUG] newStartTimeUTC timestamp: ${newStartTimeUTC.getTime()}`);
    logger.info(`[RESCHEDULE DEBUG] newStartTimeUTC ISO: ${newStartTimeUTC.toISOString()}`);

    const newEndTimeUTC = new Date(newStartTimeUTC.getTime() + ctx.selected_service_duration * 60 * 1000);

    logger.info(`[RESCHEDULE DEBUG] newEndTimeUTC: ${newEndTimeUTC.toISOString()}`);

    // Update the appointment using configurable limit
    const maxReschedules = await systemSettingsModel.getMaxReschedules();
    const updated = await appointmentModel.reschedule(ctx.reschedule_appointment_id, {
      newDate: ctx.selected_date,
      newStartTime: newStartTimeUTC.toISOString(),
      newEndTime: newEndTimeUTC.toISOString(),
      maxReschedules,
    });

    if (!updated) {
      return sendMessage(phone, '❌ Unable to reschedule. The appointment may have been cancelled.');
    }

    logger.info(`[RESCHEDULE DEBUG] Updated appointment returned: ${JSON.stringify(updated)}`);
    logger.info(`[RESCHEDULE DEBUG] updated.start_time: ${updated.start_time}`);

    await sessionService.clearSession(phone);

    // Notify salon owner
    const tenant = await tenantModel.findById(session.tenant_id);
    if (tenant) {
      const cleanPhone = phone.replace(/^\+/, '');
      const waLink = `https://wa.me/${cleanPhone}`;
      sendMessage(
        tenant.owner_phone,
        `🔄 *Appointment Rescheduled*\n\n` +
        `Client: ${ctx.client_name}\n` +
        `📱 WhatsApp: ${waLink}\n` +
        `Service: ${ctx.selected_service_name}\n` +
        `New Date: ${formatDateLong(ctx.selected_date)}\n` +
        `New Time: ${ctx.selected_time}\n` +
        `Appointment ID: #${ctx.reschedule_appointment_id}`
      ).catch((err) => logger.error(`Failed to notify salon of reschedule: ${err.message}`));
    }

    // Show menu again
    const client = await clientModel.findByPhone(phone);
    if (client) {
      const upcoming = await appointmentModel.findUpcomingByClientPhone(phone);

      let message = `✅ *Appointment Rescheduled!*\n\n`;
      message += `📅 ${formatDateLong(ctx.selected_date)} at ${ctx.selected_time}\n\n`;
      message += `What would you like to do next?\n\n`;
      message += `1️⃣ *See my appointment*\n`;
      message += `2️⃣ *Reschedule*\n`;
      message += `3️⃣ *Cancel*\n`;
      message += `4️⃣ *Book another*\n`;

      // Set menu state
      await sessionService.setSession(phone, {
        role: 'client',
        state: 'menu',
        tenant_id: session.tenant_id,
        context: {
          client_name: client.name,
          returning_client: true,
          has_upcoming_appointment: !!upcoming,
          upcoming_appointment: upcoming,
        },
      });

      message += `\nType the *NUMBER* to select.`;

      return sendMessage(phone, message);
    }

    return sendMessage(
      phone,
      `✅ *Appointment Rescheduled!*\n\n` +
      `Your new appointment is on ${formatDateLong(ctx.selected_date)} at ${ctx.selected_time}.`
    );
  } catch (err) {
    logger.error(`Failed to reschedule appointment: ${err.message}`);
    return sendMessage(phone, '❌ Sorry, there was an error rescheduling. Please try again.');
  }
}

module.exports = {
  handleClientMessage,
  startBooking,
  showReturningClientMenu,
  handlePopSubmission,
};
