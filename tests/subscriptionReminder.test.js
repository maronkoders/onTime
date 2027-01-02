const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

// In-memory mock PostgreSQL store for tenants & subscriptions
let mockTenants = [];
let mockSubscriptions = [];
let nextSubId = 100;
let executedQueries = [];
let sentWhatsAppMessages = [];
let mockNow = new Date('2026-12-29T07:00:00.000Z'); // 09:00 Africa/Harare

function registerMock(relPath, exportsObj) {
  const fullPath = require.resolve(path.join(__dirname, '..', relPath));
  require.cache[fullPath] = {
    id: fullPath,
    filename: fullPath,
    loaded: true,
    exports: exportsObj,
  };
}

function getLatestSub(tenantId) {
  return (
    mockSubscriptions
      .filter((s) => s.tenant_id === tenantId)
      .sort((a, b) => new Date(b.created_at) - new Date(a.created_at) || b.id - a.id)[0] || null
  );
}

const mockDb = {
  pool: {},
  query: async (sql, params = []) => {
    const normalized = sql.replace(/\s+/g, ' ').trim();
    executedQueries.push({ sql: normalized, params });

    // UPDATE tenants ... extendTrial
    if (/^UPDATE tenants SET trial_ends_at = GREATEST/i.test(normalized)) {
      const [tenantId, days] = params;
      const tenant = mockTenants.find((t) => t.id === tenantId);
      if (!tenant) return { rows: [] };
      const base = tenant.trial_ends_at && new Date(tenant.trial_ends_at) > mockNow
        ? new Date(tenant.trial_ends_at)
        : new Date(mockNow);
      const nextExpiry = new Date(base.getTime() + days * 24 * 60 * 60 * 1000);
      tenant.trial_ends_at = nextExpiry.toISOString();
      tenant.subscription_status = 'trial';
      return { rows: [{ ...tenant }] };
    }

    // UPDATE tenants ... activateSubscription
    if (/^UPDATE tenants SET subscription_ends_at = GREATEST/i.test(normalized)) {
      const [tenantId, days] = params;
      const tenant = mockTenants.find((t) => t.id === tenantId);
      if (!tenant) return { rows: [] };
      const base = tenant.subscription_ends_at && new Date(tenant.subscription_ends_at) > mockNow
        ? new Date(tenant.subscription_ends_at)
        : new Date(mockNow);
      const nextExpiry = new Date(base.getTime() + days * 24 * 60 * 60 * 1000);
      tenant.subscription_ends_at = nextExpiry.toISOString();
      tenant.subscription_status = 'active';
      tenant.is_active = true;
      return { rows: [{ ...tenant }] };
    }

    // SELECT latest subscription for tenant
    if (/^SELECT \* FROM subscriptions WHERE tenant_id = \$1 ORDER BY created_at DESC, id DESC LIMIT 1$/i.test(normalized) ||
        /^SELECT id, expiry_date, subscription_status FROM subscriptions WHERE tenant_id = \$1 ORDER BY created_at DESC, id DESC LIMIT 1$/i.test(normalized)) {
      const latest = getLatestSub(params[0]);
      return { rows: latest ? [{ ...latest }] : [] };
    }

    // Expire older subscriptions (all open or id <> $2)
    if (/^UPDATE subscriptions SET subscription_status = 'expired', updated_at = NOW\(\) WHERE tenant_id = \$1 AND id <> \$2/i.test(normalized)) {
      const [tenantId, keepId] = params;
      for (const s of mockSubscriptions) {
        if (s.tenant_id === tenantId && s.id !== keepId && ['trial', 'active'].includes(s.subscription_status)) {
          s.subscription_status = 'expired';
        }
      }
      return { rows: [] };
    }

    if (/^UPDATE subscriptions SET subscription_status = 'expired', updated_at = NOW\(\) WHERE tenant_id = \$1 AND subscription_status IN/i.test(normalized)) {
      const [tenantId] = params;
      for (const s of mockSubscriptions) {
        if (s.tenant_id === tenantId && ['trial', 'active'].includes(s.subscription_status)) {
          s.subscription_status = 'expired';
        }
      }
      return { rows: [] };
    }

    // Update latest subscription row in syncWithTenant
    if (/^UPDATE subscriptions SET expiry_date = \(\$1::timestamptz AT TIME ZONE 'UTC'\), subscription_status = \$2, last_reminder_sent = CASE WHEN \$3/i.test(normalized)) {
      const [expiryIso, status, resetReminder, subId] = params;
      const sub = mockSubscriptions.find((s) => s.id === subId);
      if (!sub) return { rows: [] };
      sub.expiry_date = expiryIso;
      sub.subscription_status = status;
      if (resetReminder) sub.last_reminder_sent = null;
      sub.updated_at = mockNow.toISOString();
      return { rows: [{ ...sub }] };
    }

    // Insert subscription row in syncWithTenant / markReminderSent
    if (/^INSERT INTO subscriptions \(tenant_id, start_date, expiry_date, subscription_status, last_reminder_sent/i.test(normalized)) {
      const hasExplicitStart = params.length === 4;
      const row = {
        id: nextSubId++,
        tenant_id: params[0],
        start_date: hasExplicitStart ? params[1] : mockNow.toISOString(),
        expiry_date: hasExplicitStart ? params[2] : params[1],
        subscription_status: hasExplicitStart ? params[3] : params[2],
        last_reminder_sent: hasExplicitStart ? null : mockNow.toISOString(),
        created_at: new Date(mockNow.getTime() + nextSubId).toISOString(),
        updated_at: mockNow.toISOString(),
      };
      mockSubscriptions.push(row);
      return { rows: [{ ...row }] };
    }

    // markReminderSent UPDATE
    if (/^UPDATE subscriptions SET last_reminder_sent = NOW\(\), expiry_date = COALESCE/i.test(normalized)) {
      const [subId, expiryIso, status] = params;
      const sub = mockSubscriptions.find((s) => s.id === subId);
      if (sub) {
        sub.last_reminder_sent = mockNow.toISOString();
        if (expiryIso) sub.expiry_date = expiryIso;
        if (status) sub.subscription_status = status;
      }
      return { rows: [] };
    }

    // reconcileWithTenants tenant list
    if (/^SELECT id, subscription_status, trial_ends_at, subscription_ends_at, created_at FROM tenants WHERE subscription_status IN/i.test(normalized)) {
      const rows = mockTenants
        .filter((t) => ['trial', 'active'].includes(t.subscription_status))
        .map((t) => ({ ...t }));
      return { rows };
    }

    // findActiveByTenantId (authoritative from tenants)
    if (/FROM tenants t LEFT JOIN LATERAL .* WHERE t\.id = \$1 AND t\.is_active IS NOT FALSE/i.test(normalized)) {
      const [tenantId] = params;
      const t = mockTenants.find((x) => x.id === tenantId);
      if (!t || t.is_active === false || !['trial', 'active'].includes(t.subscription_status)) {
        return { rows: [] };
      }
      const expiry = t.subscription_status === 'trial' ? t.trial_ends_at : t.subscription_ends_at;
      if (!expiry || new Date(expiry) <= mockNow) return { rows: [] };
      const latest = getLatestSub(t.id);
      return {
        rows: [
          {
            id: latest ? latest.id : null,
            tenant_id: t.id,
            start_date: latest ? latest.start_date : t.created_at,
            expiry_date: expiry,
            subscription_status: t.subscription_status,
            last_reminder_sent: latest ? latest.last_reminder_sent : null,
          },
        ],
      };
    }

    // getExpiringSubscriptions (authoritative from tenants)
    if (/FROM tenants t LEFT JOIN LATERAL .* BETWEEN NOW\(\) AND NOW\(\) \+ \(\$1 \* INTERVAL '1 day'\)/i.test(normalized)) {
      const [daysBeforeExpiry] = params;
      const windowEnd = new Date(mockNow.getTime() + daysBeforeExpiry * 24 * 60 * 60 * 1000);
      const twentyHoursAgo = new Date(mockNow.getTime() - 20 * 60 * 60 * 1000);
      const rows = [];
      for (const t of mockTenants) {
        if (t.is_active === false) continue;
        if (!['trial', 'active'].includes(t.subscription_status)) continue;
        const expiry = t.subscription_status === 'trial' ? t.trial_ends_at : t.subscription_ends_at;
        if (!expiry) continue;
        const expDate = new Date(expiry);
        if (expDate < mockNow || expDate > windowEnd) continue;
        const latest = getLatestSub(t.id);
        if (latest && latest.last_reminder_sent && new Date(latest.last_reminder_sent) >= twentyHoursAgo) {
          continue;
        }
        rows.push({
          id: latest ? latest.id : null,
          tenant_id: t.id,
          tenant_name: t.name,
          owner_phone: t.owner_phone,
          subscription_status: t.subscription_status,
          expiry_date: expiry,
          last_reminder_sent: latest ? latest.last_reminder_sent : null,
        });
      }
      rows.sort((a, b) => new Date(a.expiry_date) - new Date(b.expiry_date));
      return { rows };
    }

    return { rows: [] };
  },
};

registerMock('config/db.js', mockDb);
registerMock('services/whatsapp.js', {
  sendMessage: async (to, text) => {
    sentWhatsAppMessages.push({ to, text });
    return { ok: true };
  },
});
registerMock('models/subscriptionFee.js', {
  formatPlansForWhatsApp: async () => '• Monthly: $5 (30 days)\n• Quarterly: $12 (90 days)',
});

const subscriptionModel = require('../models/subscription');
const tenantModel = require('../models/tenant');
const subscriptionReminder = require('../services/subscriptionReminder');

describe('Subscription & Trial Expiration Reminder Sync (Card https://trello.com/c/LuuGvZcn)', () => {
  beforeEach(() => {
    executedQueries = [];
    sentWhatsAppMessages = [];
    nextSubId = 100;
    mockNow = new Date('2026-12-29T07:00:00.000Z'); // 09:00 Africa/Harare

    mockTenants = [
      {
        id: 1,
        name: 'Luxe Studio Harare',
        owner_phone: '+263771111111',
        is_active: true,
        subscription_status: 'trial',
        trial_ends_at: '2026-12-30T10:00:00.000Z',
        subscription_ends_at: null,
        created_at: '2026-12-16T10:00:00.000Z',
      },
    ];

    mockSubscriptions = [
      {
        id: 10,
        tenant_id: 1,
        start_date: '2026-12-16T10:00:00.000Z',
        expiry_date: '2026-12-30T10:00:00.000Z',
        subscription_status: 'trial',
        last_reminder_sent: '2026-12-28T07:00:00.000Z',
        created_at: '2026-12-16T10:00:00.000Z',
        updated_at: '2026-12-16T10:00:00.000Z',
      },
    ];
  });

  it('AC1: extendTrial updates BOTH tenants.trial_ends_at and subscriptions.expiry_date and resets last_reminder_sent', async () => {
    const updatedTenant = await tenantModel.extendTrial(1, 14);

    assert.equal(updatedTenant.trial_ends_at, '2027-01-13T10:00:00.000Z');
    assert.equal(mockSubscriptions[0].expiry_date, '2027-01-13T10:00:00.000Z');
    assert.equal(mockSubscriptions[0].subscription_status, 'trial');
    assert.equal(mockSubscriptions[0].last_reminder_sent, null);
  });

  it('AC2: activateSubscription updates tenants.subscription_ends_at, expires old trial row, and inserts active subscription row', async () => {
    const updatedTenant = await tenantModel.activateSubscription(1, 30);

    assert.equal(updatedTenant.subscription_status, 'active');
    assert.equal(updatedTenant.is_active, true);
    assert.equal(mockSubscriptions.length, 2);
    assert.equal(mockSubscriptions[0].subscription_status, 'expired');
    assert.equal(mockSubscriptions[1].subscription_status, 'active');
    assert.equal(mockSubscriptions[1].expiry_date, updatedTenant.subscription_ends_at);
  });

  it('AC3: extended salon (Dec 30 -> Jan 13) does NOT receive false Dec 30 reminder even if subscriptions table was previously stale', async () => {
    // Simulate production drift: admin already extended tenants.trial_ends_at to Jan 13,
    // while legacy subscriptions row still has stale Dec 30 expiry_date.
    mockTenants[0].trial_ends_at = '2027-01-13T10:00:00.000Z';
    mockSubscriptions[0].expiry_date = '2026-12-30T10:00:00.000Z';

    const sentCount = await subscriptionReminder.runExpiryReminderCheck({
      daysBeforeExpiry: 7,
      now: mockNow,
    });

    assert.equal(sentCount, 0);
    assert.equal(sentWhatsAppMessages.length, 0);
    // Reconciliation should also have healed the stale subscriptions row
    assert.equal(mockSubscriptions[0].expiry_date, '2027-01-13T10:00:00.000Z');
  });

  it('AC4: once extended trial enters 7-day window, reminder displays the new Jan 13 date (not Dec 30)', async () => {
    await tenantModel.extendTrial(1, 14);
    assert.equal(mockTenants[0].trial_ends_at, '2027-01-13T10:00:00.000Z');

    // Move clock to Jan 9, 2027 09:00 Harare (4 days before Jan 13)
    mockNow = new Date('2027-01-09T07:00:00.000Z');

    const sentCount = await subscriptionReminder.runExpiryReminderCheck({
      daysBeforeExpiry: 7,
      now: mockNow,
    });

    assert.equal(sentCount, 1);
    assert.equal(sentWhatsAppMessages.length, 1);
    const msg = sentWhatsAppMessages[0].text;
    assert.match(msg, /Wednesday, January 13, 2027/);
    assert.doesNotMatch(msg, /December 30/);
    assert.match(msg, /\*5 days\*|\*4 days\*/);
    assert.ok(mockSubscriptions[0].last_reminder_sent, 'last_reminder_sent should be recorded');
  });

  it('AC5: deactivated salons are excluded from expiry reminders and active subscription info', async () => {
    mockTenants[0].is_active = false;

    const expiring = await subscriptionModel.getExpiringSubscriptions(7);
    assert.equal(expiring.length, 0);

    const activeSub = await subscriptionModel.findActiveByTenantId(1);
    assert.equal(activeSub, null);
  });

  it('AC6: getSubscriptionInfo uses authoritative tenants.trial_ends_at when subscriptions row is stale', async () => {
    // Move tenants.trial_ends_at 20 days into future while leaving subscriptions stale
    const futureDate = new Date(Date.now() + 20 * 24 * 60 * 60 * 1000).toISOString();
    mockNow = new Date();
    mockTenants[0].trial_ends_at = futureDate;
    mockSubscriptions[0].expiry_date = new Date(Date.now() + 1 * 24 * 60 * 60 * 1000).toISOString();

    const info = await subscriptionModel.getSubscriptionInfo(1);
    assert.equal(info.hasActiveSubscription, true);
    assert.equal(info.status, 'trial');
    assert.equal(info.expiryDate, futureDate);
    assert.equal(info.isExpiringSoon, false);
    assert.ok(info.daysRemaining >= 19 && info.daysRemaining <= 21);
  });

  it('AC7: reconcileWithTenants heals drifted rows without touching already-synced rows', async () => {
    mockTenants.push({
      id: 2,
      name: 'Already Synced Salon',
      owner_phone: '+263772222222',
      is_active: true,
      subscription_status: 'trial',
      trial_ends_at: '2027-01-05T10:00:00.000Z',
      subscription_ends_at: null,
      created_at: '2026-12-22T10:00:00.000Z',
    });
    mockSubscriptions.push({
      id: 11,
      tenant_id: 2,
      start_date: '2026-12-22T10:00:00.000Z',
      expiry_date: '2027-01-05T10:00:00.000Z',
      subscription_status: 'trial',
      last_reminder_sent: '2026-12-29T07:00:00.000Z',
      created_at: '2026-12-22T10:00:00.000Z',
      updated_at: '2026-12-22T10:00:00.000Z',
    });

    // Drift tenant 1 only
    mockTenants[0].trial_ends_at = '2027-01-13T10:00:00.000Z';

    const reconciled = await subscriptionModel.reconcileWithTenants();
    assert.equal(reconciled, 1);
    assert.equal(mockSubscriptions[0].expiry_date, '2027-01-13T10:00:00.000Z');
    assert.equal(mockSubscriptions[0].last_reminder_sent, null);
    // Tenant 2 untouched
    assert.equal(mockSubscriptions[1].last_reminder_sent, '2026-12-29T07:00:00.000Z');
  });

  it('AC8: extendTrial and activateSubscription reject non-positive day counts', async () => {
    await assert.rejects(() => tenantModel.extendTrial(1, 0), /positive integer/i);
    await assert.rejects(() => tenantModel.extendTrial(1, -5), /positive integer/i);
    await assert.rejects(() => tenantModel.activateSubscription(1, 0), /positive integer/i);
  });
});
