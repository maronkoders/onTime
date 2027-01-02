const db = require('../config/db');
const subscriptionModel = require('./subscription');

async function findByPhone(phone) {
  const result = await db.query('SELECT * FROM tenants WHERE owner_phone = $1', [phone]);
  return result.rows[0] || null;
}

async function findByBookingCode(code) {
  const result = await db.query('SELECT * FROM tenants WHERE booking_code = $1', [code.toUpperCase()]);
  return result.rows[0] || null;
}

async function findById(id) {
  const result = await db.query('SELECT * FROM tenants WHERE id = $1', [id]);
  return result.rows[0] || null;
}

async function create({
  name,
  location,
  ownerPhone,
  bookingCode,
  workingHours,
  serviceProviderTypeId = null,
  latitude = null,
  longitude = null,
  trialEndsAt = null,
}) {
  const trialEndsIso = trialEndsAt ? new Date(trialEndsAt).toISOString() : null;
  const result = await db.query(
    `INSERT INTO tenants (name, location, owner_phone, booking_code, working_hours, service_provider_type_id, latitude, longitude, trial_ends_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, COALESCE(($9::timestamptz AT TIME ZONE 'UTC'), NOW() + INTERVAL '14 days'))
     RETURNING *`,
    [name, location, ownerPhone, bookingCode, JSON.stringify(workingHours), serviceProviderTypeId, latitude, longitude, trialEndsIso]
  );
  return result.rows[0];
}

async function updateWorkingHours(tenantId, workingHours) {
  const result = await db.query(
    'UPDATE tenants SET working_hours = $1 WHERE id = $2 RETURNING *',
    [JSON.stringify(workingHours), tenantId]
  );
  return result.rows[0];
}

async function findByName(name) {
  const result = await db.query('SELECT * FROM tenants WHERE LOWER(name) = LOWER($1)', [name]);
  return result.rows[0] || null;
}

async function getAll() {
  const result = await db.query('SELECT * FROM tenants ORDER BY id');
  return result.rows;
}

// Subscription management
async function isSubscriptionValid(tenantId) {
  const tenant = await findById(tenantId);
  if (!tenant) return false;
  
  // If manually deactivated, return false
  if (tenant.is_active === false) return false;
  
  const now = new Date();
  
  // Check trial period
  if (tenant.subscription_status === 'trial' && tenant.trial_ends_at) {
    return new Date(tenant.trial_ends_at) > now;
  }
  
  // Check subscription period
  if (tenant.subscription_status === 'active' && tenant.subscription_ends_at) {
    return new Date(tenant.subscription_ends_at) > now;
  }
  
  return false;
}

function getSubscriptionStatus(tenant) {
  if (!tenant) return { valid: false, reason: 'Not found' };
  
  if (tenant.is_active === false) {
    return { valid: false, reason: 'Account deactivated' };
  }
  
  const now = new Date();
  
  if (tenant.subscription_status === 'trial') {
    if (tenant.trial_ends_at && new Date(tenant.trial_ends_at) <= now) {
      return { valid: false, reason: 'Trial expired', trialEnded: true };
    }
    return { 
      valid: true, 
      reason: 'Trial active', 
      trialEndsAt: tenant.trial_ends_at 
    };
  }
  
  if (tenant.subscription_status === 'active') {
    if (tenant.subscription_ends_at && new Date(tenant.subscription_ends_at) <= now) {
      return { valid: false, reason: 'Subscription expired', subscriptionEnded: true };
    }
    return { 
      valid: true, 
      reason: 'Subscription active', 
      subscriptionEndsAt: tenant.subscription_ends_at 
    };
  }
  
  return { valid: false, reason: 'No active subscription' };
}

async function activateTenant(tenantId) {
  const result = await db.query(
    'UPDATE tenants SET is_active = TRUE WHERE id = $1 RETURNING *',
    [tenantId]
  );
  return result.rows[0];
}

async function deactivateTenant(tenantId) {
  const result = await db.query(
    'UPDATE tenants SET is_active = FALSE WHERE id = $1 RETURNING *',
    [tenantId]
  );
  return result.rows[0];
}

async function extendTrial(tenantId, days) {
  const safeDays = parseInt(days, 10);
  if (!Number.isInteger(safeDays) || safeDays < 1) {
    throw new Error('Trial extension days must be a positive integer');
  }

  const result = await db.query(
    `UPDATE tenants 
     SET trial_ends_at = GREATEST(COALESCE(trial_ends_at, NOW()), NOW()) + ($2 * INTERVAL '1 day'),
         subscription_status = 'trial'
     WHERE id = $1 RETURNING *`,
    [tenantId, safeDays]
  );
  const tenant = result.rows[0] || null;
  if (!tenant) return null;

  await subscriptionModel.syncWithTenant({
    tenantId: tenant.id,
    expiryDate: tenant.trial_ends_at,
    subscriptionStatus: 'trial',
    startDate: tenant.created_at || new Date(),
    resetReminder: true,
    createNew: false,
  });

  return tenant;
}

