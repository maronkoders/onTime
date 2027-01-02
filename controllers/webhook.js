const tenantModel = require('../models/tenant');
const clientModel = require('../models/client');
const appointmentModel = require('../models/appointment');
const sessionService = require('../services/session');
const adminController = require('./admin');
const clientController = require('./client');
const {
  normalizePhone,
  extractBookingCode,
  isRegisterCommand,
  generateBookingLink,
  generateRegisterLink,
} = require('../utils/helpers');
const logger = require('../utils/logger');

async function handleIncoming(req, res) {
  // Respond quickly to Twilio to avoid timeout
  res.status(200).send('<Response></Response>');

  try {
    const from = req.body.From || '';
    const body = (req.body.Body || '').trim();
    const lat = req.body.Latitude !== undefined ? parseFloat(req.body.Latitude) : NaN;
    const lng = req.body.Longitude !== undefined ? parseFloat(req.body.Longitude) : NaN;
    const locationMedia = Number.isFinite(lat) && Number.isFinite(lng)
      ? { type: 'location', latitude: lat, longitude: lng, address: req.body.Address || null }
      : null;

    if (!from || (!body && !locationMedia)) {
      logger.warn('Received webhook with missing From or Body');
      return;
    }

    const phone = normalizePhone(from);
    logger.info(`Incoming message from ${phone}: ${body || '[location]'}`);

    await routeMessage(phone, body, locationMedia);
  } catch (err) {
    logger.error(`Webhook handler error: ${err.message}`, { stack: err.stack });
  }
}

