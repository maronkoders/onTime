const express = require('express');
const router = express.Router();
const db = require('../config/db');
const tenantModel = require('../models/tenant');
const serviceModel = require('../models/service');
const serviceProviderTypeModel = require('../models/serviceProviderType');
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
    <p>For your salon's security, setup links expire after 24 hours.</p>
    <div class="pill">Send <b>12</b> or <b>IMPORT</b> to OnTime on WhatsApp for a fresh link</div>
  </div>
</body>
</html>`;
}

function renderEditorPage({ tenant, services, token, bookingLink, providerBehavior = 'standard' }) {
  const safeProviderBehavior = providerBehavior === 'barber_variations' ? 'barber_variations' : 'standard';
  const isBarberVariations = safeProviderBehavior === 'barber_variations';
  const initialServices = services.length > 0
    ? services.map((s) => ({
        id: s.id,
        name: s.name,
        price: Number(s.price),
        duration_minutes: Number(s.duration_minutes),
        service_group: s.service_group || null,
        variation_name: s.variation_name || null,
      }))
    : [{ id: null, name: '', price: '', duration_minutes: 60, service_group: null, variation_name: null }];

  const depositConfig = {
    depositRequired: Boolean(tenant.deposit_required),
    depositType: tenant.deposit_type === 'percent' ? 'percent' : 'fixed',
    depositAmount: tenant.deposit_amount && Number(tenant.deposit_amount) > 0 ? Number(tenant.deposit_amount) : '',
    paymentMethod: tenant.payment_method || '',
    paymentNumber: tenant.payment_number || '',
    paymentAccountName: tenant.payment_account_name || '',
    depositHoldMinutes: tenant.deposit_hold_minutes || 60,
    depositPolicy: tenant.deposit_policy || tenantModel.DEFAULT_DEPOSIT_POLICY,
  };

  const initialServicesJson = JSON.stringify(initialServices).replace(/</g, '\\u003c');
  const depositConfigJson = JSON.stringify(depositConfig).replace(/</g, '\\u003c');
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
  <title>Setup — ${escapeHtml(tenant.name)} | OnTime</title>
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
      margin-bottom: 14px;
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
    .subhint {
      font-size: 13px;
      color: #54656f;
      line-height: 1.45;
      margin-bottom: 12px;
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
    .service-num { font-size: 12px; font-weight: 700; color: #54656f; }
    .group-item { border-left: 4px solid #008069; }
    .variation-list { display: flex; flex-direction: column; gap: 10px; margin-top: 4px; }
    .variation-item {
      border: 1px solid #e2e8f0;
      border-radius: 10px;
      padding: 12px;
      background: #fff;
    }
    .variation-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      margin-bottom: 8px;
    }
    .variation-num { font-size: 12px; font-weight: 700; color: #334155; }
    .add-variation-btn { width: 100%; margin-top: 10px; }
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
    .field { margin-bottom: 10px; }
    .field:last-child { margin-bottom: 0; }
    .field label {
      display: block;
      font-size: 12px;
      color: #54656f;
      margin-bottom: 4px;
      font-weight: 600;
    }
    .field input, .field select, .field textarea {
      width: 100%;
      padding: 10px 12px;
      border: 1px solid #d1d7db;
      border-radius: 8px;
      font-size: 15px;
      font-family: inherit;
      background: #fff;
      color: #111b21;
    }
    .field textarea { min-height: 88px; resize: vertical; font-size: 14px; line-height: 1.45; }
    .field input:focus, .field select:focus, .field textarea:focus {
      outline: none;
      border-color: #008069;
      box-shadow: 0 0 0 2px rgba(0,128,105,0.15);
    }
    .row-2 { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
    .toggle-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 10px 12px;
      background: #f8fafc;
      border: 1px solid #e2e8f0;
      border-radius: 10px;
      margin-bottom: 12px;
      cursor: pointer;
    }
    .toggle-row strong { font-size: 14px; display: block; color: #111b21; }
    .toggle-row span { font-size: 12px; color: #64748b; }
    .toggle-row input[type="checkbox"] { width: 22px; height: 22px; accent-color: #008069; flex-shrink: 0; }
    .deposit-fields { display: none; padding-top: 4px; }
    .deposit-fields.open { display: block; }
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
    .btn-outline { background: #fff; color: #008069; border: 1.5px solid #008069; width: 100%; }
    .btn-primary { background: #00a884; color: #fff; width: 100%; padding: 14px; font-size: 16px; }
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
    <h1>💇 ${escapeHtml(tenant.name)} — Salon Setup</h1>
    <p>${escapeHtml(tenant.location || 'Manage your services and booking deposit rules')}</p>
  </div>

  <div class="wrap">
    <div id="banner" class="banner"></div>

    <form id="servicesForm" onsubmit="event.preventDefault(); saveAll();">
      <div class="card">
        <div class="card-title">
          <span>${isBarberVariations ? 'Service Groups & Variations' : 'Your Services'}</span>
          <span id="countBadge" class="badge">0 services</span>
        </div>
        ${isBarberVariations ? '<p class="subhint">Group services like <b>English Cut</b>, then add each bookable variation (Plain, Dye, Tinted) with its own price and duration. Clients will see each variation as a separate service.</p>' : ''}
        <div id="servicesList"></div>
        <button type="button" class="btn btn-outline" onclick="addRow(true)">${isBarberVariations ? '+ Add Service Group' : '+ Add Another Service'}</button>
      </div>

      <div class="card">
        <div class="card-title">
          <span>💰 Booking Deposit &amp; Proof of Payment</span>
        </div>
        <p class="subhint">When turned ON, clients must pay your deposit and upload Proof of Payment before their booking is confirmed.</p>

        <label class="toggle-row">
          <div>
            <strong>Require Booking Deposit</strong>
            <span>Hold slot until client sends POP &amp; you approve</span>
          </div>
          <input type="checkbox" id="depositRequired" onchange="toggleDepositFields()" />
        </label>

        <div id="depositFields" class="deposit-fields">
          <div class="row-2" style="margin-bottom: 10px;">
            <div class="field" style="margin-bottom: 0;">
              <label for="depositType">Deposit Type</label>
              <select id="depositType" onchange="updateAmountLabel()">
                <option value="fixed">Fixed Amount (USD $)</option>
                <option value="percent">% of Service Price</option>
              </select>
            </div>
            <div class="field" style="margin-bottom: 0;">
              <label for="depositAmount" id="depositAmountLabel">Deposit Amount ($)</label>
              <input type="number" id="depositAmount" step="0.01" min="0.01" max="10000" placeholder="e.g., 10" />
            </div>
          </div>

          <div class="field">
            <label for="paymentMethod">Payment Method</label>
            <input type="text" id="paymentMethod" placeholder="e.g., EcoCash / InnBucks / Cash" />
          </div>

          <div class="row-2" style="margin-bottom: 10px;">
            <div class="field" style="margin-bottom: 0;">
              <label for="paymentNumber">Payment Number</label>
              <input type="text" id="paymentNumber" placeholder="e.g., 0786260696" />
            </div>
            <div class="field" style="margin-bottom: 0;">
              <label for="paymentAccountName">Account Name</label>
              <input type="text" id="paymentAccountName" placeholder="e.g., Audrey Lisa Mutoko" />
            </div>
          </div>

          <div class="field">
            <label for="depositHoldMinutes">Hold Unpaid Slot For (minutes)</label>
            <input type="number" id="depositHoldMinutes" step="15" min="15" max="1440" placeholder="60" />
          </div>

          <div class="field">
            <label for="depositPolicy">Booking Policy Notes (shown to clients)</label>
            <textarea id="depositPolicy"></textarea>
          </div>
        </div>
      </div>
    </form>
  </div>

  <div class="sticky-bar">
    <div class="sticky-inner">
      <button type="button" id="saveBtn" class="btn btn-primary" onclick="saveAll()">💾 Save All Changes</button>
    </div>
  </div>

  <script>
    const TOKEN = ${JSON.stringify(token)};
    const BOOKING_LINK = ${JSON.stringify(bookingLink)};
    const WA_SHARE_URL = "https://wa.me/?text=${shareText}";
    let items = ${initialServicesJson};
    const depositCfg = ${depositConfigJson};
    const PROVIDER_BEHAVIOR = ${JSON.stringify(safeProviderBehavior)};
    const IS_BARBER_VARIATIONS = PROVIDER_BEHAVIOR === 'barber_variations';
    let groups = IS_BARBER_VARIATIONS ? buildGroups(items) : [];

    function showBanner(type, html) {
      const el = document.getElementById('banner');
      el.className = 'banner ' + type;
      el.innerHTML = html;
      window.scrollTo({ top: 0, behavior: 'smooth' });
    }

    function escapeAttr(v) {
      return String(v ?? '').replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
    }

    function initDepositForm() {
      document.getElementById('depositRequired').checked = !!depositCfg.depositRequired;
      document.getElementById('depositType').value = depositCfg.depositType || 'fixed';
      document.getElementById('depositAmount').value = depositCfg.depositAmount;
      document.getElementById('paymentMethod').value = depositCfg.paymentMethod || '';
      document.getElementById('paymentNumber').value = depositCfg.paymentNumber || '';
      document.getElementById('paymentAccountName').value = depositCfg.paymentAccountName || '';
      document.getElementById('depositHoldMinutes').value = depositCfg.depositHoldMinutes || 60;
      document.getElementById('depositPolicy').value = depositCfg.depositPolicy || '';
      toggleDepositFields();
      updateAmountLabel();
    }

    function toggleDepositFields() {
      const checked = document.getElementById('depositRequired').checked;
      document.getElementById('depositFields').className = checked ? 'deposit-fields open' : 'deposit-fields';
    }

    function updateAmountLabel() {
      const type = document.getElementById('depositType').value;
      const lbl = document.getElementById('depositAmountLabel');
      const inp = document.getElementById('depositAmount');
      if (type === 'percent') {
        lbl.textContent = 'Deposit Percentage (%)';
        inp.placeholder = 'e.g., 50';
        inp.max = '100';
      } else {
        lbl.textContent = 'Deposit Amount (USD $)';
        inp.placeholder = 'e.g., 10';
        inp.max = '10000';
      }
    }

    function updateCountBadge(count) {
      document.getElementById('countBadge').textContent = count + (count === 1 ? ' service' : ' services');
    }

    function splitBookableName(name) {
      const value = String(name || '');
      const em = value.indexOf(' — ');
      if (em > 0) return { group: value.slice(0, em).trim(), variation: value.slice(em + 3).trim() };
      const en = value.indexOf(' – ');
      if (en > 0) return { group: value.slice(0, en).trim(), variation: value.slice(en + 3).trim() };
      return { group: value, variation: '' };
    }

    function deriveGroupFields(s) {
      if (s.service_group || s.variation_name) {
        return { group: s.service_group || '', variation: s.variation_name || '' };
      }
      return splitBookableName(s.name);
    }

    function blankVariation() {
      return { id: null, label: '', price: '', duration_minutes: 60 };
    }

    function newGroup() {
      return { key: 'group-' + Date.now() + '-' + Math.random().toString(36).slice(2, 7), name: '', variations: [blankVariation()] };
    }

    function buildGroups(rows) {
      const map = new Map();
      (rows || []).forEach(s => {
        const fields = deriveGroupFields(s);
        const groupName = String(fields.group || s.name || '').trim();
        const key = groupName.toLowerCase();
        if (!map.has(key)) {
          map.set(key, { key, name: groupName, variations: [] });
        }
        map.get(key).variations.push({
          id: s.id || null,
          label: String(fields.variation || '').trim(),
          price: s.price,
          duration_minutes: s.duration_minutes,
        });
      });
      const result = Array.from(map.values());
      return result.length > 0 ? result : [newGroup()];
    }

    function renderBarberList(focusLast) {
      const container = document.getElementById('servicesList');
      const total = groups.reduce((sum, g) => sum + (g.variations ? g.variations.length : 0), 0);
      updateCountBadge(total);

      container.innerHTML = groups.map((g, gi) => \`
        <div class="service-item group-item">
          <div class="service-header">
            <span class="service-num">Service Group #\${gi + 1}</span>
            \${groups.length > 1 ? '<button type="button" class="del-btn" onclick="removeGroup(' + gi + ')">Remove Group</button>' : ''}
          </div>
          <div class="field">
            <label>Base Service Name</label>
            <input type="text" id="group-name-\${gi}" placeholder="e.g., English Cut" value="\${escapeAttr(g.name)}" oninput="groups[\${gi}].name = this.value" required />
          </div>
          <p class="subhint" style="margin: 2px 0 10px;">Add each bookable option below — for example Plain, Dye, and Tinted.</p>
          <div class="variation-list">
            \${g.variations.map((v, vi) => \`
              <div class="variation-item">
                <div class="variation-header">
                  <span class="variation-num">Variation #\${vi + 1}</span>
                  \${g.variations.length > 1 ? '<button type="button" class="del-btn" onclick="removeVariation(' + gi + ',' + vi + ')">Remove</button>' : ''}
                </div>
                <div class="field">
                  <label>Variation / Add-on</label>
                  <input type="text" id="var-label-\${gi}-\${vi}" placeholder="e.g., Plain, Dye, Tinted" value="\${escapeAttr(v.label)}" oninput="groups[\${gi}].variations[\${vi}].label = this.value" />
                </div>
                <div class="row-2">
                  <div class="field">
                    <label>Price (USD $)</label>
                    <input type="number" step="0.01" min="0" max="10000" placeholder="15" value="\${escapeAttr(v.price)}" oninput="groups[\${gi}].variations[\${vi}].price = this.value" required />
                  </div>
                  <div class="field">
                    <label>Duration (minutes)</label>
                    <input type="number" step="5" min="5" max="480" placeholder="60" value="\${escapeAttr(v.duration_minutes)}" oninput="groups[\${gi}].variations[\${vi}].duration_minutes = this.value" required />
                  </div>
                </div>
              </div>
            \`).join('')}
          </div>
          <button type="button" class="btn btn-outline add-variation-btn" onclick="addVariation(\${gi})">+ Add Variation</button>
        </div>
      \`).join('');

      if (focusLast && groups.length > 0) {
        const lastInput = document.getElementById('group-name-' + (groups.length - 1));
        if (lastInput) lastInput.focus();
      }
    }

    function renderList(focusLast) {
      if (IS_BARBER_VARIATIONS) {
        return renderBarberList(focusLast);
      }

      const container = document.getElementById('servicesList');
      const filledCount = items.filter(i => String(i.name || '').trim().length > 0).length;
      const displayCount = filledCount || items.length;
      updateCountBadge(displayCount);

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
      if (IS_BARBER_VARIATIONS) {
        groups.push(newGroup());
        return renderList(!!shouldFocus);
      }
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

    function addGroup(shouldFocus) {
      groups.push(newGroup());
      renderList(!!shouldFocus);
    }

    function removeGroup(idx) {
      groups.splice(idx, 1);
      if (groups.length === 0) {
        groups.push(newGroup());
      }
      renderList(false);
    }

    function addVariation(groupIdx) {
      const group = groups[groupIdx];
      if (!group) return;
      group.variations.push(blankVariation());
      renderList(false);
      const lastIdx = group.variations.length - 1;
      const input = document.getElementById('var-label-' + groupIdx + '-' + lastIdx);
      if (input) input.focus();
    }

    function removeVariation(groupIdx, variationIdx) {
      const group = groups[groupIdx];
      if (!group) return;
      if (group.variations.length <= 1) {
        group.variations[0] = blankVariation();
      } else {
        group.variations.splice(variationIdx, 1);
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

    function collectBarberServices() {
      const services = [];
      const seenNames = new Set();

      for (let gi = 0; gi < groups.length; gi++) {
        const group = groups[gi];
        const base = String(group.name || '').trim();
        if (base.length < 2) {
          return { error: 'Service group #' + (gi + 1) + ' needs a base service name (at least 2 characters).' };
        }
        if (!group.variations || group.variations.length === 0) {
          return { error: 'Service group "' + base + '" needs at least one variation.' };
        }

        const seenLabels = new Set();
        for (let vi = 0; vi < group.variations.length; vi++) {
          const variation = group.variations[vi];
          const label = String(variation.label || '').trim();
          if (label.length > 100) {
            return { error: 'Variation name in "' + base + '" is too long.' };
          }
          if (group.variations.length > 1 && label.length === 0) {
            return { error: 'Add a variation name (e.g., Plain, Dye, Tinted) for every option in "' + base + '".' };
          }
          if (label) {
            const labelKey = label.toLowerCase();
            if (seenLabels.has(labelKey)) {
              return { error: 'Duplicate variation "' + label + '" in "' + base + '".' };
            }
            seenLabels.add(labelKey);
          }

          const name = label ? base + ' — ' + label : base;
          if (name.length > 200) {
            return { error: 'Service name "' + name + '" is too long.' };
          }
          const nameKey = name.toLowerCase();
          if (seenNames.has(nameKey)) {
            return { error: 'Duplicate service "' + name + '".' };
          }
          seenNames.add(nameKey);

          services.push({
            id: variation.id || null,
            name,
            price: variation.price === '' || variation.price === null || variation.price === undefined ? NaN : Number(variation.price),
            duration_minutes: Math.round(Number(variation.duration_minutes || 60)),
            service_group: base,
            variation_name: label || null,
          });
        }
      }

      return { services };
    }

    async function saveAll() {
      let clean;
      if (IS_BARBER_VARIATIONS) {
        const collected = collectBarberServices();
        if (collected.error) {
          showBanner('error', collected.error);
          return;
        }
        clean = collected.services;
      } else {
        clean = items
          .map(s => ({
            id: s.id || null,
            name: String(s.name || '').trim(),
            price: s.price === '' || s.price === null || s.price === undefined ? NaN : Number(s.price),
            duration_minutes: Math.round(Number(s.duration_minutes || 60)),
          }))
          .filter(s => s.name.length > 0);
      }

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

      const deposit = {
        depositRequired: document.getElementById('depositRequired').checked,
        depositType: document.getElementById('depositType').value,
        depositAmount: Number(document.getElementById('depositAmount').value || 0),
        paymentMethod: document.getElementById('paymentMethod').value.trim(),
        paymentNumber: document.getElementById('paymentNumber').value.trim(),
        paymentAccountName: document.getElementById('paymentAccountName').value.trim(),
        depositHoldMinutes: Math.round(Number(document.getElementById('depositHoldMinutes').value || 60)),
        depositPolicy: document.getElementById('depositPolicy').value.trim(),
      };

      if (deposit.depositRequired) {
        if (!Number.isFinite(deposit.depositAmount) || deposit.depositAmount <= 0) {
          showBanner('error', 'Please enter your deposit amount (greater than 0).');
          return;
        }
        if (deposit.depositType === 'percent' && deposit.depositAmount > 100) {
          showBanner('error', 'Deposit percentage must be between 1% and 100%.');
          return;
        }
        if (deposit.paymentNumber.length < 5) {
          showBanner('error', 'Please enter your payment phone/account number (e.g. 0786260696).');
          return;
        }
        if (deposit.paymentAccountName.length < 2) {
          showBanner('error', 'Please enter your payment account name.');
          return;
        }
      }

      const btn = document.getElementById('saveBtn');
      btn.disabled = true;
      btn.textContent = 'Saving...';

      try {
        const basePath = window.location.pathname.endsWith('/')
          ? window.location.pathname.slice(0, -1)
          : window.location.pathname;
        const res = await fetch(basePath + '/save', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ services: clean, deposit })
        });
        const data = await res.json();
        if (!res.ok) throw new Error(data.error || 'Failed to save changes');

        items = data.services && data.services.length > 0 ? data.services : clean;
        if (IS_BARBER_VARIATIONS) {
          groups = buildGroups(items);
        }
        renderList(false);

        const depStatus = deposit.depositRequired
          ? ' Booking deposit is <b>ON</b> (' + (deposit.depositType === 'percent' ? deposit.depositAmount + '%' : '$' + deposit.depositAmount.toFixed(2)) + ').'
          : ' Booking deposit is <b>OFF</b> (instant booking).';

        let msg = '✅ <b>Saved ' + items.length + ' service(s)!</b>' + depStatus;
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
        btn.textContent = '💾 Save All Changes';
      }
    }

    initDepositForm();
    renderList(false);
  </script>
</body>
</html>`;
}

