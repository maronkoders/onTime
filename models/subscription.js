const db = require('../config/db');

function toUtcIso(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

async function create({ tenantId, startDate, expiryDate, subscriptionStatus = 'trial', subscriptionFeeId = null, amountPaid = null }) {
  const startIso = toUtcIso(startDate) || new Date().toISOString();
  const expiryIso = toUtcIso(expiryDate);
  const result = await db.query(
    `INSERT INTO subscriptions (tenant_id, start_date, expiry_date, subscription_status, subscription_fee_id, amount_paid, created_at, updated_at)
     VALUES ($1, ($2::timestamptz AT TIME ZONE 'UTC'), ($3::timestamptz AT TIME ZONE 'UTC'), $4, $5, $6, NOW(), NOW())
     RETURNING *`,
    [tenantId, startIso, expiryIso, subscriptionStatus, subscriptionFeeId, amountPaid]
  );
  return result.rows[0];
}

async function findByTenantId(tenantId) {
  const result = await db.query(
    'SELECT * FROM subscriptions WHERE tenant_id = $1 ORDER BY created_at DESC, id DESC',
    [tenantId]
  );
  return result.rows;
}

async function findActiveByTenantId(tenantId) {
  const result = await db.query(
    `SELECT
       s.id,
       t.id AS tenant_id,
       COALESCE(s.start_date, t.created_at) AS start_date,
       CASE
         WHEN t.subscription_status = 'trial' THEN t.trial_ends_at
         WHEN t.subscription_status = 'active' THEN t.subscription_ends_at
         ELSE NULL
       END AS expiry_date,
       t.subscription_status,
       s.subscription_fee_id,
       s.amount_paid,
       s.last_reminder_sent,
       COALESCE(s.created_at, t.created_at) AS created_at,
       COALESCE(s.updated_at, t.created_at) AS updated_at
     FROM tenants t
     LEFT JOIN LATERAL (
       SELECT *
       FROM subscriptions
       WHERE tenant_id = t.id
       ORDER BY created_at DESC, id DESC
       LIMIT 1
     ) s ON TRUE
     WHERE t.id = $1
       AND t.is_active IS NOT FALSE
       AND t.subscription_status IN ('trial', 'active')
       AND (
         CASE
           WHEN t.subscription_status = 'trial' THEN t.trial_ends_at
           WHEN t.subscription_status = 'active' THEN t.subscription_ends_at
           ELSE NULL
         END
       ) > NOW()
     LIMIT 1`,
    [tenantId]
  );
  return result.rows[0] || null;
}

async function getDaysRemaining(tenantId) {
  const subscription = await findActiveByTenantId(tenantId);
  if (!subscription) return 0;

  const now = new Date();
  const expiry = new Date(subscription.expiry_date);
  const diffTime = expiry - now;
  const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));
  return Math.max(0, diffDays);
}

async function getSubscriptionInfo(tenantId) {
  const subscription = await findActiveByTenantId(tenantId);
  if (!subscription) {
    return {
      hasActiveSubscription: false,
      status: 'expired',
      daysRemaining: 0,
      expiryDate: null
    };
  }

  const now = new Date();
  const expiry = new Date(subscription.expiry_date);
  const diffTime = expiry - now;
  const diffDays = Math.ceil(diffTime / (1000 * 60 * 60 * 24));

  return {
    hasActiveSubscription: true,
    status: subscription.subscription_status,
    daysRemaining: Math.max(0, diffDays),
    expiryDate: subscription.expiry_date,
    isExpiringSoon: diffDays <= 7
  };
}

async function updateStatus(subscriptionId, status) {
  const result = await db.query(
    `UPDATE subscriptions 
     SET subscription_status = $1, updated_at = NOW()
     WHERE id = $2
     RETURNING *`,
    [status, subscriptionId]
  );
  return result.rows[0];
}

async function syncWithTenant({
  tenantId,
  expiryDate,
  subscriptionStatus = 'trial',
  startDate = null,
  resetReminder = true,
  createNew = false,
}) {
  const expiryIso = toUtcIso(expiryDate);
  if (!tenantId || !expiryIso) return null;

  const startIso = toUtcIso(startDate) || new Date().toISOString();

  const latestRes = await db.query(
    `SELECT * FROM subscriptions
     WHERE tenant_id = $1
     ORDER BY created_at DESC, id DESC
     LIMIT 1`,
    [tenantId]
  );
  const latest = latestRes.rows[0] || null;

  if (!latest || createNew) {
    await db.query(
      `UPDATE subscriptions
       SET subscription_status = 'expired', updated_at = NOW()
       WHERE tenant_id = $1 AND subscription_status IN ('trial', 'active')`,
      [tenantId]
    );

    const inserted = await db.query(
      `INSERT INTO subscriptions (tenant_id, start_date, expiry_date, subscription_status, last_reminder_sent, created_at, updated_at)
       VALUES ($1, ($2::timestamptz AT TIME ZONE 'UTC'), ($3::timestamptz AT TIME ZONE 'UTC'), $4, NULL, NOW(), NOW())
       RETURNING *`,
      [tenantId, startIso, expiryIso, subscriptionStatus]
    );
    return inserted.rows[0];
  }

  await db.query(
    `UPDATE subscriptions
     SET subscription_status = 'expired', updated_at = NOW()
     WHERE tenant_id = $1 AND id <> $2 AND subscription_status IN ('trial', 'active')`,
    [tenantId, latest.id]
  );

  const updated = await db.query(
    `UPDATE subscriptions
     SET expiry_date = ($1::timestamptz AT TIME ZONE 'UTC'),
         subscription_status = $2,
         last_reminder_sent = CASE WHEN $3 THEN NULL ELSE last_reminder_sent END,
         updated_at = NOW()
     WHERE id = $4
     RETURNING *`,
    [expiryIso, subscriptionStatus, Boolean(resetReminder), latest.id]
  );
  return updated.rows[0];
}

