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
  name: "Apex Care & <Studio>'s",
  location: 'Avondale, Harare',
  owner_phone: '+263771234567',
  booking_code: 'APEX',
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
  { id: 1, name: 'Initial Consultation', price: 25, duration_minutes: 60, service_group: null, variation_name: null },
];

const SAMPLE_GROUPED_SERVICES = [
  { id: 2, name: 'Full Detail — Standard', price: 15, duration_minutes: 45, service_group: 'Full Detail', variation_name: 'Standard' },
  { id: 3, name: 'Full Detail — Premium', price: 25, duration_minutes: 90, service_group: 'Full Detail', variation_name: 'Premium' },
];

describe('Service Setup Link — Universal Non-Intrusive Walkthrough & Field Hints (Card https://trello.com/c/GUVrfKkd)', () => {
  it('AC1 (Universal Standard Mode): renders provider-agnostic copy, opt-in prompt bar, no blocking modal backdrop, inline ? tips, and valid JS', () => {
    const html = serviceSetupRouter._test.renderEditorPage({
      tenant: SAMPLE_TENANT,
      services: SAMPLE_SERVICES,
      token: 'abcdef123456',
      bookingLink: 'https://wa.me/263781439668?text=BOOK%20APEX',
      providerBehavior: 'standard',
      providerTypeName: 'Wellness Clinic',
    });

    // Provider-agnostic header & escaped business name (not hardcoded to salons/hairdressers)
    assert.match(html, /Apex Care &amp; &lt;Studio&gt;&#39;s — Service Setup/);
    assert.doesNotMatch(html, /Knotless Braids|Wash &amp; Blowdry|English Cut/i);

    // Non-intrusive: NO dark modal backdrop or aria-modal dialog
    assert.doesNotMatch(html, /id="tourBackdrop"/);
    assert.doesNotMatch(html, /aria-modal="true"/);

    // Opt-in prompt strip + Guide toggle button + compact coach-tip region
    assert.match(html, /id="tourPromptBar"/);
    assert.match(html, /id="startTourBtn"[^>]*onclick="toggleWalkthroughTour\(\)"/);
    assert.match(html, /id="tourTooltip"[^>]*role="region"/);
    assert.match(html, /id="tourStepPill"/);
    assert.match(html, /id="tourNextBtn"/);
    assert.match(html, /id="tourBackBtn"/);

    // Inline contextual ? field tooltips
    assert.match(html, /id="inlineTipPopover"[^>]*role="tooltip"/);
    assert.match(html, /aria-label="Help: Booking Deposit"/);
    assert.match(html, /aria-label="Help: Service Name"/);
    assert.match(html, /aria-label="Help: Price"/);
    assert.match(html, /aria-label="Help: Duration"/);
    assert.match(html, /aria-label="Help: Hold Unpaid Slot"/);

    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(scriptMatch, 'Expected inline <script> block');
    assert.doesNotThrow(() => new vm.Script(scriptMatch[1]));
  });

  it('AC2 (Universal Grouped Variations Mode): caters to any grouped-service provider without haircut-only wording', () => {
    const html = serviceSetupRouter._test.renderEditorPage({
      tenant: SAMPLE_TENANT,
      services: SAMPLE_GROUPED_SERVICES,
      token: 'abcdef123456',
      bookingLink: 'https://wa.me/263781439668?text=BOOK%20APEX',
      providerBehavior: 'barber_variations',
      providerTypeName: 'Auto Detailing',
    });

    assert.match(html, /const PROVIDER_BEHAVIOR = "barber_variations"/);
    assert.match(html, /Add Service Groups & Options/);
    assert.match(html, /aria-label="Help: Base Service Name"/);
    assert.match(html, /aria-label="Help: Variation"/);
    assert.doesNotMatch(html, /English Cut|haircut/i);

    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(scriptMatch, 'Expected inline <script> block');
    assert.doesNotThrow(() => new vm.Script(scriptMatch[1]));
  });

  it('AC3 (Non-Intrusive Runtime): first visit only shows gentle prompt strip (does not force-open tooltip), opt-in tour runs 4 steps cleanly, and focusing an input dismisses inline tooltips', () => {
    const html = serviceSetupRouter._test.renderEditorPage({
      tenant: SAMPLE_TENANT,
      services: SAMPLE_SERVICES,
      token: 'abcdef123456',
      bookingLink: 'https://wa.me/263781439668?text=BOOK%20APEX',
      providerBehavior: 'standard',
    });
    const scriptBody = html.match(/<script>([\s\S]*?)<\/script>/)[1];

    const storage = new Map();
    const elements = new Map();
    const docListeners = new Map();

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

    [
      'banner', 'countBadge', 'servicesList', 'depositRequired', 'depositFields',
      'depositType', 'depositAmount', 'depositAmountLabel', 'paymentMethod',
      'paymentNumber', 'paymentAccountName', 'depositHoldMinutes', 'depositPolicy',
      'saveBtn', 'servicesCard', 'addServiceBtn', 'depositCard',
      'tourPromptBar', 'inlineTipPopover', 'inlineTipArrow', 'inlineTipText',
      'tourTooltip', 'tourStepPill', 'tourTitle', 'tourBody', 'tourDots',
      'tourBackBtn', 'tourNextBtn',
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
      setTimeout: (fn) => { fn(); return 1; },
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
        addEventListener: (evt, fn) => {
          if (!docListeners.has(evt)) docListeners.set(evt, []);
          docListeners.get(evt).push(fn);
        },
      },
      navigator: {},
      fetch: async () => ({ ok: true, json: async () => ({}) }),
    };

    vm.runInNewContext(scriptBody, sandbox);

    // Non-intrusive on first visit: prompt bar shows, but coach tooltip does NOT force-open
    assert.equal(elements.get('tourPromptBar').classList.contains('open'), true);
    assert.equal(elements.get('tourTooltip').classList.contains('open'), false);

    // User opts in via Show tips / Guide -> 4 concise steps
    sandbox.startWalkthroughTour(0);
    assert.equal(elements.get('tourPromptBar').classList.contains('open'), false);
    assert.equal(elements.get('tourTooltip').classList.contains('open'), true);
    assert.equal(elements.get('tourStepPill').textContent, '1 / 4');
    assert.equal(firstServiceCard.classList.contains('tour-highlight'), true);

    sandbox.nextTourStep();
    assert.equal(elements.get('tourStepPill').textContent, '2 / 4');
    assert.equal(elements.get('addServiceBtn').classList.contains('tour-highlight'), true);

    sandbox.nextTourStep();
    assert.equal(elements.get('tourStepPill').textContent, '3 / 4');
    assert.equal(elements.get('depositCard').classList.contains('tour-highlight'), true);

    sandbox.nextTourStep();
    assert.equal(elements.get('tourStepPill').textContent, '4 / 4');
    assert.equal(elements.get('stickySaveBar').classList.contains('tour-highlight-fixed'), true);
    assert.match(elements.get('tourNextBtn').textContent, /Done/);

    // Finishing closes cleanly and remembers dismissal
    sandbox.nextTourStep();
    assert.equal(elements.get('tourTooltip').classList.contains('open'), false);
    assert.equal(storage.get('ontime_setup_tour_v2_dismissed_standard'), '1');

    // Guide button toggles open and closed effortlessly
    sandbox.toggleWalkthroughTour();
    assert.equal(elements.get('tourTooltip').classList.contains('open'), true);
    sandbox.toggleWalkthroughTour();
    assert.equal(elements.get('tourTooltip').classList.contains('open'), false);

    // Inline ? tooltip opens and auto-closes when user focuses an input field
    const mockTipBtn = makeEl('mockTip');
    mockTipBtn.setAttribute('data-tip', 'Time needed in minutes');
    sandbox.openInlineTip(mockTipBtn);
    assert.equal(elements.get('inlineTipPopover').classList.contains('open'), true);
    const focusHandlers = docListeners.get('focusin') || [];
    focusHandlers.forEach((fn) => fn({ target: { tagName: 'INPUT' } }));
    assert.equal(elements.get('inlineTipPopover').classList.contains('open'), false);
  });
});