async function activateSubscription(tenantId, days) {
  const safeDays = parseInt(days, 10);
  if (!Number.isInteger(safeDays) || safeDays < 1) {
    throw new Error('Subscription duration days must be a positive integer');
  }

  const result = await db.query(
    `UPDATE tenants 
     SET subscription_ends_at = GREATEST(COALESCE(subscription_ends_at, NOW()), NOW()) + ($2 * INTERVAL '1 day'),
         subscription_status = 'active',
         is_active = TRUE
     WHERE id = $1 RETURNING *`,
    [tenantId, safeDays]
  );
  const tenant = result.rows[0] || null;
  if (!tenant) return null;

  await subscriptionModel.syncWithTenant({
    tenantId: tenant.id,
    expiryDate: tenant.subscription_ends_at,
    subscriptionStatus: 'active',
    startDate: new Date(),
    resetReminder: true,
    createNew: true,
  });

  return tenant;
}

const DEFAULT_DEPOSIT_POLICY =
  '• Appointments are only confirmed after deposit is received\n' +
  '• Deposits are non-refundable\n' +
  '• Late arrivals may result in cancellation or rescheduling';

function calculateRequiredDeposit(tenant, servicePrice) {
  if (!tenant || !tenant.deposit_required) return 0;
  const raw = parseFloat(tenant.deposit_amount);
  if (!Number.isFinite(raw) || raw <= 0) return 0;
  if (tenant.deposit_type === 'percent') {
    const pct = Math.min(100, Math.max(1, raw));
    return Math.round(((Number(servicePrice || 0) * pct) / 100) * 100) / 100;
  }
  return Math.round(raw * 100) / 100;
}

async function updateDepositSettings(tenantId, {
  depositRequired,
  depositType = 'fixed',
  depositAmount = 0,
  paymentMethod = null,
  paymentNumber = null,
  paymentAccountName = null,
  depositPolicy = null,
  depositHoldMinutes = 60,
}) {
  const safeType = depositType === 'percent' ? 'percent' : 'fixed';
  const safeAmount = Math.max(0, Number(depositAmount) || 0);
  const safeHold = Math.max(15, Math.min(1440, Math.round(Number(depositHoldMinutes) || 60)));

  const result = await db.query(
    `UPDATE tenants
     SET deposit_required = $1,
         deposit_type = $2,
         deposit_amount = $3,
         payment_method = $4,
         payment_number = $5,
         payment_account_name = $6,
         deposit_policy = $7,
         deposit_hold_minutes = $8
     WHERE id = $9
     RETURNING *`,
    [
      !!depositRequired,
      safeType,
      safeAmount,
      paymentMethod ? String(paymentMethod).trim() : null,
      paymentNumber ? String(paymentNumber).trim() : null,
      paymentAccountName ? String(paymentAccountName).trim() : null,
      depositPolicy ? String(depositPolicy).trim() : null,
      safeHold,
      tenantId,
    ]
  );
  return result.rows[0] || null;
}

async function updateCustomerRemindersSetting(tenantId, enabled) {
  const result = await db.query(
    'UPDATE tenants SET send_customer_reminders = $1 WHERE id = $2 RETURNING *',
    [enabled, tenantId]
  );
  return result.rows[0];
}

async function updateServiceProviderType(tenantId, serviceProviderTypeId) {
  const result = await db.query(
    'UPDATE tenants SET service_provider_type_id = $1 WHERE id = $2 RETURNING *',
    [serviceProviderTypeId, tenantId]
  );
  return result.rows[0] || null;
}

async function deleteTenant(tenantId) {
  const client = await db.pool.connect();
  try {
    await client.query('BEGIN');

    const existing = await client.query(
      'SELECT id, name, owner_phone FROM tenants WHERE id = $1',
      [tenantId]
    );
    const tenant = existing.rows[0];
    if (!tenant) {
      await client.query('ROLLBACK');
      return null;
    }

    // Clear any stale WhatsApp session belonging to this salon owner
    if (tenant.owner_phone) {
      await client.query('SAVEPOINT sp_clear_session');
      try {
        await client.query('DELETE FROM user_sessions WHERE phone = $1', [tenant.owner_phone]);
        await client.query('RELEASE SAVEPOINT sp_clear_session');
      } catch (_) {
        await client.query('ROLLBACK TO SAVEPOINT sp_clear_session');
      }
    }

    const deleted = await client.query(
      'DELETE FROM tenants WHERE id = $1 RETURNING *',
      [tenantId]
    );

    await client.query('COMMIT');
    return deleted.rows[0] || null;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => {});
    throw err;
  } finally {
    client.release();
  }
}

module.exports = {
  DEFAULT_DEPOSIT_POLICY,
  findByPhone,
  findByBookingCode,
  findById,
  create,
  updateWorkingHours,
  findByName,
  getAll,
  isSubscriptionValid,
  getSubscriptionStatus,
  activateTenant,
  deactivateTenant,
  extendTrial,
  activateSubscription,
  updateCustomerRemindersSetting,
  updateServiceProviderType,
  deleteTenant,
  calculateRequiredDeposit,
  updateDepositSettings,
};