// Middleware to verify short setup token
async function requireValidSetupToken(req, res, next) {
  const verified = await verifySetupToken(req.params.token);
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

// GET /setup/:token — render simple form-only mobile salon setup editor
router.get('/:token', requireValidSetupToken, async (req, res) => {
  try {
    const tenant = req.setupTenant;
    const [services, providerType] = await Promise.all([
      serviceModel.findByTenant(tenant.id),
      tenant.service_provider_type_id
        ? serviceProviderTypeModel.findById(tenant.service_provider_type_id).catch(() => null)
        : Promise.resolve(null),
    ]);
    const bookingLink = generateBookingLink(process.env.BOT_PHONE_NUMBER, tenant.booking_code);

    res.send(
      renderEditorPage({
        tenant,
        services,
        token: req.params.token,
        bookingLink,
        providerBehavior: providerType?.behavior || 'standard',
      })
    );
  } catch (err) {
    logger.error(`Error rendering service setup page: ${err.message}`);
    res.status(500).send('Error loading service editor.');
  }
});

// POST /setup/:token/save — upsert/delete services & update per-salon deposit settings
router.post('/:token/save', requireValidSetupToken, async (req, res) => {
  const tenant = req.setupTenant;
  const submitted = Array.isArray(req.body?.services) ? req.body.services : [];
  const deposit = req.body?.deposit || null;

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
    const serviceGroup = s.service_group ? String(s.service_group).trim() : null;
    const variationName = s.variation_name ? String(s.variation_name).trim() : null;
    if (serviceGroup && serviceGroup.length > 200) {
      return res.status(400).json({ error: `Service group is too long for "${name}"` });
    }
    if (variationName && variationName.length > 100) {
      return res.status(400).json({ error: `Variation name is too long for "${name}"` });
    }
  }

  if (deposit && deposit.depositRequired) {
    const depAmt = Number(deposit.depositAmount);
    const depType = deposit.depositType === 'percent' ? 'percent' : 'fixed';
    if (!Number.isFinite(depAmt) || depAmt <= 0) {
      return res.status(400).json({ error: 'Deposit amount must be greater than 0.' });
    }
    if (depType === 'percent' && depAmt > 100) {
      return res.status(400).json({ error: 'Deposit percentage must be between 1 and 100.' });
    }
    if (!deposit.paymentNumber || String(deposit.paymentNumber).trim().length < 5) {
      return res.status(400).json({ error: 'Payment number is required when deposit is enabled.' });
    }
    if (!deposit.paymentAccountName || String(deposit.paymentAccountName).trim().length < 2) {
      return res.status(400).json({ error: 'Payment account name is required when deposit is enabled.' });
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
      const serviceGroup = s.service_group ? String(s.service_group).trim() : null;
      const variationName = s.variation_name ? String(s.variation_name).trim() : null;
      const existingId = s.id ? Number(s.id) : null;

      if (existingId && existingById.has(existingId)) {
        submittedIds.add(existingId);
        await client.query(
          'UPDATE services SET name = $1, duration_minutes = $2, price = $3, service_group = $4, variation_name = $5 WHERE id = $6 AND tenant_id = $7',
          [name, duration, price, serviceGroup, variationName, existingId, tenant.id]
        );
      } else {
        const ins = await client.query(
          'INSERT INTO services (tenant_id, name, duration_minutes, price, service_group, variation_name) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
          [tenant.id, name, duration, price, serviceGroup, variationName]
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

    if (deposit) {
      const safeType = deposit.depositType === 'percent' ? 'percent' : 'fixed';
      const safeAmt = Math.max(0, Number(deposit.depositAmount) || 0);
      const safeHold = Math.max(15, Math.min(1440, Math.round(Number(deposit.depositHoldMinutes) || 60)));
      await client.query(
        `UPDATE tenants
         SET deposit_required = $1,
             deposit_type = $2,
             deposit_amount = $3,
             payment_method = $4,
             payment_number = $5,
             payment_account_name = $6,
             deposit_policy = $7,
             deposit_hold_minutes = $8
         WHERE id = $9`,
        [
          !!deposit.depositRequired,
          safeType,
          safeAmt,
          deposit.paymentMethod ? String(deposit.paymentMethod).trim() : null,
          deposit.paymentNumber ? String(deposit.paymentNumber).trim() : null,
          deposit.paymentAccountName ? String(deposit.paymentAccountName).trim() : null,
          deposit.depositPolicy ? String(deposit.depositPolicy).trim() : null,
          safeHold,
          tenant.id,
        ]
      );
    }

    await client.query('COMMIT');

    const updatedServices = await serviceModel.findByTenant(tenant.id);
    let depositLine = '';
    if (deposit) {
      if (deposit.depositRequired) {
        const amtLabel = deposit.depositType === 'percent'
          ? `${deposit.depositAmount}%`
          : `$${Number(deposit.depositAmount).toFixed(2)}`;
        depositLine = `\n💰 Booking deposit: *ON* (${amtLabel} via ${deposit.paymentMethod || 'Mobile Money'} — ${deposit.paymentNumber})`;
      } else {
        depositLine = `\n💰 Booking deposit: *OFF* (instant confirmation)`;
      }
    }

    sendMessage(
      tenant.owner_phone,
      `✅ *Salon Setup Updated!*\n\n` +
      `Saved *${updatedServices.length} service(s)* for *${tenant.name}*.${depositLine}\n\n` +
      `Type *3* to view services, *7* for your booking link, or *13* to check pending POP approvals.`
    ).catch((err) => logger.warn(`Could not send web-save WA confirmation: ${err.message}`));

    return res.json({
      ok: true,
      services: updatedServices.map((s) => ({
        id: s.id,
        name: s.name,
        price: Number(s.price),
        duration_minutes: Number(s.duration_minutes),
        service_group: s.service_group || null,
        variation_name: s.variation_name || null,
      })),
      keptDueToBookings,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    logger.error(`Service setup save failed for tenant ${tenant.id}: ${err.message}`);
    return res.status(500).json({ error: 'Database error while saving changes. Please try again.' });
  } finally {
    client.release();
  }
});

module.exports = router;
