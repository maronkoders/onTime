const tenantModel = require('../models/tenant');
const subscriptionModel = require('../models/subscription');
const subscriptionFeeModel = require('../models/subscriptionFee');
const systemSettingsModel = require('../models/systemSettings');
const serviceModel = require('../models/service');
const serviceProviderTypeModel = require('../models/serviceProviderType');
const appointmentModel = require('../models/appointment');
const sessionService = require('../services/session');
const { sendMessage } = require('../services/whatsapp');
const { generateServiceSetupLink } = require('../services/serviceImporter');
const {
  generateBookingCode,
  formatCurrency,
  formatEmojiNumber,
  formatInvalidOptionMessage,
  formatSalonName,
  formatServiceTable,
  generateBookingLink,
  buildShareableBookingCard,
  buildWelcomeMessage,
} = require('../utils/helpers');
const { formatDateTime, toHarareTime, formatTime, todayHarare, HARARE_OFFSET_HOURS, formatDateLong } = require('../utils/time');
const logger = require('../utils/logger');
const PDFDocument = require('pdfkit');
const fs = require('fs');
const path = require('path');

const DEFAULT_WORKING_HOURS = {
  monday: '09:00-17:00',
  tuesday: '09:00-17:00',
  wednesday: '09:00-17:00',
  thursday: '09:00-17:00',
  friday: '09:00-17:00',
  saturday: '09:00-17:00',
  sunday: 'closed',
};

const COMMAND_MAP = {
  1: 'today',
  2: 'appointments',
  3: 'services',
  4: 'add service',
  5: 'remove service',
  6: 'hours',
  7: 'link',
  8: 'cancel',
  9: 'help',
  10: 'pdf',
  11: 'edit service',
  12: 'import',
  13: 'pending',
};

async function sendShareableBookingCard(phone, tenant, bookingLink) {
  const link = bookingLink || generateBookingLink(process.env.BOT_PHONE_NUMBER, tenant.booking_code);
  return sendMessage(phone, buildShareableBookingCard(tenant, link));
}

async function handleAdminMessage(phone, body, session, tenant) {
  // SECURITY: Verify the phone number matches the tenant owner
  if (!tenant || tenant.owner_phone !== phone) {
    // Not authenticated as salon owner - treat as client message
    const { sendMessage } = require('../services/whatsapp');
    return sendMessage(phone, buildWelcomeMessage(process.env.BOT_PHONE_NUMBER));
  }

  // Check subscription status
  const subscriptionStatus = tenantModel.getSubscriptionStatus(tenant);
  let lowerBody = body.toLowerCase().trim().replace(/[.!?,]+$/g, '').trim();

  // Global BACK / HELP precedence — always respected regardless of current state
  if (lowerBody === 'back' || lowerBody === 'help') {
    await sessionService.clearSession(phone);
    return showHelp(phone, tenant);
  }

  // Global CANCEL precedence when inside an active multi-step admin state
  if (lowerBody === 'cancel' && session && session.state) {
    await sessionService.clearSession(phone);
    await sendMessage(phone, '❌ Operation cancelled.');
    return showHelp(phone, tenant);
  }

  // If subscription expired/deactivated, only allow payment-related commands
  if (!subscriptionStatus.valid) {
    // Check if this is a payment confirmation command
    if (lowerBody.startsWith('paid ')) {
      return handlePaymentConfirmation(phone, tenant, body);
    }

    const plansText = await subscriptionFeeModel.formatPlansForWhatsApp();

    // Block all other commands and show payment message
    let message = `⛔ *Access Denied*\n\n`;

    if (subscriptionStatus.reason === 'Account deactivated') {
      message += `Your salon account has been deactivated.\n\n` +
        `Please contact support to reactivate your account.`;
    } else if (subscriptionStatus.trialEnded) {
      const trialEndDate = new Date(tenant.trial_ends_at).toLocaleDateString('en-US', { timeZone: 'Africa/Harare' });
      message += `Your *free trial* ended on ${trialEndDate}.\n\n` +
        `💡 *Don't lose your clients!*\n` +
        `Your booking link is no longer accepting appointments. Reactivate now to keep your salon running 24/7.\n\n` +
        `📦 *Affordable Plans:*\n` +
        `${plansText}\n\n` +
        `💳 *Payment Methods:*\n` +
        `• Innbucks / Ecocash: *0775635191*\n` +
        `  (Brian H Thomas)\n\n` +
        `✅ *To reactivate:*\n` +
        `1️⃣ Make payment using above details\n` +
        `2️⃣ Send Proof of Payment to: *https://wa.me/+263775635191*\n` +
        `   Example: *ABC salon PAID 10 innbucks*\n\n` +
        `Your account will be activated within 30 minutes! 🚀`;
    } else if (subscriptionStatus.subscriptionEnded) {
      const subEndDate = new Date(tenant.subscription_ends_at).toLocaleDateString('en-US', { timeZone: 'Africa/Harare' });
      message += `Your subscription expired on ${subEndDate}.\n\n` +
        `💡 *Your clients are waiting!*\n` +
        `Reactivate now to restore your booking system.\n\n` +
        `📦 *Renewal Options:*\n` +
        `${plansText}\n\n` +
        `💳 *Payment Methods:*\n` +
        `• Innbucks / Ecocash: *0775635191*\n` +
        `  (Brian H Thomas)\n\n` +
        `✅ *To renew:*\n` +
        `1️⃣ Make payment using above details\n` +
        `2️⃣ Send Proof of Payment to: *https://wa.me/+263775635191*\n` +
        `   Example: *ABC salon PAID 10 innbucks*\n\n` +
        `Your subscription will be renewed within 30 minutes! 🚀`;
    } else {
      message += subscriptionStatus.reason || 'Access denied.';
    }

    return sendMessage(phone, message);
  }

  // Check if we're in a multi-step flow
  if (session && session.state) {
    return handleAdminState(phone, body, session, tenant);
  }

  // Check if input is a number and map to command
  const num = parseInt(body.trim(), 10);
  if (!isNaN(num) && COMMAND_MAP[num]) {
    lowerBody = COMMAND_MAP[num];
  }

  // Command routing
  if (lowerBody === 'today' || lowerBody === '1') {
    return listToday(phone, tenant);
  }

  if (lowerBody === 'appointments' || lowerBody === '2') {
    return listAppointments(phone, tenant);
  }

  if (lowerBody === 'services' || lowerBody === '3') {
    return listServices(phone, tenant);
  }

  if (lowerBody === 'add service' || lowerBody === '4') {
    return startAddService(phone, tenant);
  }

  if (lowerBody.startsWith('remove service') || lowerBody === '5') {
    const arg = body.substring('remove service'.length).trim();
    return removeService(phone, tenant, arg);
  }

  if (lowerBody === 'hours' || lowerBody === '6') {
    return showHours(phone, tenant);
  }

  if (lowerBody.startsWith('hours ')) {
    const arg = body.substring('hours'.length).trim();
    return updateHours(phone, tenant, arg);
  }

  if (lowerBody === 'link' || lowerBody === '7') {
    const link = generateBookingLink(process.env.BOT_PHONE_NUMBER, tenant.booking_code);
    await sendMessage(
      phone,
      `📎 *Your Ready-to-Share Booking Link*\n\n` +
      `*How to share it with your clients:*\n` +
      `• Forward the next message directly to clients or post it on your WhatsApp Status\n` +
      `• Paste the link into your Instagram, TikTok, or Facebook bio\n\n` +
      `💡 _When clients tap the link, a clear booking message is pre-filled for them — they just press *Send* to start booking with *${tenant.name}*._`
    );
    return sendShareableBookingCard(phone, tenant, link);
  }

  if (lowerBody.startsWith('cancel ') || lowerBody.startsWith('8 ') || lowerBody === '8') {
    const rawArg = lowerBody === '8'
      ? ''
      : lowerBody.startsWith('8 ')
        ? body.substring(2).trim()
        : body.substring('cancel'.length).trim();
    if (!rawArg) {
      return sendMessage(phone, 'Please provide an appointment ID.\nUsage: *CANCEL <id> [reason]* (e.g., CANCEL 42 Stylist unavailable)');
    }
    return cancelAppointment(phone, tenant, rawArg);
  }

  if (lowerBody === 'reset') {
    await sessionService.clearSession(phone);
    return sendMessage(phone, 'Session reset. Type *HELP* or *9* to see available commands.');
  }

  if (lowerBody === 'help' || lowerBody === '9') {
    return showHelp(phone, tenant);
  }

  if (lowerBody === 'pdf' || lowerBody === '10') {
    return generateAppointmentsPDF(phone, tenant);
  }

  if (lowerBody === 'edit service' || lowerBody === '11') {
    return startEditService(phone, tenant);
  }

  if (lowerBody.startsWith('edit service ')) {
    const arg = body.substring('edit service'.length).trim();
    return startEditService(phone, tenant, arg);
  }

  if (
    lowerBody === 'import' ||
    lowerBody === 'bulk' ||
    lowerBody === 'bulk add' ||
    lowerBody === 'deposit' ||
    lowerBody === 'edit_services' ||
    lowerBody === 'edit services' ||
    lowerBody === '12'
  ) {
    return sendWebServiceEditorLink(phone, tenant);
  }

  if (lowerBody === 'pending' || lowerBody === '13') {
    return listPendingApprovals(phone, tenant);
  }

  if (lowerBody === 'approve' || lowerBody.startsWith('approve ')) {
    const arg = lowerBody === 'approve' ? '' : body.substring('approve'.length).trim();
    return handleApprovePayment(phone, tenant, arg);
  }

  if (lowerBody === 'reject' || lowerBody.startsWith('reject ')) {
    const arg = lowerBody === 'reject' ? '' : body.substring('reject'.length).trim();
    return handleRejectPayment(phone, tenant, arg);
  }

  if (lowerBody.startsWith('done ') || lowerBody.startsWith('complete ')) {
    const arg = lowerBody.startsWith('done ')
      ? body.substring('done'.length).trim()
      : body.substring('complete'.length).trim();
    return handleMarkAppointmentDone(phone, tenant, arg);
  }

  // Unknown command - show help menu
  return showHelp(phone, tenant);
}

async function handleAdminState(phone, body, session, tenant) {
  const state = session.state;

  switch (state) {
    case 'awaiting_hours_update':
      return handleHoursUpdateState(phone, body, tenant);
    case 'add_service_name':
      return handleAddServiceName(phone, body, session, tenant);
    case 'add_service_duration':
      return handleAddServiceDuration(phone, body, session, tenant);
    case 'add_service_price':
      return handleAddServicePrice(phone, body, session, tenant);
    case 'edit_service_select_field':
    case 'edit_service_name':
    case 'edit_service_duration':
    case 'edit_service_price':
    case 'edit_service_multi_name':
    case 'edit_service_multi_duration':
    case 'edit_service_multi_price':
      return handleEditServiceState(phone, body, session, tenant);
    default:
      await sessionService.clearSession(phone);
      return sendMessage(phone, 'Something went wrong. Session reset. Type *help* for commands.');
  }
}

