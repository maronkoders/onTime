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
      padding: 16px;
      position: sticky;
      top: 0;
      z-index: 20;
      box-shadow: 0 2px 8px rgba(0,0,0,0.12);
    }
    .topbar-inner {
      max-width: 640px;
      margin: 0 auto;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
    }
    .topbar-text { min-width: 0; flex: 1; }
    .topbar h1 { font-size: 18px; font-weight: 700; line-height: 1.25; }
    .topbar p { font-size: 13px; opacity: 0.9; margin-top: 3px; }
    .guide-trigger-btn {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      background: rgba(255,255,255,0.18);
      color: #fff;
      border: 1.5px solid rgba(255,255,255,0.45);
      border-radius: 999px;
      padding: 7px 12px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      white-space: nowrap;
      flex-shrink: 0;
      transition: background 0.2s, transform 0.15s;
    }
    .guide-trigger-btn:hover, .guide-trigger-btn:focus-visible {
      background: rgba(255,255,255,0.28);
      outline: none;
    }
    .guide-trigger-btn:active { transform: scale(0.97); }
    .guide-trigger-icon {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 18px;
      height: 18px;
      border-radius: 50%;
      background: #fff;
      color: #008069;
      font-size: 12px;
      font-weight: 800;
      line-height: 1;
    }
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
      display: flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      color: #54656f;
      margin-bottom: 4px;
      font-weight: 600;
    }
    .help-tip-btn {
      display: inline-flex;
      align-items: center;
      justify-content: center;
      width: 18px;
      height: 18px;
      border-radius: 50%;
      border: 1px solid #b5c4cc;
      background: #f0f4f8;
      color: #008069;
      font-size: 11px;
      font-weight: 800;
      line-height: 1;
      cursor: pointer;
      padding: 0;
      flex-shrink: 0;
      transition: background 0.15s, border-color 0.15s, color 0.15s;
    }
    .help-tip-btn:hover, .help-tip-btn[aria-expanded="true"] {
      background: #008069;
      border-color: #008069;
      color: #fff;
    }
    .inline-tip-popover {
      position: fixed;
      z-index: 900;
      max-width: 280px;
      background: #111b21;
      color: #fff;
      padding: 10px 12px;
      border-radius: 10px;
      font-size: 12.5px;
      line-height: 1.45;
      box-shadow: 0 10px 28px rgba(17,27,33,0.28);
      display: none;
    }
    .inline-tip-popover.open { display: block; animation: tipFadeIn 0.16s ease-out; }
    .inline-tip-arrow {
      position: absolute;
      width: 10px;
      height: 10px;
      background: #111b21;
      transform: rotate(45deg);
    }
    .inline-tip-popover[data-placement="bottom"] .inline-tip-arrow { top: -5px; }
    .inline-tip-popover[data-placement="top"] .inline-tip-arrow { bottom: -5px; }
    /* Interactive Walkthrough Spotlight & Tooltip */
    .tour-backdrop {
      position: fixed;
      inset: 0;
      background: rgba(15, 23, 42, 0.56);
      z-index: 1000;
      display: none;
      backdrop-filter: blur(1.5px);
    }
    .tour-backdrop.open { display: block; }
    .tour-highlight {
      position: relative !important;
      z-index: 1002 !important;
      box-shadow: 0 0 0 4px #00a884, 0 14px 36px rgba(15, 23, 42, 0.35) !important;
      border-radius: 12px;
      transition: box-shadow 0.2s ease;
    }
    .tour-highlight-fixed {
      z-index: 1002 !important;
      box-shadow: 0 0 0 4px #00a884, 0 -6px 28px rgba(15, 23, 42, 0.35) !important;
    }
    .tour-tooltip {
      position: fixed;
      z-index: 1010;
      width: min(340px, calc(100vw - 24px));
      background: #fff;
      color: #111b21;
      border-radius: 14px;
      padding: 16px;
      box-shadow: 0 18px 44px rgba(15, 23, 42, 0.32);
      border: 1px solid #d9efe9;
      display: none;
    }
    .tour-tooltip.open { display: block; animation: tipFadeIn 0.2s ease-out; }
    .tour-arrow {
      position: absolute;
      width: 12px;
      height: 12px;
      background: #fff;
      border-left: 1px solid #d9efe9;
      border-top: 1px solid #d9efe9;
      transform: rotate(45deg);
    }
    .tour-tooltip[data-placement="bottom"] .tour-arrow { top: -7px; }
    .tour-tooltip[data-placement="top"] .tour-arrow {
      bottom: -7px;
      border-left: none;
      border-top: none;
      border-right: 1px solid #d9efe9;
      border-bottom: 1px solid #d9efe9;
    }
    .tour-tooltip[data-placement="floating"] .tour-arrow { display: none; }
    .tour-header {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin-bottom: 8px;
    }
    .tour-step-pill {
      display: inline-block;
      background: #e7f8f0;
      color: #008069;
      font-size: 11px;
      font-weight: 700;
      padding: 3px 9px;
      border-radius: 999px;
      letter-spacing: 0.2px;
    }
    .tour-close-btn {
      background: none;
      border: none;
      color: #64748b;
      font-size: 18px;
      line-height: 1;
      cursor: pointer;
      padding: 2px 6px;
      border-radius: 6px;
    }
    .tour-close-btn:hover { background: #f1f5f9; color: #0f172a; }
    .tour-title {
      font-size: 15px;
      font-weight: 700;
      color: #111b21;
      margin-bottom: 6px;
    }
    .tour-body {
      font-size: 13.5px;
      color: #475569;
      line-height: 1.5;
      margin-bottom: 10px;
    }
    .tour-example {
      background: #f0fdf9;
      border-left: 3px solid #00a884;
      color: #065f46;
      padding: 8px 10px;
      border-radius: 6px;
      font-size: 12.5px;
      line-height: 1.4;
      margin-bottom: 12px;
    }
    .tour-footer {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      padding-top: 8px;
      border-top: 1px solid #f1f5f9;
    }
    .tour-dots { display: flex; align-items: center; gap: 5px; }
    .tour-dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: #cbd5e1;
      transition: background 0.2s, width 0.2s;
    }
    .tour-dot.active { background: #008069; width: 18px; border-radius: 999px; }
    .tour-actions { display: flex; align-items: center; gap: 6px; }
    .tour-btn {
      border-radius: 8px;
      padding: 7px 12px;
      font-size: 13px;
      font-weight: 600;
      cursor: pointer;
      border: none;
    }
    .tour-btn-skip { background: transparent; color: #64748b; padding: 7px 8px; }
    .tour-btn-skip:hover { color: #1e293b; }
    .tour-btn-back { background: #f1f5f9; color: #334155; }
    .tour-btn-back:hover { background: #e2e8f0; }
    .tour-btn-next { background: #008069; color: #fff; }
    .tour-btn-next:hover { background: #006b58; }
    @keyframes tipFadeIn {
      from { opacity: 0; transform: translateY(4px); }
      to { opacity: 1; transform: translateY(0); }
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
    <div class="topbar-inner">
      <div class="topbar-text">
        <h1>💇 ${escapeHtml(tenant.name)} — Salon Setup</h1>
        <p>${escapeHtml(tenant.location || 'Manage your services and booking deposit rules')}</p>
      </div>
      <button type="button" id="startTourBtn" class="guide-trigger-btn" onclick="startWalkthroughTour(0)" aria-label="Start interactive walkthrough guide">
        <span class="guide-trigger-icon" aria-hidden="true">?</span>
        <span>Guide</span>
      </button>
    </div>
  </div>

  <div class="wrap">
    <div id="banner" class="banner"></div>

    <form id="servicesForm" onsubmit="event.preventDefault(); saveAll();">
      <div class="card" id="servicesCard">
        <div class="card-title">
          <span>${isBarberVariations ? 'Service Groups & Variations' : 'Your Services'}</span>
          <span id="countBadge" class="badge">0 services</span>
        </div>
        ${isBarberVariations ? '<p class="subhint">Group services like <b>English Cut</b>, then add each bookable variation (Plain, Dye, Tinted) with its own price and duration. Clients will see each variation as a separate service.</p>' : '<p class="subhint">Add the services clients can book on WhatsApp with their USD price and duration in minutes. Tap any <b>?</b> icon or <b>Guide</b> above for step-by-step help.</p>'}
        <div id="servicesList"></div>
        <button type="button" id="addServiceBtn" class="btn btn-outline" onclick="addRow(true)">${isBarberVariations ? '+ Add Service Group' : '+ Add Another Service'}</button>
      </div>

      <div class="card" id="depositCard">
        <div class="card-title">
          <span>💰 Booking Deposit &amp; Proof of Payment</span>
          <button type="button" class="help-tip-btn" data-tip="Optional protection against no-shows. Turn ON to ask clients for a deposit and Proof of Payment screenshot before confirming their booking." aria-label="Help: Booking Deposit">?</button>
        </div>
        <p class="subhint">When turned ON, clients must pay your deposit and upload Proof of Payment before their booking is confirmed.</p>

        <label class="toggle-row" id="depositToggleRow">
          <div>
            <strong>Require Booking Deposit</strong>
            <span>Hold slot until client sends POP &amp; you approve</span>
          </div>
          <input type="checkbox" id="depositRequired" onchange="toggleDepositFields()" />
        </label>

        <div id="depositFields" class="deposit-fields">
          <div class="row-2" style="margin-bottom: 10px;">
            <div class="field" style="margin-bottom: 0;">
              <label for="depositType">
                <span>Deposit Type</span>
                <button type="button" class="help-tip-btn" data-tip="Choose Fixed Amount to charge the same USD deposit for every booking (e.g. $5), or % of Service Price to calculate a percentage (e.g. 50%)." aria-label="Help: Deposit Type">?</button>
              </label>
              <select id="depositType" onchange="updateAmountLabel()">
                <option value="fixed">Fixed Amount (USD $)</option>
                <option value="percent">% of Service Price</option>
              </select>
            </div>
            <div class="field" style="margin-bottom: 0;">
              <label for="depositAmount">
                <span id="depositAmountLabel">Deposit Amount ($)</span>
                <button type="button" class="help-tip-btn" data-tip="Enter numbers only (no $ or % sign). Example: 5 for a $5 deposit, or 50 for a 50% deposit." aria-label="Help: Deposit Amount">?</button>
              </label>
              <input type="number" id="depositAmount" step="0.01" min="0.01" max="10000" placeholder="e.g., 10" />
            </div>
          </div>

          <div class="field">
            <label for="paymentMethod">
              <span>Payment Method</span>
              <button type="button" class="help-tip-btn" data-tip="Tell clients how to send the deposit (e.g. EcoCash, InnBucks, USD Cash, or Bank Transfer)." aria-label="Help: Payment Method">?</button>
            </label>
            <input type="text" id="paymentMethod" placeholder="e.g., EcoCash / InnBucks / Cash" />
          </div>

          <div class="row-2" style="margin-bottom: 10px;">
            <div class="field" style="margin-bottom: 0;">
              <label for="paymentNumber">
                <span>Payment Number</span>
                <button type="button" class="help-tip-btn" data-tip="Your EcoCash, InnBucks, or account number where clients should send their deposit." aria-label="Help: Payment Number">?</button>
              </label>
              <input type="text" id="paymentNumber" placeholder="e.g., 0786260696" />
            </div>
            <div class="field" style="margin-bottom: 0;">
              <label for="paymentAccountName">
                <span>Account Name</span>
                <button type="button" class="help-tip-btn" data-tip="The registered name on your mobile money or bank account so clients can verify they are paying the right person." aria-label="Help: Account Name">?</button>
              </label>
              <input type="text" id="paymentAccountName" placeholder="e.g., Audrey Lisa Mutoko" />
            </div>
          </div>

          <div class="field">
            <label for="depositHoldMinutes">
              <span>Hold Unpaid Slot For (minutes)</span>
              <button type="button" class="help-tip-btn" data-tip="How long OnTime reserves a time slot while waiting for the client to upload Proof of Payment (e.g. 60 = 1 hour). Unpaid holds auto-release after this time." aria-label="Help: Hold Unpaid Slot">?</button>
            </label>
            <input type="number" id="depositHoldMinutes" step="15" min="15" max="1440" placeholder="60" />
          </div>

          <div class="field">
            <label for="depositPolicy">
              <span>Booking Policy Notes (shown to clients)</span>
              <button type="button" class="help-tip-btn" data-tip="Short rules shown to clients before they pay (e.g. non-refundable deposit, late arrival window, or rescheduling rules)." aria-label="Help: Booking Policy">?</button>
            </label>
            <textarea id="depositPolicy"></textarea>
          </div>
        </div>
      </div>
    </form>
  </div>

  <div class="sticky-bar" id="stickySaveBar">
    <div class="sticky-inner">
      <button type="button" id="saveBtn" class="btn btn-primary" onclick="saveAll()">💾 Save All Changes</button>
    </div>
  </div>

  <!-- Contextual Inline Field Tooltip Popover -->
  <div id="inlineTipPopover" class="inline-tip-popover" role="tooltip" aria-hidden="true">
    <div class="inline-tip-arrow" id="inlineTipArrow"></div>
    <div id="inlineTipText"></div>
  </div>

  <!-- Guided Walkthrough Backdrop & Spotlight Tooltip -->
  <div id="tourBackdrop" class="tour-backdrop" aria-hidden="true" onclick="closeWalkthroughTour(true)"></div>
  <div id="tourTooltip" class="tour-tooltip" role="dialog" aria-modal="true" aria-labelledby="tourTitle" aria-describedby="tourBody" aria-hidden="true">
    <div class="tour-arrow" id="tourArrow"></div>
    <div class="tour-header">
      <span id="tourStepPill" class="tour-step-pill">Step 1 of 5</span>
      <button type="button" class="tour-close-btn" onclick="closeWalkthroughTour(true)" aria-label="Close guide">&times;</button>
    </div>
    <div id="tourTitle" class="tour-title"></div>
    <div id="tourBody" class="tour-body"></div>
    <div id="tourExample" class="tour-example" style="display:none;"></div>
    <div class="tour-footer">
      <div id="tourDots" class="tour-dots" aria-hidden="true"></div>
      <div class="tour-actions">
        <button type="button" id="tourSkipBtn" class="tour-btn tour-btn-skip" onclick="closeWalkthroughTour(true)">Skip</button>
        <button type="button" id="tourBackBtn" class="tour-btn tour-btn-back" onclick="prevTourStep()">Back</button>
        <button type="button" id="tourNextBtn" class="tour-btn tour-btn-next" onclick="nextTourStep()">Next</button>
      </div>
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
            <label>
              <span>Base Service Name</span>
              <button type="button" class="help-tip-btn" data-tip="Enter the main haircut or service category (e.g. English Cut, Fade, or Beard Trim). Add each option below." aria-label="Help: Base Service Name">?</button>
            </label>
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
                  <label>
                    <span>Variation / Add-on</span>
                    <button type="button" class="help-tip-btn" data-tip="Specific option clients choose under this cut (e.g. Plain, Dye, Tinted). Leave blank only if there is just 1 option." aria-label="Help: Variation">?</button>
                  </label>
                  <input type="text" id="var-label-\${gi}-\${vi}" placeholder="e.g., Plain, Dye, Tinted" value="\${escapeAttr(v.label)}" oninput="groups[\${gi}].variations[\${vi}].label = this.value" />
                </div>
                <div class="row-2">
                  <div class="field">
                    <label>
                      <span>Price (USD $)</span>
                      <button type="button" class="help-tip-btn" data-tip="Full price in US Dollars — numbers only (no $ sign). Example: 5 or 10.50." aria-label="Help: Price">?</button>
                    </label>
                    <input type="number" step="0.01" min="0" max="10000" placeholder="15" value="\${escapeAttr(v.price)}" oninput="groups[\${gi}].variations[\${vi}].price = this.value" required />
                  </div>
                  <div class="field">
                    <label>
                      <span>Duration (minutes)</span>
                      <button type="button" class="help-tip-btn" data-tip="Enter time in minutes (not hours) so OnTime blocks the right slot: 30 min = ½ hr, 60 min = 1 hr, 90 min = 1½ hrs." aria-label="Help: Duration">?</button>
                    </label>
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
            <label>
              <span>Service Name</span>
              <button type="button" class="help-tip-btn" data-tip="Exact name clients will see on WhatsApp when booking (e.g. Knotless Braids, Gel Overlay, Wash &amp; Blowdry)." aria-label="Help: Service Name">?</button>
            </label>
            <input type="text" id="svc-name-\${i}" placeholder="e.g., Knotless Braids" value="\${escapeAttr(s.name)}" oninput="items[\${i}].name = this.value" required />
          </div>
          <div class="row-2">
            <div class="field">
              <label>
                <span>Price (USD $)</span>
                <button type="button" class="help-tip-btn" data-tip="Full service price in US Dollars — numbers only (no $ sign). Example: 15 or 25.50." aria-label="Help: Price">?</button>
              </label>
              <input type="number" step="0.01" min="0" max="10000" placeholder="15" value="\${escapeAttr(s.price)}" oninput="items[\${i}].price = this.value" required />
            </div>
            <div class="field">
              <label>
                <span>Duration (minutes)</span>
                <button type="button" class="help-tip-btn" data-tip="Enter how long this service takes in minutes (not hours) to prevent double-bookings: 30 = ½ hr, 60 = 1 hr, 120 = 2 hrs." aria-label="Help: Duration">?</button>
              </label>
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

    // --- Contextual Inline Field Tooltips ---
    let activeTipBtn = null;

    function closeInlineTip() {
      const pop = document.getElementById('inlineTipPopover');
      if (pop) {
        pop.classList.remove('open');
        pop.setAttribute('aria-hidden', 'true');
      }
      if (activeTipBtn) {
        activeTipBtn.setAttribute('aria-expanded', 'false');
        activeTipBtn = null;
      }
    }

    function positionPopoverRelativeTo(popEl, arrowEl, targetRect, preferTop) {
      const margin = 12;
      const gap = 10;
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const popRect = popEl.getBoundingClientRect();
      const popW = popRect.width || Math.min(340, vw - margin * 2);
      const popH = popRect.height || 140;

      const spaceBelow = vh - targetRect.bottom - margin;
      const spaceAbove = targetRect.top - margin;
      let placement = preferTop ? 'top' : 'bottom';
      if (targetRect.height > vh * 0.68) {
        placement = 'floating';
      } else if (placement === 'bottom' && spaceBelow < popH + gap && spaceAbove > spaceBelow) {
        placement = 'top';
      } else if (placement === 'top' && spaceAbove < popH + gap && spaceBelow > spaceAbove) {
        placement = 'bottom';
      }

      let top;
      if (placement === 'floating') {
        top = vh - popH - 20;
      } else {
        top = placement === 'bottom'
          ? targetRect.bottom + gap
          : targetRect.top - popH - gap;
      }
      top = Math.max(margin, Math.min(vh - popH - margin, top));

      const targetCenterX = targetRect.left + targetRect.width / 2;
      let left = targetCenterX - popW / 2;
      left = Math.max(margin, Math.min(vw - popW - margin, left));

      popEl.setAttribute('data-placement', placement);
      popEl.style.top = Math.round(top) + 'px';
      popEl.style.left = Math.round(left) + 'px';

      if (arrowEl) {
        const arrowLeft = Math.max(18, Math.min(popW - 28, targetCenterX - left - 6));
        arrowEl.style.left = Math.round(arrowLeft) + 'px';
      }
    }

    function openInlineTip(btn) {
      const text = btn.getAttribute('data-tip');
      if (!text) return;
      if (activeTipBtn === btn) {
        closeInlineTip();
        return;
      }
      closeInlineTip();
      const pop = document.getElementById('inlineTipPopover');
      const arrow = document.getElementById('inlineTipArrow');
      const textEl = document.getElementById('inlineTipText');
      textEl.textContent = text;
      pop.classList.add('open');
      pop.setAttribute('aria-hidden', 'false');
      btn.setAttribute('aria-expanded', 'true');
      activeTipBtn = btn;
      positionPopoverRelativeTo(pop, arrow, btn.getBoundingClientRect(), false);
    }

    document.addEventListener('click', function(e) {
      const btn = e.target && e.target.closest ? e.target.closest('.help-tip-btn') : null;
      if (btn) {
        e.preventDefault();
        e.stopPropagation();
        openInlineTip(btn);
        return;
      }
      if (activeTipBtn && e.target && (!e.target.closest || !e.target.closest('#inlineTipPopover'))) {
        closeInlineTip();
      }
    });

    // --- Interactive Guided Walkthrough Tooltip Tour ---
    const TOUR_STORAGE_KEY = 'ontime_setup_tour_v1_seen_' + PROVIDER_BEHAVIOR;
    const WALKTHROUGH_STEPS = IS_BARBER_VARIATIONS
      ? [
          {
            selector: '#servicesCard',
            title: '1. Organize Your Service Groups',
            body: 'Group your main styles (like English Cut or Fade), then list each variation with its own price and duration. Clients see each variation as a clear bookable option on WhatsApp.',
            example: 'Example: "English Cut" with Plain ($5), Dye ($8), and Tinted ($10).',
            preferTop: false,
          },
          {
            selector: '#servicesList .group-item',
            title: '2. Fill In Base Cut, Variations & Time',
            body: 'Type the Base Service Name, then add each Variation / Add-on, its USD price (numbers only), and duration in minutes (e.g. 30 or 60) so OnTime prevents double-bookings.',
            example: 'Tip: Tap any "?" badge next to a label anytime for a quick reminder.',
            preferTop: false,
          },
          {
            selector: '#addServiceBtn',
            title: '3. Add More Cuts or Variations',
            body: 'Use "+ Add Variation" inside a group for add-ons under the same cut, or tap "+ Add Service Group" here to add another haircut style (up to 100 total services).',
            example: 'You can safely edit or remove rows before saving.',
            preferTop: true,
          },
          {
            selector: '#depositCard',
            title: '4. Optional Booking Deposits',
            body: 'Turn "Require Booking Deposit" ON if clients must send a deposit and upload Proof of Payment before you confirm their slot. Leave it OFF for instant free bookings.',
            example: 'Supports fixed USD amounts (e.g. $5) or a % of the service price (e.g. 50%).',
            preferTop: false,
          },
          {
            selector: '#stickySaveBar',
            title: '5. Save & Share Your Booking Link',
            body: 'Nothing goes live until you tap "Save All Changes". OnTime updates your WhatsApp bot immediately, texts you a summary, and gives you a 1-tap booking link to share.',
            example: 'You can replay this guide anytime using the "? Guide" button at the top.',
            preferTop: true,
          },
        ]
      : [
          {
            selector: '#servicesCard',
            title: '1. Set Up Your Service Menu',
            body: 'Everything you add here appears directly in your WhatsApp booking menu when clients book with you. Start with your top services — you can edit or add more anytime.',
            example: 'You can add up to 100 services with custom prices and times.',
            preferTop: false,
          },
          {
            selector: '#servicesList .service-item',
            title: '2. Enter Name, Price & Minutes',
            body: 'Give each service a clear name, enter the price in USD (numbers only, no $ symbol), and set duration in minutes (not hours) so OnTime calculates open slots accurately.',
            example: 'Example: "Knotless Braids" • Price: 25 • Duration: 120 (2 hours).',
            preferTop: false,
          },
          {
            selector: '#addServiceBtn',
            title: '3. Add All Your Services at Once',
            body: 'Tap "+ Add Another Service" to add more rows, or tap "Remove" on a row to delete it. Tap any "?" badge next to a field for quick inline help.',
            example: 'Adding your full price list lets clients self-book 24/7 without back-and-forth messages.',
            preferTop: true,
          },
          {
            selector: '#depositCard',
            title: '4. Optional Booking Deposits (POP)',
            body: 'Turn "Require Booking Deposit" ON if you want clients to pay a deposit (EcoCash/InnBucks) and send Proof of Payment before their slot is confirmed. Keep it OFF for instant bookings.',
            example: 'Set either a fixed USD deposit (e.g. $5) or a percentage (e.g. 50%).',
            preferTop: false,
          },
          {
            selector: '#stickySaveBar',
            title: '5. Save Changes & Share Link',
            body: 'Tap "Save All Changes" when finished! Your WhatsApp menu updates immediately and you will get a ready-to-share booking link for WhatsApp Status or social media.',
            example: 'Need a refresher later? Tap the "? Guide" button in the top bar anytime.',
            preferTop: true,
          },
        ];

    let tourActive = false;
    let tourStepIndex = 0;
    let highlightedTarget = null;
    let highlightedWasFixed = false;

    function markTourSeen() {
      try {
        window.localStorage.setItem(TOUR_STORAGE_KEY, '1');
      } catch (_) {}
    }

    function hasSeenTour() {
      try {
        return window.localStorage.getItem(TOUR_STORAGE_KEY) === '1';
      } catch (_) {
        return false;
      }
    }

    function clearTourHighlight() {
      if (highlightedTarget) {
        highlightedTarget.classList.remove('tour-highlight');
        highlightedTarget.classList.remove('tour-highlight-fixed');
        highlightedTarget = null;
        highlightedWasFixed = false;
      }
    }

    function repositionActiveTourTooltip() {
      if (!tourActive || !highlightedTarget) return;
      const step = WALKTHROUGH_STEPS[tourStepIndex];
      const tooltipEl = document.getElementById('tourTooltip');
      const arrowEl = document.getElementById('tourArrow');
      if (!tooltipEl || !step) return;
      positionPopoverRelativeTo(tooltipEl, arrowEl, highlightedTarget.getBoundingClientRect(), !!step.preferTop);
    }

    function renderTourStep(idx) {
      if (idx < 0 || idx >= WALKTHROUGH_STEPS.length) {
        closeWalkthroughTour(true);
        return;
      }

      closeInlineTip();
      clearTourHighlight();

      tourStepIndex = idx;
      const step = WALKTHROUGH_STEPS[idx];
      const target = document.querySelector(step.selector);
      if (!target) {
        if (idx + 1 < WALKTHROUGH_STEPS.length) return renderTourStep(idx + 1);
        return closeWalkthroughTour(true);
      }

      const computedPos = window.getComputedStyle(target).position;
      highlightedWasFixed = computedPos === 'fixed';
      highlightedTarget = target;
      target.classList.add(highlightedWasFixed ? 'tour-highlight-fixed' : 'tour-highlight');

      if (!highlightedWasFixed) {
        const rect = target.getBoundingClientRect();
        if (rect.height > window.innerHeight * 0.55 && typeof window.scrollTo === 'function') {
          window.scrollTo({
            top: Math.max(0, rect.top + window.scrollY - 84),
            behavior: 'smooth',
          });
        } else if (typeof target.scrollIntoView === 'function') {
          target.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
      }

      const backdrop = document.getElementById('tourBackdrop');
      const tooltipEl = document.getElementById('tourTooltip');
      const pillEl = document.getElementById('tourStepPill');
      const titleEl = document.getElementById('tourTitle');
      const bodyEl = document.getElementById('tourBody');
      const exampleEl = document.getElementById('tourExample');
      const dotsEl = document.getElementById('tourDots');
      const backBtn = document.getElementById('tourBackBtn');
      const nextBtn = document.getElementById('tourNextBtn');

      pillEl.textContent = 'Step ' + (idx + 1) + ' of ' + WALKTHROUGH_STEPS.length;
      titleEl.textContent = step.title;
      bodyEl.textContent = step.body;
      if (step.example) {
        exampleEl.textContent = step.example;
        exampleEl.style.display = 'block';
      } else {
        exampleEl.style.display = 'none';
      }

      dotsEl.innerHTML = WALKTHROUGH_STEPS.map(function(_, i) {
        return '<span class="tour-dot' + (i === idx ? ' active' : '') + '"></span>';
      }).join('');

      backBtn.style.display = idx === 0 ? 'none' : 'inline-block';
      nextBtn.textContent = idx === WALKTHROUGH_STEPS.length - 1 ? 'Got it ✓' : 'Next →';

      backdrop.classList.add('open');
      backdrop.setAttribute('aria-hidden', 'false');
      tooltipEl.classList.add('open');
      tooltipEl.setAttribute('aria-hidden', 'false');

      repositionActiveTourTooltip();
      setTimeout(repositionActiveTourTooltip, 280);
    }

    function startWalkthroughTour(startIdx) {
      tourActive = true;
      renderTourStep(typeof startIdx === 'number' ? startIdx : 0);
    }

    function nextTourStep() {
      if (tourStepIndex + 1 >= WALKTHROUGH_STEPS.length) {
        closeWalkthroughTour(true);
      } else {
        renderTourStep(tourStepIndex + 1);
      }
    }

    function prevTourStep() {
      if (tourStepIndex > 0) {
        renderTourStep(tourStepIndex - 1);
      }
    }

    function closeWalkthroughTour(remember) {
      tourActive = false;
      clearTourHighlight();
      const backdrop = document.getElementById('tourBackdrop');
      const tooltipEl = document.getElementById('tourTooltip');
      if (backdrop) {
        backdrop.classList.remove('open');
        backdrop.setAttribute('aria-hidden', 'true');
      }
      if (tooltipEl) {
        tooltipEl.classList.remove('open');
        tooltipEl.setAttribute('aria-hidden', 'true');
      }
      if (remember) markTourSeen();
    }

    window.addEventListener('resize', function() {
      if (tourActive) repositionActiveTourTooltip();
      if (activeTipBtn) {
        const pop = document.getElementById('inlineTipPopover');
        const arrow = document.getElementById('inlineTipArrow');
        positionPopoverRelativeTo(pop, arrow, activeTipBtn.getBoundingClientRect(), false);
      }
    });

    window.addEventListener('scroll', function() {
      if (tourActive) repositionActiveTourTooltip();
      if (activeTipBtn) closeInlineTip();
    }, { passive: true });

    document.addEventListener('keydown', function(e) {
      if (e.key === 'Escape') {
        if (tourActive) closeWalkthroughTour(true);
        if (activeTipBtn) closeInlineTip();
      } else if (tourActive && e.key === 'ArrowRight') {
        nextTourStep();
      } else if (tourActive && e.key === 'ArrowLeft') {
        prevTourStep();
      }
    });

    initDepositForm();
    renderList(false);

    // Auto-launch walkthrough on first visit (or when ?tour=1 is passed in URL)
    (function autoLaunchTourIfFirstVisit() {
      const forceTour = typeof window !== 'undefined' &&
        window.location &&
        /[?&]tour=1(&|$)/.test(window.location.search || '');
      if (forceTour || !hasSeenTour()) {
        setTimeout(function() { startWalkthroughTour(0); }, 350);
      }
    })();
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

router._test = {
  renderEditorPage,
  renderExpiredPage,
};

module.exports = router;
