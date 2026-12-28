const { describe, it, beforeEach } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const vm = require('node:vm');

let sentEmails = [];
let mockAdmin = {
  id: 7,
  username: 'hyfos',
  email: 'admin@ontime.co.zw',
  password_hash: 'hashed',
};
let mockEmailConfig = {
  host: 'smtp.gmail.com',
  port: 587,
  secure: false,
  user: 'admin@ontime.co.zw',
  pass: 'app-password',
  hasPassword: true,
  from: 'OnTime <admin@ontime.co.zw>',
  otpEnabled: true,
  isConfigured: true,
};
let lastStoredOtp = null;

function registerMock(relPath, exportsObj) {
  const fullPath = require.resolve(path.join(__dirname, '..', relPath));
  require.cache[fullPath] = {
    id: fullPath,
    filename: fullPath,
    loaded: true,
    exports: exportsObj,
  };
}

registerMock('config/db.js', { pool: {}, query: async () => ({ rows: [] }) });
registerMock('models/superAdmin.js', {
  findById: async (id) => (id === mockAdmin.id ? mockAdmin : null),
  findByUsername: async (u) => (u === mockAdmin.username ? mockAdmin : null),
  findByIdentifier: async (id) =>
    id === mockAdmin.username || String(id).toLowerCase() === String(mockAdmin.email || '').toLowerCase()
      ? mockAdmin
      : null,
  verifyPassword: async (_admin, pw) => pw === 'correct-pass',
  updateEmail: async (_u, email) => {
    mockAdmin.email = email;
    return mockAdmin;
  },
  setLoginOtp: async (_adminId, code) => {
    lastStoredOtp = code;
    return { id: mockAdmin.id };
  },
  verifyLoginOtp: async (_adminId, code) => {
    if (String(code) === String(lastStoredOtp)) {
      lastStoredOtp = null;
      return { valid: true, admin: mockAdmin };
    }
    return { valid: false, reason: 'Invalid verification code (4 attempts remaining).' };
  },
});

registerMock('services/email.js', {
  getEmailConfig: async () => ({ ...mockEmailConfig }),
  saveEmailConfig: async (cfg) => {
    mockEmailConfig = { ...mockEmailConfig, ...cfg, isConfigured: Boolean(cfg.host && cfg.user) };
    return mockEmailConfig;
  },
  maskEmail: (email) => (email ? 'ad***@ontime.co.zw' : ''),
  sendEmail: async (payload) => {
    sentEmails.push(payload);
    return { messageId: 'test-msg-1' };
  },
  sendLoginVerificationCode: async (payload) => {
    sentEmails.push(payload);
    return { messageId: 'test-otp-1' };
  },
});

const superAdminRouter = require('../routes/superAdmin');

