const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

function registerMock(relPath, exportsObj) {
  const fullPath = require.resolve(path.join(__dirname, '..', relPath));
  require.cache[fullPath] = {
    id: fullPath,
    filename: fullPath,
    loaded: true,
    exports: exportsObj,
  };
}

registerMock('config/db.js', { pool: {}, query: async () => ({ rows: [] }), getClient: async () => ({}) });
registerMock('services/whatsapp.js', { sendMessage: async () => ({ ok: true }) });

const serviceSetupRouter = require('../routes/serviceSetup');

const SAMPLE_TENANT = {
  id: 7,
  name: "Glow & Style's <Salon>",
  location: 'Avondale, Harare',
  owner_phone: '+263771234567',
  booking_code: 'GLOW',
  deposit_required: false,
  deposit_type: 'fixed',
  deposit_amount: 0,
  payment_method: '',
  payment_number: '',
  payment_account_name: '',
  deposit_hold_minutes: 60,
  deposit_policy: '',
};

const SAMPLE_SERVICES = [
  { id: 1, name: 'Knotless Braids', price: 25, duration_minutes: 120, service_group: null, variation_name: null },
];

const SAMPLE_BARBER_SERVICES = [
  { id: 2, name: 'English Cut — Plain', price: 5, duration_minutes: 30, service_group: 'English Cut', variation_name: 'Plain' },
  { id: 3, name: 'English Cut — Dye', price: 8, duration_minutes: 45, service_group: 'English Cut', variation_name: 'Dye' },
];

