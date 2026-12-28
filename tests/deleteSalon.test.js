const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

let deletedIds = [];
const MOCK_SALON = {
  id: 42,
  name: "Dreyssah's Bar",
  location: 'Avondale, Harare',
  owner_phone: '+263771111111',
  booking_code: '7K9P',
  is_active: true,
  subscription_status: 'active',
  statusInfo: { valid: true, reason: 'Subscription active' },
  subscription_ends_at: new Date(Date.now() + 30 * 86400000).toISOString(),
  working_hours: { monday: '09:00-17:00' },
  services: [{ id: 1, name: 'Haircut', duration_minutes: 30, price: '10.00' }],
  appointments: [],
  serviceProviderTypes: [],
  currentServiceProviderType: null,
};

function registerMock(relPath, exportsObj) {
  const fullPath = require.resolve(path.join(__dirname, '..', relPath));
  require.cache[fullPath] = {
    id: fullPath,
    filename: fullPath,
    loaded: true,
    exports: exportsObj,
  };
}

registerMock('config/db.js', { pool: {}, query: async () => ({ rows: [] }) });
registerMock('models/tenant.js', {
  findById: async (id) => (id === MOCK_SALON.id ? MOCK_SALON : null),
  deleteTenant: async (id) => {
    deletedIds.push(id);
    return id === MOCK_SALON.id ? MOCK_SALON : null;
  },
  getSubscriptionStatus: () => ({ valid: true, reason: 'Subscription active' }),
  getAll: async () => [MOCK_SALON],
});

const superAdminRouter = require('../routes/superAdmin');

function getPostDeleteHandler() {
  const layer = superAdminRouter.stack.find(
    (l) => l.route && l.route.path === '/salon/:id/delete' && l.route.methods.post
  );
  assert.ok(layer, 'POST /salon/:id/delete route should exist');
  // Last handler in route stack (after requireSuperAdmin middleware)
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

describe('Super Admin — Delete Salon Button & Confirmation Modal (Card https://trello.com/c/PlmAPuA1)', () => {
  beforeEach(() => {
    deletedIds = [];
  });

  it('AC1: salon detail page renders Delete Salon button, confirmation modal, and valid client script', () => {
    const html = superAdminRouter._test.getSalonDetailPage(MOCK_SALON);

    assert.match(html, /id="openDeleteSalonModalBtn"/);
    assert.match(html, /id="deleteSalonModal"/);
    assert.match(html, /id="confirmSalonNameInput"/);
    assert.match(html, /id="confirmDeleteSalonBtn" disabled/);
    assert.match(html, /action="\/admin\/salon\/42\/delete"/);

    // Ensure the embedded <script> compiles without any syntax error
    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(scriptMatch, 'Expected inline <script> in salon detail page');
    assert.doesNotThrow(() => new vm.Script(scriptMatch[1]));
  });

  it('AC2: POST /salon/:id/delete blocks deletion when confirmName does not match', async () => {
    const handler = getPostDeleteHandler();
    let statusCode = 200;
    let body = '';

    await handler(
      { params: { id: '42' }, body: { confirmName: 'Wrong Name' }, session: { username: 'hyfos' } },
      {
        status(code) { statusCode = code; return this; },
        send(msg) { body = msg; return this; },
        redirect() { throw new Error('Should not redirect on mismatched confirmName'); },
      }
    );

    assert.equal(statusCode, 400);
    assert.match(body, /did not match/i);
    assert.deepEqual(deletedIds, []);
  });

  it('AC3: POST /salon/:id/delete deletes salon and redirects with confirmation when confirmName matches', async () => {
    const handler = getPostDeleteHandler();
    let redirectUrl = '';

    await handler(
      { params: { id: '42' }, body: { confirmName: "dreyssah's bar" }, session: { username: 'hyfos' } },
      {
        status() { return this; },
        send() { return this; },
        redirect(url) { redirectUrl = url; return this; },
      }
    );

    assert.deepEqual(deletedIds, [42]);
    assert.equal(redirectUrl, "/admin/salons?deleted=Dreyssah's%20Bar");
  });

  // Card: https://trello.com/c/SXrSpwDg
  // Regression test: ensure Settings, Subscriptions, and Salons pages render cleanly without ReferenceErrors
  it('AC4 (Settings Page Fix Card): Settings, Subscriptions, and Salons pages render without errors and have valid scripts', () => {
    const settingsHtml = superAdminRouter._test.getSettingsPage({
      subscriptionFees: [],
      trialPeriodDays: 14,
      maxReschedules: 3,
      serviceProviderTypes: [],
      username: 'hyfos',
    });
    assert.match(settingsHtml, /Rescheduling Limit/);
    assert.match(settingsHtml, /action="\/admin\/settings\/reschedule-limit"/);
    const settingsScript = settingsHtml.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(settingsScript, 'Expected inline <script> in settings page');
    assert.doesNotThrow(() => new vm.Script(settingsScript[1]));

    const subsHtml = superAdminRouter._test.getSubscriptionsPage([MOCK_SALON], 'active', 'hyfos');
    assert.match(subsHtml, /Manage all salons and their subscriptions/);

    const salonsHtml = superAdminRouter._test.getAllSalonsPage([MOCK_SALON], 'hyfos', 'Old Salon');
    assert.match(salonsHtml, /Old Salon/);
  });
});
