const db = require('../config/db');
const systemSettingsModel = require('./systemSettings');

async function create({
  tenantId,
  clientName,
  clientPhone,
  serviceId,
  startTime,
  endTime,
  status = 'confirmed',
  depositAmount = 0,
  paymentExpiresAt = null,
}) {
  const result = await db.query(
    `INSERT INTO appointments (tenant_id, client_name, client_phone, service_id, start_time, end_time, status, deposit_amount, payment_expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     RETURNING *`,
    [tenantId, clientName, clientPhone, serviceId, startTime, endTime, status, depositAmount, paymentExpiresAt]
  );
  return result.rows[0];
}

async function findById(id) {
  const result = await db.query(
    `SELECT a.*, s.name as service_name, s.duration_minutes, s.price,
            t.name as salon_name, t.location as salon_location, t.owner_phone as salon_owner_phone
     FROM appointments a
     LEFT JOIN services s ON a.service_id = s.id
     LEFT JOIN tenants t ON a.tenant_id = t.id
     WHERE a.id = $1`,
    [id]
  );
  return result.rows[0] || null;
}

async function findByTenantAndDate(tenantId, dateStr) {
  // dateStr is YYYY-MM-DD in UTC
  const startOfDay = `${dateStr}T00:00:00Z`;
  const endOfDay = `${dateStr}T23:59:59Z`;
  const result = await db.query(
    `SELECT a.*, s.name as service_name, s.duration_minutes, s.price
     FROM appointments a
     LEFT JOIN services s ON a.service_id = s.id
     WHERE a.tenant_id = $1
       AND a.start_time >= $2
       AND a.start_time <= $3
       AND a.status = 'confirmed'
     ORDER BY a.start_time`,
    [tenantId, startOfDay, endOfDay]
  );
  return result.rows;
}

async function findUpcomingByTenant(tenantId, days = 7) {
  const result = await db.query(
    `SELECT a.*, s.name as service_name, s.duration_minutes, s.price
     FROM appointments a
     LEFT JOIN services s ON a.service_id = s.id
     WHERE a.tenant_id = $1
       AND a.start_time >= NOW()
       AND a.start_time <= NOW() + INTERVAL '${days} days'
       AND a.status = 'confirmed'
     ORDER BY a.start_time`,
    [tenantId]
  );
  return result.rows;
}

async function findAllByTenant(tenantId) {
  // Get all confirmed appointments for tenant, ordered chronologically
  const result = await db.query(
    `SELECT a.*, s.name as service_name, s.duration_minutes, s.price
     FROM appointments a
     LEFT JOIN services s ON a.service_id = s.id
     WHERE a.tenant_id = $1
       AND a.status = 'confirmed'
     ORDER BY a.start_time ASC`,
    [tenantId]
  );
  return result.rows;
}

async function findByClientPhone(clientPhone) {
  // Get ALL active upcoming appointments for client (confirmed, pending_approval, or unexpired pending_payment)
  const result = await db.query(
    `SELECT a.*, s.name as service_name, s.duration_minutes, s.price,
            t.name as salon_name
     FROM appointments a
     LEFT JOIN services s ON a.service_id = s.id
     LEFT JOIN tenants t ON a.tenant_id = t.id
     WHERE a.client_phone = $1
       AND a.start_time >= NOW()
       AND (
         a.status IN ('confirmed', 'pending_approval')
         OR (a.status = 'pending_payment' AND (a.payment_expires_at IS NULL OR a.payment_expires_at > NOW()))
       )
     ORDER BY a.start_time`,
    [clientPhone]
  );
  return result.rows;
}

async function findAllByClientPhone(clientPhone) {
  // Get ALL confirmed appointments for client (past and future)
  const result = await db.query(
    `SELECT a.*, s.name as service_name, s.duration_minutes, s.price,
            t.name as salon_name
     FROM appointments a
     LEFT JOIN services s ON a.service_id = s.id
     LEFT JOIN tenants t ON a.tenant_id = t.id
     WHERE a.client_phone = $1
       AND a.status = 'confirmed'
     ORDER BY a.start_time DESC`,
    [clientPhone]
  );
  return result.rows;
}

async function cancel(id, tenantId, reason = null) {
  const safeReason = reason && String(reason).trim() ? String(reason).trim().substring(0, 300) : 'Cancelled by salon';
  const result = await db.query(
    `UPDATE appointments
     SET status = 'cancelled',
         payment_expires_at = NULL,
         cancellation_reason = $3,
         cancelled_by = 'salon',
         cancelled_at = NOW(),
         updated_at = NOW()
     WHERE id = $1 AND tenant_id = $2
       AND status IN ('confirmed', 'pending_payment', 'pending_approval')
     RETURNING *`,
    [id, tenantId, safeReason]
  );
  return result.rows[0] || null;
}

