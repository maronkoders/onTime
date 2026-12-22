const express = require('express');
const router = express.Router();
const db = require('../config/db');
const tenantModel = require('../models/tenant');
const serviceModel = require('../models/service');
const { sendMessage } = require('../services/whatsapp');
const { verifySetupToken } = require('../services/serviceImporter');
const { generateBookingLink } = require('../utils/helpers');
const logger = require('../utils/logger');

const MAX_SALON_SERVICES = 100;

function escapeHtml(str) {
  return String(str || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderExpiredPage() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Link Expired — OnTime</title>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; background: #f0f2f5; margin: 0; padding: 20px; display: flex; align-items: center; justify-content: center; min-height: 100vh; color: #111b21; }
    .card { background: #fff; max-width: 420px; width: 100%; border-radius: 16px; padding: 28px 24px; text-align: center; box-shadow: 0 4px 20px rgba(0,0,0,0.08); }
    .icon { font-size: 48px; margin-bottom: 12px; }
    h1 { font-size: 20px; margin: 0 0 10px; }
    p { font-size: 15px; color: #54656f; line-height: 1.5; margin: 0 0 16px; }
    .pill { display: inline-block; background: #e7f8f0; color: #008069; font-weight: 600; padding: 8px 14px; border-radius: 8px; font-size: 14px; }
  </style>
</head>
<body>
  <div class="card">
    <div class="icon">⏳</div>
    <h1>Setup Link Expired</h1>
    <p>For your salon's security, service editor links expire after 24 hours.</p>
    <div class="pill">Send <b>12</b> or <b>IMPORT</b> to OnTime on WhatsApp for a fresh link</div>
  </div>
</body>
</html>`;
}

function renderEditorPage({ tenant, services, token, bookingLink }) {
  const initialServices = services.length > 0
    ? services.map((s) => ({
        id: s.id,
        name: s.name,
        price: Number(s.price),
        duration_minutes: Number(s.duration_minutes),
      }))
    : [{ id: null, name: '', price: '', duration_minutes: 60 }];

  const initialServicesJson = JSON.stringify(initialServices).replace(/</g, '\\u003c');
  const shareText = encodeURIComponent(
    `💇 Book your appointment at ${tenant.name}!\n` +
    (tenant.location ? `📍 ${tenant.location}\n\n` : '\n') +
    `Tap the link below to pick your service, date & time in seconds:\n${bookingLink}`
  );

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0, maximum-scale=1.0" />
  <title>Services — ${escapeHtml(tenant.name)} | OnTime</title>
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      background: #f0f2f5;
      color: #111b21;
      padding-bottom: 96px;
    }
    .topbar {
      background: #008069;
      color: #fff;
      padding: 18px 16px;
      position: sticky;
      top: 0;
      z-index: 20;
      box-shadow: 0 2px 8px rgba(0,0,0,0.12);
    }
    .topbar h1 { font-size: 18px; font-weight: 700; }
    .topbar p { font-size: 13px; opacity: 0.9; margin-top: 3px; }
    .wrap { max-width: 640px; margin: 0 auto; padding: 14px; }
    .card {
      background: #fff;
      border-radius: 12px;
      padding: 14px;
      margin-bottom: 12px;
      box-shadow: 0 1px 4px rgba(0,0,0,0.06);
    }
    .card-title {
      font-size: 15px;
      font-weight: 700;
      color: #111b21;
      margin-bottom: 12px;
      display: flex;
      align-items: center;
      justify-content: space-between;
    }
    .badge {
      background: #e7f8f0;
      color: #008069;
      font-size: 12px;
      font-weight: 700;
      padding: 4px 10px;
      border-radius: 999px;
    }
    .service-item {
      border: 1px solid #e9edef;
      border-radius: 10px;
      padding: 12px;
      margin-bottom: 10px;
      background: #fafbfc;
    }
    .service-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 8px;
    }
    .service-num {
      font-size: 12px;
      font-weight: 700;
      color: #54656f;
    }
    .del-btn {
      background: #fee2e2;
      color: #b91c1c;
      border: none;
      border-radius: 6px;
      padding: 4px 10px;
      font-size: 12px;
      font-weight: 600;
      cursor: pointer;
    }
    .field { margin-bottom: 8px; }
    .field:last-child { margin-bottom: 0; }
    .field label {
      display: block;
      font-size: 12px;
      color: #54656f;
      margin-bottom: 4px;
      font-weight: 600;
    }
    .field input {
      width: 100%;
      padding: 10px 12px;
      border: 1px solid #d1d7db;
      border-radius: 8px;
      font-size: 15px;
      background: #fff;
      color: #111b21;
    }
    .field input:focus {
      outline: none;
      border-color: #008069;
      box-shadow: 0 0 0 2px rgba(0,128,105,0.15);
    }
    .row-2 {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 10px;
    }
    .btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      border: none;
      border-radius: 10px;
      padding: 12px 14px;
      font-size: 15px;
      font-weight: 600;
      cursor: pointer;
      text-decoration: none;
    }
    .btn-outline {
      background: #fff;
      color: #008069;
      border: 1.5px solid #008069;
      width: 100%;
    }
    .btn-primary {
      background: #00a884;
      color: #fff;
      width: 100%;
      padding: 14px;
      font-size: 16px;
    }
    .btn-primary:disabled { opacity: 0.6; cursor: not-allowed; }
    .sticky-bar {
      position: fixed;
      bottom: 0;
      left: 0;
      right: 0;
      background: #fff;
      border-top: 1px solid #e9edef;
      padding: 12px 14px;
      z-index: 30;
      box-shadow: 0 -2px 10px rgba(0,0,0,0.06);
    }
    .sticky-inner { max-width: 640px; margin: 0 auto; }
    .banner {
      display: none;
      padding: 12px 14px;
      border-radius: 10px;
      margin-bottom: 12px;
      font-size: 14px;
      line-height: 1.45;
    }
    .banner.success { display: block; background: #dcfce7; color: #14532d; border: 1px solid #86efac; }
    .banner.error { display: block; background: #fee2e2; color: #7f1d1d; border: 1px solid #fca5a5; }
    .share-actions { display: flex; gap: 8px; margin-top: 10px; flex-wrap: wrap; }
    .share-actions .btn { flex: 1; min-width: 140px; font-size: 13px; padding: 9px 10px; }
  </style>
</head>
<body>
  <div class="topbar">
    <h1>💇 ${escapeHtml(tenant.name)} — Services</h1>
    <p>${escapeHtml(tenant.location || 'Add or edit your salon services below')}</p>
  </div>

  <div class="wrap">
    <div id="banner" class="banner"></div>

    <form id="servicesForm" onsubmit="event.preventDefault(); saveAll();">
      <div class="card">
        <div class="card-title">
          <span>Your Services</span>
          <span id="countBadge" class="badge">0 services</span>
        </div>
        <div id="servicesList"></div>
        <button type="button" class="btn btn-outline" onclick="addRow(true)">+ Add Another Service</button>
      </div>
    </form>
  </div>

  <div class="sticky-bar">
    <div class="sticky-inner">
      <button type="button" id="saveBtn" class="btn btn-primary" onclick="saveAll()">💾 Save All Services</button>
    </div>
  </div>

  <script>
    const TOKEN = ${JSON.stringify(token)};
    const BOOKING_LINK = ${JSON.stringify(bookingLink)};
    const WA_SHARE_URL = "https://wa.me/?text=${shareText}";
    let items = ${initialServicesJson};

    function showBanner(type, html) {
      const el = document.getElementById('banner');
      el.className = 'banner ' + type;
      el.innerHTML = html;
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    function escapeAttr(v) {
      return String(v ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
    }

    function renderList(focusLast) {
      const container = document.getElementById('servicesList');
      const filledCount = items.filter(i => String(i.name || '').trim().length > 0).length;
      const displayCount = filledCount || items.length;
      document.getElementById('countBadge').textContent = displayCount + (displayCount === 1 ? ' service' : ' services');

      container.innerHTML = items.map((s, i) => \`
        <div class="service-item">
          <div class="service-header">
            <span class="service-num">Service #\${i + 1}</span>
            \${items.length > 1 ? '<button type="button" class="del-btn" onclick="removeRow(' + i + ')">Remove</button>' : ''}
          </div>
          <div class="field">
            <label>Service Name</label>
            <input type="text" id="svc-name-\${i}" placeholder="e.g., Knotless Braids" value="\${escapeAttr(s.name)}" oninput="items[\${i}].name = this.value" required />
          </div>
          <div class="row-2">
            <div class="field">
              <label>Price (USD $)</label>
              <input type="number" step="0.01" min="0" max="10000" placeholder="15" value="\${escapeAttr(s.price)}" oninput="items[\${i}].price = this.value" required />
            </div>
            <div class="field">
              <label>Duration (minutes)</label>
              <input type="number" step="5" min="5" max="480" placeholder="60" value="\${escapeAttr(s.duration_minutes)}" oninput="items[\${i}].duration_minutes = this.value" required />
            </div>
          </div>
        </div>
      \`).join('');

      if (focusLast && items.length > 0) {
        const lastInput = document.getElementById('svc-name-' + (items.length - 1));
        if (lastInput) lastInput.focus();
      }
    }

    function addRow(shouldFocus) {
      items.push({ id: null, name: '', price: '', duration_minutes: 60 });
      renderList(!!shouldFocus);
    }

    function removeRow(idx) {
      items.splice(idx, 1);
      if (items.length === 0) {
        items.push({ id: null, name: '', price: '', duration_minutes: 60 });
      }
      renderList(false);
    }

    function copyBookingLink() {
      if (navigator.clipboard) {
        navigator.clipboard.writeText(BOOKING_LINK).then(() => {
          alert('Booking link copied! Paste it in your WhatsApp Status or bio.');
        });
      }
    }

    async function saveAll() {
      const clean = items
        .map(s => ({
          id: s.id || null,
          name: String(s.name || '').trim(),
          price: s.price === '' || s.price === null || s.price === undefined ? NaN : Number(s.price),
          duration_minutes: Math.round(Number(s.duration_minutes || 60)),
        }))
        .filter(s => s.name.length > 0);

      if (clean.length === 0) {
        showBanner('error', 'Please fill in at least one service before saving.');
        return;
      }

      for (const s of clean) {
        if (s.name.length < 2) {
          showBanner('error', 'Service name "' + s.name + '" must be at least 2 characters.');
          return;
        }
        if (!Number.isFinite(s.price) || s.price < 0 || s.price > 10000) {
          showBanner('error', 'Please enter a valid price for "' + s.name + '".');
          return;
        }
        if (!Number.isFinite(s.duration_minutes) || s.duration_minutes < 5 || s.duration_minutes > 480) {
          showBanner('error', 'Duration for "' + s.name + '" must be between 5 and 480 minutes.');
          return;
        }
      }

      const btn = document.getElementById('saveBtn');
      btn.disabled = true;
      btn.textContent = 'Saving...';

      try {
        const res = await fetch('/setup/' + encodeURIComponent(TOKEN) + '/save', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ services: clean })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to save services');

        items = data.services && data.services.length > 0 ? data.services : clean;
        renderList(false);

        let msg = '✅ <b>Saved ' + items.length + ' service(s)!</b> Your WhatsApp booking menu is updated right away.';
        if (data.keptDueToBookings && data.keptDueToBookings.length > 0) {
          msg += '<br><small>Note: Kept ' + data.keptDueToBookings.join(', ') + ' because existing appointments use them.</small>';
        }
        msg += '<div class="share-actions">' +
          '<a class="btn btn-primary" style="padding:9px 10px;font-size:13px;" href="' + WA_SHARE_URL + '" target="_blank">📲 Share Booking Link</a>' +
          '<button type="button" class="btn btn-outline" onclick="copyBookingLink()">📋 Copy Link</button>' +
          '</div>';
        showBanner('success', msg);
      } catch (err) {
        showBanner('error', err.message);
      } finally {
        btn.disabled = false;
        btn.textContent = '💾 Save All Services';
      }
    }

    renderList(false);
  </script>
</body>
</html>`;
}

// Middleware to verify signed setup token
async function requireValidSetupToken(req, res, next) {
  const verified = verifySetupToken(req.params.token);
  if (!verified) {
    if (req.method === 'GET') {
      return res.status(401).send(renderExpiredPage());
    }
    return res.status(401).json({ error: 'Setup link has expired. Send 12 or IMPORT on WhatsApp for a fresh link.' });
  }

  try {
    const tenant = await tenantModel.findById(verified.tenantId);
    if (!tenant) {
      if (req.method === 'GET') {
        return res.status(404).send(renderExpiredPage());
      }
      return res.status(404).json({ error: 'Salon not found.' });
    }
    req.setupTenant = tenant;
    return next();
  } catch (err) {
    logger.error(`Service setup auth lookup failed: ${err.message}`);
    return res.status(500).send('Something went wrong loading your salon.');
  }
}

// GET /setup/:token — render simple form-only mobile service editor
router.get('/:token', requireValidSetupToken, async (req, res) => {
  try {
    const tenant = req.setupTenant;
    const services = await serviceModel.findByTenant(tenant.id);
    const bookingLink = generateBookingLink(process.env.BOT_PHONE_NUMBER, tenant.booking_code);

    res.send(
      renderEditorPage({
        tenant,
        services,
        token: req.params.token,
        bookingLink,
      })
    );
  } catch (err) {
    logger.error(`Error rendering service setup page: ${err.message}`);
    res.status(500).send('Error loading service editor.');
  }
});

// POST /setup/:token/save — upsert/delete services safely in PostgreSQL
router.post('/:token/save', requireValidSetupToken, async (req, res) => {
  const tenant = req.setupTenant;
  const submitted = Array.isArray(req.body?.services) ? req.body.services : [];

  if (submitted.length === 0) {
    return res.status(400).json({ error: 'Please include at least one service.' });
  }
  if (submitted.length > MAX_SALON_SERVICES) {
    return res.status(400).json({ error: `Maximum of ${MAX_SALON_SERVICES} services allowed per salon.` });
  }

  for (const s of submitted) {
    const name = String(s.name || '').trim();
    const price = Number(s.price);
    const duration = Math.round(Number(s.duration_minutes));
    if (name.length < 2 || name.length > 200) {
      return res.status(400).json({ error: `Invalid service name: "${name}"` });
    }
    if (!Number.isFinite(price) || price < 0 || price > 10000) {
      return res.status(400).json({ error: `Invalid price for "${name}"` });
    }
    if (!Number.isFinite(duration) || duration < 5 || duration > 480) {
      return res.status(400).json({ error: `Invalid duration for "${name}" (must be 5-480 min)` });
    }
  }

  const client = await db.getClient();
  const keptDueToBookings = [];

  try {
    await client.query('BEGIN');

    const existingRes = await client.query(
      'SELECT id, name FROM services WHERE tenant_id = $1',
      [tenant.id]
    );
    const existingById = new Map(existingRes.rows.map((r) => [Number(r.id), r]));
    const submittedIds = new Set();

    for (const s of submitted) {
      const name = String(s.name).trim();
      const price = Number(s.price);
      const duration = Math.round(Number(s.duration_minutes));
      const existingId = s.id ? Number(s.id) : null;

      if (existingId && existingById.has(existingId)) {
        submittedIds.add(existingId);
        await client.query(
          'UPDATE services SET name = $1, duration_minutes = $2, price = $3 WHERE id = $4 AND tenant_id = $5',
          [name, duration, price, existingId, tenant.id]
        );
      } else {
        const ins = await client.query(
          'INSERT INTO services (tenant_id, name, duration_minutes, price) VALUES ($1, $2, $3, $4) RETURNING id',
          [tenant.id, name, duration, price]
        );
        submittedIds.add(Number(ins.rows[0].id));
      }
    }

    for (const [id, row] of existingById.entries()) {
      if (!submittedIds.has(id)) {
        const refRes = await client.query(
          'SELECT 1 FROM appointments WHERE service_id = $1 LIMIT 1',
          [id]
        );
        if (refRes.rows.length > 0) {
          keptDueToBookings.push(row.name);
        } else {
          await client.query('DELETE FROM services WHERE id = $1 AND tenant_id = $2', [id, tenant.id]);
        }
      }
    }

    await client.query('COMMIT');

    const updatedServices = await serviceModel.findByTenant(tenant.id);

    sendMessage(
      tenant.owner_phone,
      `✅ *Service Menu Updated!*\n\n` +
      `Saved *${updatedServices.length} service(s)* for *${tenant.name}*.\n\n` +
      `Type *3* to view your services or *7* for your ready-to-share booking link.`
    ).catch((err) => logger.warn(`Could not send web-save WA confirmation: ${err.message}`));

    return res.json({
      ok: true,
      services: updatedServices.map((s) => ({
        id: s.id,
        name: s.name,
        price: Number(s.price),
        duration_minutes: Number(s.duration_minutes),
      })),
      keptDueToBookings,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    logger.error(`Service setup save failed for tenant ${tenant.id}: ${err.message}`);
    return res.status(500).json({ error: 'Database error while saving services. Please try again.' });
  } finally {
    client.release();
  }
});

module.exports = router;