describe('Service Setup Link — Interactive Walkthrough Tooltips & Field Hints (Card https://trello.com/c/GUVrfKkd)', () => {
  it('AC1 (Standard Mode): renders Guide trigger, 5-step walkthrough dialog, inline field tooltips, and valid JS', () => {
    const html = serviceSetupRouter._test.renderEditorPage({
      tenant: SAMPLE_TENANT,
      services: SAMPLE_SERVICES,
      token: 'abcdef123456',
      bookingLink: 'https://wa.me/263781439668?text=BOOK%20GLOW',
      providerBehavior: 'standard',
    });

    // Topbar replayable Guide button & escaped tenant title
    assert.match(html, /id="startTourBtn"/);
    assert.match(html, /onclick="startWalkthroughTour\(0\)"/);
    assert.match(html, /Glow &amp; Style&#39;s &lt;Salon&gt;/);

    // Walkthrough spotlight backdrop + accessible dialog markup
    assert.match(html, /id="tourBackdrop"/);
    assert.match(html, /id="tourTooltip"[^>]*role="dialog"/);
    assert.match(html, /id="tourStepPill"/);
    assert.match(html, /id="tourNextBtn"/);
    assert.match(html, /id="tourBackBtn"/);
    assert.match(html, /id="tourSkipBtn"/);

    // Inline contextual field help popover + ? buttons on deposit fields and service rows
    assert.match(html, /id="inlineTipPopover"[^>]*role="tooltip"/);
    assert.match(html, /aria-label="Help: Booking Deposit"/);
    assert.match(html, /aria-label="Help: Deposit Type"/);
    assert.match(html, /aria-label="Help: Deposit Amount"/);
    assert.match(html, /aria-label="Help: Payment Method"/);
    assert.match(html, /aria-label="Help: Payment Number"/);
    assert.match(html, /aria-label="Help: Account Name"/);
    assert.match(html, /aria-label="Help: Hold Unpaid Slot"/);
    assert.match(html, /aria-label="Help: Booking Policy"/);
    assert.match(html, /aria-label="Help: Service Name"/);
    assert.match(html, /aria-label="Help: Price"/);
    assert.match(html, /aria-label="Help: Duration"/);

    // Target containers exist for every walkthrough step
    assert.match(html, /id="servicesCard"/);
    assert.match(html, /id="addServiceBtn"/);
    assert.match(html, /id="depositCard"/);
    assert.match(html, /id="stickySaveBar"/);

    // Inline script compiles cleanly with zero syntax errors
    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(scriptMatch, 'Expected inline <script> block');
    assert.doesNotThrow(() => new vm.Script(scriptMatch[1]));
  });

  it('AC2 (Barber Variations Mode): renders barber-specific walkthrough copy, group/variation field tooltips, and valid JS', () => {
    const html = serviceSetupRouter._test.renderEditorPage({
      tenant: SAMPLE_TENANT,
      services: SAMPLE_BARBER_SERVICES,
      token: 'abcdef123456',
      bookingLink: 'https://wa.me/263781439668?text=BOOK%20GLOW',
      providerBehavior: 'barber_variations',
    });

    assert.match(html, /const PROVIDER_BEHAVIOR = "barber_variations"/);
    assert.match(html, /1\. Organize Your Service Groups/);
    assert.match(html, /aria-label="Help: Base Service Name"/);
    assert.match(html, /aria-label="Help: Variation"/);

    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(scriptMatch, 'Expected inline <script> block');
    assert.doesNotThrow(() => new vm.Script(scriptMatch[1]));
  });

  it('AC3 (Walkthrough Runtime): auto-launches on first visit, steps through all 5 steps, persists seen state, and replays on demand', () => {
    const html = serviceSetupRouter._test.renderEditorPage({
      tenant: SAMPLE_TENANT,
      services: SAMPLE_SERVICES,
      token: 'abcdef123456',
      bookingLink: 'https://wa.me/263781439668?text=BOOK%20GLOW',
      providerBehavior: 'standard',
    });
    const scriptBody = html.match(/<script>([\s\S]*?)<\/script>/)[1];

    // Lightweight virtual DOM harness to execute the actual walkthrough JS end-to-end
    const storage = new Map();
    const elements = new Map();
    const timers = [];

    function makeEl(id, { position = 'static', rect = { top: 100, bottom: 200, left: 20, width: 320, height: 100 } } = {}) {
      const classes = new Set();
      const attrs = new Map();
      const el = {
        id,
        style: {},
        textContent: '',
        innerHTML: '',
        value: '',
        checked: false,
        disabled: false,
        className: '',
        classList: {
          add: (c) => classes.add(c),
          remove: (c) => classes.delete(c),
          contains: (c) => classes.has(c),
        },
        setAttribute: (k, v) => attrs.set(k, String(v)),
        getAttribute: (k) => attrs.get(k) || null,
        getBoundingClientRect: () => rect,
        scrollIntoView: () => {},
        focus: () => {},
        _position: position,
      };
      elements.set(id, el);
      return el;
    }

    // Create all DOM nodes referenced by the page script
    [
      'banner', 'countBadge', 'servicesList', 'depositRequired', 'depositFields',
      'depositType', 'depositAmount', 'depositAmountLabel', 'paymentMethod',
      'paymentNumber', 'paymentAccountName', 'depositHoldMinutes', 'depositPolicy',
      'saveBtn', 'servicesCard', 'addServiceBtn', 'depositCard',
      'inlineTipPopover', 'inlineTipArrow', 'inlineTipText',
      'tourBackdrop', 'tourTooltip', 'tourArrow', 'tourStepPill',
      'tourTitle', 'tourBody', 'tourExample', 'tourDots',
      'tourBackBtn', 'tourNextBtn', 'tourSkipBtn',
    ].forEach((id) => makeEl(id));
    makeEl('stickySaveBar', {
      position: 'fixed',
      rect: { top: 680, bottom: 740, left: 0, width: 390, height: 60 },
    });
    const firstServiceCard = makeEl('firstServiceItem', {
      position: 'static',
      rect: { top: 180, bottom: 340, left: 20, width: 350, height: 160 },
    });

    const sandbox = {
      console,
      Math,
      Number,
      String,
      Array,
      Set,
      Map,
      Date,
      JSON,
      encodeURIComponent,
      setTimeout: (fn) => { timers.push(fn); return timers.length; },
      window: {
        innerWidth: 390,
        innerHeight: 760,
        scrollY: 0,
        location: { pathname: '/s/abcdef123456', search: '' },
        localStorage: {
          getItem: (k) => (storage.has(k) ? storage.get(k) : null),
          setItem: (k, v) => storage.set(k, String(v)),
        },
        getComputedStyle: (el) => ({ position: el._position || 'static' }),
        addEventListener: () => {},
        scrollTo: () => {},
      },
      document: {
        getElementById: (id) => elements.get(id) || null,
        querySelector: (sel) => {
          if (sel === '#servicesList .service-item' || sel === '#servicesList .group-item') return firstServiceCard;
          if (sel.startsWith('#')) return elements.get(sel.slice(1)) || null;
          return null;
        },
        addEventListener: () => {},
      },
      navigator: {},
      fetch: async () => ({ ok: true, json: async () => ({}) }),
    };

    vm.runInNewContext(scriptBody, sandbox);

    // First visit should schedule auto-launch timer
    assert.ok(timers.length >= 1, 'Expected auto-launch timer on first visit');
    timers.shift()();

    assert.equal(elements.get('tourTooltip').classList.contains('open'), true);
    assert.equal(elements.get('tourStepPill').textContent, 'Step 1 of 5');
    assert.equal(elements.get('tourBackBtn').style.display, 'none');
    assert.equal(elements.get('servicesCard').classList.contains('tour-highlight'), true);

    // Step through Steps 2 -> 5
    sandbox.nextTourStep();
    assert.equal(elements.get('tourStepPill').textContent, 'Step 2 of 5');
    assert.equal(firstServiceCard.classList.contains('tour-highlight'), true);
    assert.equal(elements.get('tourBackBtn').style.display, 'inline-block');

    sandbox.nextTourStep();
    assert.equal(elements.get('tourStepPill').textContent, 'Step 3 of 5');
    assert.equal(elements.get('addServiceBtn').classList.contains('tour-highlight'), true);

    sandbox.nextTourStep();
    assert.equal(elements.get('tourStepPill').textContent, 'Step 4 of 5');
    assert.equal(elements.get('depositCard').classList.contains('tour-highlight'), true);

    sandbox.nextTourStep();
    assert.equal(elements.get('tourStepPill').textContent, 'Step 5 of 5');
    assert.equal(elements.get('stickySaveBar').classList.contains('tour-highlight-fixed'), true);
    assert.match(elements.get('tourNextBtn').textContent, /Got it/);

    // Finishing Step 5 closes tour and stores seen flag in localStorage
    sandbox.nextTourStep();
    assert.equal(elements.get('tourTooltip').classList.contains('open'), false);
    assert.equal(storage.get('ontime_setup_tour_v1_seen_standard'), '1');

    // Replaying via Guide button re-opens at Step 1
    sandbox.startWalkthroughTour(0);
    assert.equal(elements.get('tourTooltip').classList.contains('open'), true);
    assert.equal(elements.get('tourStepPill').textContent, 'Step 1 of 5');

    // Opening an inline field tooltip displays its hint text and marks aria-expanded
    const mockTipBtn = makeEl('mockTip');
    mockTipBtn.setAttribute('data-tip', 'Enter minutes: 60 = 1 hour');
    sandbox.openInlineTip(mockTipBtn);
    assert.equal(elements.get('inlineTipPopover').classList.contains('open'), true);
    assert.equal(elements.get('inlineTipText').textContent, 'Enter minutes: 60 = 1 hour');
    assert.equal(mockTipBtn.getAttribute('aria-expanded'), 'true');
  });
});