// --- Registration Flow ---

async function startRegistration(phone) {
  // Check if user already has a registered salon
  const existingTenant = await tenantModel.findByPhone(phone);
  if (existingTenant) {
    const bookingLink = generateBookingLink(process.env.BOT_PHONE_NUMBER, existingTenant.booking_code);
    return sendMessage(
      phone,
      `✅ You already have a registered salon: *${existingTenant.name}*\n\n` +
      `📍 Location: ${existingTenant.location || 'Not set'}\n` +
      `🔗 Client Booking Link _(clients tap & press Send)_:\n${bookingLink}\n\n` +
      `Type *7* for a ready-to-forward client invite or *HELP* to see your salon menu.`
    );
  }

  await sessionService.setSession(phone, {
    role: 'admin',
    state: 'awaiting_salon_name',
    context: {},
  });
  return sendMessage(
    phone,
    `🎉 Welcome to *OnTime* — Your WhatsApp Booking Assistant!\n\n` +
    `Let's set up your business in *4 quick steps* (takes ~2 minutes):\n` +
    `1️⃣ Business / salon name\n` +
    `2️⃣ Physical address & optional GPS pin\n` +
    `3️⃣ Working hours\n` +
    `4️⃣ Your first service & price\n\n` +
    `Once done, you'll receive your own *client booking link* to share on WhatsApp, Instagram & TikTok — clients just tap it and press *Send* to book 24/7.\n` +
    `_(Type *BACK* anytime to edit a previous step, or *CANCEL* to stop.)_\n\n` +
    `👉 Step 1: What is your *salon name*?`
  );
}

async function handleRegistrationState(phone, body, session, media = null) {
  const state = session.state;
  const lowerBody = (body || '').trim().toLowerCase().replace(/[.!?,]+$/g, '').trim();

  // Handle global BACK / CANCEL / HELP precedence during registration
  if (lowerBody === 'back') {
    return handleRegistrationGoBack(phone, session);
  }
  if (lowerBody === 'cancel') {
    await sessionService.clearSession(phone);
    return sendMessage(phone, '❌ Salon registration cancelled.\n\nType *REGISTER* anytime to start again.');
  }
  if (lowerBody === 'help') {
    return sendMessage(
      phone,
      `ℹ️ *Registration Help*\n\n` +
      `You are currently setting up your salon.\n` +
      `• Reply with the requested details for the current step\n` +
      `• Type *BACK* to return to the previous step\n` +
      `• Type *CANCEL* to stop registration`
    );
  }

  switch (state) {
    case 'awaiting_salon_name':
      return handleSalonName(phone, body, session);
    case 'awaiting_location':
      return handleLocation(phone, body, session, media);
    case 'awaiting_gps_location':
      return handleGpsLocation(phone, body, session, media);
    case 'awaiting_working_hours':
      return handleWorkingHours(phone, body, session);
    case 'awaiting_custom_working_hours':
      return handleCustomWorkingHours(phone, body, session);
    case 'awaiting_service_provider_type':
      return handleServiceProviderType(phone, body, session);
    case 'awaiting_first_service_name':
      return handleFirstServiceName(phone, body, session);
    case 'awaiting_first_service_duration':
      return handleFirstServiceDuration(phone, body, session);
    case 'awaiting_first_service_price':
      return handleFirstServicePrice(phone, body, session);
    case 'awaiting_more_services':
      return handleMoreServices(phone, body, session);
    default:
      await sessionService.clearSession(phone);
      return sendMessage(phone, 'Something went wrong during registration. Please type *REGISTER* to start again.');
  }
}

function buildAddressPrompt(backLabel = 'salon name') {
  return (
    `📍 *Location (Step 1 of 2 — Physical Street Address):*\n` +
    `Type your full street address and suburb/city so clients know where to find you.\n` +
    `_(Example: "Shop 4, 123 Samora Machel Ave, Avondale, Harare")_\n\n` +
    `_Type *BACK* to change your ${backLabel}_`
  );
}

function buildGpsPrompt(location) {
  return (
    `✅ Address saved: *${location}*\n\n` +
    `📌 *Location (Step 2 of 2 — Share GPS Pin):*\n` +
    `Tap the *📎 (paperclip / +)* icon in WhatsApp → tap *Location* → tap *Send your current location* so clients can get exact map directions.\n\n` +
    `_(Not at your shop right now? Paste a Google Maps link or type *SKIP* to add it later.)_\n` +
    `_Type *BACK* to re-enter your address_`
  );
}

function parseCoordinatesFromInput(body, media) {
  if (media && media.type === 'location') {
    const lat = Number(media.latitude);
    const lng = Number(media.longitude);
    if (Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
      return { latitude: lat, longitude: lng, address: media.address || media.name || null };
    }
  }

  const text = String(body || '').trim();
  if (!text) return null;

  // Match Google Maps URLs like @-17.8252,31.0335 or ?q=-17.8252,31.0335 or raw "-17.8252, 31.0335"
  const match = text.match(/(?:@|[?&](?:q|ll|query)=|^\s*)(-?\d{1,2}\.\d{3,})\s*,\s*(-?\d{1,3}\.\d{3,})/);
  if (match) {
    const lat = parseFloat(match[1]);
    const lng = parseFloat(match[2]);
    if (Number.isFinite(lat) && Number.isFinite(lng) && lat >= -90 && lat <= 90 && lng >= -180 && lng <= 180) {
      return { latitude: lat, longitude: lng, address: null };
    }
  }

  return null;
}

function buildWorkingHoursPrompt(locationSummary = '📍 Location saved!') {
  return (
    `${locationSummary}\n\n` +
    `⏰ *Set Your Working Hours*\n\n` +
    `Choose an option by replying with the *number*:\n\n` +
    `1️⃣ *Standard Hours*\n` +
    `Mon–Sat: 09:00 – 17:00\n` +
    `Sun: Closed\n\n` +
    `2️⃣ *Custom Hours*\n` +
    `Set your own opening & closing times\n\n` +
    `Type the *NUMBER* to select.\n` +
    `_Type *BACK* to change your location_`
  );
}

function buildCustomWorkingHoursPrompt() {
  return (
    `⏰ *Enter Your Custom Working Hours*\n\n` +
    `Send your open days and times in one message.\n\n` +
    `*Simple example:*\n` +
    `mon-fri 8am-6pm, sat 9am-2pm, sun closed\n\n` +
    `_(Supports *8am-6pm* or *08:00-18:00*, commas or new lines, and *closed* / *off*.)_\n\n` +
    `_Type *BACK* to choose Standard Hours instead_`
  );
}

async function handleSalonName(phone, body, session) {
  const name = body.trim();
  if (name.length < 2) {
    return sendMessage(phone, 'Please provide a valid salon name (at least 2 characters).\n_Type *BACK* to cancel_');
  }

  // Check if salon name already exists
  const existingTenant = await tenantModel.findByName(name);
  if (existingTenant) {
    return sendMessage(phone, `❌ Sorry, the salon name "${name}" is already registered. Please choose a different name.\n_Type *BACK* to cancel_`);
  }

  const providerTypes = await serviceProviderTypeModel.getActive().catch(() => []);
  if (providerTypes.length > 0) {
    await sessionService.updateSession(phone, {
      state: 'awaiting_service_provider_type',
      context: { salon_name: name, prev_state: 'awaiting_salon_name' },
    });
    return sendProviderTypePrompt(phone, providerTypes, `Great! *${name}* it is.`);
  }

  await sessionService.updateSession(phone, {
    state: 'awaiting_location',
    context: { salon_name: name, prev_state: 'awaiting_salon_name' },
  });
  return sendMessage(phone, `Great! *${name}* it is.\n\n${buildAddressPrompt('salon name')}`);
}

