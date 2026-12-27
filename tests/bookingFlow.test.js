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
  findByBookingCode: async (code) =>
    String(code || '').toUpperCase() === MOCK_TENANT.booking_code ? MOCK_TENANT : null,
  findById: async (id) => (id === MOCK_TENANT.id ? MOCK_TENANT : null),
  getSubscriptionStatus: (tenant) => ({
    valid: Boolean(tenant && tenant.is_active),
    reason: tenant && tenant.is_active ? 'Subscription active' : 'Account deactivated',
  }),
});

registerMock('models/client.js', {
  findByPhone: async () => null,
  findOrCreate: async ({ phone, name }) => ({ id: 1, phone, name }),
});

registerMock('models/service.js', {
  findByTenant: async (tenantId) => (tenantId === MOCK_TENANT.id ? MOCK_SERVICES : []),
});

registerMock('models/appointment.js', {
  findPendingPaymentByClientPhone: async () => null,
  findActiveBookingByClientPhone: async () => null,
  findAllByClientPhone: async () => [],
  findByClientPhone: async () => [],
});

const { routeMessage } = require('../controllers/webhook');

describe('OnTime WhatsApp Message Handler — Pass/Fail Acceptance Tests', () => {
  beforeEach(() => {
    sentMessages.length = 0;
    sessions.clear();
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
    assert.match(sentMessages[1].text, /Knotless Braids/);
    assert.match(sentMessages[1].text, /Gel Nails/);
    assert.equal(sessions.get(clientPhone)?.state, 'awaiting_service');
  });
});