async function cancelByClient(id, clientPhone, reason = null) {
  const safeReason = reason && String(reason).trim() ? String(reason).trim().substring(0, 300) : 'Cancelled by client';
  const result = await db.query(
    `UPDATE appointments
     SET status = 'cancelled',
         payment_expires_at = NULL,
         cancellation_reason = $3,
         cancelled_by = 'client',
         cancelled_at = NOW(),
         updated_at = NOW()
     WHERE id = $1 AND client_phone = $2
       AND status IN ('confirmed', 'pending_payment', 'pending_approval')
     RETURNING *`,
    [id, clientPhone, safeReason]
  );
  return result.rows[0] || null;
}

async function markCompleted(id, tenantId = null) {
  if (tenantId) {
    const result = await db.query(
      `UPDATE appointments
       SET status = 'completed',
           completed_at = NOW(),
           updated_at = NOW()
       WHERE id = $1 AND tenant_id = $2
         AND status = 'confirmed'
       RETURNING *`,
      [id, tenantId]
    );
    return result.rows[0] || null;
  }
  const result = await db.query(
    `UPDATE appointments
     SET status = 'completed',
         completed_at = NOW(),
         updated_at = NOW()
     WHERE id = $1 AND status = 'confirmed'
     RETURNING *`,
    [id]
  );
  return result.rows[0] || null;
}

async function getConfirmedForTenantOnDate(tenantId, dateStr) {
  // For scheduler - block confirmed, pending_approval, and active (unexpired) pending_payment slots
  const startOfDay = `${dateStr}T00:00:00Z`;
  const endOfDay = `${dateStr}T23:59:59Z`;
  const result = await db.query(
    `SELECT * FROM appointments
     WHERE tenant_id = $1
       AND start_time >= $2
       AND start_time <= $3
       AND (
         status IN ('confirmed', 'pending_approval')
         OR (status = 'pending_payment' AND (payment_expires_at IS NULL OR payment_expires_at > NOW()))
       )
     ORDER BY start_time`,
    [tenantId, startOfDay, endOfDay]
  );
  return result.rows;
}

async function findByTenant(tenantId) {
  const result = await db.query(
    `SELECT a.*, s.name as service_name, s.duration_minutes, s.price
     FROM appointments a
     LEFT JOIN services s ON a.service_id = s.id
     WHERE a.tenant_id = $1
     ORDER BY a.start_time DESC`,
    [tenantId]
  );
  return result.rows;
}

async function findUpcomingByClientPhone(clientPhone) {
  // Get client's next upcoming appointment (no 7-day limit)
  const result = await db.query(
    `SELECT a.*, s.name as service_name, s.duration_minutes, s.price,
            t.name as salon_name, t.booking_code
     FROM appointments a
     LEFT JOIN services s ON a.service_id = s.id
     LEFT JOIN tenants t ON a.tenant_id = t.id
     WHERE a.client_phone = $1
       AND a.start_time >= NOW()
       AND a.status = 'confirmed'
     ORDER BY a.start_time
     LIMIT 1`,
    [clientPhone]
  );
  return result.rows[0] || null;
}

async function reschedule(appointmentId, { newDate, newStartTime, newEndTime, maxReschedules }) {
  const limit = Number.isInteger(maxReschedules) && maxReschedules >= 0
    ? maxReschedules
    : await systemSettingsModel.getMaxReschedules();

  const result = await db.query(
    `UPDATE appointments 
     SET start_time = $1, end_time = $2, updated_at = NOW(), reschedule_count = COALESCE(reschedule_count, 0) + 1
     WHERE id = $3 AND status = 'confirmed' AND COALESCE(reschedule_count, 0) < $4
     RETURNING *`,
    [newStartTime, newEndTime, appointmentId, limit]
  );
  return result.rows[0] || null;
}

async function findConfirmedAppointmentsForDate(dateStr) {
  const startOfDay = `${dateStr}T00:00:00Z`;
  const endOfDay = `${dateStr}T23:59:59Z`;
  const result = await db.query(
    `SELECT a.*, s.name as service_name, s.duration_minutes, s.price,
            t.name as salon_name, t.location as salon_location, t.owner_phone as salon_owner_phone, t.send_customer_reminders
     FROM appointments a
     LEFT JOIN services s ON a.service_id = s.id
     LEFT JOIN tenants t ON a.tenant_id = t.id
     WHERE a.start_time >= $1
       AND a.start_time <= $2
       AND a.status = 'confirmed'`,
    [startOfDay, endOfDay]
  );
  return result.rows;
}

async function findPendingPaymentByClientPhone(clientPhone) {
  const result = await db.query(
    `SELECT a.*, s.name as service_name, s.duration_minutes, s.price,
            t.name as salon_name, t.location as salon_location, t.owner_phone as salon_owner_phone,
            t.booking_code, t.deposit_hold_minutes
     FROM appointments a
     LEFT JOIN services s ON a.service_id = s.id
     LEFT JOIN tenants t ON a.tenant_id = t.id
     WHERE a.client_phone = $1
       AND a.status = 'pending_payment'
       AND (a.payment_expires_at IS NULL OR a.payment_expires_at > NOW())
     ORDER BY a.created_at DESC
     LIMIT 1`,
    [clientPhone]
  );
  return result.rows[0] || null;
}