async function reconcileWithTenants() {
  const tenantsRes = await db.query(
    `SELECT id, subscription_status, trial_ends_at, subscription_ends_at, created_at
     FROM tenants
     WHERE subscription_status IN ('trial', 'active')`
  );

  let updatedCount = 0;
  for (const tenant of tenantsRes.rows) {
    const effectiveExpiry =
      tenant.subscription_status === 'trial'
        ? tenant.trial_ends_at
        : tenant.subscription_ends_at;
    const effectiveIso = toUtcIso(effectiveExpiry);
    if (!effectiveIso) continue;

    const latestRes = await db.query(
      `SELECT id, expiry_date, subscription_status
       FROM subscriptions
       WHERE tenant_id = $1
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
      [tenant.id]
    );
    const latest = latestRes.rows[0] || null;

    if (!latest) {
      await syncWithTenant({
        tenantId: tenant.id,
        expiryDate: effectiveIso,
        subscriptionStatus: tenant.subscription_status,
        startDate: tenant.created_at || new Date(),
        resetReminder: true,
        createNew: false,
      });
      updatedCount++;
      continue;
    }

    const latestMs = new Date(latest.expiry_date).getTime();
    const effectiveMs = new Date(effectiveIso).getTime();
    const statusChanged = latest.subscription_status !== tenant.subscription_status;
    const expiryDrifted = Number.isNaN(latestMs) || Math.abs(latestMs - effectiveMs) > 1000;

    if (statusChanged || expiryDrifted) {
      const movedForward = Number.isNaN(latestMs) || effectiveMs > latestMs + 1000;
      await syncWithTenant({
        tenantId: tenant.id,
        expiryDate: effectiveIso,
        subscriptionStatus: tenant.subscription_status,
        startDate: tenant.created_at || new Date(),
        resetReminder: statusChanged || movedForward,
        createNew: false,
      });
      updatedCount++;
    } else {
      // Ensure no duplicate older open rows linger for this tenant
      await db.query(
        `UPDATE subscriptions
         SET subscription_status = 'expired', updated_at = NOW()
         WHERE tenant_id = $1 AND id <> $2 AND subscription_status IN ('trial', 'active')`,
        [tenant.id, latest.id]
      );
    }
  }

  return updatedCount;
}

async function getExpiringSubscriptions(daysBeforeExpiry = 7) {
  const safeDays = Math.max(1, parseInt(daysBeforeExpiry, 10) || 7);
  const result = await db.query(
    `SELECT
       s.id,
       t.id AS tenant_id,
       t.name AS tenant_name,
       t.owner_phone,
       t.subscription_status,
       CASE
         WHEN t.subscription_status = 'trial' THEN t.trial_ends_at
         WHEN t.subscription_status = 'active' THEN t.subscription_ends_at
         ELSE NULL
       END AS expiry_date,
       s.last_reminder_sent
     FROM tenants t
     LEFT JOIN LATERAL (
       SELECT id, last_reminder_sent
       FROM subscriptions
       WHERE tenant_id = t.id
       ORDER BY created_at DESC, id DESC
       LIMIT 1
     ) s ON TRUE
     WHERE t.is_active IS NOT FALSE
       AND t.subscription_status IN ('trial', 'active')
       AND (
         CASE
           WHEN t.subscription_status = 'trial' THEN t.trial_ends_at
           WHEN t.subscription_status = 'active' THEN t.subscription_ends_at
           ELSE NULL
         END
       ) BETWEEN NOW() AND NOW() + ($1 * INTERVAL '1 day')
       AND (s.last_reminder_sent IS NULL OR s.last_reminder_sent < NOW() - INTERVAL '20 hours')
     ORDER BY expiry_date ASC`,
    [safeDays]
  );
  return result.rows;
}

async function markReminderSent(subscriptionId, { tenantId = null, expiryDate = null, subscriptionStatus = null } = {}) {
  const expiryIso = toUtcIso(expiryDate);
  if (subscriptionId) {
    await db.query(
      `UPDATE subscriptions
       SET last_reminder_sent = NOW(),
           expiry_date = COALESCE(($2::timestamptz AT TIME ZONE 'UTC'), expiry_date),
           subscription_status = COALESCE($3, subscription_status),
           updated_at = NOW()
       WHERE id = $1`,
      [subscriptionId, expiryIso, subscriptionStatus]
    );
    return;
  }

  if (tenantId && expiryIso) {
    await db.query(
      `INSERT INTO subscriptions (tenant_id, start_date, expiry_date, subscription_status, last_reminder_sent, created_at, updated_at)
       VALUES ($1, NOW(), ($2::timestamptz AT TIME ZONE 'UTC'), $3, NOW(), NOW(), NOW())`,
      [tenantId, expiryIso, subscriptionStatus || 'trial']
    );
  }
}

module.exports = {
  create,
  findByTenantId,
  findActiveByTenantId,
  getDaysRemaining,
  getSubscriptionInfo,
  updateStatus,
  syncWithTenant,
  reconcileWithTenants,
  getExpiringSubscriptions,
  markReminderSent,
  toUtcIso,
};