async function handleLocation(phone, body, session, media = null) {
  const backTarget = session.context.service_provider_type_id ? 'service provider type' : 'salon name';
  const coords = parseCoordinatesFromInput(body, media);

  // If the owner shared a GPS pin first instead of typing their written address, save it and still ask for the written address
  if (coords && (media?.type === 'location' || /^https?:\/\//i.test((body || '').trim()))) {
    await sessionService.updateSession(phone, {
      state: 'awaiting_location',
      context: {
        ...session.context,
        latitude: coords.latitude,
        longitude: coords.longitude,
      },
    });
    return sendMessage(
      phone,
      `📌 Got your GPS location pin! Now please also type your *written physical street address* (e.g., "Shop 4, 123 Samora Machel Ave, Avondale, Harare").\n\n_Type *BACK* to change your ${backTarget}_`
    );
  }

  const location = (body || '').trim();
  if (location.length < 3) {
    return sendMessage(phone, `Please type your full street address (at least 3 characters).\n\n${buildAddressPrompt(backTarget)}`);
  }

  // If they already sent a GPS pin in Step 1, skip Step 2 and continue straight to working hours
  if (Number.isFinite(session.context.latitude) && Number.isFinite(session.context.longitude)) {
    await sessionService.updateSession(phone, {
      state: 'awaiting_working_hours',
      context: { ...session.context, location, prev_state: 'awaiting_location' },
    });
    return sendMessage(phone, buildWorkingHoursPrompt(`📍 Physical address & GPS pin saved!`));
  }

  await sessionService.updateSession(phone, {
    state: 'awaiting_gps_location',
    context: { ...session.context, location, prev_state: 'awaiting_location' },
  });
  return sendMessage(phone, buildGpsPrompt(location));
}

async function handleGpsLocation(phone, body, session, media = null) {
  const input = (body || '').trim();
  const lower = input.toLowerCase().replace(/[.!?,]+$/g, '').trim();

  if (lower === 'skip') {
    await sessionService.updateSession(phone, {
      state: 'awaiting_working_hours',
      context: {
        ...session.context,
        latitude: null,
        longitude: null,
        prev_state: 'awaiting_gps_location',
      },
    });
    return sendMessage(
      phone,
      buildWorkingHoursPrompt(`📍 Address saved (*${session.context.location}*) — GPS pin skipped for now.`)
    );
  }

  const coords = parseCoordinatesFromInput(body, media);
  if (!coords) {
    return sendMessage(
      phone,
      `❌ We didn't receive a GPS location pin yet.\n\n` +
      `Please tap the *📎 (paperclip / +)* icon in WhatsApp → *Location* → *Send your current location*.\n` +
      `_(Or paste a Google Maps link, type *SKIP* to add GPS later, or *BACK* to edit your address.)_`
    );
  }

  await sessionService.updateSession(phone, {
    state: 'awaiting_working_hours',
    context: {
      ...session.context,
      latitude: coords.latitude,
      longitude: coords.longitude,
      prev_state: 'awaiting_gps_location',
    },
  });
  return sendMessage(
    phone,
    buildWorkingHoursPrompt(`📍 Both your physical address and GPS location pin are saved!`)
  );
}

async function handleWorkingHours(phone, body, session) {
  const input = (body || '').trim().toLowerCase().replace(/[.!?,]+$/g, '').trim();

  if (input === '1') {
    const workingHours = { ...DEFAULT_WORKING_HOURS };
    await sessionService.updateSession(phone, {
      state: 'awaiting_first_service_name',
      context: { ...session.context, working_hours: workingHours, prev_state: 'awaiting_working_hours' },
    });
    return sendMessage(
      phone,
      `⏰ *Standard working hours saved!*\nMon–Sat: 09:00 – 17:00 | Sun: Closed\n\n` +
      `Now let's add your first *service* to finish registration (you'll get a simple web form link right after to add all your other services fast!).\n\n` +
      `What is your first service name? (e.g., "Haircut")\n\n` +
      `_Type *BACK* to change your working hours_`
    );
  }

  if (input === '2') {
    await sessionService.updateSession(phone, {
      state: 'awaiting_custom_working_hours',
      context: { ...session.context, prev_state: 'awaiting_working_hours' },
    });
    return sendMessage(phone, buildCustomWorkingHoursPrompt());
  }

  return sendMessage(
    phone,
    formatInvalidOptionMessage(2, '_Type *BACK* to change your location_')
  );
}

async function handleCustomWorkingHours(phone, body, session) {
  const parsed = parseWorkingHoursInput(body);
  if (!parsed || !parsed.valid) {
    const reason = parsed && parsed.error ? parsed.error : 'Could not understand those working hours.';
    return sendMessage(
      phone,
      `❌ ${reason}\n\n` +
      `*Simple example:*\n` +
      `mon-fri 8am-6pm, sat 9am-2pm, sun closed\n\n` +
      `_(Or type *BACK* to choose Standard Hours instead)_`
    );
  }

  const workingHours = parsed.workingHours;
  await sessionService.updateSession(phone, {
    state: 'awaiting_first_service_name',
    context: { ...session.context, working_hours: workingHours, prev_state: 'awaiting_custom_working_hours' },
  });
  return sendMessage(
    phone,
    `⏰ *Custom working hours saved!*\n\n` +
    `Now let's add your first *service* to finish registration (you'll get a simple web form link right after to add all your other services fast!).\n\n` +
    `What is your first service name? (e.g., "Haircut")\n\n` +
    `_Type *BACK* to change your working hours_`
  );
}

function formatProviderTypeList(providerTypes) {
  return providerTypes.map((type, index) => `${formatEmojiNumber(index + 1)} *${type.name}*`).join('\n');
}

async function sendProviderTypePrompt(phone, providerTypes, intro = '') {
  const prefix = intro ? `${intro}\n\n` : '';
  return sendMessage(
    phone,
    `${prefix}🧭 What type of service provider are you?\n\n${formatProviderTypeList(providerTypes)}\n\nType the *NUMBER* to select.\n_Type *BACK* to change your salon name_`
  );
}

async function handleServiceProviderType(phone, body, session) {
  const input = body.trim();
  const providerTypes = await serviceProviderTypeModel.getActive();
  if (providerTypes.length === 0) {
    await sessionService.updateSession(phone, {
      state: 'awaiting_location',
      context: { ...session.context, prev_state: 'awaiting_salon_name' },
    });
    return sendMessage(
      phone,
      `Great! *${session.context.salon_name || 'your salon'}* it is.\n\n${buildAddressPrompt('salon name')}`
    );
  }

  const num = parseInt(input, 10);
  let selected = null;
  if (!isNaN(num) && num >= 1 && num <= providerTypes.length) {
    selected = providerTypes[num - 1];
  } else {
    const lowerInput = input.toLowerCase();
    selected = providerTypes.find((type) =>
      type.name.toLowerCase() === lowerInput || type.slug === lowerInput
    ) || null;
  }

  if (!selected) {
    return sendProviderTypePrompt(
      phone,
      providerTypes,
      `Please choose one of the service provider types below.`
    );
  }

  await sessionService.updateSession(phone, {
    state: 'awaiting_location',
    context: {
      ...session.context,
      service_provider_type_id: selected.id,
      service_provider_type_name: selected.name,
      prev_state: 'awaiting_service_provider_type',
    },
  });

  return sendMessage(
    phone,
    `✅ Service provider type set to *${selected.name}*.\n\n${buildAddressPrompt('service provider type')}`
  );
}

async function handleFirstServiceName(phone, body, session) {
  const name = body.trim();
  if (name.length < 2) {
    return sendMessage(phone, 'Please provide a valid service name.\n_Type *BACK* to change your working hours_');
  }
  await sessionService.updateSession(phone, {
    state: 'awaiting_first_service_duration',
    context: { ...session.context, temp_service_name: name, prev_state: 'awaiting_first_service_name' },
  });
  return sendMessage(phone, `How long does *${name}* take? (in minutes, e.g., "30")\n_Type *BACK* to change the service name_`);
}

async function generateUniqueBookingCode() {
  for (let attempt = 0; attempt < 10; attempt++) {
    const code = generateBookingCode(4);
    const existing = await tenantModel.findByBookingCode(code);
    if (!existing) return code;
  }
  return generateBookingCode(6);
}

async function completeSalonRegistration(phone, session, servicesToCreate, { finishImmediately = false } = {}) {
  const ctx = session.context;
  const bookingCode = await generateUniqueBookingCode();

  try {
    const existingTenant = await tenantModel.findByPhone(phone);
    if (existingTenant) {
      await sessionService.clearSession(phone);
      const existingLink = generateBookingLink(process.env.BOT_PHONE_NUMBER, existingTenant.booking_code);
      await sendMessage(
        phone,
        `✅ *Registration Complete!*\n\n` +
        `Your salon *${existingTenant.name}* is already registered and ready to use!\n\n` +
        `📍 Location: ${existingTenant.location || 'Not set'}\n` +
        `🔗 Client Booking Link _(clients tap & press Send)_:\n${existingLink}\n\n` +
        `Type *HELP* to see your salon menu or forward the next message to your clients!`
      );
      return sendShareableBookingCard(phone, existingTenant, existingLink);
    }

    const trialPeriodDays = await systemSettingsModel.getTrialPeriodDays();
    const trialStartDate = new Date();
    const trialExpiryDate = new Date(trialStartDate.getTime() + trialPeriodDays * 24 * 60 * 60 * 1000);

    const tenant = await tenantModel.create({
      name: ctx.salon_name,
      location: ctx.location,
      ownerPhone: phone,
      bookingCode,
      workingHours: ctx.working_hours,
      serviceProviderTypeId: ctx.service_provider_type_id || null,
      latitude: Number.isFinite(ctx.latitude) ? ctx.latitude : null,
      longitude: Number.isFinite(ctx.longitude) ? ctx.longitude : null,
      trialEndsAt: trialExpiryDate,
    });

    for (const s of servicesToCreate) {
      await serviceModel.create({
        tenantId: tenant.id,
        name: s.name,
        durationMinutes: s.duration_minutes,
        price: s.price,
      });
    }

    await subscriptionModel.create({
      tenantId: tenant.id,
      startDate: trialStartDate,
      expiryDate: tenant.trial_ends_at || trialExpiryDate,
      subscriptionStatus: 'trial',
    });

    const bookingLink = generateBookingLink(process.env.BOT_PHONE_NUMBER, bookingCode);
    const setupLink = await generateServiceSetupLink(tenant.id);

    await sessionService.setSession(phone, {
      role: 'admin',
      state: finishImmediately ? null : 'awaiting_more_services',
      tenant_id: tenant.id,
      context: {},
    });

    const serviceSummary = servicesToCreate.length === 1
      ? `First service added: *${servicesToCreate[0].name}* (${servicesToCreate[0].duration_minutes} min, ${formatCurrency(servicesToCreate[0].price)})`
      : `Services added: *${servicesToCreate.length} services* ready for booking!`;

    const nextStepLine = finishImmediately
      ? `📖 Type *HELP* or *9* anytime to manage your salon.`
      : `Tap the web form link above to add all your other services at once, or type *DONE* to finish.`;

    const gpsLine = Number.isFinite(tenant.latitude) && Number.isFinite(tenant.longitude)
      ? `📌 GPS Pin: https://maps.google.com/?q=${tenant.latitude},${tenant.longitude}\n`
      : '';

    await sendMessage(
      phone,
      `✅ *Registration Complete!*\n\n` +
      `👔 You are now the verified owner of *${tenant.name}*!\n\n` +
      `🎁 *FREE TRIAL PERIOD* 🎁\n` +
      `You have *${trialPeriodDays} days* to try all features for FREE!\n` +
      `Your trial expires on: *${trialExpiryDate.toLocaleDateString('en-US', { timeZone: 'Africa/Harare' })}*\n\n` +
      `📍 Location: ${tenant.location}\n` +
      `${gpsLine}` +
      `${serviceSummary}\n\n` +
      `🌐 *Add / Edit All Services (Simple Web Form):*\n${setupLink}\n_(Link valid for 24 hours)_\n\n` +
      `📲 *How to Start Getting Bookings:*\n` +
      `Forward the next message directly to your clients, post it on WhatsApp Status, or paste the link in your Instagram/TikTok bio. When clients tap it, a booking message is pre-filled for them — they just press *Send*!\n\n` +
      `${nextStepLine}`
    );

    return sendShareableBookingCard(phone, tenant, bookingLink);
  } catch (err) {
    logger.error(`Registration error: ${err.message}`);

    if (err.message.includes('duplicate key') || err.message.includes('tenants_owner_phone_key')) {
      await sessionService.clearSession(phone);
      return sendMessage(
        phone,
        `⚠️ *Registration Issue Detected*\n\n` +
        `It looks like you may already have a salon registered with this number.\n\n` +
        `Type *HELP* to access your salon menu, or contact support if you need assistance.`
      );
    }

    return sendMessage(phone, 'Sorry, there was an error during registration. Please try again with *register*.');
  }
}

async function handleFirstServiceDuration(phone, body, session) {
  const duration = parseInt(body.trim(), 10);
  if (isNaN(duration) || duration < 5 || duration > 480) {
    return sendMessage(phone, 'Please provide a valid duration in minutes (5-480).\n_Type *BACK* to change the service name_');
  }
  await sessionService.updateSession(phone, {
    state: 'awaiting_first_service_price',
    context: { ...session.context, temp_service_duration: duration, prev_state: 'awaiting_first_service_duration' },
  });
  return sendMessage(phone, `What is the price for *${session.context.temp_service_name}*? (e.g., "15.00")\n_Type *BACK* to change the duration_`);
}

async function handleFirstServicePrice(phone, body, session) {
  const price = parseFloat(body.trim().replace('$', ''));
  if (isNaN(price) || price <= 0 || price > 1000) {
    return sendMessage(phone, 'Please provide a valid price between $0.01 and $1000.\n_Type *BACK* to change the duration_');
  }

  const ctx = session.context;
  return completeSalonRegistration(
    phone,
    session,
    [{
      name: ctx.temp_service_name,
      duration_minutes: ctx.temp_service_duration,
      price,
    }],
    { finishImmediately: false }
  );
}

async function handleMoreServices(phone, body, session) {
  const input = body.trim().toLowerCase();

  if (input === 'done' || input === 'no') {
    await sessionService.setSession(phone, {
      role: 'admin',
      state: null,
      tenant_id: session.tenant_id,
      context: {},
    });
    const tenant = session.tenant_id ? await tenantModel.findById(session.tenant_id) : await tenantModel.findByPhone(phone);
    await sendMessage(
      phone,
      `🎉 *Setup complete!* Your salon is ready to accept bookings.\n\n` +
      `📲 Forward the message below straight to your clients, WhatsApp Status, or social bio — they just tap the link and press *Send* to book.\n\n` +
      `Type *HELP* or *9* anytime to see all commands.`
    );
    if (tenant) {
      return sendShareableBookingCard(phone, tenant);
    }
    return null;
  }

  // Treat as a single new service name
  await sessionService.updateSession(phone, {
    state: 'awaiting_reg_service_duration',
    context: { temp_service_name: body.trim() },
  });

  return sendMessage(phone, `How long does *${body.trim()}* take? (in minutes)`);
}

// This handles additional services during registration
async function handleRegServiceDuration(phone, body, session) {
  const duration = parseInt(body.trim(), 10);
  if (isNaN(duration) || duration < 5 || duration > 480) {
    return sendMessage(phone, 'Please provide a valid duration in minutes (5-480).');
  }
  await sessionService.updateSession(phone, {
    state: 'awaiting_reg_service_price',
    context: { temp_service_duration: duration },
  });
  return sendMessage(phone, `What is the price for *${session.context.temp_service_name}*?`);
}

async function handleRegServicePrice(phone, body, session) {
  const price = parseFloat(body.trim().replace('$', ''));
  if (isNaN(price) || price < 0) {
    return sendMessage(phone, 'Please provide a valid price.');
  }

  const ctx = session.context;
  await serviceModel.create({
    tenantId: session.tenant_id,
    name: ctx.temp_service_name,
    durationMinutes: ctx.temp_service_duration,
    price,
  });

  await sessionService.updateSession(phone, {
    state: 'awaiting_more_services',
    context: {},
  });

  return sendMessage(
    phone,
    `✅ Service added: *${ctx.temp_service_name}* (${ctx.temp_service_duration} min, ${formatCurrency(price)})\n\nAdd another service name or type *done* to finish.`
  );
}

async function handleRegistrationGoBack(phone, session) {
  const prevState = session.context.prev_state;

  if (!prevState) {
    return sendMessage(phone, 'You are at the first step. Type *CANCEL* to stop the registration.');
  }

  // Restore previous state and remove the "back" tracking
  await sessionService.updateSession(phone, {
    state: prevState,
    context: { ...session.context, prev_state: null },
  });

  // Re-prompt based on previous state
  switch (prevState) {
    case 'awaiting_salon_name': {
      return sendMessage(
        phone,
        `Going back...\n\n🎉 Let's set up your salon. What is your *salon name*?`
      );
    }
    case 'awaiting_location': {
      const salonName = session.context.salon_name || 'your salon';
      const locationBackState = session.context.service_provider_type_id
        ? 'awaiting_service_provider_type'
        : 'awaiting_salon_name';
      const locationBackLabel = session.context.service_provider_type_id ? 'service provider type' : 'salon name';
      await sessionService.updateSession(phone, {
        state: 'awaiting_location',
        context: { ...session.context, prev_state: locationBackState },
      });
      return sendMessage(
        phone,
        `Going back...\n\nGreat! *${salonName}* it is.\n\n${buildAddressPrompt(locationBackLabel)}`
      );
    }
    case 'awaiting_gps_location': {
      await sessionService.updateSession(phone, {
        state: 'awaiting_gps_location',
        context: { ...session.context, prev_state: 'awaiting_location' },
      });
      return sendMessage(
        phone,
        `Going back...\n\n${buildGpsPrompt(session.context.location || 'your address')}`
      );
    }
    case 'awaiting_working_hours': {
      await sessionService.updateSession(phone, {
        state: 'awaiting_working_hours',
        context: { ...session.context, prev_state: 'awaiting_gps_location' },
      });
      return sendMessage(
        phone,
        `Going back...\n\n${buildWorkingHoursPrompt('📍 Location set!')}`
      );
    }
    case 'awaiting_custom_working_hours': {
      await sessionService.updateSession(phone, {
        state: 'awaiting_custom_working_hours',
        context: { ...session.context, prev_state: 'awaiting_working_hours' },
      });
      return sendMessage(
        phone,
        `Going back...\n\n${buildCustomWorkingHoursPrompt()}`
      );
    }
    case 'awaiting_service_provider_type': {
      const providerTypes = await serviceProviderTypeModel.getActive().catch(() => []);
      if (providerTypes.length === 0) {
        await sessionService.updateSession(phone, {
          state: 'awaiting_salon_name',
          context: { salon_name: session.context.salon_name },
        });
        return sendMessage(
          phone,
          `Going back...\n\n🎉 Let's set up your salon. What is your *salon name*?`
        );
      }
      await sessionService.updateSession(phone, {
        state: 'awaiting_service_provider_type',
        context: { ...session.context, prev_state: 'awaiting_salon_name' },
      });
      return sendProviderTypePrompt(phone, providerTypes, 'Going back...');
    }
    case 'awaiting_first_service_name': {
      await sessionService.updateSession(phone, {
        state: 'awaiting_first_service_name',
        context: { ...session.context, prev_state: 'awaiting_working_hours' },
      });
      return sendMessage(
        phone,
        `Going back...\n\nWhat is your first *service name*? (e.g., "Haircut")\n_Type *BACK* to change your working hours_`
      );
    }
    case 'awaiting_first_service_duration': {
      const serviceName = session.context.temp_service_name || 'this service';
      await sessionService.updateSession(phone, {
        state: 'awaiting_first_service_duration',
        context: { ...session.context, prev_state: 'awaiting_first_service_name' },
      });
      return sendMessage(
        phone,
        `Going back...\n\nHow long does *${serviceName}* take? (in minutes, e.g., "30")\n_Type *BACK* to change the service name_`
      );
    }
    default:
      return sendMessage(phone, 'Cannot go back further. Type *CANCEL* to stop the registration.');
  }
}

async function handleRegistrationSubState(phone, body, session) {
  switch (session.state) {
    case 'awaiting_reg_service_duration':
      return handleRegServiceDuration(phone, body, session);
    case 'awaiting_reg_service_price':
      return handleRegServicePrice(phone, body, session);
    case 'awaiting_more_services':
      return handleMoreServices(phone, body, session);
    default:
      return null;
  }
}

// --- Admin Commands ---

async function listServices(phone, tenant) {
  const services = await serviceModel.findByTenant(tenant.id);
  if (services.length === 0) {
    return sendMessage(phone, 'No services found. Use *add service* to add one.');
  }
  const table = formatServiceTable(services);
  return sendMessage(phone, `💇 Services for *${formatSalonName(tenant.name)}*\n\n${table}\n\n_Type *BACK* to return to main menu_`);
}

async function startAddService(phone, tenant) {
  await sessionService.setSession(phone, {
    role: 'admin',
    state: 'add_service_name',
    tenant_id: tenant.id,
    context: { prev_state: 'menu' },
  });
  return sendMessage(phone, `➕ *Add Service*\n\nWhat is the *name* of the new service?\n\n_Type *BACK* to cancel_`);
}

async function handleAddServiceName(phone, body, session, tenant) {
  const lowerBody = body.trim().toLowerCase();
  if (lowerBody === 'back') {
    await sessionService.clearSession(phone);
    return showHelp(phone, tenant);
  }

  const name = body.trim();
  if (name.length < 2) {
    return sendMessage(phone, 'Please provide a valid service name.\n\n_Type *BACK* to cancel_');
  }
  await sessionService.updateSession(phone, {
    state: 'add_service_duration',
    context: { ...session.context, temp_service_name: name, prev_state: 'add_service_name' },
  });
  return sendMessage(phone, `➕ *Add Service*\n\nService: *${name}*\n\nHow long does it take? (in minutes)\n\n_Type *BACK* to go back_`);
}

async function handleAddServiceDuration(phone, body, session, tenant) {
  const lowerBody = body.trim().toLowerCase();
  if (lowerBody === 'back') {
    await sessionService.updateSession(phone, {
      state: 'add_service_name',
      context: { prev_state: 'menu' },
    });
    return sendMessage(phone, `➕ *Add Service*\n\nWhat is the *name* of the new service?\n\n_Type *BACK* to cancel_`);
  }

  const duration = parseInt(body.trim(), 10);
  if (isNaN(duration) || duration < 5 || duration > 480) {
    return sendMessage(phone, 'Please provide a valid duration in minutes (5-480).\n\n_Type *BACK* to go back_');
  }
  await sessionService.updateSession(phone, {
    state: 'add_service_price',
    context: { ...session.context, temp_service_duration: duration, prev_state: 'add_service_duration' },
  });
  return sendMessage(phone, `➕ *Add Service*\n\nService: *${session.context.temp_service_name}*\nDuration: *${duration} minutes*\n\nWhat is the price?\n\n_Type *BACK* to go back_`);
}

async function handleAddServicePrice(phone, body, session, tenant) {
  const lowerBody = body.trim().toLowerCase();
  if (lowerBody === 'back') {
    await sessionService.updateSession(phone, {
      state: 'add_service_duration',
      context: { ...session.context, prev_state: 'add_service_name' },
    });
    return sendMessage(phone, `➕ *Add Service*\n\nService: *${session.context.temp_service_name}*\n\nHow long does it take? (in minutes)\n\n_Type *BACK* to go back_`);
  }

  const price = parseFloat(body.trim().replace('$', ''));
  if (isNaN(price) || price < 0) {
    return sendMessage(phone, 'Please provide a valid price.\n\n_Type *BACK* to go back_');
  }

  const ctx = session.context;
  const service = await serviceModel.create({
    tenantId: tenant.id,
    name: ctx.temp_service_name,
    durationMinutes: ctx.temp_service_duration,
    price,
  });

  await sessionService.clearSession(phone);

  return sendMessage(
    phone,
    `✅ Service added: *${service.name}* (${service.duration_minutes} min, ${formatCurrency(service.price)})\n\n_Type *BACK* for main menu_`
  );
}

async function removeService(phone, tenant, arg) {
  if (!arg) {
    return sendMessage(phone, 'Please specify a service ID or name.\nUsage: *remove service <id or name>*');
  }

  let removed;
  const id = parseInt(arg, 10);
  if (!isNaN(id)) {
    removed = await serviceModel.remove(id, tenant.id);
  } else {
    removed = await serviceModel.removeByName(arg, tenant.id);
  }

  if (!removed) {
    return sendMessage(phone, `Service not found: "${arg}". Use *services* to see your service list.\n\n_Type *BACK* for main menu_`);
  }
  return sendMessage(phone, `🗑️ Service removed: *${removed.name}*\n\n_Type *BACK* for main menu_`);
}

async function showHours(phone, tenant) {
  const wh = tenant.working_hours || {};
  const days = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
  const lines = days.map((d) => {
    const val = wh[d] || 'closed';
    return `*${d.charAt(0).toUpperCase() + d.slice(1)}*: ${val}`;
  });

  await sessionService.setSession(phone, {
    role: 'admin',
    state: 'awaiting_hours_update',
    tenant_id: tenant.id,
    context: { prev_state: 'menu' },
  });

  return sendMessage(
    phone,
    `⏰ *Working Hours for ${formatSalonName(tenant.name)}*\n\n${lines.join('\n')}\n\n` +
    `To update, reply with the day and time:\n` +
    `*Example:* hours monday 08:00-18:00\n` +
    `_(Or: mon-fri 8am-6pm, sat 9am-2pm, sun closed)_\n\n` +
    `_Type *BACK* or *HELP* for the main menu_`
  );
}

async function handleHoursUpdateState(phone, body, tenant) {
  const cleaned = String(body || '').trim();
  const arg = cleaned.toLowerCase().startsWith('hours ')
    ? cleaned.substring('hours'.length).trim()
    : cleaned;

  const parsed = parseWorkingHoursInput(arg, tenant.working_hours);
  if (!parsed || !parsed.valid) {
    const reason = parsed && parsed.error ? parsed.error : 'Invalid working hours format.';
    return sendMessage(
      phone,
      `❌ ${reason}\n\n` +
      `Please follow the example:\n` +
      `*hours monday 08:00-18:00*\n` +
      `_(Or: mon-fri 8am-6pm, sat 9am-2pm, sun closed)_\n\n` +
      `_Type *BACK* or *HELP* to return to the main menu_`
    );
  }

  await tenantModel.updateWorkingHours(tenant.id, parsed.workingHours);
  await sessionService.clearSession(phone);

  const days = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
  const summary = days
    .map((d) => `*${d.charAt(0).toUpperCase() + d.slice(1)}*: ${parsed.workingHours[d] || 'closed'}`)
    .join('\n');

  return sendMessage(
    phone,
    `✅ *Working hours updated!*\n\n${summary}\n\n_Type *BACK* or *HELP* for main menu_`
  );
}

async function updateHours(phone, tenant, arg) {
  const parsed = parseWorkingHoursInput(arg, tenant.working_hours);
  if (!parsed || !parsed.valid) {
    const reason = parsed && parsed.error ? parsed.error : 'Invalid working hours format.';
    return sendMessage(
      phone,
      `❌ ${reason}\n\n` +
      `Usage: *hours <day> <time-range or closed>*\n` +
      `*Example:* hours monday 08:00-18:00`
    );
  }

  await tenantModel.updateWorkingHours(tenant.id, parsed.workingHours);

  const days = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
  const summary = days
    .map((d) => `*${d.charAt(0).toUpperCase() + d.slice(1)}*: ${parsed.workingHours[d] || 'closed'}`)
    .join('\n');

  return sendMessage(phone, `✅ *Working hours updated!*\n\n${summary}\n\n_Type *BACK* for main menu_`);
}

async function listAppointments(phone, tenant) {
  const appointments = await appointmentModel.findUpcomingByTenant(tenant.id);
  if (appointments.length === 0) {
    return sendMessage(phone, 'No upcoming appointments in the next 7 days.\n\n_Type *BACK* to return to main menu_');
  }

  const lines = appointments.map((a, i) => {
    const hTime = toHarareTime(a.start_time);
    const dateStr = hTime.toISOString().split('T')[0];
    const timeStr = formatTime(hTime);
    return `${formatEmojiNumber(i + 1)} ${formatDateLong(dateStr)} at ${timeStr} - *${a.service_name || 'Service'}* (${a.client_name}) [ID: ${a.id}]`;
  });

  return sendMessage(
    phone,
    `📅 *Upcoming Appointments (next 7 days)*\n\n${lines.join('\n')}\n\nTo cancel: *cancel <id>*\n_Type *BACK* to return to main menu_`
  );
}

async function listToday(phone, tenant) {
  const harareDateStr = todayHarare();

  // Convert to UTC for query
  const utcDate = new Date(`${harareDateStr}T00:00:00Z`);
  utcDate.setUTCHours(utcDate.getUTCHours() - HARARE_OFFSET_HOURS);
  const utcDateStr = utcDate.toISOString().split('T')[0];

  let appointments = await appointmentModel.findByTenantAndDate(tenant.id, utcDateStr);

  // Also check next UTC day since Harare day may span two UTC days
  const nextUtcDate = new Date(utcDate);
  nextUtcDate.setUTCDate(nextUtcDate.getUTCDate() + 1);
  const nextUtcDateStr = nextUtcDate.toISOString().split('T')[0];
  if (nextUtcDateStr !== utcDateStr) {
    const moreAppts = await appointmentModel.findByTenantAndDate(tenant.id, nextUtcDateStr);
    appointments = appointments.concat(moreAppts);
  }

  // Filter to Harare "today" window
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

  if (appointments.length === 0) {
    return sendMessage(phone, `No appointments scheduled for today (${formatDateLong(harareDateStr)}).\n\n_Type *BACK* to return to main menu_`);
  }

  const lines = appointments.map((a, i) => {
    const hTime = toHarareTime(a.start_time);
    const time = formatTime(hTime);
    return `${formatEmojiNumber(i + 1)} ${time} - *${a.service_name || 'Service'}* (${a.client_name}) [ID: ${a.id}]`;
  });

  return sendMessage(
    phone,
    `📋 *Today's Appointments (${formatDateLong(harareDateStr)})*

${lines.join('\n')}

Total: ${appointments.length}

_Type *BACK* to return to main menu_`
  );
}

async function cancelAppointment(phone, tenant, rawArg) {
  const parts = String(rawArg || '').trim().split(/\s+/).filter(Boolean);
  const id = parseInt((parts[0] || '').replace(/^#/, ''), 10);
  const reason = parts.slice(1).join(' ').trim();

  if (isNaN(id)) {
    return sendMessage(phone, 'Please provide a valid appointment ID.\nUsage: *CANCEL <id> [reason]* (e.g., CANCEL 42 Emergency)');
  }

  const cancelled = await appointmentModel.cancel(id, tenant.id, reason || null);
  if (!cancelled) {
    return sendMessage(phone, `Appointment #${id} not found or already cancelled.`);
  }

  // Notify client of cancellation with reason
  if (cancelled.client_phone) {
    const reasonLine = reason ? `\n📝 *Reason:* ${reason}` : '';
    sendMessage(
      cancelled.client_phone,
      `⚠️ *Appointment Cancelled*\n\nYour appointment *#${id}* at *${tenant.name}* has been cancelled by the salon.${reasonLine}\n\nPlease contact the salon or use their booking link to reschedule.`
    ).catch((err) => logger.error(`Failed notifying client of salon cancellation #${id}: ${err.message}`));
  }

  const reasonNote = reason ? `\n📝 Reason recorded: ${reason}` : '';
  return sendMessage(phone, `✅ Appointment #${id} has been cancelled.${reasonNote}\n\n_Type *BACK* to return to main menu_`);
}

async function handleMarkAppointmentDone(phone, tenant, rawArg) {
  const id = parseInt(String(rawArg || '').trim().replace(/^#/, ''), 10);
  if (isNaN(id)) {
    return sendMessage(phone, 'Please provide a valid appointment ID.\nUsage: *DONE <id>* (e.g., DONE 42)');
  }

  const completed = await appointmentModel.markCompleted(id, tenant.id);
  if (!completed) {
    return sendMessage(phone, `❌ Confirmed appointment *#${id}* not found (it may already be marked done, pending, or cancelled).`);
  }

  return sendMessage(
    phone,
    `✅ *Appointment #${id} Marked as Done!*\n\n👤 Client: *${completed.client_name}*\nThank you for updating your schedule!`
  );
}

async function showHelp(phone, tenant) {
  const link = generateBookingLink(process.env.BOT_PHONE_NUMBER, tenant.booking_code);
  return sendMessage(
    phone,
    `📖 *OnTime Commands*

` +
    `*Quick commands (type the NUMBER):*
` +
    `1️⃣ *TODAY* - Today's appointments
` +
    `2️⃣ *APPOINTMENTS* - Upcoming appointments (7 days)
` +
    `3️⃣ *SERVICES* - List your services
` +
    `4️⃣ *ADD SERVICE* - Add a new service
` +
    `5️⃣ *REMOVE SERVICE <id>* - Remove a service
` +
    `6️⃣ *HOURS* - View/set working hours
` +
    `7️⃣ *LINK* - Get your booking link
` +
    `8️⃣ *CANCEL <id>* - Cancel an appointment
` +
    `9️⃣ *HELP* - Show this menu\n` +
    `1️⃣0️⃣ *PDF* - Export appointments to PDF\n` +
    `1️⃣1️⃣ *EDIT SERVICE* - Edit a service\n` +
    `1️⃣2️⃣ *IMPORT* / *EDIT_SERVICES* - Services & booking deposit settings (web form)\n` +
    `1️⃣3️⃣ *PENDING* - Review pending deposit payments\n\n` +
    `Type the *NUMBER* to select.\n` +
    `_Type *BACK* at any time to return to this menu_\n` +
    `_Type *CANCEL* to exit current operation_\n\n` +
    `📲 *Your Shareable Booking Link* _(copy or forward to clients, WhatsApp Status, IG & TikTok bio — clients just tap & press Send to book)_:\n${link}`
  );
}

// --- Helper ---

function parseSingleClockTime(raw) {
  const cleaned = String(raw || '').trim().toLowerCase().replace(/\s+/g, '');
  const match = cleaned.match(/^(\d{1,2})(?:[:h.](\d{2}))?(am|pm)?$/);
  if (!match) return null;

  let hours = parseInt(match[1], 10);
  const minutes = match[2] ? parseInt(match[2], 10) : 0;
  const meridiem = match[3] || null;

  if (minutes < 0 || minutes > 59) return null;

  if (meridiem) {
    if (hours < 1 || hours > 12) return null;
    if (meridiem === 'pm' && hours !== 12) hours += 12;
    if (meridiem === 'am' && hours === 12) hours = 0;
  } else {
    if (hours < 0 || hours > 23) return null;
  }

  return {
    totalMinutes: hours * 60 + minutes,
    formatted: `${String(hours).padStart(2, '0')}:${String(minutes).padStart(2, '0')}`,
  };
}

function parseTimeRangeValue(rawTime) {
  const cleaned = String(rawTime || '').trim().toLowerCase().replace(/[.]+$/g, '').trim();
  if (!cleaned) return null;

  if (cleaned === 'closed' || cleaned === 'off' || cleaned === 'close' || cleaned === 'none') {
    return 'closed';
  }

  // Split on "-", "–", "—", or "to"
  const parts = cleaned.split(/\s*(?:[-–—]|\bto\b)\s*/).filter(Boolean);
  if (parts.length !== 2) return null;

  const open = parseSingleClockTime(parts[0]);
  const close = parseSingleClockTime(parts[1]);
  if (!open || !close) return null;
  if (open.totalMinutes >= close.totalMinutes) return null;

  return `${open.formatted}-${close.formatted}`;
}

function parseWorkingHoursInput(input, baseHours = DEFAULT_WORKING_HOURS) {
  const raw = String(input || '').trim();
  if (!raw) {
    return { valid: false, error: 'Please enter your working hours.' };
  }

  const allDays = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];
  const dayAbbrevMap = {
    mon: 'monday', monday: 'monday',
    tue: 'tuesday', tues: 'tuesday', tuesday: 'tuesday',
    wed: 'wednesday', weds: 'wednesday', wednesday: 'wednesday',
    thu: 'thursday', thur: 'thursday', thurs: 'thursday', thursday: 'thursday',
    fri: 'friday', friday: 'friday',
    sat: 'saturday', saturday: 'saturday',
    sun: 'sunday', sunday: 'sunday',
  };

  const result = { ...(baseHours || DEFAULT_WORKING_HOURS) };
  const segments = raw
    .split(/[,;\n]+/)
    .map((s) => s.trim())
    .filter(Boolean);

  if (segments.length === 0) {
    return { valid: false, error: 'Please enter at least one day and opening time.' };
  }

  let matchedSegments = 0;

  for (const segment of segments) {
    // Normalize spaces around day range dashes like "mon - fri 8am-6pm" -> "mon-fri 8am-6pm"
    const normalized = segment
      .replace(/:/g, (m, offset, str) => {
        // Keep colons inside clock times (digit:digit), replace label colons like "Mon-Fri:" with space
        const prev = str[offset - 1];
        const next = str[offset + 1];
        return /\d/.test(prev || '') && /\d/.test(next || '') ? ':' : ' ';
      })
      .replace(/\b(mon(?:day)?|tue(?:s|sday)?|wed(?:s|nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\s*(?:[-–—]|\bto\b)\s*(mon(?:day)?|tue(?:s|sday)?|wed(?:s|nesday)?|thu(?:r|rs|rsday)?|fri(?:day)?|sat(?:urday)?|sun(?:day)?)\b/gi, '$1-$2')
      .trim();

    const parts = normalized.split(/\s+/);
    if (parts.length < 2) {
      return { valid: false, error: `Could not read "${segment}". Include both day(s) and time (e.g. mon-fri 8am-6pm).` };
    }

    const dayToken = parts[0].toLowerCase();
    const timeRaw = parts.slice(1).join(' ').trim();
    const parsedTime = parseTimeRangeValue(timeRaw);

    if (!parsedTime) {
      return {
        valid: false,
        error: `Invalid time "${timeRaw}" in "${segment}". Use a valid range like 8am-6pm, 08:00-18:00, or closed (opening time must be before closing time).`,
      };
    }

    let targetDays = [];
    if (dayToken === 'weekdays') {
      targetDays = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday'];
    } else if (dayToken === 'weekend' || dayToken === 'weekends') {
      targetDays = ['saturday', 'sunday'];
    } else if (dayToken === 'daily' || dayToken === 'everyday' || dayToken === 'all') {
      targetDays = [...allDays];
    } else if (dayToken.includes('-')) {
      const [startDay, endDay] = dayToken.split('-');
      const startFull = dayAbbrevMap[startDay];
      const endFull = dayAbbrevMap[endDay];
      if (!startFull || !endFull) {
        return { valid: false, error: `Unrecognized day range "${dayToken}".` };
      }
      const startIdx = allDays.indexOf(startFull);
      const endIdx = allDays.indexOf(endFull);
      if (startIdx <= endIdx) {
        targetDays = allDays.slice(startIdx, endIdx + 1);
      } else {
        targetDays = [...allDays.slice(startIdx), ...allDays.slice(0, endIdx + 1)];
      }
    } else {
      const fullDay = dayAbbrevMap[dayToken];
      if (!fullDay) {
        return { valid: false, error: `Unrecognized day "${parts[0]}". Use days like mon, tue, mon-fri, sat, sun.` };
      }
      targetDays = [fullDay];
    }

    for (const day of targetDays) {
      result[day] = parsedTime;
    }
    matchedSegments++;
  }

  if (matchedSegments === 0) {
    return { valid: false, error: 'Please specify valid working hours.' };
  }

  const hasOpenDay = allDays.some((d) => result[d] !== 'closed');
  if (!hasOpenDay) {
    return { valid: false, error: 'Your salon must be open at least one day of the week.' };
  }

  return { valid: true, workingHours: result };
}

async function handlePaymentConfirmation(phone, tenant, body) {
  // Parse: PAID <amount> <method>
  const parts = body.trim().split(/\s+/);
  const amount = parts[1];
  const method = parts.slice(2).join(' ') || 'Not specified';

  // Notify super admin
  const adminPhone = process.env.SUPER_ADMIN_PHONE || process.env.BOT_PHONE_NUMBER;
  if (adminPhone) {
    sendMessage(
      adminPhone,
      `💰 *Payment Report*\n\n` +
      `Salon: *${tenant.name}*\n` +
      `Phone: ${phone}\n` +
      `Amount: $${amount}\n` +
      `Method: ${method}\n\n` +
      `To activate, go to: /admin/salon/${tenant.id}`
    ).catch((err) => logger.error(`Failed to notify admin of payment: ${err.message}`));
  }

  return sendMessage(
    phone,
    `✅ *Payment Reported!*\n\n` +
    `Amount: $${amount}\n` +
    `Method: ${method}\n\n` +
    `Thank you! We're verifying your payment and will activate your account shortly. You'll receive a confirmation message once active.`
  );
}

// --- PDF Export ---

async function generateAppointmentsPDF(phone, tenant) {
  try {
    const appointments = await appointmentModel.findAllByTenant(tenant.id);

    if (appointments.length === 0) {
      return sendMessage(phone, '📭 No appointments to export.\n\nType *2* to see upcoming appointments.\n_Type *BACK* for main menu_');
    }

    // Create PDF
    const doc = new PDFDocument();
    const fileName = `appointments_${tenant.booking_code}_${new Date().toISOString().split('T')[0]}.pdf`;
    const filePath = path.join(__dirname, '..', 'temp', fileName);

    // Ensure temp directory exists
    if (!fs.existsSync(path.dirname(filePath))) {
      fs.mkdirSync(path.dirname(filePath), { recursive: true });
    }

    const stream = fs.createWriteStream(filePath);
    doc.pipe(stream);

    // Header
    doc.fontSize(20).text(tenant.name, 50, 50);
    doc.fontSize(12).text(`Appointment Report - ${new Date().toLocaleDateString()}`, 50, 75);
    doc.moveDown();

    // Table header
    doc.fontSize(10).text('Date', 50, 110);
    doc.text('Time', 150, 110);
    doc.text('Client Name', 220, 110);
    doc.text('Service', 380, 110);

    doc.moveTo(50, 125).lineTo(550, 125).stroke();

    let y = 135;

    for (const appt of appointments) {
      const hTime = toHarareTime(appt.start_time);
      const dateStr = hTime.toISOString().split('T')[0];
      const timeStr = formatTime(hTime);

      // Check if we need a new page
      if (y > 700) {
        doc.addPage();
        y = 50;
      }

      doc.fontSize(9).text(dateStr, 50, y);
      doc.text(timeStr, 150, y);
      doc.text(appt.client_name, 220, y);
      doc.text(appt.service_name || 'N/A', 380, y);

      y += 20;
    }

    doc.end();

    // Wait for file to be written
    await new Promise((resolve, reject) => {
      stream.on('finish', resolve);
      stream.on('error', reject);
    });

    // Send file via WhatsApp (if supported) or provide download link
    // For now, send confirmation message
    return sendMessage(
      phone,
      `📄 *Appointments PDF Generated!*\n\n` +
      `✅ Found ${appointments.length} appointments\n` +
      `📁 File: ${fileName}\n\n` +
      `The PDF contains all confirmed appointments in chronological order with client names, dates, and times.\n\n` +
      `*Note:* PDF download feature coming soon. For now, use *2* (APPOINTMENTS) to view your schedule.\n\n` +
      `_Type *BACK* for main menu_`
    );
  } catch (err) {
    logger.error(`PDF generation error: ${err.message}`);
    return sendMessage(phone, '❌ Error generating PDF. Please try again.');
  }
}

// --- Edit Service ---

async function startEditService(phone, tenant, serviceIdOrName = null) {
  const services = await serviceModel.findByTenant(tenant.id);

  if (services.length === 0) {
    return sendMessage(phone, '❌ You have no services to edit. Add one first with *ADD SERVICE* (4)');
  }

  // If service ID or name provided, try to find it
  if (serviceIdOrName) {
    let service = null;
    const arg = serviceIdOrName.trim();

    // First, try to parse as a list number (1, 2, 3...)
    const listNum = parseInt(arg, 10);
    if (!isNaN(listNum) && listNum >= 1 && listNum <= services.length) {
      service = services[listNum - 1]; // Convert to 0-based index
    } else {
      // Try by ID
      const byId = services.find(s => s.id.toString() === arg);
      if (byId) {
        service = byId;
      } else {
        // Try by name (case insensitive)
        const byName = services.find(s => s.name.toLowerCase() === arg.toLowerCase());
        if (byName) {
          service = byName;
        }
      }
    }

    if (!service) {
      const serviceList = services.map((s, i) => `${formatEmojiNumber(i + 1)} ${s.name} (${s.duration_minutes} min, $${s.price})`).join('\n');
      return sendMessage(
        phone,
        `❌ Service "${arg}" not found.\n\n` +
        `Available services:\n${serviceList}\n\n` +
        `Type e.g *EDIT SERVICE 1* to edit, or *BACK* to return to menu.`
      );
    }

    // Start edit flow
    await sessionService.setSession(phone, {
      role: 'admin',
      state: 'edit_service_select_field',
      tenant_id: tenant.id,
      context: {
        edit_service_id: service.id,
        edit_service_name: service.name,
        edit_service_duration: service.duration_minutes,
        edit_service_price: service.price,
      },
    });

    return sendMessage(
      phone,
      `✏️ *Editing Service: ${service.name}*\n\n` +
      `Current details:\n` +
      `• Name: ${service.name}\n` +
      `• Duration: ${service.duration_minutes} minutes\n` +
      `• Price: $${service.price}\n\n` +
      `What would you like to edit?\n\n` +
      `1️⃣ *Name*\n` +
      `2️⃣ *Duration*\n` +
      `3️⃣ *Price*\n` +
      `4️⃣ *Multiple fields*\n\n` +
      `Type the *NUMBER* to select. _Type *BACK* to return to menu, or *CANCEL* to abort._`
    );
  }

  // Show list of services to select from (numbered 1, 2, 3...)
  const serviceList = services.map((s, i) => `${formatEmojiNumber(i + 1)} ${s.name} (${s.duration_minutes} min, $${s.price})`).join('\n');

  return sendMessage(
    phone,
    `✏️ *Edit Service*\n\n` +
    `Select a service to edit:\n\n${serviceList}\n\n` +
    `Type e.g *EDIT SERVICE 1* to edit, or *BACK* to return to menu.`
  );
}

async function handleEditServiceState(phone, body, session, tenant) {
  const state = session.state;
  const ctx = session.context;
  const lowerBody = body.trim().toLowerCase();

  if (lowerBody === 'cancel' || lowerBody === 'back') {
    await sessionService.clearSession(phone);
    return sendMessage(phone, '✏️ Service editing cancelled. Type *HELP* for menu.');
  }

  switch (state) {
    case 'edit_service_select_field':
      return handleEditServiceSelectField(phone, body, session, tenant);
    case 'edit_service_name':
      return handleEditServiceName(phone, body, session, tenant);
    case 'edit_service_duration':
      return handleEditServiceDuration(phone, body, session, tenant);
    case 'edit_service_price':
      return handleEditServicePrice(phone, body, session, tenant);
    case 'edit_service_multi_name':
      return handleEditServiceMultiName(phone, body, session, tenant);
    case 'edit_service_multi_duration':
      return handleEditServiceMultiDuration(phone, body, session, tenant);
    case 'edit_service_multi_price':
      return handleEditServiceMultiPrice(phone, body, session, tenant);
    default:
      await sessionService.clearSession(phone);
      return sendMessage(phone, '❌ Something went wrong. Please try again.');
  }
}

async function handleEditServiceSelectField(phone, body, session, tenant) {
  const input = body.trim();
  const lowerInput = input.toLowerCase();
  const num = parseInt(input, 10);
  const ctx = session.context;

  if (lowerInput === 'back') {
    await sessionService.clearSession(phone);
    return showHelp(phone, tenant);
  }

  if (num === 1 || lowerInput === 'name') {
    await sessionService.updateSession(phone, {
      state: 'edit_service_name',
      context: { ...ctx, prev_state: 'edit_service_select_field' },
    });
    return sendMessage(phone, `✏️ Current name: *${ctx.edit_service_name}*\n\nEnter the new service name:\n\n_Type *BACK* to return to menu_`);
  }

  if (num === 2 || lowerInput === 'duration') {
    await sessionService.updateSession(phone, {
      state: 'edit_service_duration',
      context: { ...ctx, prev_state: 'edit_service_select_field' },
    });
    return sendMessage(phone, `✏️ Current duration: *${ctx.edit_service_duration} minutes*\n\nEnter the new duration in minutes:\n\n_Type *BACK* to return to menu_`);
  }

  if (num === 3 || lowerInput === 'price') {
    await sessionService.updateSession(phone, {
      state: 'edit_service_price',
      context: { ...ctx, prev_state: 'edit_service_select_field' },
    });
    return sendMessage(phone, `✏️ Current price: *$${ctx.edit_service_price}*\n\nEnter the new price (e.g., 25 or 25.50):\n\n_Type *BACK* to return to menu_`);
  }

  if (num === 4 || lowerInput === 'multiple' || lowerInput === 'multi') {
    await sessionService.updateSession(phone, {
      state: 'edit_service_multi_name',
      context: { ...ctx, prev_state: 'edit_service_select_field' },
    });
    return sendMessage(phone, `✏️ Let's edit all fields.\n\nCurrent name: *${ctx.edit_service_name}*\nEnter the new service name (or type *SAME* to keep it):\n\n_Type *BACK* to return to menu_`);
  }

  return sendMessage(
    phone,
    formatInvalidOptionMessage(4, '_Type *BACK* to return to menu, or *CANCEL* to abort._')
  );
}

async function handleEditServiceName(phone, body, session, tenant) {
  const lowerBody = body.trim().toLowerCase();
  const newName = body.trim();
  const ctx = session.context;

  if (lowerBody === 'back') {
    await sessionService.updateSession(phone, {
      state: 'edit_service_select_field',
      context: { ...ctx },
    });
    return sendMessage(phone, `✏️ *Editing Service: ${ctx.edit_service_name}*\n\nWhat would you like to edit?\n\n1️⃣ *Name*\n2️⃣ *Duration*\n3️⃣ *Price*\n4️⃣ *Multiple fields*\n\nType the *NUMBER* to select. _Type *BACK* to return to menu, or *CANCEL* to abort._`);
  }

  if (newName.length < 2) {
    return sendMessage(phone, '❌ Service name must be at least 2 characters. Try again:\n\n_Type *BACK* to return to menu_');
  }

  try {
    await serviceModel.update(ctx.edit_service_id, tenant.id, { name: newName });
    await sessionService.clearSession(phone);
    return sendMessage(phone, `✅ Service name updated!\n\n*${ctx.edit_service_name}* → *${newName}*\n\nType *BACK* for main menu or *3* to see your updated services.`);
  } catch (err) {
    logger.error(`Edit service name error: ${err.message}`);
    return sendMessage(phone, '❌ Error updating service. Please try again.');
  }
}

async function handleEditServiceDuration(phone, body, session, tenant) {
  const lowerBody = body.trim().toLowerCase();
  const minutes = parseInt(body.trim(), 10);
  const ctx = session.context;

  if (lowerBody === 'back') {
    await sessionService.updateSession(phone, {
      state: 'edit_service_select_field',
      context: { ...ctx },
    });
    return sendMessage(phone, `✏️ *Editing Service: ${ctx.edit_service_name}*\n\nWhat would you like to edit?\n\n1️⃣ *Name*\n2️⃣ *Duration*\n3️⃣ *Price*\n4️⃣ *Multiple fields*\n\nType the *NUMBER* to select. _Type *BACK* to return to menu, or *CANCEL* to abort._`);
  }

  if (isNaN(minutes) || minutes < 5 || minutes > 480) {
    return sendMessage(phone, '❌ Please enter a valid duration between 5 and 480 minutes. Try again:\n\n_Type *BACK* to return to menu_');
  }

  try {
    await serviceModel.update(ctx.edit_service_id, tenant.id, { durationMinutes: minutes });
    await sessionService.clearSession(phone);
    return sendMessage(phone, `✅ Service duration updated!\n\n*${ctx.edit_service_name}*: ${ctx.edit_service_duration} min → ${minutes} min\n\nType *BACK* for main menu or *3* to see your updated services.`);
  } catch (err) {
    logger.error(`Edit service duration error: ${err.message}`);
    return sendMessage(phone, '❌ Error updating service. Please try again.');
  }
}

async function handleEditServicePrice(phone, body, session, tenant) {
  const lowerBody = body.trim().toLowerCase();
  const price = parseFloat(body.trim());
  const ctx = session.context;

  if (lowerBody === 'back') {
    await sessionService.updateSession(phone, {
      state: 'edit_service_select_field',
      context: { ...ctx },
    });
    return sendMessage(phone, `✏️ *Editing Service: ${ctx.edit_service_name}*\n\nWhat would you like to edit?\n\n1️⃣ *Name*\n2️⃣ *Duration*\n3️⃣ *Price*\n4️⃣ *Multiple fields*\n\nType the *NUMBER* to select. _Type *BACK* to return to menu, or *CANCEL* to abort._`);
  }

  if (isNaN(price) || price < 0) {
    return sendMessage(phone, '❌ Please enter a valid price (e.g., 25 or 25.50). Try again:\n\n_Type *BACK* to return to menu_');
  }

  try {
    await serviceModel.update(ctx.edit_service_id, tenant.id, { price });
    await sessionService.clearSession(phone);
    return sendMessage(phone, `✅ Service price updated!\n\n*${ctx.edit_service_name}*: $${ctx.edit_service_price} → $${price}\n\nType *BACK* for main menu or *3* to see your updated services.`);
  } catch (err) {
    logger.error(`Edit service price error: ${err.message}`);
    return sendMessage(phone, '❌ Error updating service. Please try again.');
  }
}

async function handleEditServiceMultiName(phone, body, session, tenant) {
  const input = body.trim();
  const lowerInput = input.toLowerCase();
  const ctx = session.context;

  if (lowerInput === 'back') {
    await sessionService.updateSession(phone, {
      state: 'edit_service_select_field',
      context: { ...ctx },
    });
    return sendMessage(phone, `✏️ *Editing Service: ${ctx.edit_service_name}*\n\nWhat would you like to edit?\n\n1️⃣ *Name*\n2️⃣ *Duration*\n3️⃣ *Price*\n4️⃣ *Multiple fields*\n\nType the *NUMBER* to select. _Type *BACK* to return to menu, or *CANCEL* to abort._`);
  }

  const newName = lowerInput === 'same' ? ctx.edit_service_name : input;

  await sessionService.updateSession(phone, {
    state: 'edit_service_multi_duration',
    context: { ...ctx, new_service_name: newName, prev_state: 'edit_service_multi_name' },
  });

  return sendMessage(phone, `✏️ *Editing Service: ${ctx.edit_service_name}*\n\nCurrent duration: *${ctx.edit_service_duration} minutes*\n\nEnter the new duration in minutes (or type *SAME*):\n\n_Type *BACK* to return to menu_`);
}

async function handleEditServiceMultiDuration(phone, body, session, tenant) {
  const input = body.trim();
  const lowerInput = input.toLowerCase();
  const ctx = session.context;

  if (lowerInput === 'back') {
    await sessionService.updateSession(phone, {
      state: 'edit_service_multi_name',
      context: { ...ctx },
    });
    return sendMessage(phone, `✏️ *Editing Service: ${ctx.edit_service_name}*\n\nCurrent name: *${ctx.edit_service_name}*\n\nEnter the new service name (or type *SAME* to keep it):\n\n_Type *BACK* to return to menu_`);
  }

  let newDuration;
  if (lowerInput === 'same') {
    newDuration = ctx.edit_service_duration;
  } else {
    newDuration = parseInt(input, 10);
    if (isNaN(newDuration) || newDuration < 5 || newDuration > 480) {
      return sendMessage(phone, '❌ Please enter a valid duration (5-480 min) or *SAME*. Try again:\n\n_Type *BACK* to return to menu_');
    }
  }

  await sessionService.updateSession(phone, {
    state: 'edit_service_multi_price',
    context: { ...ctx, new_service_duration: newDuration, prev_state: 'edit_service_multi_duration' },
  });

  return sendMessage(phone, `✏️ *Editing Service: ${ctx.edit_service_name}*\n\nCurrent price: *$${ctx.edit_service_price}*\n\nEnter the new price (or type *SAME*):\n\n_Type *BACK* to return to menu_`);
}

async function handleEditServiceMultiPrice(phone, body, session, tenant) {
  const input = body.trim();
  const lowerInput = input.toLowerCase();
  const ctx = session.context;

  if (lowerInput === 'back') {
    await sessionService.updateSession(phone, {
      state: 'edit_service_multi_duration',
      context: { ...ctx },
    });
    return sendMessage(phone, `✏️ *Editing Service: ${ctx.edit_service_name}*\n\nCurrent duration: *${ctx.edit_service_duration} minutes*\n\nEnter the new duration in minutes (or type *SAME*):\n\n_Type *BACK* to return to menu_`);
  }

  let newPrice;
  if (lowerInput === 'same') {
    newPrice = ctx.edit_service_price;
  } else {
    newPrice = parseFloat(input);
    if (isNaN(newPrice) || newPrice < 0) {
      return sendMessage(phone, '❌ Please enter a valid price or *SAME*. Try again:\n\n_Type *BACK* to return to menu_');
    }
  }

  try {
    await serviceModel.update(ctx.edit_service_id, tenant.id, {
      name: ctx.new_service_name,
      durationMinutes: ctx.new_service_duration,
      price: newPrice,
    });
    await sessionService.clearSession(phone);
    return sendMessage(
      phone,
      `✅ Service updated successfully!\n\n` +
      `*${ctx.edit_service_name}* → *${ctx.new_service_name}*\n` +
      `Duration: ${ctx.edit_service_duration} min → ${ctx.new_service_duration} min\n` +
      `Price: $${ctx.edit_service_price} → $${newPrice}\n\n` +
      `Type *BACK* for main menu or *3* to see your updated services.`
    );
  } catch (err) {
    logger.error(`Edit service multi error: ${err.message}`);
    return sendMessage(phone, '❌ Error updating service. Please try again.');
  }
}

// --- 1-Tap Mobile Web Salon Setup Editor (Services + Booking Deposit Settings) ---

async function sendWebServiceEditorLink(phone, tenant) {
  const setupLink = await generateServiceSetupLink(tenant.id);
  await sessionService.clearSession(phone);

  return sendMessage(
    phone,
    `🌐 *Salon Setup — ${tenant.name}*\n\n` +
    `Tap the link below to add or edit your services, prices, durations, and *booking deposit settings* on one simple form:\n\n` +
    `${setupLink}\n\n` +
    `_(Link valid for 24 hours. Type *HELP* or *9* anytime for the main menu.)_`
  );
}

// --- Booking Deposit & Proof of Payment Verification ---

async function listPendingApprovals(phone, tenant) {
  const pending = await appointmentModel.findPendingForTenant(tenant.id);
  if (pending.length === 0) {
    return sendMessage(
      phone,
      `✅ No pending deposit payments right now.\n\n` +
      `To turn booking deposits ON/OFF or change your deposit amount, type *12* to open your setup form.`
    );
  }

  const lines = pending.map((a, i) => {
    const hTime = toHarareTime(a.start_time);
    const dateStr = hTime.toISOString().split('T')[0];
    const timeStr = formatTime(hTime);
    const statusLabel = a.status === 'pending_approval' ? '🔍 POP Received (Needs Review)' : '⏳ Awaiting Client POP';
    const refLine = a.pop_reference ? `\n   📝 POP: ${a.pop_reference.substring(0, 100)}` : '';
    return (
      `${formatEmojiNumber(i + 1)} *#${a.id}* — ${a.client_name} (${a.service_name || 'Service'})\n` +
      `   📅 ${formatDateLong(dateStr)} at ${timeStr} | 💰 ${formatCurrency(a.deposit_amount || 0)}\n` +
      `   ${statusLabel}${refLine}`
    );
  });

  return sendMessage(
    phone,
    `💸 *Pending Deposit Bookings (${pending.length})*\n\n` +
    `${lines.join('\n\n')}\n\n` +
    `✅ Type *APPROVE <id>* to confirm a booking\n` +
    `❌ Type *REJECT <id> [reason]* to decline & release the slot`
  );
}

async function resolvePendingIdForOwner(tenantId, rawIdArg) {
  const idStr = (rawIdArg || '').trim().replace(/^#/, '');
  if (idStr) {
    const parsed = parseInt(idStr, 10);
    return isNaN(parsed) ? { error: 'invalid_id' } : { id: parsed };
  }
  const pending = await appointmentModel.findPendingForTenant(tenantId);
  const awaitingReview = pending.filter((a) => a.status === 'pending_approval');
  if (awaitingReview.length === 1) {
    return { id: awaitingReview[0].id };
  }
  if (pending.length === 1) {
    return { id: pending[0].id };
  }
  return { error: pending.length === 0 ? 'none' : 'ambiguous', count: pending.length };
}

async function handleApprovePayment(phone, tenant, idArg) {
  const resolved = await resolvePendingIdForOwner(tenant.id, idArg);
  if (resolved.error === 'none') {
    return sendMessage(phone, '✅ There are no pending deposit bookings to approve right now.');
  }
  if (resolved.error === 'ambiguous') {
    return sendMessage(phone, `You have ${resolved.count} pending bookings. Type *13* (PENDING) to see IDs, then reply *APPROVE <id>*.`);
  }
  if (resolved.error === 'invalid_id') {
    return sendMessage(phone, '❌ Please enter a valid booking ID. Example: *APPROVE 42*');
  }

  const approved = await appointmentModel.approvePayment(resolved.id, tenant.id);
  if (!approved) {
    return sendMessage(phone, `❌ Pending booking *#${resolved.id}* not found or already processed. Type *13* to see pending bookings.`);
  }

  const full = await appointmentModel.findById(approved.id);
  const hTime = toHarareTime(approved.start_time);
  const dateStr = hTime.toISOString().split('T')[0];
  const timeStr = formatTime(hTime);
  const serviceName = full?.service_name || 'Service';
  const locationLine = tenant.location ? `📍 ${tenant.location}\n` : '';

  // Notify client immediately that their booking is now confirmed
  sendMessage(
    approved.client_phone,
    `✅ *Booking Confirmed!*\n\n` +
    `Your deposit has been verified by *${tenant.name}*! 💕\n\n` +
    `💇 *Service:* ${serviceName}\n` +
    `📅 *Date:* ${formatDateLong(dateStr)}\n` +
    `🕐 *Time:* ${timeStr}\n` +
    locationLine +
    `🆔 *Appointment:* #${approved.id}\n\n` +
    `We look forward to seeing you! Type *MY APPOINTMENT* anytime to view details or *RESCHEDULE* if needed. 🎉`
  ).catch((err) => logger.error(`Failed notifying client of payment approval #${approved.id}: ${err.message}`));

  return sendMessage(
    phone,
    `✅ *Booking #${approved.id} Confirmed!*\n\n` +
    `👤 Client: *${approved.client_name}*\n` +
    `💇 Service: *${serviceName}*\n` +
    `📅 ${formatDateLong(dateStr)} at ${timeStr}\n` +
    `💰 Deposit Verified: ${formatCurrency(approved.deposit_amount || 0)}\n\n` +
    `We've sent a confirmation message to the client and added this booking to your schedule.`
  );
}

async function handleRejectPayment(phone, tenant, rawArg) {
  const parts = (rawArg || '').trim().split(/\s+/).filter(Boolean);
  let idPart = '';
  let reason = '';

  if (parts.length > 0 && /^#?\d+$/.test(parts[0])) {
    idPart = parts[0];
    reason = parts.slice(1).join(' ').trim();
  } else {
    reason = parts.join(' ').trim();
  }

  const resolved = await resolvePendingIdForOwner(tenant.id, idPart);
  if (resolved.error === 'none') {
    return sendMessage(phone, '✅ There are no pending deposit bookings to reject right now.');
  }
  if (resolved.error === 'ambiguous') {
    return sendMessage(phone, `You have ${resolved.count} pending bookings. Type *13* (PENDING) to see IDs, then reply *REJECT <id> [reason]*.`);
  }
  if (resolved.error === 'invalid_id') {
    return sendMessage(phone, '❌ Please enter a valid booking ID. Example: *REJECT 42* or *REJECT 42 Payment not received*');
  }

  const rejected = await appointmentModel.rejectPayment(resolved.id, tenant.id, reason || null);
  if (!rejected) {
    return sendMessage(phone, `❌ Pending booking *#${resolved.id}* not found or already processed. Type *13* to see pending bookings.`);
  }

  const full = await appointmentModel.findById(rejected.id);
  const hTime = toHarareTime(rejected.start_time);
  const dateStr = hTime.toISOString().split('T')[0];
  const timeStr = formatTime(hTime);
  const serviceName = full?.service_name || 'Service';
  const reasonLine = reason ? `\n📝 *Reason:* ${reason}\n` : '\n';

  // Notify client clearly
  sendMessage(
    rejected.client_phone,
    `❌ *Booking Not Confirmed (#${rejected.id})*\n\n` +
    `*${tenant.name}* could not verify your deposit for *${serviceName}* on *${formatDateLong(dateStr)}* at *${timeStr}*.` +
    reasonLine +
    `\nThe reserved slot has been released. If you believe this is a mistake, please contact *${tenant.name}* directly or re-book with valid Proof of Payment.`
  ).catch((err) => logger.error(`Failed notifying client of payment rejection #${rejected.id}: ${err.message}`));

  return sendMessage(
    phone,
    `❌ *Booking #${rejected.id} Declined*\n\n` +
    `The client (*${rejected.client_name}*) has been notified and the time slot is now open for other bookings.`
  );
}

module.exports = {
  handleAdminMessage,
  startRegistration,
  handleRegistrationState,
  handleRegistrationSubState,
};
