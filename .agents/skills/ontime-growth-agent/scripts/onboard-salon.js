#!/usr/bin/env node
/**
 * OnTime Growth Agent — Done-For-You Salon Onboarding Script
 *
 * Why this exists:
 * Texting `register` to the OnTime WhatsApp Bot from the founder's own WhatsApp Web
 * binds `owner_phone` to the founder's number instead of the stylist's number.
 *
 * This script provisions the salon directly in OnTime's PostgreSQL database under
 * the stylist's REAL +263 WhatsApp phone number (creating tenant, services, and
 * 14-day trial subscription), marks the lead as `onboarded` in leads/leads.json,
 * and outputs:
 *  1) A ready-to-draft WhatsApp handoff message with their TikTok/IG booking link
 *  2) A one-tap WhatsApp Bot activation link (https://wa.me/<BOT>?text=help)
 *     so the stylist opens the OnTime Bot from their own phone as verified owner.
 *
 * Usage:
 *   node onboard-salon.js --input onboarding.json [--dry-run]
 *
 * Example onboarding.json:
 * {
 *   "lead_id": "L0001",
 *   "name": "Chipo Braids Studio",
 *   "location": "Shop 5, Avondale, Harare",
 *   "owner_phone": "+263771234567",
 *   "working_hours": {
 *     "monday": "08:00-17:30",
 *     "tuesday": "08:00-17:30",
 *     "wednesday": "08:00-17:30",
 *     "thursday": "08:00-17:30",
 *     "friday": "08:00-18:00",
 *     "saturday": "09:00-16:00",
 *     "sunday": "closed"
 *   },
 *   "services": [
 *     { "name": "Knotless Braids", "duration_minutes": 150, "price": 35 },
 *     { "name": "Silk Press", "duration_minutes": 60, "price": 25 }
 *   ]
 * }
 */

const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
require('dotenv').config({ path: path.join(REPO_ROOT, '.env') });

const db = require(path.join(REPO_ROOT, 'config', 'db'));
const tenantModel = require(path.join(REPO_ROOT, 'models', 'tenant'));
const serviceModel = require(path.join(REPO_ROOT, 'models', 'service'));
const subscriptionModel = require(path.join(REPO_ROOT, 'models', 'subscription'));
const systemSettingsModel = require(path.join(REPO_ROOT, 'models', 'systemSettings'));
const { generateBookingCode, generateBookingLink, formatCurrency } = require(path.join(REPO_ROOT, 'utils', 'helpers'));

const DEFAULT_WORKING_HOURS = {
  monday: '09:00-17:00',
  tuesday: '09:00-17:00',
  wednesday: '09:00-17:00',
  thursday: '09:00-17:00',
  friday: '09:00-17:00',
  saturday: '09:00-17:00',
  sunday: 'closed',
};

function normalizeZwPhone(input) {
  let digits = String(input || '').replace(/[^\d+]/g, '');
  if (digits.startsWith('+')) digits = digits.slice(1);
  if (digits.startsWith('00')) digits = digits.slice(2);
  if (/^0[7]\d{8}$/.test(digits)) digits = '263' + digits.slice(1);
  else if (/^[7]\d{8}$/.test(digits)) digits = '263' + digits;
  return digits ? `+${digits}` : '';
}

function parseArgs(argv) {
  const args = {};
  for (let i = 0; i < argv.length; i++) {
    const t = argv[i];
    if (t.startsWith('--')) {
      const k = t.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        args[k] = true;
      } else {
        args[k] = next;
        i++;
      }
    }
  }
  return args;
}