async function routeMessage(phone, body = '', media = null, phoneAliases = []) {
  const safeBody = (body || '').trim();
  const lowerBody = safeBody.toLowerCase();
  // Strip trailing sentence punctuation (e.g. mobile keyboards auto-adding "." to "register.")
  const cleanCommand = lowerBody.replace(/[.!?,]+$/g, '').trim();

  // Get existing session
  let session = await sessionService.getSession(phone);
  let sessionPhone = phone;

  if (!session) {
    for (const alias of phoneAliases) {
      if (!alias || alias === phone) continue;
      const aliasSession = await sessionService.getSession(alias);
      if (aliasSession) {
        session = aliasSession;
        sessionPhone = alias;
        break;
      }
    }
  }

  if (session && sessionPhone !== phone) {
    logger.info(`Migrating WhatsApp session from ${sessionPhone} to canonical phone ${phone}`);
    await sessionService.setSession(phone, session);
    await sessionService.clearSession(sessionPhone);
  }
  // Check if user is a salon owner
  const tenant = await tenantModel.findByPhone(phone);

  const hasActiveSession = Boolean(session && session.state);

  // --- Handle "register" command / CTA link ---
  if (isRegisterCommand(safeBody, { hasActiveSession })) {
    if (tenant) {
      await sessionService.clearSession(phone);
      const { sendMessage } = require('../services/whatsapp');
      const link = generateBookingLink(process.env.BOT_PHONE_NUMBER, tenant.booking_code);
      return sendMessage(
        phone,
        `You already have a registered salon: *${tenant.name}*.\n\n` +
        `🔗 Your client booking link _(clients just tap & press Send)_:\n${link}\n\n` +
        `Type *7* for a ready-to-forward client invite or *HELP* for all commands.`
      );
    }
    return adminController.startRegistration(phone);
  }

  // --- Handle "edit_services" quick shortcut (e.g. https://wa.me/<bot>?text=edit_services) ---
  if (cleanCommand === 'edit_services' || cleanCommand === 'edit services') {
    if (tenant) {
      await sessionService.clearSession(phone);
      return adminController.handleAdminMessage(phone, 'edit_services', null, tenant);
    }
    const { sendMessage } = require('../services/whatsapp');
    const registerLink = generateRegisterLink(process.env.BOT_PHONE_NUMBER);
    return sendMessage(
      phone,
      `❌ You don't have a registered salon linked to this WhatsApp number.\n\n` +
      `Type *REGISTER* (or tap the link below and press *Send*) to set up your salon first:\n${registerLink}`
    );
  }

  // --- Handle "book <CODE>" command / CTA link ---
  const allowBareBookingCommand = !(session && session.role === 'admin' && session.state);
  const bookingCode = extractBookingCode(safeBody, { allowBareCommand: allowBareBookingCommand });
  if (bookingCode) {
    return clientController.startBooking(phone, bookingCode);
  }

  // --- Check if client has an active pending_payment booking awaiting Proof of Payment ---
  // Checked BEFORE session TTL so clients who take >30 min to pay can still upload POP seamlessly
  if (!tenant && lowerBody !== 'my appointment' && lowerBody !== 'my appointments') {
    let pendingPaymentAppt = await appointmentModel.findPendingPaymentByClientPhone(phone);
    if (!pendingPaymentAppt) {
      for (const alias of phoneAliases) {
        if (!alias || alias === phone) continue;
        pendingPaymentAppt = await appointmentModel.findPendingPaymentByClientPhone(alias);
        if (pendingPaymentAppt) break;
      }
    }
    if (pendingPaymentAppt) {
      return clientController.handlePopSubmission(phone, safeBody, media, pendingPaymentAppt);
    }
  }

  // --- Handle active session ---
  if (session) {
    // Check registration flow states
    const regStates = [
      'awaiting_salon_name',
      'awaiting_location',
      'awaiting_gps_location',
      'awaiting_working_hours',
      'awaiting_custom_working_hours',
      'awaiting_service_provider_type',
      'awaiting_first_service_name',
      'awaiting_first_service_duration',
      'awaiting_first_service_price',
    ];

    if (regStates.includes(session.state)) {
      // If tenant already exists (e.g., partial failure after tenant insert), recover cleanly into admin mode
      if (tenant) {
        await sessionService.clearSession(phone);
        return adminController.handleAdminMessage(phone, safeBody, null, tenant);
      }
      return adminController.handleRegistrationState(phone, safeBody, session, media);
    }

    // Registration sub-states (adding more services during setup)
    const regSubStates = [
      'awaiting_more_services',
      'awaiting_reg_service_duration',
      'awaiting_reg_service_price',
    ];

    if (regSubStates.includes(session.state)) {
      return adminController.handleRegistrationSubState(phone, body, session);
    }

    // Admin states (add service flow)
    if (session.role === 'admin' && tenant) {
      return adminController.handleAdminMessage(phone, body, session, tenant);
    }

    // Client states (booking flow)
    if (session.role === 'client') {
      return clientController.handleClientMessage(phone, safeBody, session, media);
    }
  }

  // --- No active session ---

  // If salon owner, route to admin handler
  if (tenant) {
    // Create a basic admin session
    await sessionService.setSession(phone, {
      role: 'admin',
      state: null,
      tenant_id: tenant.id,
      context: {},
    });
    return adminController.handleAdminMessage(phone, safeBody, null, tenant);
  }

  // Check if this is a returning client
  const existingClient = await clientModel.findByPhone(phone);
  if (existingClient) {
    // Check if they have any active/upcoming appointments
    const upcomingAppointment = await appointmentModel.findActiveBookingByClientPhone(phone);
    const hasUpcoming = !!upcomingAppointment;
    
    // Create session for returning client
    await sessionService.setSession(phone, {
      role: 'client',
      state: 'menu',
      tenant_id: existingClient.preferred_tenant_id,
      context: {
        client_name: existingClient.name,
        returning_client: true,
        has_upcoming_appointment: hasUpcoming,
        upcoming_appointment: upcomingAppointment,
      },
    });
    
    return clientController.showReturningClientMenu(phone, existingClient, hasUpcoming, upcomingAppointment);
  }

  // Default: new client flow
  return clientController.handleClientMessage(phone, safeBody, session, media);
}

module.exports = { handleIncoming, routeMessage };