function getRouteHandler(method, routePath) {
  const layer = superAdminRouter.stack.find(
    (l) => l.route && l.route.path === routePath && l.route.methods[method]
  );
  assert.ok(layer, `Expected route ${method.toUpperCase()} ${routePath}`);
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

describe('Super Admin — Toaster Notifications & Email OTP Login (Card https://trello.com/c/jfe8l3rP)', () => {
  beforeEach(() => {
    sentEmails = [];
    lastStoredOtp = null;
    mockAdmin = {
      id: 7,
      username: 'hyfos',
      email: 'admin@ontime.co.zw',
      password_hash: 'hashed',
    };
    mockEmailConfig = {
      host: 'smtp.gmail.com',
      port: 587,
      secure: false,
      user: 'admin@ontime.co.zw',
      pass: 'app-password',
      hasPassword: true,
      from: 'OnTime <admin@ontime.co.zw>',
      otpEnabled: true,
      isConfigured: true,
    };
  });

  it('AC1 (Toasters): flash toast sets, consumes once, and renders success/error toast markup cleanly', () => {
    const req = { session: {} };
    superAdminRouter._test.setFlashToast(req, 'success', 'Saved successfully!');
    const toast = superAdminRouter._test.consumeFlashToast(req);
    assert.deepEqual(toast, { type: 'success', message: 'Saved successfully!' });
    assert.equal(superAdminRouter._test.consumeFlashToast(req), null);

    const html = superAdminRouter._test.renderToastMarkup(toast);
    assert.match(html, /id="ontime-toast"/);
    assert.match(html, /data-toast-type="success"/);
    assert.match(html, /Saved successfully!/);
  });

  it('AC2 (Email Login + OTP): signing in with email sends 6-digit OTP and requires verification before granting session', async () => {
    const loginHandler = getRouteHandler('post', '/login');
    const verifyHandler = getRouteHandler('post', '/login/verify');

    const session = {};
    let redirectedTo = '';
    await loginHandler(
      { body: { identifier: 'admin@ontime.co.zw', password: 'correct-pass' }, session },
      {
        redirect(url) { redirectedTo = url; return this; },
        send() { return this; },
      }
    );

    assert.equal(redirectedTo, '/admin/login/verify');
    assert.equal(session.isSuperAdmin, undefined);
    assert.equal(session.pendingAdminAuth?.email, 'admin@ontime.co.zw');
    assert.equal(sentEmails.length, 1);
    assert.match(String(lastStoredOtp), /^\d{6}$/);
    assert.equal(session.toast?.type, 'info');

    // Wrong OTP fails with error toast and stays unauthenticated
    let wrongPageHtml = '';
    await verifyHandler(
      { body: { code: '000000' }, session },
      {
        redirect() { throw new Error('Should not redirect on wrong OTP'); },
        send(html) { wrongPageHtml = html; return this; },
      }
    );
    assert.equal(session.isSuperAdmin, undefined);
    assert.match(wrongPageHtml, /Invalid verification code/);
    assert.equal(session.toast?.type, 'error');

    // Correct OTP completes login and sets success toast
    redirectedTo = '';
    await verifyHandler(
      { body: { code: lastStoredOtp }, session },
      {
        redirect(url) { redirectedTo = url; return this; },
        send() { return this; },
      }
    );
    assert.equal(redirectedTo, '/admin/overview');
    assert.equal(session.isSuperAdmin, true);
    assert.equal(session.username, 'hyfos');
    assert.equal(session.pendingAdminAuth, undefined);
    assert.equal(session.toast?.type, 'success');
  });

  it('AC3 (Zero-Lockout Fallback): signs in directly with setup reminder toast when SMTP is not yet configured', async () => {
    mockEmailConfig.isConfigured = false;
    const loginHandler = getRouteHandler('post', '/login');
    const session = {};
    let redirectedTo = '';

    await loginHandler(
      { body: { identifier: 'hyfos', password: 'correct-pass' }, session },
      {
        redirect(url) { redirectedTo = url; return this; },
        send() { return this; },
      }
    );

    assert.equal(redirectedTo, '/admin/overview');
    assert.equal(session.isSuperAdmin, true);
    assert.equal(sentEmails.length, 0);
    assert.equal(session.toast?.type, 'info');
    assert.match(session.toast.message, /SMTP settings/i);
  });

  it('AC4 (UI Templates): login, OTP verify, and settings pages render email/SMTP forms with valid scripts', () => {
    const loginHtml = superAdminRouter._test.getLoginPage();
    assert.match(loginHtml, /Email or Username/);
    assert.match(loginHtml, /name="identifier"/);

    const verifyHtml = superAdminRouter._test.getVerifyOtpPage({ maskedEmail: 'ad***@ontime.co.zw' });
    assert.match(verifyHtml, /action="\/admin\/login\/verify"/);
    assert.match(verifyHtml, /action="\/admin\/login\/resend-otp"/);

    const settingsHtml = superAdminRouter._test.getSettingsPage({
      subscriptionFees: [],
      trialPeriodDays: 14,
      maxReschedules: 3,
      serviceProviderTypes: [],
      adminEmail: 'admin@ontime.co.zw',
      emailConfig: mockEmailConfig,
      username: 'hyfos',
    });
    assert.match(settingsHtml, /action="\/admin\/settings\/update-email"/);
    assert.match(settingsHtml, /action="\/admin\/settings\/email"/);
    assert.match(settingsHtml, /action="\/admin\/settings\/email\/test"/);

    const settingsScript = settingsHtml.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(settingsScript);
    assert.doesNotThrow(() => new vm.Script(settingsScript[1]));
  });
});