function updateLeadOnboarded(leadId, ownerPhone, tenantId, bookingCode, handoffMessage) {
  const jsonPath = path.join(REPO_ROOT, 'leads', 'leads.json');
  const csvPath = path.join(REPO_ROOT, 'leads', 'leads.csv');
  if (!fs.existsSync(jsonPath)) return;

  const leads = JSON.parse(fs.readFileSync(jsonPath, 'utf8'));
  const lead = leads.find((l) => (leadId && l.id === leadId) || l.phone === ownerPhone);
  if (!lead) return;

  lead.status = 'onboarded';
  lead.tenant_id = tenantId;
  lead.booking_code = bookingCode;
  lead.updated_at = new Date().toISOString();
  lead.wa_web_url = `https://web.whatsapp.com/send?phone=${ownerPhone.replace(/[^\d]/g, '')}&text=${encodeURIComponent(handoffMessage)}`;

  fs.writeFileSync(jsonPath, JSON.stringify(leads, null, 2) + '\n', 'utf8');

  // Keep CSV synced
  if (fs.existsSync(csvPath)) {
    const header = fs.readFileSync(csvPath, 'utf8').split(/\r?\n/)[0].split(',');
    const esc = (v) => {
      const s = v === null || v === undefined ? '' : String(v);
      return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
    const lines = [header.join(',')];
    for (const item of leads) {
      lines.push(header.map((c) => esc(item[c])).join(','));
    }
    fs.writeFileSync(csvPath, lines.join('\n') + '\n', 'utf8');
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.input) {
    console.error('Usage: node onboard-salon.js --input <path-to-json> [--dry-run]');
    process.exit(1);
  }

  const data = JSON.parse(fs.readFileSync(args.input, 'utf8'));
  const dryRun = Boolean(args['dry-run']);

  const name = (data.name || '').trim();
  const location = (data.location || 'Harare').trim();
  const ownerPhone = normalizeZwPhone(data.owner_phone);
  const workingHours = { ...DEFAULT_WORKING_HOURS, ...(data.working_hours || {}) };
  const services = Array.isArray(data.services) ? data.services : [];

  if (name.length < 2) throw new Error('Salon name must be at least 2 characters.');
  if (!ownerPhone || ownerPhone.length < 10) throw new Error(`Invalid owner_phone: ${data.owner_phone}`);
  if (services.length === 0) throw new Error('At least 1 service is required.');

  for (const s of services) {
    if (!s.name || !s.duration_minutes || s.price === undefined) {
      throw new Error(`Invalid service entry: ${JSON.stringify(s)}`);
    }
  }

  const botPhone = process.env.BOT_PHONE_NUMBER || '+263786546723';
  const botDigits = botPhone.replace(/[^\d]/g, '');

  const existingByPhone = await tenantModel.findByPhone(ownerPhone);
  if (existingByPhone) {
    throw new Error(`A salon is already registered for ${ownerPhone}: "${existingByPhone.name}" (code: ${existingByPhone.booking_code})`);
  }
  const existingByName = await tenantModel.findByName(name);
  if (existingByName) {
    throw new Error(`Salon name "${name}" is already registered (ID #${existingByName.id}).`);
  }

  const trialDays = await systemSettingsModel.getTrialPeriodDays();
  const bookingCode = generateBookingCode();
  const bookingLink = generateBookingLink(botPhone, bookingCode);
  const botHelpLink = `https://wa.me/${botDigits}?text=help`;

  const serviceSummary = services
    .map((s, i) => `${i + 1}. ${s.name} (${s.duration_minutes} min — ${formatCurrency(s.price)})`)
    .join('\n');

  const handoffMessage =
    `🎉 Your *${name}* booking assistant is LIVE on OnTime!\n\n` +
    `🎁 *${trialDays}-Day Free Trial Active*\n` +
    `📍 ${location}\n\n` +
    `*Services loaded:*\n${serviceSummary}\n\n` +
    `📎 *Your Client Booking Link* (paste this in your TikTok / Instagram bio or WhatsApp Status — clients just tap & press *Send* on the pre-filled message to book):\n${bookingLink}\n\n` +
    `🤖 *Manage your salon anytime on the OnTime WhatsApp Bot:*\n` +
    `Tap here from your phone to open your owner menu:\n${botHelpLink}\n\n` +
    `Whenever a client books, reschedules, or cancels, the OnTime Bot will notify you instantly on WhatsApp! Let me know if you want to tweak any prices or hours. 💇‍♀️✨`;

  if (dryRun) {
    console.log(JSON.stringify({
      ok: true,
      dry_run: true,
      preview: { name, location, owner_phone: ownerPhone, working_hours: workingHours, services, trial_days: trialDays, booking_code: bookingCode, booking_link: bookingLink, bot_help_link: botHelpLink },
      handoff_message: handoffMessage,
      wa_web_draft_url: `https://web.whatsapp.com/send?phone=${ownerPhone.replace(/[^\d]/g, '')}&text=${encodeURIComponent(handoffMessage)}`,
    }, null, 2));
    return;
  }

  // Compute trial period up front so tenants.trial_ends_at and subscriptions.expiry_date stay synced
  const trialStart = new Date();
  const trialExpiry = new Date(trialStart.getTime() + trialDays * 24 * 60 * 60 * 1000);

  // Create tenant
  const tenant = await tenantModel.create({
    name,
    location,
    ownerPhone,
    bookingCode,
    workingHours,
    trialEndsAt: trialExpiry,
  });

  // Create services
  const createdServices = [];
  for (const s of services) {
    const svc = await serviceModel.create({
      tenantId: tenant.id,
      name: s.name.trim(),
      durationMinutes: parseInt(s.duration_minutes, 10),
      price: parseFloat(s.price),
    });
    createdServices.push(svc);
  }

  // Create trial subscription
  await subscriptionModel.create({
    tenantId: tenant.id,
    startDate: trialStart,
    expiryDate: tenant.trial_ends_at || trialExpiry,
    subscriptionStatus: 'trial',
  });

  // Update local leads store if matching lead exists
  updateLeadOnboarded(data.lead_id, ownerPhone, tenant.id, bookingCode, handoffMessage);

  console.log(JSON.stringify({
    ok: true,
    tenant_id: tenant.id,
    name: tenant.name,
    owner_phone: tenant.owner_phone,
    booking_code: bookingCode,
    booking_link: bookingLink,
    bot_help_link: botHelpLink,
    trial_days: trialDays,
    services_created: createdServices.length,
    handoff_message: handoffMessage,
    wa_web_draft_url: `https://web.whatsapp.com/send?phone=${ownerPhone.replace(/[^\d]/g, '')}&text=${encodeURIComponent(handoffMessage)}`,
  }, null, 2));
}

main()
  .catch((err) => {
    console.error('Onboarding failed:', err.message);
    process.exit(1);
  })
  .finally(async () => {
    try { await db.pool.end(); } catch (_) {}
  });
