const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

// --- Offline in-memory mocks (zero DB / zero WhatsApp network calls) ---
const sentMessages = [];
const sessions = new Map();

const MOCK_TENANT = {
  id: 1,
  name: 'Glow Studio Harare',
  location: 'Avondale, Harare',
  owner_phone: '+263771000001',
  booking_code: '7K9P',
  is_active: true,
  subscription_status: 'active',
  subscription_ends_at: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
  working_hours: {
    monday: '09:00-17:00',
    tuesday: '09:00-17:00',
    wednesday: '09:00-17:00',
    thursday: '09:00-17:00',
    friday: '09:00-17:00',
    saturday: '09:00-17:00',
    sunday: 'closed',
  },
  deposit_enabled: false,
  deposit_amount: 0,
};

const MOCK_SERVICES = [
  { id: 10, tenant_id: 1, name: 'Knotless Braids', duration_minutes: 120, price: '25.00' },
  { id: 11, tenant_id: 1, name: 'Gel Nails', duration_minutes: 45, price: '15.00' },
];

function registerMock(relPath, exportsObj) {
  const fullPath = require.resolve(path.join(__dirname, '..', relPath));
  require.cache[fullPath] = {
    id: fullPath,
    filename: fullPath,
    loaded: true,
    exports: exportsObj,
  };
}

// Register mocks BEFORE loading controllers/webhook.js so destructured imports use them
registerMock('config/db.js', {
  pool: {},
  query: async () => ({ rows: [] }),
});

registerMock('services/whatsapp.js', {
  sendMessage: async (to, text) => {
    sentMessages.push({ to, text });
    return { ok: true };
  },
  sendImage: async (to, buf, caption) => {
    sentMessages.push({ to, text: caption, hasImage: true });
    return { ok: true };
  },
  sendDocument: async (to, buf, filename, caption) => {
    sentMessages.push({ to, text: caption, filename });
    return { ok: true };
  },
  getConnectedPhone: () => '+263781439668',
});

registerMock('services/session.js', {
  getSession: async (phone) => sessions.get(phone) || null,
  setSession: async (phone, data) => {
    sessions.set(phone, data);
  },
  updateSession: async (phone, updates) => {
    const existing = sessions.get(phone) || { context: {} };
    sessions.set(phone, {
      ...existing,
      ...updates,
      context: { ...(existing.context || {}), ...(updates.context || {}) },
    });
  },
  clearSession: async (phone) => {
    sessions.delete(phone);
  },
});

registerMock('services/serviceImporter.js', {
  generateServiceSetupLink: async (tenantId) => `https://ontime-salon-booking.onrender.com/s/testtok${tenantId}1234`,
});

registerMock('models/tenant.js', {
  findByPhone: async (phone) => (phone === MOCK_TENANT.owner_phone ? MOCK_TENANT : null),
  findByName: async () => null,
  findByBookingCode: async (code) =>
    String(code || '').toUpperCase() === MOCK_TENANT.booking_code ? MOCK_TENANT : null,
  findById: async (id) => (id === MOCK_TENANT.id ? MOCK_TENANT : null),
  updateWorkingHours: async (id, wh) => ({ ...MOCK_TENANT, working_hours: wh }),
  getSubscriptionStatus: (tenant) => ({
    valid: Boolean(tenant && tenant.is_active),
    reason: tenant && tenant.is_active ? 'Subscription active' : 'Account deactivated',
  }),
});

registerMock('models/serviceProviderType.js', {
  getActive: async () => [],
});

registerMock('models/client.js', {
  findByPhone: async () => null,
  findOrCreate: async ({ phone, name }) => ({ id: 1, phone, name }),
});

registerMock('models/service.js', {
  findByTenant: async (tenantId) => (tenantId === MOCK_TENANT.id ? MOCK_SERVICES : []),
});

let mockMaxReschedules = 3;
let mockUpcomingAppointment = null;