async function findActiveBookingByClientPhone(clientPhone) {
  const result = await db.query(
    `SELECT a.*, s.name as service_name, s.duration_minutes, s.price,
            t.name as salon_name, t.booking_code
     FROM appointments a
     LEFT JOIN services s ON a.service_id = s.id
     LEFT JOIN tenants t ON a.tenant_id = t.id
     WHERE a.client_phone = $1
       AND a.start_time >= NOW()
       AND (
         a.status IN ('confirmed', 'pending_approval')
         OR (a.status = 'pending_payment' AND (a.payment_expires_at IS NULL OR a.payment_expires_at > NOW()))
       )
     ORDER BY a.start_time ASC
     LIMIT 1`,
    [clientPhone]
  );
  return result.rows[0] || null;
}

async function submitProofOfPayment(appointmentId, clientPhone, popReference) {
  const result = await db.query(
    `UPDATE appointments
     SET status = 'pending_approval',
         pop_reference = $3,
         pop_submitted_at = NOW(),
         payment_expires_at = NULL,
         updated_at = NOW()
     WHERE id = $1
       AND client_phone = $2
       AND status = 'pending_payment'
       AND (payment_expires_at IS NULL OR payment_expires_at > NOW())
     RETURNING *`,
    [appointmentId, clientPhone, popReference]
  );
  return result.rows[0] || null;
}

async function approvePayment(appointmentId, tenantId) {
  const result = await db.query(
    `UPDATE appointments
     SET status = 'confirmed',
         payment_verified_at = NOW(),
         payment_expires_at = NULL,
         updated_at = NOW()
     WHERE id = $1
       AND tenant_id = $2
       AND status IN ('pending_approval', 'pending_payment')
     RETURNING *`,
    [appointmentId, tenantId]
  );
  return result.rows[0] || null;
}

async function rejectPayment(appointmentId, tenantId, reason = null) {
  const safeReason = reason && String(reason).trim()
    ? String(reason).trim().substring(0, 300)
    : 'Deposit payment not verified';
  const result = await db.query(
    `UPDATE appointments
     SET status = 'cancelled',
         rejection_reason = $3,
         cancellation_reason = $4,
         cancelled_by = 'salon',
         cancelled_at = NOW(),
         payment_expires_at = NULL,
         updated_at = NOW()
     WHERE id = $1
       AND tenant_id = $2
       AND status IN ('pending_approval', 'pending_payment')
     RETURNING *`,
    [appointmentId, tenantId, reason || null, `Payment rejected: ${safeReason}`]
  );
  return result.rows[0] || null;
}

async function findPendingForTenant(tenantId) {
  const result = await db.query(
    `SELECT a.*, s.name as service_name, s.duration_minutes, s.price
     FROM appointments a
     LEFT JOIN services s ON a.service_id = s.id
     WHERE a.tenant_id = $1
       AND (
         a.status = 'pending_approval'
         OR (a.status = 'pending_payment' AND (a.payment_expires_at IS NULL OR a.payment_expires_at > NOW()))
       )
     ORDER BY CASE WHEN a.status = 'pending_approval' THEN 0 ELSE 1 END, a.created_at ASC`,
    [tenantId]
  );
  return result.rows;
}

async function expireStalePendingPayments() {
  const result = await db.query(
    `UPDATE appointments a
     SET status = 'expired',
         cancellation_reason = 'Unpaid hold expired (no POP uploaded)',
         cancelled_by = 'system',
         cancelled_at = NOW(),
         updated_at = NOW()
     FROM tenants t, services s
     WHERE a.tenant_id = t.id
       AND a.service_id = s.id
       AND a.status = 'pending_payment'
       AND a.payment_expires_at IS NOT NULL
       AND a.payment_expires_at <= NOW()
     RETURNING a.*, t.name as salon_name, t.booking_code, s.name as service_name`
  );
  return result.rows;
}

async function countActivePendingPayments() {
  const result = await db.query(
    `SELECT COUNT(*)::int AS cnt FROM appointments
     WHERE status = 'pending_payment' AND payment_expires_at IS NOT NULL`
  );
  return result.rows[0]?.cnt || 0;
}

module.exports = {
  create,
  findById,
  findByTenant,
  findByTenantAndDate,
  findUpcomingByTenant,
  findAllByTenant,
  findByClientPhone,
  findAllByClientPhone,
  findUpcomingByClientPhone,
  findActiveBookingByClientPhone,
  findPendingPaymentByClientPhone,
  findPendingForTenant,
  submitProofOfPayment,
  approvePayment,
  rejectPayment,
  expireStalePendingPayments,
  countActivePendingPayments,
  reschedule,
  cancel,
  cancelByClient,
  markCompleted,
  getConfirmedForTenantOnDate,
  findConfirmedAppointmentsForDate,
};