registerMock('models/systemSettings.js', {
  DEFAULT_TRIAL_PERIOD_DAYS: 14,
  DEFAULT_MAX_RESCHEDULES: 3,
  getTrialPeriodDays: async () => 14,
  getMaxReschedules: async () => mockMaxReschedules,
  setMaxReschedules: async (limit) => {
    const n = parseInt(limit, 10);
    if (isNaN(n) || n < 0 || n > 50) throw new Error('Reschedule limit must be a number between 0 and 50');
    mockMaxReschedules = n;
    return { key: 'max_reschedules', value: String(n) };
  },
});

registerMock('models/appointment.js', {
  findPendingPaymentByClientPhone: async () => null,
  findActiveBookingByClientPhone: async () => null,
  findUpcomingByClientPhone: async () => mockUpcomingAppointment,
  findAllByClientPhone: async () => [],
  findByClientPhone: async () => [],
  getConfirmedForTenantOnDate: async () => [],
});

const { routeMessage } = require('../controllers/webhook');

describe('OnTime WhatsApp Message Handler — Pass/Fail Acceptance Tests', () => {
  beforeEach(() => {
    sentMessages.length = 0;
    sessions.clear();
    mockMaxReschedules = 3;
    mockUpcomingAppointment = null;
  });

  // Card: https://trello.com/c/EnPIWwIm
  // Acceptance Criteria:
  //   1. An unregistered client sending "Hi" receives the initial welcome note.
  //   2. Under "*For Clients:*", the booking instruction clearly explains they need
  //      a booking link or 4-character booking ID from their salon, hairdresser, or barber.
  //   3. It includes a concrete example (e.g. *BOOK 7K9P*).
  it('AC1 (Welcome Note Card): new client gets clear booking ID example for salon/hairdresser/barber', async () => {
    const newClientPhone = '+263779000111';
    await routeMessage(newClientPhone, 'Hi');

    assert.equal(sentMessages.length, 1);
    const reply = sentMessages[0].text;
    assert.match(reply, /\*For Clients:\*/);
    assert.match(reply, /salon, hairdresser, or barber/i);
    assert.match(reply, /booking ID/i);
    assert.match(reply, /\*BOOK 7K9P\*/);
  });

  it('AC1b (Punctuation tolerance): "register." with trailing period still starts salon registration', async () => {
    const phone = '+263779000199';
    await routeMessage(phone, 'register.');

    assert.equal(sessions.get(phone)?.state, 'awaiting_salon_name');
    assert.equal(sentMessages.length, 1);
    assert.match(sentMessages[0].text, /What is your \*salon name\*\?/i);
  });

  it('AC2a (edit_services shortcut): registered owner breaks out of stale session and gets /s/ setup link', async () => {
    sessions.set(MOCK_TENANT.owner_phone, {
      role: 'admin',
      state: 'awaiting_service_name',
      tenant_id: MOCK_TENANT.id,
      context: {},
    });

    await routeMessage(MOCK_TENANT.owner_phone, 'edit_services');

    assert.equal(sessions.has(MOCK_TENANT.owner_phone), false);
    assert.equal(sentMessages.length, 1);
    assert.match(sentMessages[0].text, /https:\/\/ontime-salon-booking\.onrender\.com\/s\//);
  });

  it('AC2b (edit_services shortcut): unregistered number is told to REGISTER first', async () => {
    await routeMessage('+263779000222', 'edit_services');

    assert.equal(sentMessages.length, 1);
    assert.match(sentMessages[0].text, /don't have a registered salon/i);
    assert.match(sentMessages[0].text, /\*REGISTER\*/);
  });

  it('AC3a (Booking Flow): unknown booking code returns clear not-found error', async () => {
    await routeMessage('+263779000333', 'book ZZZZ');

    assert.equal(sentMessages.length, 1);
    assert.match(sentMessages[0].text, /no salon found with code "ZZZZ"/i);
  });

  it('AC3b (Booking Flow): salon owner cannot book at their own salon', async () => {
    await routeMessage(MOCK_TENANT.owner_phone, 'book 7K9P');

    assert.equal(sentMessages.length, 1);
    assert.match(sentMessages[0].text, /can't book an appointment at your own salon/i);
  });

  it('AC3c (Booking Flow): new client starts booking with code, enters name, and sees service list', async () => {
    const clientPhone = '+263779000444';

    // Step 1: Client sends booking code
    await routeMessage(clientPhone, 'book 7K9P');
    assert.equal(sentMessages.length, 1);
    assert.match(sentMessages[0].text, /Welcome to \*Glow Studio Harare\*/);
    assert.match(sentMessages[0].text, /What is your \*name\*\?/);
    assert.equal(sessions.get(clientPhone)?.state, 'awaiting_name');

    // Step 2: Client enters their name
    await routeMessage(clientPhone, 'Tatenda');
    assert.equal(sentMessages.length, 2);
    assert.match(sentMessages[1].text, /1️⃣.*Knotless Braids/);
    assert.match(sentMessages[1].text, /2️⃣.*Gel Nails/);
    assert.equal(sessions.get(clientPhone)?.state, 'awaiting_service');
  });

  // Card: https://trello.com/c/LbnxGume & https://trello.com/c/Jox2rgs9
  it('AC5 (Uniform Emoji Numbering): formatEmojiNumber and date picker use keycap emoji numbers uniformly', async () => {
    const { formatEmojiNumber } = require('../utils/helpers');
    assert.equal(formatEmojiNumber(1), '1️⃣');
    assert.equal(formatEmojiNumber(5), '5️⃣');
    assert.equal(formatEmojiNumber(10), '1️⃣0️⃣');
    assert.equal(formatEmojiNumber(13), '1️⃣3️⃣');

    // Verify client date picker uses keycap emoji numbers (1️⃣, 2️⃣, ...) instead of plain "1."
    const clientPhone = '+263779000445';
    await routeMessage(clientPhone, 'book 7K9P');
    await routeMessage(clientPhone, 'Rudo');
    await routeMessage(clientPhone, '1');
    const datePrompt = sentMessages.at(-1).text;
    assert.match(datePrompt, /1️⃣ /);
    assert.doesNotMatch(datePrompt, /^1\. /m);
  });

  // Card: https://trello.com/c/ECwz73zo
  // Acceptance Criteria:
  //   1. Registration clearly prompts for BOTH physical street address (Step 1 of 2) and WhatsApp GPS pin (Step 2 of 2).
  //   2. Sharing a WhatsApp GPS pin saves latitude & longitude in session context and advances to working hours.
  //   3. Typing SKIP at the GPS step allows continuing with null coordinates.
  //   4. Sharing a GPS pin early during Step 1 remembers coordinates and asks for the written address.
  it('AC4a (Location + GPS Card): captures written address then WhatsApp GPS pin during registration', async () => {
    const ownerPhone = '+263779000555';

    await routeMessage(ownerPhone, 'register');
    await routeMessage(ownerPhone, 'Velvet Cuts');
    assert.equal(sessions.get(ownerPhone)?.state, 'awaiting_location');
    assert.match(sentMessages.at(-1).text, /Step 1 of 2 — Physical Street Address/i);

    await routeMessage(ownerPhone, 'Shop 4, 123 Samora Machel Ave, Avondale, Harare');
    assert.equal(sessions.get(ownerPhone)?.state, 'awaiting_gps_location');
    assert.match(sentMessages.at(-1).text, /Step 2 of 2 — Share GPS Pin/i);
    assert.match(sentMessages.at(-1).text, /Send your current location/i);

    await routeMessage(ownerPhone, '', { type: 'location', latitude: -17.8252, longitude: 31.0335 });
    assert.equal(sessions.get(ownerPhone)?.state, 'awaiting_working_hours');
    assert.equal(sessions.get(ownerPhone)?.context?.location, 'Shop 4, 123 Samora Machel Ave, Avondale, Harare');
    assert.equal(sessions.get(ownerPhone)?.context?.latitude, -17.8252);
    assert.equal(sessions.get(ownerPhone)?.context?.longitude, 31.0335);
  });

  it('AC4b (Location + GPS Card): allows SKIP at GPS pin step and remembers early GPS pin shared in Step 1', async () => {
    const skipPhone = '+263779000666';
    await routeMessage(skipPhone, 'register');
    await routeMessage(skipPhone, 'Skip Salon');
    await routeMessage(skipPhone, '12 Jason Moyo Ave, Harare');
    await routeMessage(skipPhone, 'SKIP');
    assert.equal(sessions.get(skipPhone)?.state, 'awaiting_working_hours');
    assert.equal(sessions.get(skipPhone)?.context?.latitude, null);
    assert.equal(sessions.get(skipPhone)?.context?.longitude, null);

    const earlyPinPhone = '+263779000777';
    await routeMessage(earlyPinPhone, 'register');
    await routeMessage(earlyPinPhone, 'Early Pin Salon');
    await routeMessage(earlyPinPhone, '', { type: 'location', latitude: -17.8011, longitude: 31.0456 });
    assert.equal(sessions.get(earlyPinPhone)?.state, 'awaiting_location');
    assert.match(sentMessages.at(-1).text, /Got your GPS location pin/i);

    await routeMessage(earlyPinPhone, '45 Borrowdale Rd, Harare');
    assert.equal(sessions.get(earlyPinPhone)?.state, 'awaiting_working_hours');
    assert.equal(sessions.get(earlyPinPhone)?.context?.latitude, -17.8011);
    assert.equal(sessions.get(earlyPinPhone)?.context?.longitude, 31.0456);
  });

  // Card: https://trello.com/c/1Z9kTVQ5
  // Acceptance Criteria:
  //   1. Working hours menu ONLY accepts 1 (Standard Hours) or 2 (Custom Hours) — rejects other inputs cleanly.
  //   2. Choosing 1 saves Standard Hours and advances to awaiting_first_service_name.
  //   3. Choosing 2 enters awaiting_custom_working_hours and accepts accommodating formats (8am-6pm, 08:00-18:00, newlines, off/closed).
  //   4. Invalid custom working hours (e.g. "Mon 18:00 - tues 787" or reversed 18:00-09:00) are strictly rejected.
  it('AC6a (Working Hours Card): working hours step only accepts 1 or 2, and option 1 saves Standard Hours', async () => {
    const phone = '+263779000801';
    await routeMessage(phone, 'register');
    await routeMessage(phone, 'Hours Salon 1');
    await routeMessage(phone, '10 Samora Machel Ave, Harare');
    await routeMessage(phone, 'SKIP');
    assert.equal(sessions.get(phone)?.state, 'awaiting_working_hours');
    assert.match(sentMessages.at(-1).text, /1️⃣ \*Standard Hours\*/);
    assert.match(sentMessages.at(-1).text, /2️⃣ \*Custom Hours\*/);

    // Reject non-1/2 input
    await routeMessage(phone, 'default');
    assert.equal(sessions.get(phone)?.state, 'awaiting_working_hours');
    assert.match(sentMessages.at(-1).text, /\*_Invalid option\._\*\nPlease type a number \(1-2\) or \*HELP\* for options\./);

    // Accept option 1
    await routeMessage(phone, '1');
    assert.equal(sessions.get(phone)?.state, 'awaiting_first_service_name');
    assert.equal(sessions.get(phone)?.context?.working_hours?.monday, '09:00-17:00');
    assert.equal(sessions.get(phone)?.context?.working_hours?.sunday, 'closed');
  });

  it('AC6b (Working Hours Card): option 2 accommodates flexible custom formats and strictly rejects invalid input', async () => {
    const phone = '+263779000802';
    await routeMessage(phone, 'register');
    await routeMessage(phone, 'Hours Salon 2');
    await routeMessage(phone, '15 Borrowdale Rd, Harare');
    await routeMessage(phone, 'SKIP');

    await routeMessage(phone, '2');
    assert.equal(sessions.get(phone)?.state, 'awaiting_custom_working_hours');
    assert.match(sentMessages.at(-1).text, /mon-fri 8am-6pm/i);

    // Reject broken input from real logs
    await routeMessage(phone, 'Mon 18:00 - tues 787');
    assert.equal(sessions.get(phone)?.state, 'awaiting_custom_working_hours');
    assert.match(sentMessages.at(-1).text, /❌/);

    // Reject reversed time range (close before open)
    await routeMessage(phone, 'mon-fri 18:00-09:00');
    assert.equal(sessions.get(phone)?.state, 'awaiting_custom_working_hours');
    assert.match(sentMessages.at(-1).text, /Invalid time/i);

    // Accept flexible multi-line 12h + "to" + "off" format
    await routeMessage(phone, 'Mon-Fri: 8am-6pm\nSat 9:30am to 2pm\nSun off');
    assert.equal(sessions.get(phone)?.state, 'awaiting_first_service_name');
    assert.equal(sessions.get(phone)?.context?.working_hours?.monday, '08:00-18:00');
    assert.equal(sessions.get(phone)?.context?.working_hours?.friday, '08:00-18:00');
    assert.equal(sessions.get(phone)?.context?.working_hours?.saturday, '09:30-14:00');
    assert.equal(sessions.get(phone)?.context?.working_hours?.sunday, 'closed');
  });

  // Card: https://trello.com/c/5g5utPX5
  // Acceptance Criteria:
  //   1. Admin HELP menu omits the confusing "*Examples:*" section.
  //   2. Admin HELP menu includes a clean, shareable wa.me booking CTA link containing BOOK <CODE>.
  it('AC7 (Clean Help Menu Card): admin HELP menu removes examples and includes shareable wa.me booking link', async () => {
    await routeMessage(MOCK_TENANT.owner_phone, 'help');

    assert.equal(sentMessages.length, 1);
    const reply = sentMessages[0].text;
    assert.doesNotMatch(reply, /\*Examples:\*/);
    assert.doesNotMatch(reply, /APPROVE 42/);
    assert.match(reply, /Shareable Booking Link/i);
    assert.match(reply, /https:\/\/wa\.me\/\d+\?text=To%20get%20started%2C%20send%20this%20message%20to%20start%20booking%20-%20BOOK%207K9P/);
  });

  // Card: https://trello.com/c/t7yCuMHy
  // Acceptance Criteria:
  //   1. Service table removes the ID column on both salon owner and client views.
  //   2. Headers include units: "Duration (min)" and "Price ($)" with clean numeric row values.
  //   3. Salon name is displayed in bold Title Case.
  it('AC8 (Clean Service Table Card): removes ID column, puts units in headers, and bolds Title Case salon name', async () => {
    const { formatSalonName } = require('../utils/helpers');
    assert.equal(formatSalonName('nyasha barber'), 'Nyasha Barber');

    await routeMessage(MOCK_TENANT.owner_phone, '3');
    const ownerMsg = sentMessages.at(-1).text;
    assert.match(ownerMsg, /Services for \*Glow Studio Harare\*/);
    assert.match(ownerMsg, /Duration \(min\)/);
    assert.match(ownerMsg, /Price \(\$\)/);
    assert.doesNotMatch(ownerMsg, /\bID\b/);
    assert.doesNotMatch(ownerMsg, /120 min/);
    assert.doesNotMatch(ownerMsg, /\$25\.00/);
  });

  // Card: https://trello.com/c/7S7EgKqw
  it('AC9 (Uniform Signature Card): numbered prompts use "Type the *NUMBER* to select." uniformly', async () => {
    await routeMessage(MOCK_TENANT.owner_phone, 'help');
    assert.match(sentMessages.at(-1).text, /Type the \*NUMBER\* to select\./);

    const clientPhone = '+263779000901';
    await routeMessage(clientPhone, 'book 7K9P');
    await routeMessage(clientPhone, 'Chipo');
    assert.match(sentMessages.at(-1).text, /Type the \*NUMBER\* to select\./);

    await routeMessage(clientPhone, '1');
    assert.match(sentMessages.at(-1).text, /Type the \*NUMBER\* to select\./);
  });

  // Card: https://trello.com/c/8YT8vbd2
  // Acceptance Criteria:
  //   1. In Working Hours update (option 6), replying "1" does NOT spiral into Today's Appointments;
  //      bot stays in awaiting_hours_update and insists on the example format.
  //   2. Typing HELP or BACK always takes precedence and returns to the main menu / shows help.
  //   3. Mid-booking client typing HELP gets help instead of saving "HELP" as their name.
  it('AC10a (Strict Validation Card): typing "1" in working hours update stays in state and does not spiral; BACK/HELP take precedence', async () => {
    await routeMessage(MOCK_TENANT.owner_phone, '6');
    assert.equal(sessions.get(MOCK_TENANT.owner_phone)?.state, 'awaiting_hours_update');

    // Typing "1" must NOT trigger Today's Appointments — must stay in awaiting_hours_update and show example
    await routeMessage(MOCK_TENANT.owner_phone, '1');
    assert.equal(sessions.get(MOCK_TENANT.owner_phone)?.state, 'awaiting_hours_update');
    assert.match(sentMessages.at(-1).text, /hours monday 08:00-18:00/i);

    // HELP takes precedence and exits cleanly to menu
    await routeMessage(MOCK_TENANT.owner_phone, 'HELP');
    assert.equal(sessions.has(MOCK_TENANT.owner_phone), false);
    assert.match(sentMessages.at(-1).text, /OnTime Commands/);
  });

  it('AC10b (Strict Validation Card): valid hours update succeeds and client HELP mid-booking does not corrupt name', async () => {
    await routeMessage(MOCK_TENANT.owner_phone, '6');
    await routeMessage(MOCK_TENANT.owner_phone, 'monday 8am-6pm');
    assert.equal(sessions.has(MOCK_TENANT.owner_phone), false);
    assert.match(sentMessages.at(-1).text, /Working hours updated/i);
    assert.match(sentMessages.at(-1).text, /08:00-18:00/);

    const clientPhone = '+263779000902';
    await routeMessage(clientPhone, 'book 7K9P');
    assert.equal(sessions.get(clientPhone)?.state, 'awaiting_name');

    await routeMessage(clientPhone, 'HELP');
    // Must stay in awaiting_name (not advance to awaiting_service with name "HELP")
    assert.equal(sessions.get(clientPhone)?.state, 'awaiting_name');
    assert.match(sentMessages.at(-1).text, /OnTime Client Help/);
  });

  // Card: https://trello.com/c/Ie4aJ8T2
  // Acceptance Criteria:
  //   1. Invalid option messages dynamically match the actual max option count (e.g. 1-2, 1-3, 1-N).
  //   2. Format is strictly bold+italic "*_Invalid option._*" followed by a newline with "Please type a number (1-N) or *HELP* for options."
  it('AC11 (Dynamic Max Options Card): validates against actual max options with bold+italic Invalid option format', async () => {
    const clientPhone = '+263779000903';
    // 2 services exist in MOCK_SERVICES -> invalid option "3" must say (1-2)
    await routeMessage(clientPhone, 'book 7K9P');
    await routeMessage(clientPhone, 'Tariro');
    await routeMessage(clientPhone, '3');
    assert.equal(
      sentMessages.at(-1).text,
      '❌ *_Invalid option._*\nPlease type a number (1-2) or *HELP* for options.'
    );

    // 3-option menu state -> invalid option "4" must say (1-3)
    sessions.set(clientPhone, {
      role: 'client',
      state: 'menu',
      tenant_id: MOCK_TENANT.id,
      context: { has_upcoming_appointment: true, menu_option_count: 3 },
    });
    await routeMessage(clientPhone, '4');
    assert.equal(
      sentMessages.at(-1).text,
      '❌ *_Invalid option._*\nPlease type a number (1-3) or *HELP* for options.'
    );
  });

  // Card: https://trello.com/c/XyeJdhLn
  // Acceptance Criteria:
  //   1. Rescheduling limit is read dynamically from system settings (no longer hardcoded to 3).
  //   2. Custom limits (e.g. 5, 1, or 0 to disable) are enforced and reflected in user messages.
  it('AC12 (Configurable Rescheduling Limit Card): enforces admin-configured max_reschedules limit', async () => {
    const clientPhone = '+263779000904';
    mockUpcomingAppointment = {
      id: 42,
      tenant_id: MOCK_TENANT.id,
      service_id: 10,
      service_name: 'Knotless Braids',
      duration_minutes: 120,
      price: '25.00',
      client_name: 'Rudo',
      start_time: new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString(),
      reschedule_count: 1,
    };

    // Limit = 5 -> allowed, shows 1/5
    mockMaxReschedules = 5;
    await routeMessage(clientPhone, 'reschedule');
    assert.match(sentMessages.at(-1).text, /Reschedules used: 1\/5/);

    // Limit = 1 -> blocked since reschedule_count is already 1
    sessions.clear();
    mockMaxReschedules = 1;
    await routeMessage(clientPhone, 'reschedule');
    assert.match(sentMessages.at(-1).text, /Reschedule Limit Reached/);
    assert.match(sentMessages.at(-1).text, /1 time \(limit: 1\)/);

    // Limit = 0 -> rescheduling disabled
    sessions.clear();
    mockMaxReschedules = 0;
    mockUpcomingAppointment.reschedule_count = 0;
    await routeMessage(clientPhone, 'reschedule');
    assert.match(sentMessages.at(-1).text, /Reschedule Limit Reached/);
    assert.match(sentMessages.at(-1).text, /Rescheduling is currently disabled/i);
  });

  it('AC13a (CTA Booking & Register Links): generateBookingLink and generateRegisterLink produce self-explanatory RFC 3986 encoded wa.me URLs without embedding business name', () => {
    const {
      generateBookingLink,
      generateRegisterLink,
      buildBookingPrefillText,
      buildRegisterPrefillText,
      encodeWhatsAppText,
    } = require('../utils/helpers');

    const bookingLink = generateBookingLink('+263781439668', '7k9p');
    assert.equal(
      bookingLink,
      'https://wa.me/263781439668?text=To%20get%20started%2C%20send%20this%20message%20to%20start%20booking%20-%20BOOK%207K9P'
    );
    assert.equal(decodeURIComponent(bookingLink.split('?text=')[1]), buildBookingPrefillText('7K9P'));

    // RFC 3986 helper percent-encodes !'()* so WhatsApp never breaks clickable URLs
    assert.doesNotMatch(encodeWhatsAppText("Dreyssah's (Harare)!*"), /[!'()*]/);

    const regLink = generateRegisterLink('+263781439668');
    assert.equal(
      regLink,
      'https://wa.me/263781439668?text=To%20get%20started%2C%20send%20this%20message%20to%20register%20your%20business%20on%20OnTime%20-%20REGISTER'
    );
    assert.equal(decodeURIComponent(regLink.split('?text=')[1]), buildRegisterPrefillText());
  });

  it('AC13b (CTA Booking Parsing & False-Positive Safety): handles new CTA link text, user variations, legacy book <CODE>, and ignores plain English prose', async () => {
    const { generateBookingLink, extractBookingCode } = require('../utils/helpers');

    // 1. Exact decoded CTA link text triggers booking flow with clear onboarding steps
    const ctaLink = generateBookingLink('+263781439668', '7K9P');
    const prefilledMsg = decodeURIComponent(ctaLink.split('?text=')[1]);
    const clientA = '+263779001001';
    await routeMessage(clientA, prefilledMsg);
    assert.equal(sessions.get(clientA)?.state, 'awaiting_name');
    assert.match(sentMessages.at(-1).text, /Welcome to \*Glow Studio Harare\*/);
    assert.match(sentMessages.at(-1).text, /name → service → date → time/i);

    // Client can type CANCEL cleanly during awaiting_name
    await routeMessage(clientA, 'cancel.');
    assert.equal(sessions.has(clientA), false);
    assert.match(sentMessages.at(-1).text, /Booking cancelled/i);

    // 2. Natural CTA phrasing (e.g. user slightly edits pre-filled message)
    const clientB = '+263779001002';
    await routeMessage(clientB, 'To get started text this message book 7K9P to start booking');
    assert.equal(sessions.get(clientB)?.state, 'awaiting_name');

    // 3. Legacy short command with trailing punctuation still works
    const clientC = '+263779001003';
    await routeMessage(clientC, 'BOOK 7K9P.');
    assert.equal(sessions.get(clientC)?.state, 'awaiting_name');

    // 4. Plain English prose from a customer who erased the default text does NOT trigger false "no salon found" error
    assert.equal(extractBookingCode('Hi I want to book braids'), null);
    assert.equal(extractBookingCode('Can I book an appointment tomorrow?'), null);
    assert.equal(extractBookingCode('book now'), null);

    const confusedClient = '+263779001004';
    await routeMessage(confusedClient, 'Hi I want to book braids');
    assert.equal(sessions.has(confusedClient), false);
    assert.doesNotMatch(sentMessages.at(-1).text, /no salon found/i);
    assert.match(sentMessages.at(-1).text, /press Send without erasing the pre-filled message/i);
    assert.match(sentMessages.at(-1).text, /https:\/\/wa\.me\/\d+\?text=To%20get%20started%2C%20send%20this%20message%20to%20register/);
  });

  it('AC13c (CTA Register Parsing & Owner Context): CTA register link and natural intent start registration with 4-step context, and salon names starting with "Book " do not hijack registration', async () => {
    const { generateRegisterLink } = require('../utils/helpers');

    // 1. New business owner sends exact decoded CTA register link text
    const regLink = generateRegisterLink('+263781439668');
    const regPrefill = decodeURIComponent(regLink.split('?text=')[1]);
    const ownerA = '+263779001010';
    await routeMessage(ownerA, regPrefill);
    assert.equal(sessions.get(ownerA)?.state, 'awaiting_salon_name');
    assert.match(sentMessages.at(-1).text, /4 quick steps/i);
    assert.match(sentMessages.at(-1).text, /client booking link/i);
    assert.match(sentMessages.at(-1).text, /What is your \*salon name\*\?/i);

    // Salon name starting with "Book " must NOT hijack registration into client booking
    await routeMessage(ownerA, 'Book Haven');
    assert.equal(sessions.get(ownerA)?.state, 'awaiting_location');
    assert.equal(sessions.get(ownerA)?.context?.salon_name, 'Book Haven');

    // 2. Newcomer using natural register phrasing
    const ownerB = '+263779001011';
    await routeMessage(ownerB, 'Hi, I want to register my salon');
    assert.equal(sessions.get(ownerB)?.state, 'awaiting_salon_name');

    // 3. Already-registered owner tapping the CTA register link gets their existing salon & updated CTA booking link
    sentMessages.length = 0;
    await routeMessage(MOCK_TENANT.owner_phone, regPrefill);
    assert.equal(sentMessages.length, 1);
    assert.match(sentMessages[0].text, /already have a registered salon: \*Glow Studio Harare\*/i);
    assert.match(sentMessages[0].text, /BOOK%207K9P/);

    // 4. Option 7 (LINK) gives owner sharing instructions + 3-step client booking card
    sentMessages.length = 0;
    await routeMessage(MOCK_TENANT.owner_phone, '7');
    assert.equal(sentMessages.length, 2);
    assert.match(sentMessages[0].text, /How to share it with your clients/i);
    assert.match(sentMessages[1].text, /Just press Send/i);
    assert.match(sentMessages[1].text, /no need to erase or edit it/i);
    assert.match(sentMessages[1].text, /BOOK%207K9P/);
  });
});
