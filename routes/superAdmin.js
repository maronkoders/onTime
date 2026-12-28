const express = require('express');
const crypto = require('crypto');
const router = express.Router();
const { requireSuperAdmin, authenticateSuperAdmin } = require('../middleware/superAdminAuth');
const tenantModel = require('../models/tenant');
const appointmentModel = require('../models/appointment');
const serviceModel = require('../models/service');
const subscriptionFeeModel = require('../models/subscriptionFee');
const serviceProviderTypeModel = require('../models/serviceProviderType');
const systemSettingsModel = require('../models/systemSettings');
const superAdminModel = require('../models/superAdmin');
const emailService = require('../services/email');
const { toHarareTime, formatTime, formatDateLong } = require('../utils/time');
const logger = require('../utils/logger');

function setFlashToast(req, type, message) {
  if (!req || !req.session || !message) return;
  req.session.toast = { type: type || 'info', message: String(message) };
}

function consumeFlashToast(req) {
  if (!req || !req.session || !req.session.toast) return null;
  const toast = req.session.toast;
  delete req.session.toast;
  return toast;
}

function renderToastMarkup(toast) {
  if (!toast || !toast.message) return '';
  const type = ['success', 'error', 'info'].includes(toast.type) ? toast.type : 'info';
  const icons = { success: '✅', error: '❌', info: 'ℹ️' };
  const colors = {
    success: { bg: '#065f46', border: '#10b981', bar: '#34d399' },
    error: { bg: '#991b1b', border: '#ef4444', bar: '#f87171' },
    info: { bg: '#1e3a8a', border: '#3b82f6', bar: '#60a5fa' },
  }[type];

  return `
<div id="ontime-toast" role="status" aria-live="polite" data-toast-type="${type}" style="position:fixed;top:20px;right:20px;z-index:9999;max-width:380px;min-width:260px;background:${colors.bg};color:#ffffff;border-left:4px solid ${colors.border};border-radius:10px;box-shadow:0 12px 30px rgba(0,0,0,0.22);padding:14px 16px 18px;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;font-size:14px;line-height:1.45;display:flex;align-items:flex-start;gap:10px;overflow:hidden;animation:ontimeToastIn 0.25s ease-out;">
  <span style="font-size:16px;flex-shrink:0;">${icons[type]}</span>
  <span style="flex:1;word-break:break-word;">${escapeHtml(toast.message)}</span>
  <button type="button" aria-label="Close notification" onclick="var t=document.getElementById('ontime-toast');if(t)t.remove();" style="background:none;border:none;color:rgba(255,255,255,0.85);font-size:18px;line-height:1;cursor:pointer;padding:0 2px;flex-shrink:0;">&times;</button>
  <div style="position:absolute;left:0;bottom:0;height:3px;width:100%;background:${colors.bar};animation:ontimeToastBar 4.5s linear forwards;"></div>
</div>
<style>
  @keyframes ontimeToastIn { from { opacity: 0; transform: translateY(-10px) scale(0.98); } to { opacity: 1; transform: translateY(0) scale(1); } }
  @keyframes ontimeToastBar { from { width: 100%; } to { width: 0%; } }
</style>
<script>
  setTimeout(function() {
    var t = document.getElementById('ontime-toast');
    if (t) {
      t.style.transition = 'opacity 0.25s ease, transform 0.25s ease';
      t.style.opacity = '0';
      t.style.transform = 'translateY(-8px)';
      setTimeout(function() { if (t && t.parentNode) t.parentNode.removeChild(t); }, 260);
    }
  }, 4500);
</script>`;
}

// Automatically inject flash toast notifications into all rendered Super Admin HTML pages
router.use((req, res, next) => {
  const originalSend = res.send.bind(res);
  res.send = function sendWithToast(body) {
    if (typeof body === 'string' && body.includes('</body>')) {
      const toast = consumeFlashToast(req);
      if (toast) {
        body = body.replace('</body>', `${renderToastMarkup(toast)}\n</body>`);
      }
    }
    return originalSend(body);
  };
  next();
});

async function loadSettingsData(username = '') {
  let subscriptionFees = [];
  let trialPeriodDays = systemSettingsModel.DEFAULT_TRIAL_PERIOD_DAYS;
  let maxReschedules = systemSettingsModel.DEFAULT_MAX_RESCHEDULES;
  let serviceProviderTypes = [];
  let adminEmail = '';
  let emailConfig = {
    host: '',
    port: 587,
    secure: false,
    user: '',
    hasPassword: false,
    from: '',
    otpEnabled: true,
    isConfigured: false,
  };

  const [feesResult, trialResult, rescheduleResult, typesResult, adminResult, emailConfigResult] = await Promise.allSettled([
    subscriptionFeeModel.getAll(),
    systemSettingsModel.getTrialPeriodDays(),
    systemSettingsModel.getMaxReschedules(),
    serviceProviderTypeModel.getAll(),
    username ? superAdminModel.findByUsername(username) : Promise.resolve(null),
    emailService.getEmailConfig(),
  ]);
  if (feesResult.status === 'fulfilled') {
    subscriptionFees = feesResult.value;
  } else {
    logger.warn(`Could not load subscription fees: ${feesResult.reason?.message}`);
  }
  if (trialResult.status === 'fulfilled') {
    trialPeriodDays = trialResult.value;
  } else {
    logger.warn(`Could not load trial period: ${trialResult.reason?.message}`);
  }
  if (rescheduleResult.status === 'fulfilled') {
    maxReschedules = rescheduleResult.value;
  } else {
    logger.warn(`Could not load max reschedules: ${rescheduleResult.reason?.message}`);
  }
  if (typesResult.status === 'fulfilled') {
    serviceProviderTypes = typesResult.value;
  } else {
    logger.warn(`Could not load service provider types: ${typesResult.reason?.message}`);
  }
  if (adminResult.status === 'fulfilled' && adminResult.value) {
    adminEmail = adminResult.value.email || '';
  }
  if (emailConfigResult.status === 'fulfilled' && emailConfigResult.value) {
    emailConfig = emailConfigResult.value;
  } else if (emailConfigResult.status === 'rejected') {
    logger.warn(`Could not load email config: ${emailConfigResult.reason?.message}`);
  }

  return { subscriptionFees, trialPeriodDays, maxReschedules, serviceProviderTypes, adminEmail, emailConfig };
}

async function renderSettingsPage(req, res, { error = null, success = null } = {}) {
  if (error) setFlashToast(req, 'error', error);
  else if (success) setFlashToast(req, 'success', success);
  const data = await loadSettingsData(req.session?.username || '');
  res.send(getSettingsPage({
    ...data,
    username: req.session.username,
    error,
    success,
  }));
}

// Login page (GET)
router.get('/login', (req, res) => {
  if (req.session && req.session.isSuperAdmin) {
    return res.redirect('/admin/overview');
  }
  res.send(getLoginPage());
});

// Login handler (POST) — supports email or username + optional email OTP verification
router.post('/login', async (req, res) => {
  const identifier = (req.body.identifier || req.body.username || '').trim();
  const password = req.body.password || '';

  const admin = await authenticateSuperAdmin(identifier, password);
  if (!admin) {
    setFlashToast(req, 'error', 'Invalid email/username or password.');
    return res.send(getLoginPage('Invalid email/username or password'));
  }

  // Check if email OTP verification should be triggered
  let emailConfig = { isConfigured: false, otpEnabled: true };
  try {
    emailConfig = await emailService.getEmailConfig();
  } catch (err) {
    logger.warn(`Could not load email config during login: ${err.message}`);
  }

  if (admin.email && emailConfig.isConfigured && emailConfig.otpEnabled) {
    try {
      const otpCode = String(crypto.randomInt(100000, 1000000));
      await superAdminModel.setLoginOtp(admin.id, otpCode, 10);
      await emailService.sendLoginVerificationCode({
        to: admin.email,
        code: otpCode,
        username: admin.username,
        expiresMinutes: 10,
      });

      req.session.pendingAdminAuth = {
        adminId: admin.id,
        username: admin.username,
        email: admin.email,
      };
      setFlashToast(req, 'info', `Verification code sent to ${emailService.maskEmail(admin.email)}.`);
      return res.redirect('/admin/login/verify');
    } catch (err) {
      logger.error(`Failed to send login verification code: ${err.message}`);
      setFlashToast(req, 'error', `Failed to send verification code email: ${err.message}`);
      return res.send(getLoginPage(`Could not send verification email: ${err.message}`));
    }
  }

  req.session.isSuperAdmin = true;
  req.session.username = admin.username;
  req.session.email = admin.email || null;
  if (!admin.email || !emailConfig.isConfigured) {
    setFlashToast(req, 'info', 'Signed in. Add your login email & SMTP settings in Settings to enable email verification codes.');
  } else {
    setFlashToast(req, 'success', 'Signed in successfully.');
  }
  return res.redirect('/admin/overview');
});

// Email OTP Verification page (GET)
router.get('/login/verify', (req, res) => {
  if (req.session && req.session.isSuperAdmin) {
    return res.redirect('/admin/overview');
  }
  const pending = req.session && req.session.pendingAdminAuth;
  if (!pending) {
    return res.redirect('/admin/login');
  }
  res.send(getVerifyOtpPage({ maskedEmail: emailService.maskEmail(pending.email) }));
});

// Email OTP Verification handler (POST)
router.post('/login/verify', async (req, res) => {
  const pending = req.session && req.session.pendingAdminAuth;
  if (!pending) {
    setFlashToast(req, 'error', 'Your login session expired. Please sign in again.');
    return res.redirect('/admin/login');
  }

  const code = String(req.body.code || '').replace(/\s+/g, '');
  if (!/^\d{6}$/.test(code)) {
    setFlashToast(req, 'error', 'Please enter the 6-digit verification code.');
    return res.send(getVerifyOtpPage({
      maskedEmail: emailService.maskEmail(pending.email),
      error: 'Please enter a valid 6-digit verification code.',
    }));
  }

  try {
    const result = await superAdminModel.verifyLoginOtp(pending.adminId, code);
    if (!result.valid) {
      setFlashToast(req, 'error', result.reason);
      return res.send(getVerifyOtpPage({
        maskedEmail: emailService.maskEmail(pending.email),
        error: result.reason,
      }));
    }

    delete req.session.pendingAdminAuth;
    req.session.isSuperAdmin = true;
    req.session.username = pending.username;
    req.session.email = pending.email;
    setFlashToast(req, 'success', 'Verification complete. Welcome back!');
    return res.redirect('/admin/overview');
  } catch (err) {
    logger.error(`OTP verification error: ${err.message}`);
    setFlashToast(req, 'error', 'Error verifying code. Please try again.');
    return res.redirect('/admin/login/verify');
  }
});

// Resend Email OTP (POST)
router.post('/login/resend-otp', async (req, res) => {
  const pending = req.session && req.session.pendingAdminAuth;
  if (!pending) {
    setFlashToast(req, 'error', 'Your login session expired. Please sign in again.');
    return res.redirect('/admin/login');
  }

  try {
    const otpCode = String(crypto.randomInt(100000, 1000000));
    await superAdminModel.setLoginOtp(pending.adminId, otpCode, 10);
    await emailService.sendLoginVerificationCode({
      to: pending.email,
      code: otpCode,
      username: pending.username,
      expiresMinutes: 10,
    });
    setFlashToast(req, 'success', `A new verification code was sent to ${emailService.maskEmail(pending.email)}.`);
  } catch (err) {
    logger.error(`Resend OTP error: ${err.message}`);
    setFlashToast(req, 'error', `Failed to resend verification code: ${err.message}`);
  }
  return res.redirect('/admin/login/verify');
});

// Logout
router.get('/logout', (req, res) => {
  req.session.destroy(() => {
    res.redirect('/admin/login');
  });
});

// Overview page (protected)
router.get('/overview', requireSuperAdmin, async (req, res) => {
  try {
    const stats = await getOverviewStats();
    res.send(getOverviewPage(stats, req.session.username));
  } catch (err) {
    logger.error(`Overview error: ${err.message}`);
    res.status(500).send('Error loading overview');
  }
});

// Redirect dashboard to overview
router.get('/dashboard', requireSuperAdmin, (req, res) => {
  res.redirect('/admin/overview');
});

// Salons list page - shows ALL salons (protected)
router.get('/salons', requireSuperAdmin, async (req, res) => {
  try {
    const salons = await getAllSalonsWithStats();
    const deletedName = typeof req.query.deleted === 'string' ? req.query.deleted.trim() : '';
    res.send(getAllSalonsPage(salons, req.session.username, deletedName));
  } catch (err) {
    logger.error(`Salons list error: ${err.message}`);
    res.status(500).send('Error loading salons');
  }
});

// Subscriptions page with tabs (protected)
router.get('/subscriptions', requireSuperAdmin, async (req, res) => {
  try {
    const tab = req.query.tab || 'active';
    const salons = await getSalonsByTab(tab);
    res.send(getSubscriptionsPage(salons, tab, req.session.username));
  } catch (err) {
    logger.error(`Subscriptions list error: ${err.message}`);
    res.status(500).send('Error loading subscriptions');
  }
});

// Settings page (protected)
router.get('/settings', requireSuperAdmin, async (req, res) => {
  try {
    await renderSettingsPage(req, res);
  } catch (err) {
    logger.error(`Settings error: ${err.message}`);
    res.status(500).send('Error loading settings');
  }
});

// Update super admin password
router.post('/settings/update-password', requireSuperAdmin, async (req, res) => {
  try {
    const { currentPassword, newPassword, confirmPassword } = req.body;
    
    // Verify current password
    const isCurrentValid = await authenticateSuperAdmin(req.session.username, currentPassword);
    if (!isCurrentValid) {
      return renderSettingsPage(req, res, { error: 'Current password is incorrect' });
    }
    
    // Verify password match
    if (newPassword !== confirmPassword) {
      return renderSettingsPage(req, res, { error: 'New passwords do not match' });
    }
    
    // Password strength check
    if (newPassword.length < 6) {
      return renderSettingsPage(req, res, { error: 'Password must be at least 6 characters' });
    }
    
    // Update hashed password in database
    await superAdminModel.updatePassword(req.session.username, newPassword);
    
    return renderSettingsPage(req, res, { success: 'Password updated successfully' });
  } catch (err) {
    logger.error(`Update password error: ${err.message}`);
    res.status(500).send('Error updating password');
  }
});

// Update super admin login email
router.post('/settings/update-email', requireSuperAdmin, async (req, res) => {
  try {
    const email = String(req.body.email || '').trim().toLowerCase();
    if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      setFlashToast(req, 'error', 'Please enter a valid email address.');
      return res.redirect('/admin/settings');
    }
    await superAdminModel.updateEmail(req.session.username, email);
    req.session.email = email;
    setFlashToast(req, 'success', `Login email updated to ${email}.`);
    return res.redirect('/admin/settings');
  } catch (err) {
    logger.error(`Update email error: ${err.message}`);
    setFlashToast(req, 'error', err.message || 'Error updating email.');
    return res.redirect('/admin/settings');
  }
});

// Update SMTP & email verification settings
router.post('/settings/email', requireSuperAdmin, async (req, res) => {
  try {
    const { smtpHost, smtpPort, smtpSecure, smtpUser, smtpPass, smtpFrom, emailOtpEnabled } = req.body;
    await emailService.saveEmailConfig({
      host: smtpHost,
      port: smtpPort,
      secure: smtpSecure === 'true' || smtpSecure === 'on' || smtpSecure === true,
      user: smtpUser,
      pass: smtpPass,
      from: smtpFrom,
      otpEnabled: emailOtpEnabled === 'true' || emailOtpEnabled === 'on' || emailOtpEnabled === true,
    });
    setFlashToast(req, 'success', 'Email & login verification settings saved.');
    return res.redirect('/admin/settings');
  } catch (err) {
    logger.error(`Update email settings error: ${err.message}`);
    setFlashToast(req, 'error', err.message || 'Error saving email settings.');
    return res.redirect('/admin/settings');
  }
});

// Send test email to verify SMTP configuration
router.post('/settings/email/test', requireSuperAdmin, async (req, res) => {
  try {
    const admin = await superAdminModel.findByUsername(req.session.username);
    const to = String(req.body.testEmail || admin?.email || '').trim();
    if (!to || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
      setFlashToast(req, 'error', 'Set your login email first (or enter a valid recipient email) to send a test email.');
      return res.redirect('/admin/settings');
    }
    await emailService.sendEmail({
      to,
      subject: 'OnTime Admin — Test Email Successful',
      text: `Hi ${req.session.username},\n\nYour OnTime Super Admin email settings are working properly! You will receive 6-digit verification codes at this address when signing in.\n\n— OnTime`,
      html: `<p>Hi <strong>${escapeHtml(req.session.username)}</strong>,</p><p>Your <strong>OnTime Super Admin</strong> email settings are working properly! You will receive 6-digit verification codes at this address when signing in.</p>`,
    });
    setFlashToast(req, 'success', `Test email sent to ${to}.`);
    return res.redirect('/admin/settings');
  } catch (err) {
    logger.error(`Send test email error: ${err.message}`);
    setFlashToast(req, 'error', `Test email failed: ${err.message}`);
    return res.redirect('/admin/settings');
  }
});

// Create subscription fee
router.post('/settings/subscription-fees', requireSuperAdmin, async (req, res) => {
  try {
    const { name, durationDays, price, description } = req.body;
    await subscriptionFeeModel.create({
      name,
      durationDays: parseInt(durationDays),
      price: parseFloat(price),
      description
    });
    setFlashToast(req, 'success', `Subscription plan "${name}" created.`);
    res.redirect('/admin/settings');
  } catch (err) {
    logger.error(`Create subscription fee error: ${err.message}`);
    setFlashToast(req, 'error', err.message || 'Error creating subscription plan.');
    res.redirect('/admin/settings');
  }
});

// Update subscription fee
router.post('/settings/subscription-fees/:id/update', requireSuperAdmin, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    const { name, durationDays, price, description } = req.body;
    await subscriptionFeeModel.update(id, {
      name,
      durationDays: parseInt(durationDays),
      price: parseFloat(price),
      description
    });
    setFlashToast(req, 'success', `Subscription plan "${name}" updated.`);
    res.redirect('/admin/settings');
  } catch (err) {
    logger.error(`Update subscription fee error: ${err.message}`);
    setFlashToast(req, 'error', err.message || 'Error updating subscription plan.');
    res.redirect('/admin/settings');
  }
});

// Delete subscription fee
router.post('/settings/subscription-fees/:id/delete', requireSuperAdmin, async (req, res) => {
  try {
    const id = parseInt(req.params.id);
    await subscriptionFeeModel.remove(id);
    setFlashToast(req, 'success', 'Subscription plan deleted.');
    res.redirect('/admin/settings');
  } catch (err) {
    logger.error(`Delete subscription fee error: ${err.message}`);
    setFlashToast(req, 'error', err.message || 'Error deleting subscription plan.');
    res.redirect('/admin/settings');
  }
});

// Update trial period
router.post('/settings/trial-period', requireSuperAdmin, async (req, res) => {
  try {
    const { days } = req.body;
    const daysNum = parseInt(days, 10);
    
    if (isNaN(daysNum) || daysNum < 1) {
      return renderSettingsPage(req, res, { error: 'Trial period must be at least 1 day' });
    }
    
    await systemSettingsModel.setTrialPeriodDays(daysNum);
    setFlashToast(req, 'success', `Trial period updated to ${daysNum} ${daysNum === 1 ? 'day' : 'days'}.`);
    res.redirect('/admin/settings');
  } catch (err) {
    logger.error(`Update trial period error: ${err.message}`);
    setFlashToast(req, 'error', err.message || 'Error updating trial period.');
    res.redirect('/admin/settings');
  }
});

// Update rescheduling limit
router.post('/settings/reschedule-limit', requireSuperAdmin, async (req, res) => {
  try {
    const { maxReschedules } = req.body;
    const limitNum = parseInt(maxReschedules, 10);

    if (isNaN(limitNum) || limitNum < 0 || limitNum > 50) {
      return renderSettingsPage(req, res, { error: 'Reschedule limit must be a number between 0 and 50' });
    }

    await systemSettingsModel.setMaxReschedules(limitNum);
    setFlashToast(
      req,
      'success',
      limitNum === 0
        ? 'Rescheduling disabled (limit set to 0).'
        : `Rescheduling limit updated to ${limitNum} per appointment.`
    );
    res.redirect('/admin/settings');
  } catch (err) {
    logger.error(`Update reschedule limit error: ${err.message}`);
    setFlashToast(req, 'error', err.message || 'Error updating reschedule limit.');
    res.redirect('/admin/settings');
  }
});

// Create service provider type
router.post('/settings/service-provider-types', requireSuperAdmin, async (req, res) => {
  try {
    await serviceProviderTypeModel.create({
      name: req.body.name,
      behavior: req.body.behavior,
      isActive: req.body.isActive === 'true' || req.body.isActive === true,
      sortOrder: req.body.sortOrder,
    });
    setFlashToast(req, 'success', `Provider type "${req.body.name}" added.`);
    res.redirect('/admin/settings');
  } catch (err) {
    logger.error(`Create service provider type error: ${err.message}`);
    return renderSettingsPage(req, res, { error: err.message || 'Error creating service provider type' });
  }
});

// Update service provider type
router.post('/settings/service-provider-types/:id/update', requireSuperAdmin, async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    await serviceProviderTypeModel.update(id, {
      name: req.body.name,
      behavior: req.body.behavior,
      isActive: req.body.isActive === 'true' || req.body.isActive === true,
      sortOrder: req.body.sortOrder,
    });
    setFlashToast(req, 'success', `Provider type "${req.body.name}" updated.`);
    res.redirect('/admin/settings');
  } catch (err) {
    logger.error(`Update service provider type error: ${err.message}`);
    return renderSettingsPage(req, res, { error: err.message || 'Error updating service provider type' });
  }
});

// Delete service provider type
router.post('/settings/service-provider-types/:id/delete', requireSuperAdmin, async (req, res) => {
  try {
    const id = parseInt(req.params.id, 10);
    await serviceProviderTypeModel.remove(id);
    setFlashToast(req, 'success', 'Provider type deleted.');
    res.redirect('/admin/settings');
  } catch (err) {
    logger.error(`Delete service provider type error: ${err.message}`);
    return renderSettingsPage(req, res, { error: err.message || 'Error deleting service provider type' });
  }
});

// Salon detail page (protected)
router.get('/salon/:id', requireSuperAdmin, async (req, res) => {
  try {
    const salonId = parseInt(req.params.id, 10);
    const salon = await getSalonDetails(salonId);
    if (!salon) {
      return res.status(404).send('Salon not found');
    }
    salon.serviceProviderTypes = await serviceProviderTypeModel.getAll().catch(() => []);
    salon.currentServiceProviderType = salon.service_provider_type_id
      ? await serviceProviderTypeModel.findById(salon.service_provider_type_id).catch(() => null)
      : null;
    res.send(getSalonDetailPage(salon));
  } catch (err) {
    logger.error(`Salon detail error: ${err.message}`);
    res.status(500).send('Error loading salon details');
  }
});

// Activate salon (protected)
router.post('/salon/:id/activate', requireSuperAdmin, async (req, res) => {
  const salonId = parseInt(req.params.id, 10);
  try {
    await tenantModel.activateTenant(salonId);
    setFlashToast(req, 'success', 'Salon activated successfully.');
    res.redirect(`/admin/salon/${salonId}`);
  } catch (err) {
    logger.error(`Activate salon error: ${err.message}`);
    setFlashToast(req, 'error', err.message || 'Error activating salon.');
    res.redirect(`/admin/salon/${salonId}`);
  }
});

// Deactivate salon (protected)
router.post('/salon/:id/deactivate', requireSuperAdmin, async (req, res) => {
  const salonId = parseInt(req.params.id, 10);
  try {
    await tenantModel.deactivateTenant(salonId);
    setFlashToast(req, 'success', 'Salon deactivated.');
    res.redirect(`/admin/salon/${salonId}`);
  } catch (err) {
    logger.error(`Deactivate salon error: ${err.message}`);
    setFlashToast(req, 'error', err.message || 'Error deactivating salon.');
    res.redirect(`/admin/salon/${salonId}`);
  }
});

// Extend trial (protected)
router.post('/salon/:id/extend-trial', requireSuperAdmin, async (req, res) => {
  const salonId = parseInt(req.params.id, 10);
  try {
    const days = parseInt(req.body.days, 10) || 14;
    await tenantModel.extendTrial(salonId, days);
    setFlashToast(req, 'success', `Trial extended by ${days} days.`);
    res.redirect(`/admin/salon/${salonId}`);
  } catch (err) {
    logger.error(`Extend trial error: ${err.message}`);
    setFlashToast(req, 'error', err.message || 'Error extending trial.');
    res.redirect(`/admin/salon/${salonId}`);
  }
});

// Activate subscription (protected)
router.post('/salon/:id/activate-subscription', requireSuperAdmin, async (req, res) => {
  const salonId = parseInt(req.params.id, 10);
  try {
    const days = parseInt(req.body.days, 10) || 30;
    await tenantModel.activateSubscription(salonId, days);
    setFlashToast(req, 'success', `Subscription activated for ${days} days.`);
    res.redirect(`/admin/salon/${salonId}`);
  } catch (err) {
    logger.error(`Activate subscription error: ${err.message}`);
    setFlashToast(req, 'error', err.message || 'Error activating subscription.');
    res.redirect(`/admin/salon/${salonId}`);
  }
});

// Toggle customer reminders (protected)
router.post('/salon/:id/toggle-reminders', requireSuperAdmin, async (req, res) => {
  const salonId = parseInt(req.params.id, 10);
  try {
    const { sendCustomerReminders } = req.body;
    const enabled = sendCustomerReminders === 'true';
    await tenantModel.updateCustomerRemindersSetting(salonId, enabled);
    setFlashToast(req, 'success', `Customer reminders ${enabled ? 'enabled' : 'disabled'}.`);
    res.redirect(`/admin/salon/${salonId}`);
  } catch (err) {
    logger.error(`Toggle customer reminders error: ${err.message}`);
    setFlashToast(req, 'error', err.message || 'Error updating customer reminders.');
    res.redirect(`/admin/salon/${salonId}`);
  }
});

// Update salon service provider type (protected)
router.post('/salon/:id/service-provider-type', requireSuperAdmin, async (req, res) => {
  const salonId = parseInt(req.params.id, 10);
  try {
    const typeId = req.body.serviceProviderTypeId ? parseInt(req.body.serviceProviderTypeId, 10) : null;
    if (typeId) {
      const type = await serviceProviderTypeModel.findById(typeId);
      if (!type) {
        setFlashToast(req, 'error', 'Service provider type not found.');
        return res.redirect(`/admin/salon/${salonId}`);
      }
    }
    await tenantModel.updateServiceProviderType(salonId, typeId);
    setFlashToast(req, 'success', 'Service provider type updated.');
    res.redirect(`/admin/salon/${salonId}`);
  } catch (err) {
    logger.error(`Update service provider type error: ${err.message}`);
    setFlashToast(req, 'error', err.message || 'Error updating service provider type.');
    res.redirect(`/admin/salon/${salonId}`);
  }
});

// Mark a confirmed appointment as Done/Completed (protected)
router.post('/salon/:id/appointment/:apptId/complete', requireSuperAdmin, async (req, res) => {
  const salonId = parseInt(req.params.id, 10);
  const apptId = parseInt(req.params.apptId, 10);
  try {
    await appointmentModel.markCompleted(apptId, salonId);
    setFlashToast(req, 'success', `Appointment #${apptId} marked as completed.`);
    res.redirect(`/admin/salon/${salonId}`);
  } catch (err) {
    logger.error(`Mark appointment completed error: ${err.message}`);
    setFlashToast(req, 'error', err.message || 'Error updating appointment status.');
    res.redirect(`/admin/salon/${salonId}`);
  }
});

// Permanently delete a salon (protected + server-side name confirmation)
router.post('/salon/:id/delete', requireSuperAdmin, async (req, res) => {
  try {
    const salonId = parseInt(req.params.id, 10);
    if (!Number.isInteger(salonId) || salonId <= 0) {
      return res.status(400).send('Invalid salon ID');
    }

    const existing = await tenantModel.findById(salonId);
    if (!existing) {
      return res.status(404).send('Salon not found');
    }

    const confirmName = String(req.body.confirmName || '').trim();
    if (!confirmName || confirmName.toLowerCase() !== String(existing.name || '').trim().toLowerCase()) {
      return res.status(400).send('Confirmation failed: salon name did not match.');
    }

    const deleted = await tenantModel.deleteTenant(salonId);
    const deletedLabel = deleted ? deleted.name : existing.name;
    logger.warn(`Super admin "${req.session?.username || 'unknown'}" deleted salon #${salonId} (${existing.name})`);
    setFlashToast(req, 'success', `Salon "${deletedLabel}" permanently deleted.`);
    return res.redirect(`/admin/salons?deleted=${encodeURIComponent(deletedLabel)}`);
  } catch (err) {
    logger.error(`Delete salon error: ${err.message}`);
    return res.status(500).send('Error deleting salon');
  }
});

async function getOverviewStats() {
  const tenants = await tenantModel.getAll();
  let subscriptionFees = [];
  
  // Try to get subscription fees, but handle case where table doesn't exist yet
  try {
    subscriptionFees = await subscriptionFeeModel.getAll();
  } catch (err) {
    // Table likely doesn't exist yet, log warning and continue with empty array
    logger.warn(`Could not load subscription fees: ${err.message}`);
  }
  
  const now = new Date();
  const oneWeekFromNow = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
  
  let totalRevenue = 0;
  let activeSubscriptions = 0;
  let expiredSubscriptions = 0;
  let towardsExpiry = 0;
  
  for (const tenant of tenants) {
    const status = tenantModel.getSubscriptionStatus(tenant);
    
    if (tenant.subscription_status === 'active') {
      // Calculate revenue based on subscription duration and matching fee plan
      if (tenant.subscription_ends_at && tenant.created_at) {
        const subEnd = new Date(tenant.subscription_ends_at);
        // Find matching subscription fee plan
        const matchingFee = subscriptionFees.find(fee => {
          const expectedEnd = new Date(tenant.created_at);
          expectedEnd.setDate(expectedEnd.getDate() + fee.duration_days);
          return Math.abs(expectedEnd - subEnd) < 2 * 24 * 60 * 60 * 1000; // Within 2 days
        });
        if (matchingFee) {
          totalRevenue += parseFloat(matchingFee.price);
        }
      }
      
      if (status.valid) {
        activeSubscriptions++;
        // Check if subscription expires within 1 week
        if (tenant.subscription_ends_at && new Date(tenant.subscription_ends_at) <= oneWeekFromNow) {
          towardsExpiry++;
        }
      } else {
        expiredSubscriptions++;
      }
    } else if (tenant.subscription_status === 'trial') {
      if (!status.valid) {
        expiredSubscriptions++;
      } else if (tenant.trial_ends_at && new Date(tenant.trial_ends_at) <= oneWeekFromNow) {
        towardsExpiry++;
      }
    }
  }
  
  return {
    totalSalons: tenants.length,
    activeSubscriptions,
    expiredSubscriptions,
    towardsExpiry,
    totalRevenue: totalRevenue.toFixed(2)
  };
}

async function getSalonsByTab(tab) {
  const allSalons = await getAllSalonsWithStats();
  const now = new Date();
  const oneWeekFromNow = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);
  
  switch (tab) {
    case 'active':
      return allSalons.filter(s => s.statusInfo.valid);
    case 'expiring':
      return allSalons.filter(s => {
        if (!s.statusInfo.valid) return false;
        const endDate = s.subscriptionStatus === 'trial' 
          ? s.trialEndsAt 
          : s.subscriptionEndsAt;
        return endDate && new Date(endDate) <= oneWeekFromNow;
      });
    case 'expired':
      return allSalons.filter(s => !s.statusInfo.valid);
    default:
      return allSalons;
  }
}

async function getAllSalonsWithStats() {
  const tenants = await tenantModel.getAll();
  const salons = [];
  
  for (const tenant of tenants) {
    const appointments = await appointmentModel.findByTenant(tenant.id);
    const services = await serviceModel.findByTenant(tenant.id);
    const subscriptionStatus = tenantModel.getSubscriptionStatus(tenant);
    
    const now = new Date();
    const totalAppointments = appointments.length;
    const upcomingAppointments = appointments.filter((a) => {
      if (new Date(a.start_time) <= now) return false;
      if (a.status === 'confirmed' || a.status === 'pending_approval') return true;
      if (a.status === 'pending_payment' && (!a.payment_expires_at || new Date(a.payment_expires_at) > now)) return true;
      return false;
    }).length;
    const totalServices = services.length;
    
    salons.push({
      id: tenant.id,
      name: tenant.name,
      location: tenant.location,
      ownerPhone: tenant.owner_phone,
      bookingCode: tenant.booking_code,
      createdAt: tenant.created_at,
      workingHours: tenant.working_hours,
      isActive: tenant.is_active,
      subscriptionStatus: tenant.subscription_status,
      trialEndsAt: tenant.trial_ends_at,
      subscriptionEndsAt: tenant.subscription_ends_at,
      statusInfo: subscriptionStatus,
      totalAppointments,
      upcomingAppointments,
      totalServices,
    });
  }
  
  return salons;
}

async function getSalonDetails(salonId) {
  const tenant = await tenantModel.findById(salonId);
  if (!tenant) return null;
  
  const appointments = await appointmentModel.findByTenant(salonId);
  const services = await serviceModel.findByTenant(salonId);
  const subscriptionStatus = tenantModel.getSubscriptionStatus(tenant);
  
  // Sort appointments newest first so recent bookings show at the top
  appointments.sort((a, b) => new Date(b.start_time) - new Date(a.start_time));
  
  return {
    ...tenant,
    appointments,
    services,
    totalAppointments: appointments.length,
    statusInfo: subscriptionStatus,
  };
}

function getLoginPage(error = '') {
  return `
<!DOCTYPE html>
<html>
<head>
  <title>OnTime Super Admin - Login</title>
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, sans-serif;
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
    }
    .login-container {
      background: white;
      padding: 40px;
      border-radius: 16px;
      box-shadow: 0 20px 60px rgba(0,0,0,0.3);
      width: 100%;
      max-width: 400px;
    }
    h1 {
      color: #333;
      margin-bottom: 8px;
      font-size: 24px;
    }
    .subtitle {
      color: #666;
      margin-bottom: 30px;
      font-size: 14px;
    }
    .form-group {
      margin-bottom: 20px;
      position: relative;
    }
    label {
      display: block;
      margin-bottom: 8px;
      color: #555;
      font-weight: 500;
      font-size: 14px;
    }
    .input-wrapper {
      position: relative;
    }
    input {
      width: 100%;
      padding: 12px 16px;
      border: 2px solid #e0e0e0;
      border-radius: 8px;
      font-size: 16px;
      transition: all 0.3s;
    }
    input:focus {
      outline: none;
      border-color: #667eea;
      box-shadow: 0 0 0 4px rgba(102, 126, 234, 0.1);
    }
    input.invalid {
      border-color: #ef4444;
    }
    input.valid {
      border-color: #10b981;
    }
    .toggle-password {
      position: absolute;
      right: 12px;
      top: 50%;
      transform: translateY(-50%);
      cursor: pointer;
      color: #94a3b8;
      font-size: 18px;
      padding: 4px;
      transition: color 0.2s;
    }
    .toggle-password:hover {
      color: #667eea;
    }
    .validation-msg {
      font-size: 12px;
      margin-top: 4px;
      color: #ef4444;
      display: none;
    }
    button {
      width: 100%;
      padding: 14px;
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      color: white;
      border: none;
      border-radius: 8px;
      font-size: 16px;
      font-weight: 600;
      cursor: pointer;
      transition: all 0.3s;
      margin-top: 10px;
    }
    button:hover {
      transform: translateY(-2px);
      box-shadow: 0 8px 20px rgba(102, 126, 234, 0.4);
    }
    button:disabled {
      background: #ccc;
      cursor: not-allowed;
      transform: none;
      box-shadow: none;
    }
    .error {
      background: #fee;
      color: #c33;
      padding: 12px;
      border-radius: 8px;
      margin-bottom: 20px;
      font-size: 14px;
    }
    .logo {
      text-align: center;
      margin-bottom: 24px;
    }
    .logo-icon {
      font-size: 48px;
    }
  </style>
</head>
<body>
  <div class="login-container">
    <div class="logo">
      <div class="logo-icon">💇‍♀️</div>
    </div>
    <h1>OnTime Super Admin</h1>
    <p class="subtitle">Salon Management Dashboard</p>
    ${error ? `<div class="error">${error}</div>` : ''}
    <form method="POST" action="/admin/login" id="loginForm">
      <div class="form-group">
        <label for="username">Email or Username</label>
        <div class="input-wrapper">
          <input type="text" id="username" name="identifier" placeholder="admin@example.com or username" required autofocus>
        </div>
        <div id="username-msg" class="validation-msg">Please enter your email or username</div>
      </div>
      <div class="form-group">
        <label for="password">Password</label>
        <div class="input-wrapper">
          <input type="password" id="password" name="password" required>
          <span class="toggle-password" id="togglePassword">👁️</span>
        </div>
        <div id="password-msg" class="validation-msg">Please enter your password</div>
      </div>
      <button type="submit" id="submitBtn">Sign In</button>
    </form>
  </div>

  <script>
    const loginForm = document.getElementById('loginForm');
    const usernameInput = document.getElementById('username');
    const passwordInput = document.getElementById('password');
    const togglePassword = document.getElementById('togglePassword');
    const submitBtn = document.getElementById('submitBtn');

    // Toggle Password Visibility
    togglePassword.addEventListener('click', () => {
      const type = passwordInput.getAttribute('type') === 'password' ? 'text' : 'password';
      passwordInput.setAttribute('type', type);
      togglePassword.textContent = type === 'password' ? '👁️' : '🙈';
    });

    // Real-time Validation
    function validateField(input, msgId) {
      const msg = document.getElementById(msgId);
      if (input.value.trim() === '') {
        input.classList.add('invalid');
        input.classList.remove('valid');
        msg.style.display = 'block';
        return false;
      } else {
        input.classList.remove('invalid');
        input.classList.add('valid');
        msg.style.display = 'none';
        return true;
      }
    }

    function checkForm() {
      const isUsernameValid = usernameInput.value.trim() !== '';
      const isPasswordValid = passwordInput.value.trim() !== '';
      submitBtn.disabled = !(isUsernameValid && isPasswordValid);
    }

    usernameInput.addEventListener('input', () => {
      validateField(usernameInput, 'username-msg');
      checkForm();
    });

    passwordInput.addEventListener('input', () => {
      validateField(passwordInput, 'password-msg');
      checkForm();
    });

    // Initial check
    checkForm();
  </script>
</body>
</html>`;
}

function getVerifyOtpPage({ maskedEmail = '', error = '' } = {}) {
  return `
<!DOCTYPE html>
<html>
<head>
  <title>OnTime Super Admin - Verify Login Code</title>
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, sans-serif;
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      min-height: 100vh;
      display: flex;
      align-items: center;
      justify-content: center;
      padding: 20px;
    }
    .login-container {
      background: white;
      padding: 40px;
      border-radius: 16px;
      box-shadow: 0 20px 60px rgba(0,0,0,0.3);
      width: 100%;
      max-width: 420px;
    }
    h1 { color: #333; margin-bottom: 8px; font-size: 24px; text-align: center; }
    .subtitle { color: #666; text-align: center; margin-bottom: 24px; font-size: 14px; line-height: 1.5; }
    .form-group { margin-bottom: 20px; }
    label { display: block; margin-bottom: 8px; color: #444; font-weight: 500; font-size: 14px; }
    input[type="text"] {
      width: 100%;
      padding: 14px;
      border: 2px solid #e1e5e9;
      border-radius: 8px;
      font-size: 24px;
      font-weight: 700;
      letter-spacing: 8px;
      text-align: center;
      transition: border-color 0.2s;
    }
    input[type="text"]:focus { outline: none; border-color: #667eea; }
    .btn-primary {
      width: 100%;
      padding: 14px;
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      color: white;
      border: none;
      border-radius: 8px;
      font-size: 16px;
      font-weight: 600;
      cursor: pointer;
    }
    .btn-secondary {
      width: 100%;
      padding: 10px;
      background: #f1f5f9;
      color: #334155;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      font-size: 14px;
      font-weight: 500;
      cursor: pointer;
      margin-top: 12px;
    }
    .error {
      background: #fee2e2;
      color: #b91c1c;
      padding: 12px;
      border-radius: 8px;
      margin-bottom: 20px;
      font-size: 14px;
    }
    .logo { text-align: center; margin-bottom: 16px; font-size: 44px; }
    .back-link { display: block; text-align: center; margin-top: 16px; color: #667eea; text-decoration: none; font-size: 13px; }
  </style>
</head>
<body>
  <div class="login-container">
    <div class="logo">🔐</div>
    <h1>Check Your Email</h1>
    <p class="subtitle">We sent a 6-digit verification code to <strong>${escapeHtml(maskedEmail)}</strong>. Enter it below to finish signing in (expires in 10 minutes).</p>
    ${error ? `<div class="error">${escapeHtml(error)}</div>` : ''}
    <form method="POST" action="/admin/login/verify" id="verifyOtpForm">
      <div class="form-group">
        <label for="otpCode">Verification Code</label>
        <input type="text" id="otpCode" name="code" inputmode="numeric" pattern="[0-9]{6}" maxlength="6" placeholder="000000" required autofocus autocomplete="one-time-code">
      </div>
      <button type="submit" class="btn-primary">Verify &amp; Sign In</button>
    </form>
    <form method="POST" action="/admin/login/resend-otp">
      <button type="submit" class="btn-secondary">Resend Verification Code</button>
    </form>
    <a href="/admin/login" class="back-link">&larr; Back to Sign In</a>
  </div>
</body>
</html>`;
}

function getOverviewPage(stats, username) {
  return `
<!DOCTYPE html>
<html>
<head>
  <title>OnTime Super Admin - Overview</title>
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, sans-serif;
      background: #f5f7fa;
      min-height: 100vh;
    }
    .header {
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      color: white;
      padding: 20px 40px;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .header h1 {
      font-size: 24px;
      display: flex;
      align-items: center;
      gap: 12px;
    }
    .nav {
      display: flex;
      gap: 8px;
    }
    .nav a {
      color: white;
      text-decoration: none;
      padding: 8px 16px;
      border-radius: 6px;
      font-size: 14px;
      opacity: 0.8;
      transition: all 0.3s;
    }
    .nav a:hover, .nav a.active {
      opacity: 1;
      background: rgba(255,255,255,0.2);
    }
    .logout-btn {
      background: rgba(255,255,255,0.2);
      color: white;
      border: 1px solid rgba(255,255,255,0.3);
      padding: 8px 16px;
      border-radius: 6px;
      text-decoration: none;
      font-size: 14px;
      transition: background 0.3s;
    }
    .logout-btn:hover {
      background: rgba(255,255,255,0.3);
    }
    .container {
      max-width: 1400px;
      margin: 0 auto;
      padding: 30px 40px;
    }
    .welcome {
      margin-bottom: 30px;
    }
    .welcome h2 {
      font-size: 28px;
      color: #333;
      margin-bottom: 8px;
    }
    .welcome p {
      color: #64748b;
    }
    .stats-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(280px, 1fr));
      gap: 24px;
      margin-bottom: 40px;
    }
    .stat-card {
      background: white;
      padding: 28px;
      border-radius: 16px;
      box-shadow: 0 2px 12px rgba(0,0,0,0.08);
      transition: transform 0.2s, box-shadow 0.2s;
    }
    .stat-card:hover {
      transform: translateY(-4px);
      box-shadow: 0 8px 24px rgba(0,0,0,0.12);
    }
    .stat-card h3 {
      color: #64748b;
      font-size: 14px;
      font-weight: 500;
      margin-bottom: 12px;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .stat-value {
      font-size: 42px;
      font-weight: 700;
      color: #333;
    }
    .stat-card.primary { border-top: 4px solid #667eea; }
    .stat-card.success { border-top: 4px solid #10b981; }
    .stat-card.warning { border-top: 4px solid #f59e0b; }
    .stat-card.danger { border-top: 4px solid #ef4444; }
    .stat-card.revenue { border-top: 4px solid #8b5cf6; }
    .section {
      background: white;
      border-radius: 16px;
      box-shadow: 0 2px 12px rgba(0,0,0,0.08);
      padding: 30px;
    }
    .section h3 {
      font-size: 20px;
      color: #333;
      margin-bottom: 20px;
    }
    .quick-links {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
      gap: 16px;
    }
    .quick-link {
      display: flex;
      align-items: center;
      gap: 12px;
      padding: 20px;
      background: #f8fafc;
      border-radius: 12px;
      text-decoration: none;
      color: #334155;
      transition: all 0.2s;
    }
    .quick-link:hover {
      background: #e0e7ff;
      color: #4338ca;
    }
    .quick-link-icon {
      font-size: 24px;
    }
    .quick-link-text {
      font-weight: 500;
    }
    @media (max-width: 768px) {
      .header { 
        padding: 16px 20px;
        flex-wrap: wrap;
        gap: 12px;
      }
      .nav {
        order: 3;
        width: 100%;
        justify-content: center;
      }
      .container { padding: 20px; }
      .stats-grid { grid-template-columns: 1fr; }
      .welcome h2 { font-size: 24px; }
    }
  </style>
</head>
<body>
  <div class="header">
    <h1>💇‍♀️ OnTime Super Admin</h1>
    <div class="nav">
      <a href="/admin/overview" class="active">Overview</a>
      <a href="/admin/salons">Salons</a>
      <a href="/admin/subscriptions">Subscriptions</a>
      <a href="/admin/settings">Settings</a>
      ${process.env.NODE_ENV !== 'production' ? '<a href="/simulator" target="_blank">Simulator</a>' : ''}
    </div>
    <a href="/admin/logout" class="logout-btn">Logout</a>
  </div>
  
  <div class="container">
    <div class="welcome">
      <h2>Welcome back, ${escapeHtml(username)}! 👋</h2>
      <p>Here's what's happening across all salons</p>
    </div>
    
    <div class="stats-grid">
      <div class="stat-card primary">
        <h3>🏪 Total Salons</h3>
        <div class="stat-value">${stats.totalSalons}</div>
      </div>
      <div class="stat-card success">
        <h3>✅ Active Subscriptions</h3>
        <div class="stat-value">${stats.activeSubscriptions}</div>
      </div>
      <div class="stat-card danger">
        <h3>❌ Expired Subscriptions</h3>
        <div class="stat-value">${stats.expiredSubscriptions}</div>
      </div>
      <div class="stat-card warning">
        <h3>⏰ Towards Expiry (7 days)</h3>
        <div class="stat-value">${stats.towardsExpiry}</div>
      </div>
      <div class="stat-card revenue">
        <h3>💰 Total Revenue</h3>
        <div class="stat-value">$${stats.totalRevenue}</div>
      </div>
    </div>
    
    <div class="section">
      <h3>Quick Actions</h3>
      <div class="quick-links">
        <a href="/admin/subscriptions" class="quick-link">
          <span class="quick-link-icon">🏪</span>
          <span class="quick-link-text">View All Salons</span>
        </a>
        <a href="/admin/subscriptions?tab=expiring" class="quick-link">
          <span class="quick-link-icon">⏰</span>
          <span class="quick-link-text">Expiring Soon</span>
        </a>
        <a href="/admin/subscriptions?tab=expired" class="quick-link">
          <span class="quick-link-icon">⚠️</span>
          <span class="quick-link-text">Expired Accounts</span>
        </a>
        <a href="/admin/settings" class="quick-link">
          <span class="quick-link-icon">⚙️</span>
          <span class="quick-link-text">Manage Settings</span>
        </a>
        <a href="/qr" class="quick-link">
          <span class="quick-link-icon">📱</span>
          <span class="quick-link-text">WhatsApp QR Pairing</span>
        </a>
      </div>
    </div>
  </div>
</body>
</html>`;
}

function getDashboardPage(salons) {
  const totalSalons = salons.length;
  const totalAppointments = salons.reduce((sum, s) => sum + s.totalAppointments, 0);
  const totalServices = salons.reduce((sum, s) => sum + s.totalServices, 0);
  
  const salonRows = salons.map(salon => {
    const statusClass = salon.statusInfo.valid ? 'badge-green' : 'badge-red';
    const statusText = salon.isActive === false ? 'Deactivated' : 
                       salon.statusInfo.valid ? 'Active' : 'Expired';
    return `
    <tr onclick="window.location='/admin/salon/${salon.id}'" style="cursor: pointer;">
      <td><strong>${escapeHtml(salon.name)}</strong><br><span class="badge ${statusClass}">${statusText}</span></td>
      <td>${escapeHtml(salon.location || 'N/A')}</td>
      <td>${salon.ownerPhone}</td>
      <td><span class="badge">${salon.totalAppointments}</span></td>
      <td><span class="badge badge-green">${salon.upcomingAppointments}</span></td>
      <td>${salon.totalServices}</td>
      <td><span class="code">${salon.bookingCode}</span></td>
      <td>${formatDate(salon.createdAt)}</td>
    </tr>
  `}).join('');
  
  return `
<!DOCTYPE html>
<html>
<head>
  <title>OnTime Super Admin - Dashboard</title>
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, sans-serif;
      background: #f5f7fa;
      min-height: 100vh;
    }
    .header {
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      color: white;
      padding: 20px 40px;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .header h1 {
      font-size: 24px;
      display: flex;
      align-items: center;
      gap: 12px;
    }
    .logout-btn {
      background: rgba(255,255,255,0.2);
      color: white;
      border: 1px solid rgba(255,255,255,0.3);
      padding: 8px 16px;
      border-radius: 6px;
      text-decoration: none;
      font-size: 14px;
      transition: background 0.3s;
    }
    .logout-btn:hover {
      background: rgba(255,255,255,0.3);
    }
    .container {
      max-width: 1400px;
      margin: 0 auto;
      padding: 30px 40px;
    }
    .stats-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(250px, 1fr));
      gap: 20px;
      margin-bottom: 30px;
    }
    .stat-card {
      background: white;
      padding: 24px;
      border-radius: 12px;
      box-shadow: 0 2px 8px rgba(0,0,0,0.08);
    }
    .stat-card h3 {
      color: #666;
      font-size: 14px;
      font-weight: 500;
      margin-bottom: 8px;
      text-transform: uppercase;
      letter-spacing: 0.5px;
    }
    .stat-value {
      font-size: 36px;
      font-weight: 700;
      color: #333;
    }
    .stat-card.primary { border-left: 4px solid #667eea; }
    .stat-card.success { border-left: 4px solid #48bb78; }
    .stat-card.info { border-left: 4px solid #4299e1; }
    .section {
      background: white;
      border-radius: 12px;
      box-shadow: 0 2px 8px rgba(0,0,0,0.08);
      overflow: hidden;
    }
    .section-header {
      padding: 20px 24px;
      border-bottom: 1px solid #e2e8f0;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .section-header h2 {
      font-size: 18px;
      color: #333;
    }
    table {
      width: 100%;
      border-collapse: collapse;
    }
    th {
      background: #f8fafc;
      padding: 12px 16px;
      text-align: left;
      font-size: 12px;
      font-weight: 600;
      color: #64748b;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      border-bottom: 1px solid #e2e8f0;
    }
    td {
      padding: 16px;
      border-bottom: 1px solid #e2e8f0;
      font-size: 14px;
      color: #334155;
    }
    tr:hover {
      background: #f8fafc;
    }
    .badge {
      display: inline-block;
      padding: 4px 10px;
      background: #e0e7ff;
      color: #4338ca;
      border-radius: 20px;
      font-size: 12px;
      font-weight: 600;
      min-width: 28px;
      text-align: center;
    }
    .badge-green {
      background: #d1fae5;
      color: #047857;
    }
    .badge-red {
      background: #fee2e2;
      color: #dc2626;
    }
    .badge-orange {
      background: #fef3c7;
      color: #d97706;
    }
    .code {
      font-family: 'Courier New', monospace;
      background: #f1f5f9;
      padding: 4px 8px;
      border-radius: 4px;
      font-size: 12px;
      color: #64748b;
    }
    .empty-state {
      text-align: center;
      padding: 60px 20px;
      color: #64748b;
    }
    .empty-state-icon {
      font-size: 48px;
      margin-bottom: 16px;
    }
    @media (max-width: 768px) {
      .header { padding: 16px 20px; }
      .container { padding: 20px; }
      .stats-grid { grid-template-columns: 1fr; }
      table { font-size: 12px; }
      th, td { padding: 10px 12px; }
      td:nth-child(3), th:nth-child(3),
      td:nth-child(7), th:nth-child(7),
      td:nth-child(8), th:nth-child(8) { display: none; }
    }
  </style>
</head>
<body>
  <div class="header">
    <h1>💇‍♀️ OnTime Super Admin</h1>
    <a href="/admin/logout" class="logout-btn">Logout</a>
  </div>
  
  <div class="container">
    <div class="stats-grid">
      <div class="stat-card primary">
        <h3>Total Salons</h3>
        <div class="stat-value">${totalSalons}</div>
      </div>
      <div class="stat-card success">
        <h3>Total Appointments</h3>
        <div class="stat-value">${totalAppointments}</div>
      </div>
      <div class="stat-card info">
        <h3>Total Services</h3>
        <div class="stat-value">${totalServices}</div>
      </div>
    </div>
    
    <div class="section">
      <div class="section-header">
        <h2>All Salons</h2>
        <span style="color: #64748b; font-size: 14px;">Click a row to view details</span>
      </div>
      ${salons.length > 0 ? `
      <table>
        <thead>
          <tr>
            <th>Salon Name</th>
            <th>Location</th>
            <th>Owner Phone</th>
            <th>Appointments</th>
            <th>Upcoming</th>
            <th>Services</th>
            <th>Booking Code</th>
            <th>Created</th>
          </tr>
        </thead>
        <tbody>
          ${salonRows}
        </tbody>
      </table>
      ` : `
      <div class="empty-state">
        <div class="empty-state-icon">🏪</div>
        <h3>No salons registered yet</h3>
        <p>Salons will appear here once they register via WhatsApp.</p>
      </div>
      `}
    </div>
  </div>
</body>
</html>`;
}

function classifyAppointmentLifecycle(a, now) {
  const startTime = new Date(a.start_time);
  const endTime = a.end_time ? new Date(a.end_time) : startTime;
  const depositAmt = Number(a.deposit_amount || 0);
  const depositTag = depositAmt > 0 ? `$${depositAmt.toFixed(2)}` : '';
  const isHoldExpired =
    a.status === 'pending_payment' &&
    a.payment_expires_at &&
    new Date(a.payment_expires_at) <= now;

  if (a.status === 'expired' || isHoldExpired) {
    return {
      key: 'expired',
      badgesHtml: '<span class="badge badge-gray">Expired</span>',
      detailsHtml: escapeHtml(a.cancellation_reason || 'Unpaid hold expired (no POP uploaded)'),
      canMarkDone: false,
    };
  }

  if (a.status === 'cancelled') {
    const who = a.cancelled_by === 'client'
      ? 'By Client'
      : a.cancelled_by === 'salon'
        ? 'By Salon'
        : a.cancelled_by === 'admin'
          ? 'By Admin'
          : '';
    const reason = a.cancellation_reason || a.rejection_reason || 'No reason provided';
    const prefix = who ? `<strong>${who}:</strong> ` : '';
    return {
      key: 'cancelled',
      badgesHtml: '<span class="badge badge-red">Cancelled</span>',
      detailsHtml: `${prefix}${escapeHtml(reason)}`,
      canMarkDone: false,
    };
  }

  if (a.status === 'pending_payment') {
    let holdNote = 'Awaiting Proof of Payment';
    if (a.payment_expires_at) {
      const hExp = toHarareTime(a.payment_expires_at);
      holdNote = `Awaiting POP (hold until ${formatTime(hExp)})`;
    }
    return {
      key: 'reserved',
      badgesHtml: '<span class="badge badge-amber">Reserved</span>',
      detailsHtml: `${depositTag ? `<strong>Deposit ${depositTag}</strong> · ` : ''}${escapeHtml(holdNote)}`,
      canMarkDone: false,
    };
  }

  if (a.status === 'pending_approval') {
    const popNote = a.pop_reference ? `POP: ${a.pop_reference.substring(0, 80)}` : 'POP uploaded — awaiting owner approval';
    return {
      key: 'pop_review',
      badgesHtml: '<span class="badge badge-amber">Reserved</span> <span class="badge badge-blue">POP Review</span>',
      detailsHtml: `${depositTag ? `<strong>Deposit ${depositTag}</strong> · ` : ''}${escapeHtml(popNote)}`,
      canMarkDone: false,
    };
  }

  if (a.status === 'completed' || (a.status === 'confirmed' && endTime <= now)) {
    const paidBadge = a.payment_verified_at ? ' <span class="badge badge-teal">Payment Approved</span>' : '';
    const note = a.status === 'completed'
      ? 'Attended (marked done)'
      : 'Completed (appointment time passed)';
    return {
      key: 'done',
      badgesHtml: `<span class="badge badge-purple">Done</span>${paidBadge}`,
      detailsHtml: `${depositTag && a.payment_verified_at ? `<strong>Deposit ${depositTag}</strong> · ` : ''}${note}`,
      canMarkDone: false,
    };
  }

  // Confirmed and upcoming
  if (a.payment_verified_at) {
    return {
      key: 'payment_approved',
      badgesHtml: '<span class="badge badge-teal">Payment Approved</span> <span class="badge badge-green">Upcoming</span>',
      detailsHtml: depositTag ? `<strong>Deposit ${depositTag} verified</strong>` : 'Deposit verified',
      canMarkDone: true,
    };
  }

  return {
    key: 'upcoming',
    badgesHtml: '<span class="badge badge-green">Upcoming</span>',
    detailsHtml: 'Confirmed (no deposit required)',
    canMarkDone: true,
  };
}

function getSalonDetailPage(salon) {
  const now = new Date();
  const statusCounts = {
    all: salon.appointments.length,
    reserved: 0,
    pop_review: 0,
    payment_approved: 0,
    upcoming: 0,
    done: 0,
    cancelled: 0,
    expired: 0,
  };

  const appointmentRows = salon.appointments.map(a => {
    const hTime = toHarareTime(a.start_time);
    const dateStr = hTime.toISOString().split('T')[0];
    const timeStr = formatTime(hTime);
    const info = classifyAppointmentLifecycle(a, now);
    if (statusCounts[info.key] !== undefined) {
      statusCounts[info.key]++;
    }
    const actionHtml = info.canMarkDone
      ? `<form method="POST" action="/admin/salon/${salon.id}/appointment/${a.id}/complete" style="display:inline;"><button type="submit" class="btn-mini-done">Mark Done</button></form>`
      : '<span style="color:#94a3b8;font-size:12px;">—</span>';
    return `
    <tr class="appt-row" data-status="${info.key}">
      <td><strong>#${a.id}</strong></td>
      <td>${escapeHtml(a.client_name)}</td>
      <td>${escapeHtml(a.client_phone)}</td>
      <td>${escapeHtml(a.service_name || 'Service')}</td>
      <td>${formatDateLong(dateStr)}</td>
      <td>${timeStr}</td>
      <td><div class="status-stack">${info.badgesHtml}</div></td>
      <td class="reason-cell">${info.detailsHtml}</td>
      <td>${actionHtml}</td>
    </tr>
  `}).join('');
  
  const serviceRows = salon.services.map(s => `
    <tr>
      <td>${escapeHtml(s.name)}</td>
      <td>${s.duration_minutes} min</td>
      <td>$${s.price}</td>
    </tr>
  `).join('');
  
  const workingHours = Object.entries(salon.working_hours || {})
    .map(([day, hours]) => `<span class="tag">${day}: ${hours}</span>`)
    .join('');
  
  // Subscription status display
  const statusInfo = salon.statusInfo;
  const statusClass = statusInfo.valid ? 'badge-green' : 'badge-red';
  const statusText = salon.is_active === false ? 'Deactivated' : 
                     statusInfo.valid ? 'Active' : 'Expired';
  
  const trialEndDate = salon.trial_ends_at ? new Date(salon.trial_ends_at).toLocaleDateString() : 'N/A';
  const subEndDate = salon.subscription_ends_at ? new Date(salon.subscription_ends_at).toLocaleDateString() : 'N/A';
  
  // Management buttons
  const isActive = salon.is_active !== false;
  const providerTypeOptions = (salon.serviceProviderTypes || [])
    .filter((type) => type.is_active || type.id === salon.service_provider_type_id)
    .map((type) => `<option value="${type.id}" ${type.id === salon.service_provider_type_id ? 'selected' : ''}>${escapeHtml(type.name)}${type.is_active ? '' : ' (inactive)'}</option>`)
    .join('');
  const toggleButton = isActive 
    ? `<form method="POST" action="/admin/salon/${salon.id}/deactivate" style="display:inline;"><button type="submit" class="btn btn-danger">Deactivate Account</button></form>`
    : `<form method="POST" action="/admin/salon/${salon.id}/activate" style="display:inline;"><button type="submit" class="btn btn-success">Activate Account</button></form>`;
  
  return `
<!DOCTYPE html>
<html>
<head>
  <title>OnTime Super Admin - ${escapeHtml(salon.name)}</title>
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <link href="https://fonts.googleapis.com/css2?family=Outfit:wght@300;400;500;600;700&family=Plus+Jakarta+Sans:wght@400;500;600;700&display=swap" rel="stylesheet">
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: 'Plus Jakarta Sans', -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif;
      background: #f8fafc;
      min-height: 100vh;
      color: #0f172a;
    }
    h1, h2, h3, h4, h5, h6 { font-family: 'Outfit', sans-serif; }
    .header {
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      color: white;
      padding: 20px 40px;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .header h1 {
      font-size: 20px;
      display: flex;
      align-items: center;
      gap: 12px;
    }
    .back-btn {
      background: rgba(255,255,255,0.2);
      color: white;
      border: 1px solid rgba(255,255,255,0.3);
      padding: 8px 16px;
      border-radius: 6px;
      text-decoration: none;
      font-size: 14px;
      transition: background 0.3s;
    }
    .back-btn:hover {
      background: rgba(255,255,255,0.3);
    }
    .container {
      max-width: 1200px;
      margin: 0 auto;
      padding: 30px 40px;
    }
    .salon-header {
      background: white;
      border-radius: 12px;
      padding: 30px;
      margin-bottom: 30px;
      box-shadow: 0 2px 8px rgba(0,0,0,0.08);
    }
    .salon-header h2 {
      font-size: 28px;
      margin-bottom: 12px;
      color: #333;
    }
    .salon-meta {
      display: flex;
      flex-wrap: wrap;
      gap: 20px;
      color: #64748b;
      font-size: 14px;
      margin-bottom: 16px;
    }
    .salon-meta span {
      display: flex;
      align-items: center;
      gap: 6px;
    }
    .status-badge {
      display: inline-block;
      padding: 6px 14px;
      border-radius: 20px;
      font-size: 14px;
      font-weight: 600;
      margin-bottom: 20px;
    }
    .status-active {
      background: #d1fae5;
      color: #047857;
    }
    .status-expired {
      background: #fee2e2;
      color: #dc2626;
    }
    .tag {
      display: inline-block;
      background: #e0e7ff;
      color: #4338ca;
      padding: 4px 12px;
      border-radius: 20px;
      font-size: 12px;
      margin: 2px;
    }
    .section {
      background: white;
      border-radius: 12px;
      box-shadow: 0 2px 8px rgba(0,0,0,0.08);
      overflow: hidden;
      margin-bottom: 30px;
    }
    .section-header {
      padding: 20px 24px;
      border-bottom: 1px solid #e2e8f0;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .section-header h3 {
      font-size: 16px;
      color: #333;
    }
    table {
      width: 100%;
      border-collapse: collapse;
    }
    th {
      background: #f8fafc;
      padding: 12px 16px;
      text-align: left;
      font-size: 12px;
      font-weight: 600;
      color: #64748b;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      border-bottom: 1px solid #e2e8f0;
    }
    td {
      padding: 14px 16px;
      border-bottom: 1px solid #e2e8f0;
      font-size: 14px;
      color: #334155;
    }
    .badge {
      display: inline-block;
      padding: 4px 10px;
      background: #e2e8f0;
      color: #475569;
      border-radius: 20px;
      font-size: 12px;
      font-weight: 500;
    }
    .badge-green {
      background: #d1fae5;
      color: #047857;
    }
    .badge-red {
      background: #fee2e2;
      color: #dc2626;
    }
    .info-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
      gap: 20px;
      padding: 24px;
    }
    .info-item {
      display: flex;
      flex-direction: column;
    }
    .info-item label {
      font-size: 12px;
      color: #64748b;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      margin-bottom: 4px;
    }
    .info-item value {
      font-size: 16px;
      color: #333;
      font-weight: 500;
    }
    .empty-state {
      text-align: center;
      padding: 40px 20px;
      color: #64748b;
    }
    .account-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(320px, 1fr));
      gap: 20px;
    }
    .account-card {
      background: #ffffff;
      border: 1px solid #e2e8f0;
      border-radius: 12px;
      padding: 20px;
      display: flex;
      gap: 16px;
      transition: all 0.3s ease;
      box-shadow: 0 1px 3px rgba(0,0,0,0.05);
    }
    .account-card:hover {
      transform: translateY(-2px);
      box-shadow: 0 10px 15px -3px rgba(0,0,0,0.1), 0 4px 6px -2px rgba(0,0,0,0.05);
      border-color: #cbd5e1;
    }
    .card-icon {
      width: 48px;
      height: 48px;
      border-radius: 12px;
      display: flex;
      align-items: center;
      justify-content: center;
      font-size: 24px;
      flex-shrink: 0;
    }
    .card-content {
      flex: 1;
    }
    .card-content h4 {
      font-size: 16px;
      color: #0f172a;
      margin-bottom: 6px;
      font-weight: 600;
    }
    .card-content p {
      font-size: 13px;
      color: #64748b;
      margin-bottom: 16px;
      line-height: 1.4;
    }
    .switch-label {
      display: flex;
      align-items: center;
      gap: 12px;
      cursor: pointer;
    }
    .switch-text {
      font-size: 14px;
      color: #475569;
    }
    .switch-text strong {
      color: #0f172a;
    }
    .ios-switch {
      position: relative;
      display: inline-block;
      width: 46px;
      height: 26px;
    }
    .ios-switch input {
      opacity: 0;
      width: 0;
      height: 0;
    }
    .slider {
      position: absolute;
      cursor: pointer;
      top: 0;
      left: 0;
      right: 0;
      bottom: 0;
      background-color: #cbd5e1;
      transition: .3s;
      border-radius: 34px;
    }
    .slider:before {
      position: absolute;
      content: "";
      height: 20px;
      width: 20px;
      left: 3px;
      bottom: 3px;
      background-color: white;
      transition: .3s;
      border-radius: 50%;
      box-shadow: 0 2px 4px rgba(0,0,0,0.2);
    }
    input:checked + .slider.status-slider {
      background-color: #10b981;
    }
    input:not(:checked) + .slider.status-slider {
      background-color: #ef4444;
    }
    input:checked + .slider.reminder-slider {
      background-color: #6366f1;
    }
    input:checked + .slider:before {
      transform: translateX(20px);
    }
    .premium-form {
      display: flex;
      gap: 10px;
      align-items: center;
    }
    .provider-type-form {
      display: flex;
      gap: 10px;
      align-items: center;
    }
    .provider-type-form select {
      flex: 1;
      height: 38px;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      background: #f8fafc;
      padding: 0 10px;
      font-size: 14px;
      font-family: inherit;
      color: #1e293b;
    }
    .provider-type-form select:focus {
      outline: none;
      border-color: #6366f1;
      box-shadow: 0 0 0 3px rgba(99, 102, 241, 0.15);
      background: #ffffff;
    }
    .badge-amber { background: #fef3c7; color: #92400e; }
    .badge-blue { background: #dbeafe; color: #1e40af; }
    .badge-teal { background: #ccfbf1; color: #115e59; }
    .badge-purple { background: #ede9fe; color: #5b21b6; }
    .badge-gray { background: #e2e8f0; color: #475569; }
    .status-stack { display: flex; flex-wrap: wrap; gap: 4px; align-items: center; }
    .reason-cell { font-size: 13px; color: #475569; max-width: 260px; line-height: 1.4; }
    .filter-bar { display: flex; flex-wrap: wrap; gap: 8px; padding: 14px 24px; border-bottom: 1px solid #e2e8f0; background: #f8fafc; }
    .filter-pill { border: 1px solid #cbd5e1; background: #fff; color: #334155; border-radius: 999px; padding: 5px 12px; font-size: 12px; font-weight: 600; cursor: pointer; transition: all 0.15s; }
    .filter-pill:hover { border-color: #6366f1; color: #4f46e5; }
    .filter-pill.active { background: #4f46e5; border-color: #4f46e5; color: #fff; }
    .btn-mini-done { background: #ede9fe; color: #5b21b6; border: 1px solid #c4b5fd; border-radius: 6px; padding: 4px 10px; font-size: 12px; font-weight: 600; cursor: pointer; }
    .btn-mini-done:hover { background: #5b21b6; color: #fff; }
    .input-group {
      display: flex;
      align-items: center;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      background: #f8fafc;
      transition: all 0.2s;
      width: 110px;
      height: 38px;
    }
    .input-group:focus-within {
      border-color: #6366f1;
      box-shadow: 0 0 0 3px rgba(99, 102, 241, 0.15);
      background: #ffffff;
    }
    .input-group input {
      border: none;
      background: transparent;
      padding: 0 8px 0 12px;
      font-size: 14px;
      font-weight: 600;
      color: #1e293b;
      width: 100%;
      outline: none;
      font-family: inherit;
    }
    .input-suffix {
      padding-right: 12px;
      color: #64748b;
      font-size: 13px;
      font-weight: 500;
      user-select: none;
    }
    .btn-premium {
      height: 38px;
      padding: 0 16px;
      border-radius: 8px;
      font-size: 14px;
      font-weight: 600;
      border: none;
      cursor: pointer;
      transition: all 0.2s;
      font-family: inherit;
    }
    .btn-extend {
      background: linear-gradient(135deg, #6366f1 0%, #4f46e5 100%);
      color: white;
    }
    .btn-extend:hover {
      box-shadow: 0 4px 12px rgba(99, 102, 241, 0.3);
    }
    .btn-activate {
      background: linear-gradient(135deg, #10b981 0%, #059669 100%);
      color: white;
    }
    .btn-activate:hover {
      box-shadow: 0 4px 12px rgba(16, 185, 129, 0.3);
    }
    .btn-danger {
      background: linear-gradient(135deg, #ef4444 0%, #dc2626 100%);
      color: white;
    }
    .btn-danger:hover:not(:disabled) {
      box-shadow: 0 4px 12px rgba(239, 68, 68, 0.35);
    }
    .btn-danger:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }
    .btn-secondary {
      background: #f1f5f9;
      color: #334155;
      border: 1px solid #cbd5e1;
    }
    .btn-secondary:hover {
      background: #e2e8f0;
    }
    .account-card.danger-card {
      border-color: #fecaca;
      background: #fffafa;
    }
    .modal-overlay {
      display: none;
      position: fixed;
      inset: 0;
      background: rgba(15, 23, 42, 0.55);
      backdrop-filter: blur(2px);
      z-index: 1000;
      align-items: center;
      justify-content: center;
      padding: 20px;
    }
    .modal-overlay.open {
      display: flex;
    }
    .modal-dialog {
      background: white;
      border-radius: 16px;
      max-width: 460px;
      width: 100%;
      padding: 24px;
      box-shadow: 0 20px 45px rgba(15, 23, 42, 0.25);
      border: 1px solid #fee2e2;
    }
    .modal-header {
      display: flex;
      align-items: center;
      gap: 12px;
      margin-bottom: 12px;
    }
    .modal-header h3 {
      font-size: 18px;
      color: #991b1b;
    }
    .modal-warning {
      background: #fef2f2;
      border: 1px solid #fecaca;
      border-radius: 10px;
      padding: 12px 14px;
      font-size: 13px;
      color: #7f1d1d;
      line-height: 1.5;
      margin-bottom: 16px;
    }
    .modal-input-label {
      display: block;
      font-size: 13px;
      color: #334155;
      margin-bottom: 6px;
    }
    .modal-input {
      width: 100%;
      height: 40px;
      padding: 0 12px;
      border: 1px solid #cbd5e1;
      border-radius: 8px;
      font-size: 14px;
      margin-bottom: 18px;
      font-family: inherit;
    }
    .modal-input:focus {
      outline: none;
      border-color: #ef4444;
      box-shadow: 0 0 0 3px rgba(239, 68, 68, 0.15);
    }
    .modal-actions {
      display: flex;
      justify-content: flex-end;
      gap: 10px;
    }
    @media (max-width: 768px) {
      .header { padding: 16px 20px; }
      .container { padding: 20px; }
      .salon-header { padding: 20px; }
      .salon-header h2 { font-size: 22px; }
    }
  </style>
</head>
<body>
  <div class="header">
    <h1>💇‍♀️ ${escapeHtml(salon.name)}</h1>
    <a href="/admin/salons" class="back-btn">← Back to Salons</a>
  </div>
  
  <div class="container">
    <div class="salon-header">
      <h2>${escapeHtml(salon.name)}</h2>
      <div class="salon-meta">
        <span>📍 ${escapeHtml(salon.location || 'N/A')}</span>
        <span>📱 ${salon.owner_phone}</span>
        <span>🔖 ${salon.booking_code}</span>
        <span>🧭 ${escapeHtml(salon.currentServiceProviderType?.name || 'Provider type not set')}</span>
        <span>📅 Created ${formatDate(salon.created_at)}</span>
      </div>
      <div class="status-badge ${statusInfo.valid ? 'status-active' : 'status-expired'}">
        ${statusText} • ${salon.subscription_status === 'trial' ? 'Trial' : 'Subscribed'}
      </div>
    </div>
    
    <div class="section">
      <div class="info-grid">
        <div class="info-item">
          <label>Total Appointments</label>
          <value>${salon.totalAppointments}</value>
        </div>
        <div class="info-item">
          <label>Total Services</label>
          <value>${salon.services.length}</value>
        </div>
        <div class="info-item">
          <label>Salon ID</label>
          <value>#${salon.id}</value>
        </div>
        <div class="info-item">
          <label>Trial Ends</label>
          <value>${trialEndDate}</value>
        </div>
        <div class="info-item">
          <label>Subscription Ends</label>
          <value>${subEndDate}</value>
        </div>
      </div>
    </div>
    
    <div class="section">
      <div class="section-header">
        <h3>🔧 Account Management</h3>
      </div>
      <div style="padding: 24px;">
        <div class="account-grid">
          
          <!-- Account Status Card -->
          <div class="account-card">
            <div class="card-icon" style="background: #e0e7ff; color: #4f46e5;">🛡️</div>
            <div class="card-content">
              <h4>Account Status</h4>
              <p>Temporarily suspend or restore booking services for this salon.</p>
              <form method="POST" action="/admin/salon/${salon.id}/${isActive ? 'deactivate' : 'activate'}">
                <label class="switch-label">
                  <div class="ios-switch">
                    <input type="checkbox" ${isActive ? 'checked' : ''} onchange="this.form.submit()">
                    <span class="slider status-slider"></span>
                  </div>
                  <span class="switch-text"><strong>${isActive ? 'Active' : 'Deactivated'}</strong></span>
                </label>
              </form>
            </div>
          </div>

          <!-- Customer Reminders Card -->
          <div class="account-card">
            <div class="card-icon" style="background: #e0e7ff; color: #4f46e5;">⏰</div>
            <div class="card-content">
              <h4>Customer Reminders</h4>
              <p>Send automated WhatsApp reminders to customers before their appointments.</p>
              <form method="POST" action="/admin/salon/${salon.id}/toggle-reminders">
                <input type="hidden" name="sendCustomerReminders" value="${salon.send_customer_reminders !== false ? 'false' : 'true'}">
                <label class="switch-label">
                  <div class="ios-switch">
                    <input type="checkbox" ${salon.send_customer_reminders !== false ? 'checked' : ''} onchange="this.form.submit()">
                    <span class="slider reminder-slider"></span>
                  </div>
                  <span class="switch-text"><strong>${salon.send_customer_reminders !== false ? 'Enabled' : 'Disabled'}</strong></span>
                </label>
              </form>
            </div>
          </div>

          <!-- Service Provider Type Card -->
          <div class="account-card">
            <div class="card-icon" style="background: #ccfbf1; color: #0f766e;">🧭</div>
            <div class="card-content">
              <h4>Service Provider Type</h4>
              <p>Controls the service setup style used on the salon's web editor link.</p>
              <form method="POST" action="/admin/salon/${salon.id}/service-provider-type" class="provider-type-form">
                <select name="serviceProviderTypeId">
                  <option value="">Not set</option>
                  ${providerTypeOptions}
                </select>
                <button type="submit" class="btn-premium btn-extend">Save</button>
              </form>
            </div>
          </div>

          <!-- Extend Trial Card -->
          <div class="account-card">
            <div class="card-icon" style="background: #fef3c7; color: #d97706;">⏳</div>
            <div class="card-content">
              <h4>Extend Trial</h4>
              <p>Grant additional free trial days for testing booking features.</p>
              <form method="POST" action="/admin/salon/${salon.id}/extend-trial" class="premium-form">
                <div class="input-group">
                  <input type="number" name="days" value="14" min="1" max="365">
                  <span class="input-suffix">days</span>
                </div>
                <button type="submit" class="btn-premium btn-extend">Extend</button>
              </form>
            </div>
          </div>

          <!-- Activate Subscription Card -->
          <div class="account-card">
            <div class="card-icon" style="background: #d1fae5; color: #059669;">💎</div>
            <div class="card-content">
              <h4>Activate Plan</h4>
              <p>Activate a paid subscription plan to restore or extend booking services.</p>
              <form method="POST" action="/admin/salon/${salon.id}/activate-subscription" class="premium-form">
                <div class="input-group">
                  <input type="number" name="days" value="30" min="1" max="365">
                  <span class="input-suffix">days</span>
                </div>
                <button type="submit" class="btn-premium btn-activate">Activate</button>
              </form>
            </div>
          </div>

          <!-- Delete Salon Danger Zone Card -->
          <div class="account-card danger-card">
            <div class="card-icon" style="background: #fee2e2; color: #dc2626;">🗑️</div>
            <div class="card-content">
              <h4 style="color: #991b1b;">Delete Salon</h4>
              <p>Permanently remove this salon and all its services, appointments, and subscriptions. This cannot be undone.</p>
              <button type="button" class="btn-premium btn-danger" id="openDeleteSalonModalBtn" onclick="openDeleteSalonModal()">Delete Salon</button>
            </div>
          </div>

        </div>
      </div>
    </div>

    <!-- Delete Salon Confirmation Modal -->
    <div class="modal-overlay" id="deleteSalonModal" role="dialog" aria-modal="true" aria-labelledby="deleteModalTitle" onclick="if (event.target === this) closeDeleteSalonModal()">
      <div class="modal-dialog">
        <div class="modal-header">
          <div class="card-icon" style="background: #fee2e2; color: #dc2626;">⚠️</div>
          <h3 id="deleteModalTitle">Confirm Salon Deletion</h3>
        </div>
        <div class="modal-warning">
          You are about to permanently delete <strong>${escapeHtml(salon.name)}</strong>, including
          <strong>${salon.services.length} service(s)</strong> and <strong>${salon.appointments.length} appointment(s)</strong>.
          This action cannot be undone.
        </div>
        <form method="POST" action="/admin/salon/${salon.id}/delete" id="deleteSalonForm">
          <label class="modal-input-label" for="confirmSalonNameInput">
            Type <strong>${escapeHtml(salon.name)}</strong> to confirm:
          </label>
          <input
            type="text"
            id="confirmSalonNameInput"
            name="confirmName"
            class="modal-input"
            autocomplete="off"
            placeholder="${escapeHtml(salon.name)}"
            oninput="updateDeleteConfirmState()"
            required
          />
          <div class="modal-actions">
            <button type="button" class="btn-premium btn-secondary" onclick="closeDeleteSalonModal()">Cancel</button>
            <button type="submit" class="btn-premium btn-danger" id="confirmDeleteSalonBtn" disabled>Permanently Delete</button>
          </div>
        </form>
      </div>
    </div>
    
    <div class="section">
      <div class="section-header">
        <h3>📅 Appointments (${salon.appointments.length})</h3>
      </div>
      ${salon.appointments.length > 0 ? `
      <div class="filter-bar">
        <button type="button" class="filter-pill active" onclick="filterAppts('all', this)">All (${statusCounts.all})</button>
        <button type="button" class="filter-pill" onclick="filterAppts('reserved', this)">Reserved (${statusCounts.reserved})</button>
        <button type="button" class="filter-pill" onclick="filterAppts('pop_review', this)">POP Review (${statusCounts.pop_review})</button>
        <button type="button" class="filter-pill" onclick="filterAppts('payment_approved', this)">Payment Approved (${statusCounts.payment_approved})</button>
        <button type="button" class="filter-pill" onclick="filterAppts('upcoming', this)">Upcoming (${statusCounts.upcoming})</button>
        <button type="button" class="filter-pill" onclick="filterAppts('done', this)">Done (${statusCounts.done})</button>
        <button type="button" class="filter-pill" onclick="filterAppts('cancelled', this)">Cancelled (${statusCounts.cancelled})</button>
        <button type="button" class="filter-pill" onclick="filterAppts('expired', this)">Expired (${statusCounts.expired})</button>
      </div>
      <div style="overflow-x:auto;">
      <table>
        <thead>
          <tr>
            <th>ID</th>
            <th>Client</th>
            <th>Phone</th>
            <th>Service</th>
            <th>Date</th>
            <th>Time</th>
            <th>Status</th>
            <th>Details / Reason</th>
            <th>Action</th>
          </tr>
        </thead>
        <tbody>
          ${appointmentRows}
        </tbody>
      </table>
      </div>
      ` : `<div class="empty-state">No appointments yet</div>`}
    </div>
    
    <div class="section">
      <div class="section-header">
        <h3>💇 Services (${salon.services.length})</h3>
      </div>
      ${salon.services.length > 0 ? `
      <table>
        <thead>
          <tr>
            <th>Service Name</th>
            <th>Duration</th>
            <th>Price</th>
          </tr>
        </thead>
        <tbody>
          ${serviceRows}
        </tbody>
      </table>
      ` : `<div class="empty-state">No services added yet</div>`}
    </div>
    
    <div class="section">
      <div class="section-header">
        <h3>⏰ Working Hours</h3>
      </div>
      <div style="padding: 20px 24px;">
        ${workingHours || '<span class="tag">Not configured</span>'}
      </div>
    </div>
  </div>
  <script>
    const expectedSalonName = ${JSON.stringify(String(salon.name || '').trim().toLowerCase())};

    function openDeleteSalonModal() {
      const modal = document.getElementById('deleteSalonModal');
      const input = document.getElementById('confirmSalonNameInput');
      const btn = document.getElementById('confirmDeleteSalonBtn');
      if (input) input.value = '';
      if (btn) btn.disabled = true;
      if (modal) modal.classList.add('open');
      if (input) input.focus();
    }

    function closeDeleteSalonModal() {
      const modal = document.getElementById('deleteSalonModal');
      if (modal) modal.classList.remove('open');
    }

    function updateDeleteConfirmState() {
      const input = document.getElementById('confirmSalonNameInput');
      const btn = document.getElementById('confirmDeleteSalonBtn');
      if (!input || !btn) return;
      btn.disabled = input.value.trim().toLowerCase() !== expectedSalonName;
    }

    document.addEventListener('keydown', function(e) {
      if (e.key === 'Escape') closeDeleteSalonModal();
    });

    function filterAppts(status, btn) {
      document.querySelectorAll('.filter-pill').forEach(function(p) { p.classList.remove('active'); });
      if (btn) btn.classList.add('active');
      document.querySelectorAll('.appt-row').forEach(function(row) {
        if (status === 'all' || row.getAttribute('data-status') === status) {
          row.style.display = '';
        } else {
          row.style.display = 'none';
        }
      });
    }
  </script>
</body>
</html>`;
}

function getAllSalonsPage(salons, username, deletedName = '') {
  const salonRows = salons.map(salon => {
    const statusClass = salon.statusInfo.valid ? 'badge-green' : 'badge-red';
    const statusText = salon.isActive === false ? 'Deactivated' : 
                       salon.statusInfo.valid ? 'Active' : 'Expired';
    return `
    <tr onclick="window.location='/admin/salon/${salon.id}'" style="cursor: pointer;">
      <td><strong>${escapeHtml(salon.name)}</strong><br><span class="badge ${statusClass}">${statusText}</span></td>
      <td>${escapeHtml(salon.location || 'N/A')}</td>
      <td>${salon.ownerPhone}</td>
      <td><span class="badge">${salon.totalAppointments}</span></td>
      <td><span class="badge badge-green">${salon.upcomingAppointments}</span></td>
      <td>${salon.totalServices}</td>
      <td><span class="code">${salon.bookingCode}</span></td>
      <td>${formatDate(salon.createdAt)}</td>
    </tr>
  `}).join('');
  
  return `
<!DOCTYPE html>
<html>
<head>
  <title>OnTime Super Admin - All Salons</title>
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, sans-serif;
      background: #f5f7fa;
      min-height: 100vh;
    }
    .header {
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      color: white;
      padding: 20px 40px;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .header h1 {
      font-size: 24px;
      display: flex;
      align-items: center;
      gap: 12px;
    }
    .nav {
      display: flex;
      gap: 8px;
    }
    .nav a {
      color: white;
      text-decoration: none;
      padding: 8px 16px;
      border-radius: 6px;
      font-size: 14px;
      opacity: 0.8;
      transition: all 0.3s;
    }
    .nav a:hover, .nav a.active {
      opacity: 1;
      background: rgba(255,255,255,0.2);
    }
    .logout-btn {
      background: rgba(255,255,255,0.2);
      color: white;
      border: 1px solid rgba(255,255,255,0.3);
      padding: 8px 16px;
      border-radius: 6px;
      text-decoration: none;
      font-size: 14px;
      transition: background 0.3s;
    }
    .logout-btn:hover {
      background: rgba(255,255,255,0.3);
    }
    .container {
      max-width: 1400px;
      margin: 0 auto;
      padding: 30px 40px;
    }
    .page-header {
      margin-bottom: 30px;
    }
    .page-header h2 {
      font-size: 28px;
      color: #333;
      margin-bottom: 8px;
    }
    .page-header p {
      color: #64748b;
    }
    .section {
      background: white;
      border-radius: 16px;
      box-shadow: 0 2px 12px rgba(0,0,0,0.08);
      overflow: hidden;
    }
    .section-header {
      padding: 20px 24px;
      border-bottom: 1px solid #e2e8f0;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .section-header h3 {
      font-size: 18px;
      color: #333;
    }
    table {
      width: 100%;
      border-collapse: collapse;
    }
    th {
      background: #f8fafc;
      padding: 14px 16px;
      text-align: left;
      font-size: 12px;
      font-weight: 600;
      color: #64748b;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      border-bottom: 1px solid #e2e8f0;
    }
    td {
      padding: 16px;
      border-bottom: 1px solid #e2e8f0;
      font-size: 14px;
      color: #334155;
    }
    tr:hover {
      background: #f8fafc;
    }
    .badge {
      display: inline-block;
      padding: 4px 10px;
      background: #e0e7ff;
      color: #4338ca;
      border-radius: 20px;
      font-size: 12px;
      font-weight: 600;
      min-width: 28px;
      text-align: center;
    }
    .badge-green {
      background: #d1fae5;
      color: #047857;
    }
    .badge-red {
      background: #fee2e2;
      color: #dc2626;
    }
    .code {
      font-family: 'Courier New', monospace;
      background: #f1f5f9;
      padding: 4px 8px;
      border-radius: 4px;
      font-size: 12px;
      color: #64748b;
    }
    .empty-state {
      text-align: center;
      padding: 60px 20px;
      color: #64748b;
    }
    .empty-state-icon {
      font-size: 48px;
      margin-bottom: 16px;
    }
    @media (max-width: 768px) {
      .header { 
        padding: 16px 20px;
        flex-wrap: wrap;
        gap: 12px;
      }
      .nav {
        order: 3;
        width: 100%;
        justify-content: center;
      }
      .container { padding: 20px; }
      table { font-size: 12px; }
      th, td { padding: 10px 12px; }
      td:nth-child(3), th:nth-child(3),
      td:nth-child(8), th:nth-child(8) { display: none; }
    }
  </style>
</head>
<body>
  <div class="header">
    <h1>💇‍♀️ OnTime Super Admin</h1>
    <div class="nav">
      <a href="/admin/overview">Overview</a>
      <a href="/admin/salons" class="active">Salons</a>
      <a href="/admin/subscriptions">Subscriptions</a>
      <a href="/admin/settings">Settings</a>
      ${process.env.NODE_ENV !== 'production' ? '<a href="/simulator" target="_blank">Simulator</a>' : ''}
    </div>
    <a href="/admin/logout" class="logout-btn">Logout</a>
  </div>
  
  <div class="container">
    ${deletedName ? `
    <div style="background: #dcfce7; border: 1px solid #86efac; color: #166534; padding: 14px 18px; border-radius: 10px; margin-bottom: 20px; font-size: 14px; font-weight: 500;">
      ✅ Salon <strong>${escapeHtml(deletedName)}</strong> has been permanently deleted.
    </div>
    ` : ''}
    <div class="page-header">
      <h2>All Salons</h2>
      <p>View all registered salons (${salons.length} total)</p>
    </div>
    
    <div class="section">
      <div class="section-header">
        <h3>Registered Salons <span style="color: #64748b; font-weight: normal;">(${salons.length})</span></h3>
        <span style="color: #64748b; font-size: 14px;">Click a row to view details</span>
      </div>
      ${salons.length > 0 ? `
      <table>
        <thead>
          <tr>
            <th>Salon Name</th>
            <th>Location</th>
            <th>Owner Phone</th>
            <th>Appointments</th>
            <th>Upcoming</th>
            <th>Services</th>
            <th>Code</th>
            <th>Created</th>
          </tr>
        </thead>
        <tbody>
          ${salonRows}
        </tbody>
      </table>
      ` : `
      <div class="empty-state">
        <div class="empty-state-icon">🏪</div>
        <h3>No salons registered yet</h3>
        <p>Salons will appear here once they register via WhatsApp.</p>
      </div>
      `}
    </div>
  </div>
</body>
</html>`;
}

function getSubscriptionsPage(salons, activeTab, username) {
  const tabLabels = {
    active: 'Active Salons',
    expiring: 'Expiring Soon (7 days)',
    expired: 'Expired Subscriptions'
  };
  
  const salonRows = salons.map(salon => {
    const statusClass = salon.statusInfo.valid ? 'badge-green' : 'badge-red';
    const statusText = salon.isActive === false ? 'Deactivated' : 
                       salon.statusInfo.valid ? 'Active' : 'Expired';
    const expiryDate = salon.subscriptionStatus === 'trial' 
      ? formatDate(salon.trialEndsAt) 
      : formatDate(salon.subscriptionEndsAt);
    return `
    <tr onclick="window.location='/admin/salon/${salon.id}'" style="cursor: pointer;">
      <td><strong>${escapeHtml(salon.name)}</strong><br><span class="badge ${statusClass}">${statusText}</span></td>
      <td>${escapeHtml(salon.location || 'N/A')}</td>
      <td>${salon.ownerPhone}</td>
      <td>${expiryDate}</td>
      <td><span class="badge">${salon.totalAppointments}</span></td>
      <td><span class="badge badge-green">${salon.upcomingAppointments}</span></td>
      <td>${salon.totalServices}</td>
      <td><span class="code">${salon.bookingCode}</span></td>
    </tr>
  `}).join('');
  
  return `
<!DOCTYPE html>
<html>
<head>
  <title>OnTime Super Admin - Salons</title>
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, sans-serif;
      background: #f5f7fa;
      min-height: 100vh;
    }
    .header {
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      color: white;
      padding: 20px 40px;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .header h1 {
      font-size: 24px;
      display: flex;
      align-items: center;
      gap: 12px;
    }
    .nav {
      display: flex;
      gap: 8px;
    }
    .nav a {
      color: white;
      text-decoration: none;
      padding: 8px 16px;
      border-radius: 6px;
      font-size: 14px;
      opacity: 0.8;
      transition: all 0.3s;
    }
    .nav a:hover, .nav a.active {
      opacity: 1;
      background: rgba(255,255,255,0.2);
    }
    .logout-btn {
      background: rgba(255,255,255,0.2);
      color: white;
      border: 1px solid rgba(255,255,255,0.3);
      padding: 8px 16px;
      border-radius: 6px;
      text-decoration: none;
      font-size: 14px;
      transition: background 0.3s;
    }
    .logout-btn:hover {
      background: rgba(255,255,255,0.3);
    }
    .container {
      max-width: 1400px;
      margin: 0 auto;
      padding: 30px 40px;
    }
    .page-header {
      margin-bottom: 30px;
    }
    .page-header h2 {
      font-size: 28px;
      color: #333;
      margin-bottom: 8px;
    }
    .page-header p {
      color: #64748b;
    }
    .tabs {
      display: flex;
      gap: 8px;
      margin-bottom: 24px;
      border-bottom: 2px solid #e2e8f0;
      padding-bottom: 0;
    }
    .tab {
      padding: 12px 24px;
      text-decoration: none;
      color: #64748b;
      font-weight: 500;
      border-bottom: 2px solid transparent;
      margin-bottom: -2px;
      transition: all 0.2s;
    }
    .tab:hover {
      color: #667eea;
    }
    .tab.active {
      color: #667eea;
      border-bottom-color: #667eea;
    }
    .section {
      background: white;
      border-radius: 16px;
      box-shadow: 0 2px 12px rgba(0,0,0,0.08);
      overflow: hidden;
    }
    .section-header {
      padding: 20px 24px;
      border-bottom: 1px solid #e2e8f0;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .section-header h3 {
      font-size: 18px;
      color: #333;
    }
    table {
      width: 100%;
      border-collapse: collapse;
    }
    th {
      background: #f8fafc;
      padding: 14px 16px;
      text-align: left;
      font-size: 12px;
      font-weight: 600;
      color: #64748b;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      border-bottom: 1px solid #e2e8f0;
    }
    td {
      padding: 16px;
      border-bottom: 1px solid #e2e8f0;
      font-size: 14px;
      color: #334155;
    }
    tr:hover {
      background: #f8fafc;
    }
    .badge {
      display: inline-block;
      padding: 4px 10px;
      background: #e0e7ff;
      color: #4338ca;
      border-radius: 20px;
      font-size: 12px;
      font-weight: 600;
      min-width: 28px;
      text-align: center;
    }
    .badge-green {
      background: #d1fae5;
      color: #047857;
    }
    .badge-red {
      background: #fee2e2;
      color: #dc2626;
    }
    .code {
      font-family: 'Courier New', monospace;
      background: #f1f5f9;
      padding: 4px 8px;
      border-radius: 4px;
      font-size: 12px;
      color: #64748b;
    }
    .empty-state {
      text-align: center;
      padding: 60px 20px;
      color: #64748b;
    }
    .empty-state-icon {
      font-size: 48px;
      margin-bottom: 16px;
    }
    .count-badge {
      background: #e0e7ff;
      color: #4338ca;
      padding: 2px 8px;
      border-radius: 12px;
      font-size: 12px;
      margin-left: 8px;
    }
    @media (max-width: 768px) {
      .header { 
        padding: 16px 20px;
        flex-wrap: wrap;
        gap: 12px;
      }
      .nav {
        order: 3;
        width: 100%;
        justify-content: center;
      }
      .container { padding: 20px; }
      .tabs {
        overflow-x: auto;
        -webkit-overflow-scrolling: touch;
      }
      table { font-size: 12px; }
      th, td { padding: 10px 12px; }
      td:nth-child(3), th:nth-child(3),
      td:nth-child(8), th:nth-child(8) { display: none; }
    }
  </style>
</head>
<body>
  <div class="header">
    <h1>💇‍♀️ OnTime Super Admin</h1>
    <div class="nav">
      <a href="/admin/overview">Overview</a>
      <a href="/admin/salons">Salons</a>
      <a href="/admin/subscriptions" class="active">Subscriptions</a>
      <a href="/admin/settings">Settings</a>
      ${process.env.NODE_ENV !== 'production' ? '<a href="/simulator" target="_blank">Simulator</a>' : ''}
    </div>
    <a href="/admin/logout" class="logout-btn">Logout</a>
  </div>
  
  <div class="container">
    <div class="page-header">
      <h2>${tabLabels[activeTab]}</h2>
      <p>Manage all salons and their subscriptions</p>
    </div>
    
    <div class="tabs">
      <a href="/admin/subscriptions?tab=active" class="tab ${activeTab === 'active' ? 'active' : ''}">
        ✅ Active <span class="count-badge">${activeTab === 'active' ? salons.length : ''}</span>
      </a>
      <a href="/admin/subscriptions?tab=expiring" class="tab ${activeTab === 'expiring' ? 'active' : ''}">
        ⏰ Expiring Soon <span class="count-badge">${activeTab === 'expiring' ? salons.length : ''}</span>
      </a>
      <a href="/admin/subscriptions?tab=expired" class="tab ${activeTab === 'expired' ? 'active' : ''}">
        ❌ Expired <span class="count-badge">${activeTab === 'expired' ? salons.length : ''}</span>
      </a>
    </div>
    
    <div class="section">
      <div class="section-header">
        <h3>${tabLabels[activeTab]} <span style="color: #64748b; font-weight: normal;">(${salons.length})</span></h3>
        <span style="color: #64748b; font-size: 14px;">Click a row to view details</span>
      </div>
      ${salons.length > 0 ? `
      <table>
        <thead>
          <tr>
            <th>Salon Name</th>
            <th>Location</th>
            <th>Owner Phone</th>
            <th>Expiry Date</th>
            <th>Appointments</th>
            <th>Upcoming</th>
            <th>Services</th>
            <th>Code</th>
          </tr>
        </thead>
        <tbody>
          ${salonRows}
        </tbody>
      </table>
      ` : `
      <div class="empty-state">
        <div class="empty-state-icon">🏪</div>
        <h3>No salons in this category</h3>
        <p>Salons will appear here when they match the selected filter.</p>
      </div>
      `}
    </div>
  </div>
</body>
</html>`;
}

function getSettingsPage({
  subscriptionFees = [],
  trialPeriodDays = systemSettingsModel.DEFAULT_TRIAL_PERIOD_DAYS,
  maxReschedules = systemSettingsModel.DEFAULT_MAX_RESCHEDULES,
  serviceProviderTypes = [],
  adminEmail = '',
  emailConfig = {},
  username = '',
  error = null,
  success = null,
} = {}) {
  const feeRows = subscriptionFees.map(fee => `
    <tr>
      <td><strong>${escapeHtml(fee.name)}</strong></td>
      <td>${fee.duration_days} days</td>
      <td>$${parseFloat(fee.price).toFixed(2)}</td>
      <td>${escapeHtml(fee.description || 'N/A')}</td>
      <td>
        <button onclick="openEditModal(${fee.id}, '${escapeHtml(fee.name)}', ${fee.duration_days}, ${fee.price}, '${escapeHtml(fee.description || '')}')" class="btn btn-sm btn-primary">Edit</button>
        <form method="POST" action="/admin/settings/subscription-fees/${fee.id}/delete" style="display: inline;" onsubmit="return confirm('Are you sure you want to delete this plan?');">
          <button type="submit" class="btn btn-sm btn-danger">Delete</button>
        </form>
      </td>
    </tr>
  `).join('');

  const behaviorLabels = {
    standard: 'Standard service list',
    barber_variations: 'Grouped variations (barber)',
  };
  const providerTypeRows = serviceProviderTypes.map(type => `
    <tr>
      <td><strong>${escapeHtml(type.name)}</strong></td>
      <td>${behaviorLabels[type.behavior] || escapeHtml(type.behavior)}</td>
      <td>${type.is_active ? '<span class="badge" style="background:#d1fae5;color:#047857;">Active</span>' : '<span class="badge" style="background:#e2e8f0;color:#475569;">Inactive</span>'}</td>
      <td>${type.sort_order || 0}</td>
      <td>
        <button type="button" class="btn btn-sm btn-primary" onclick="openProviderTypeModal(this)"
          data-id="${type.id}"
          data-name="${escapeHtml(type.name)}"
          data-behavior="${escapeHtml(type.behavior)}"
          data-active="${type.is_active ? 'true' : 'false'}"
          data-sort="${type.sort_order || 0}">Edit</button>
        <form method="POST" action="/admin/settings/service-provider-types/${type.id}/delete" style="display: inline;" onsubmit="return confirm('Delete this service provider type? Salons using it must be reassigned first.');">
          <button type="submit" class="btn btn-sm btn-danger">Delete</button>
        </form>
      </td>
    </tr>
  `).join('');
  
  return `
<!DOCTYPE html>
<html>
<head>
  <title>OnTime Super Admin - Settings</title>
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <style>
    * { box-sizing: border-box; margin: 0; padding: 0; }
    body {
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Oxygen, Ubuntu, sans-serif;
      background: #f5f7fa;
      min-height: 100vh;
    }
    .header {
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      color: white;
      padding: 20px 40px;
      display: flex;
      justify-content: space-between;
      align-items: center;
    }
    .header h1 {
      font-size: 24px;
      display: flex;
      align-items: center;
      gap: 12px;
    }
    .nav {
      display: flex;
      gap: 8px;
    }
    .nav a {
      color: white;
      text-decoration: none;
      padding: 8px 16px;
      border-radius: 6px;
      font-size: 14px;
      opacity: 0.8;
      transition: all 0.3s;
    }
    .nav a:hover, .nav a.active {
      opacity: 1;
      background: rgba(255,255,255,0.2);
    }
    .logout-btn {
      background: rgba(255,255,255,0.2);
      color: white;
      border: 1px solid rgba(255,255,255,0.3);
      padding: 8px 16px;
      border-radius: 6px;
      text-decoration: none;
      font-size: 14px;
      transition: background 0.3s;
    }
    .logout-btn:hover {
      background: rgba(255,255,255,0.3);
    }
    .container {
      max-width: 1200px;
      margin: 0 auto;
      padding: 30px 40px;
    }
    .page-header {
      margin-bottom: 30px;
    }
    .page-header h2 {
      font-size: 28px;
      color: #333;
      margin-bottom: 8px;
    }
    .page-header p {
      color: #64748b;
    }
    .settings-grid {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 30px;
    }
    .settings-card {
      background: white;
      border-radius: 16px;
      box-shadow: 0 2px 12px rgba(0,0,0,0.08);
      overflow: hidden;
    }
    .settings-card.full-width {
      grid-column: 1 / -1;
    }
    .card-header {
      padding: 20px 24px;
      border-bottom: 1px solid #e2e8f0;
    }
    .card-header h3 {
      font-size: 18px;
      color: #333;
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .card-body {
      padding: 24px;
    }
    .form-group {
      margin-bottom: 20px;
    }
    .form-group label {
      display: block;
      margin-bottom: 8px;
      color: #374151;
      font-weight: 500;
      font-size: 14px;
    }
    .input-wrapper {
      position: relative;
    }
    .form-group input, .form-group select, .form-group textarea {
      width: 100%;
      padding: 10px 14px;
      border: 2px solid #e5e7eb;
      border-radius: 8px;
      font-size: 14px;
      transition: all 0.2s;
    }
    .form-group input:focus, .form-group select:focus, .form-group textarea:focus {
      outline: none;
      border-color: #667eea;
      box-shadow: 0 0 0 4px rgba(102, 126, 234, 0.1);
    }
    .form-group input.invalid {
      border-color: #ef4444;
    }
    .form-group input.valid {
      border-color: #10b981;
    }
    .toggle-password {
      position: absolute;
      right: 12px;
      top: 50%;
      transform: translateY(-50%);
      cursor: pointer;
      color: #94a3b8;
      font-size: 16px;
      padding: 4px;
      transition: color 0.2s;
    }
    .toggle-password:hover {
      color: #667eea;
    }
    .validation-msg {
      font-size: 12px;
      margin-top: 4px;
      color: #ef4444;
      display: none;
    }
    .validation-msg.success {
      color: #10b981;
    }
    .form-row {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 16px;
    }
    .btn {
      padding: 10px 20px;
      border-radius: 8px;
      font-size: 14px;
      font-weight: 500;
      cursor: pointer;
      border: none;
      transition: all 0.2s;
    }
    .btn:disabled {
      background: #ccc !important;
      cursor: not-allowed;
      transform: none !important;
    }
    .btn-primary {
      background: linear-gradient(135deg, #667eea 0%, #764ba2 100%);
      color: white;
    }
    .btn-primary:hover {
      opacity: 0.9;
    }
    .btn-success {
      background: #10b981;
      color: white;
    }
    .btn-success:hover {
      background: #059669;
    }
    .btn-danger {
      background: #ef4444;
      color: white;
    }
    .btn-danger:hover {
      background: #dc2626;
    }
    .btn-sm {
      padding: 6px 12px;
      font-size: 12px;
    }
    table {
      width: 100%;
      border-collapse: collapse;
    }
    th {
      background: #f8fafc;
      padding: 12px 16px;
      text-align: left;
      font-size: 12px;
      font-weight: 600;
      color: #64748b;
      text-transform: uppercase;
      letter-spacing: 0.5px;
      border-bottom: 1px solid #e2e8f0;
    }
    td {
      padding: 14px 16px;
      border-bottom: 1px solid #e2e8f0;
      font-size: 14px;
      color: #334155;
    }
    .alert {
      padding: 12px 16px;
      border-radius: 8px;
      margin-bottom: 20px;
      font-size: 14px;
    }
    .alert-error {
      background: #fee2e2;
      color: #dc2626;
    }
    .alert-success {
      background: #d1fae5;
      color: #047857;
    }
    .modal {
      display: none;
      position: fixed;
      top: 0;
      left: 0;
      width: 100%;
      height: 100%;
      background: rgba(0,0,0,0.5);
      align-items: center;
      justify-content: center;
      z-index: 1000;
    }
    .modal.active {
      display: flex;
    }
    .modal-content {
      background: white;
      padding: 30px;
      border-radius: 16px;
      max-width: 500px;
      width: 90%;
    }
    .modal-header {
      margin-bottom: 20px;
    }
    .modal-header h3 {
      font-size: 20px;
      color: #333;
    }
    @media (max-width: 768px) {
      .header { 
        padding: 16px 20px;
        flex-wrap: wrap;
        gap: 12px;
      }
      .nav {
        order: 3;
        width: 100%;
        justify-content: center;
      }
      .container { padding: 20px; }
      .settings-grid {
        grid-template-columns: 1fr;
      }
      .form-row {
        grid-template-columns: 1fr;
      }
    }
  </style>
</head>
<body>
  <div class="header">
    <h1>💇‍♀️ OnTime Super Admin</h1>
    <div class="nav">
      <a href="/admin/overview">Overview</a>
      <a href="/admin/salons">Salons</a>
      <a href="/admin/subscriptions">Subscriptions</a>
      <a href="/admin/settings" class="active">Settings</a>
      ${process.env.NODE_ENV !== 'production' ? '<a href="/simulator" target="_blank">Simulator</a>' : ''}
    </div>
    <a href="/admin/logout" class="logout-btn">Logout</a>
  </div>
  
  <div class="container">
    <div class="page-header">
      <h2>Settings</h2>
      <p>Manage your account and subscription plans</p>
    </div>
    
    ${error ? `<div class="alert alert-error">${error}</div>` : ''}
    ${success ? `<div class="alert alert-success">${success}</div>` : ''}
    
    <div class="settings-grid">
      <div class="settings-card">
        <div class="card-header">
          <h3>👤 Profile &amp; Login Email</h3>
        </div>
        <div class="card-body">
          <div class="form-group">
            <label>Username</label>
            <input type="text" value="${escapeHtml(username)}" disabled>
          </div>
          <form method="POST" action="/admin/settings/update-email" id="emailProfileForm">
            <div class="form-group">
              <label for="adminEmail">Login Email (for Email Login &amp; OTP Codes)</label>
              <input type="email" id="adminEmail" name="email" value="${escapeHtml(adminEmail || '')}" placeholder="you@example.com" required>
              <p style="color: #64748b; font-size: 13px; margin-top: 6px;">
                Sign in with this email instead of your username and receive a 6-digit verification code on every login.
              </p>
            </div>
            <button type="submit" class="btn btn-primary">Save Login Email</button>
          </form>
        </div>
      </div>
      
      <div class="settings-card">
        <div class="card-header">
          <h3>🔐 Change Password</h3>
        </div>
        <div class="card-body">
          <form method="POST" action="/admin/settings/update-password" id="passwordForm">
            <div class="form-group">
              <label for="currentPassword">Current Password</label>
              <div class="input-wrapper">
                <input type="password" id="currentPassword" name="currentPassword" required>
                <span class="toggle-password" onclick="togglePass('currentPassword', this)">👁️</span>
              </div>
              <div id="currentPassword-msg" class="validation-msg">Current password is required</div>
            </div>
            <div class="form-group">
              <label for="newPassword">New Password</label>
              <div class="input-wrapper">
                <input type="password" id="newPassword" name="newPassword" required minlength="6">
                <span class="toggle-password" onclick="togglePass('newPassword', this)">👁️</span>
              </div>
              <div id="newPassword-msg" class="validation-msg">Password must be at least 6 characters</div>
            </div>
            <div class="form-group">
              <label for="confirmPassword">Confirm New Password</label>
              <div class="input-wrapper">
                <input type="password" id="confirmPassword" name="confirmPassword" required minlength="6">
                <span class="toggle-password" onclick="togglePass('confirmPassword', this)">👁️</span>
              </div>
              <div id="confirmPassword-msg" class="validation-msg">Passwords do not match</div>
            </div>
            <button type="submit" id="passwordBtn" class="btn btn-primary">Update Password</button>
          </form>
        </div>
      </div>
      
      <div class="settings-card">
        <div class="card-header">
          <h3>🎁 Trial Period</h3>
        </div>
        <div class="card-body">
          <form method="POST" action="/admin/settings/trial-period" id="trialForm">
            <div class="form-group">
              <label for="trialDays">Trial Duration (Days)</label>
              <input type="number" id="trialDays" name="days" value="${trialPeriodDays}" required min="1" max="365">
              <div id="trialDays-msg" class="validation-msg">Please enter a value between 1 and 365</div>
              <p style="color: #64748b; font-size: 13px; margin-top: 6px;">
                Number of days new salons get for free trial. Default: 14 days.
              </p>
            </div>
            <button type="submit" id="trialBtn" class="btn btn-primary">Update Trial Period</button>
          </form>
        </div>
      </div>

      <div class="settings-card">
        <div class="card-header">
          <h3>🔄 Rescheduling Limit</h3>
        </div>
        <div class="card-body">
          <form method="POST" action="/admin/settings/reschedule-limit" id="rescheduleLimitForm">
            <div class="form-group">
              <label for="maxReschedules">Max Reschedules per Appointment</label>
              <input type="number" id="maxReschedules" name="maxReschedules" value="${maxReschedules}" required min="0" max="50">
              <div id="maxReschedules-msg" class="validation-msg">Please enter a value between 0 and 50</div>
              <p style="color: #64748b; font-size: 13px; margin-top: 6px;">
                Maximum number of times a client can reschedule an appointment. Set to 0 to disable rescheduling. Default: 3.
              </p>
            </div>
            <button type="submit" id="rescheduleLimitBtn" class="btn btn-primary">Update Reschedule Limit</button>
          </form>
        </div>
      </div>

      <div class="settings-card full-width">
        <div class="card-header" style="display:flex;justify-content:space-between;align-items:center;">
          <h3>📧 Email &amp; Login Verification (SMTP)</h3>
          <span style="font-size:12px;font-weight:600;padding:4px 10px;border-radius:999px;${emailConfig.isConfigured ? 'background:#d1fae5;color:#047857;' : 'background:#fef3c7;color:#92400e;'}">
            ${emailConfig.isConfigured ? '✅ Configured' : '⚠️ Not Configured'}
          </span>
        </div>
        <div class="card-body">
          <p style="color: #64748b; font-size: 14px; margin-bottom: 16px;">
            Configure your SMTP server (e.g. Gmail App Password, Brevo, Zoho, or Resend SMTP) to send 6-digit login verification codes to your admin email on every sign-in.
          </p>
          <form method="POST" action="/admin/settings/email" id="emailSettingsForm">
            <div class="form-row">
              <div class="form-group">
                <label for="smtpHost">SMTP Host</label>
                <input type="text" id="smtpHost" name="smtpHost" value="${escapeHtml(emailConfig.host || '')}" placeholder="smtp.gmail.com" required>
              </div>
              <div class="form-group">
                <label for="smtpPort">SMTP Port</label>
                <input type="number" id="smtpPort" name="smtpPort" value="${emailConfig.port || 587}" min="1" max="65535" required>
              </div>
            </div>
            <div class="form-row">
              <div class="form-group">
                <label for="smtpUser">SMTP Username / Email</label>
                <input type="text" id="smtpUser" name="smtpUser" value="${escapeHtml(emailConfig.user || '')}" placeholder="yourname@gmail.com" required>
              </div>
              <div class="form-group">
                <label for="smtpPass">SMTP Password / App Password</label>
                <input type="password" id="smtpPass" name="smtpPass" placeholder="${emailConfig.hasPassword ? 'Saved (leave blank to keep existing)' : 'Enter SMTP password or app password'}">
              </div>
            </div>
            <div class="form-row">
              <div class="form-group">
                <label for="smtpFrom">From Address</label>
                <input type="text" id="smtpFrom" name="smtpFrom" value="${escapeHtml(emailConfig.from || '')}" placeholder="OnTime Admin <yourname@gmail.com>">
              </div>
              <div class="form-group" style="display:flex;flex-direction:column;justify-content:center;gap:10px;padding-top:16px;">
                <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin:0;">
                  <input type="checkbox" name="smtpSecure" value="true" ${emailConfig.secure ? 'checked' : ''} style="width:auto;">
                  Use SSL/TLS (check for port 465; uncheck for STARTTLS port 587)
                </label>
                <label style="display:flex;align-items:center;gap:8px;cursor:pointer;margin:0;">
                  <input type="checkbox" name="emailOtpEnabled" value="true" ${emailConfig.otpEnabled !== false ? 'checked' : ''} style="width:auto;">
                  Require 6-digit email verification code on every login
                </label>
              </div>
            </div>
            <div style="display:flex;gap:12px;flex-wrap:wrap;align-items:center;margin-top:8px;">
              <button type="submit" class="btn btn-primary">Save Email Settings</button>
            </div>
          </form>
          <form method="POST" action="/admin/settings/email/test" style="margin-top:14px;padding-top:14px;border-top:1px solid #e2e8f0;display:flex;gap:10px;align-items:center;flex-wrap:wrap;">
            <input type="email" name="testEmail" value="${escapeHtml(adminEmail || '')}" placeholder="recipient@example.com" style="max-width:280px;padding:10px 12px;border:1px solid #cbd5e1;border-radius:8px;font-size:14px;">
            <button type="submit" class="btn btn-sm" style="background:#0f172a;color:#fff;padding:10px 16px;">Send Test Email</button>
          </form>
        </div>
      </div>
      
      <div class="settings-card full-width">
        <div class="card-header">
          <h3>🧭 Service Provider Types</h3>
        </div>
        <div class="card-body">
          <p style="color: #64748b; font-size: 14px; margin-bottom: 16px;">
            These types appear during salon registration and control the service setup page style.
            Use <strong>Grouped variations (barber)</strong> for providers like barbers who offer the same base service with different add-ons.
          </p>
          <table style="margin-bottom: 24px;">
            <thead>
              <tr>
                <th>Provider Type</th>
                <th>Setup Style</th>
                <th>Status</th>
                <th>Order</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${serviceProviderTypes.length > 0 ? providerTypeRows : '<tr><td colspan="5" style="text-align: center;">No service provider types yet</td></tr>'}
            </tbody>
          </table>

          <h4 style="font-size: 16px; color: #333; margin-bottom: 16px;">Add New Provider Type</h4>
          <form method="POST" action="/admin/settings/service-provider-types" id="providerTypeForm">
            <div class="form-row">
              <div class="form-group">
                <label for="providerTypeName">Provider Type Name</label>
                <input type="text" id="providerTypeName" name="name" placeholder="e.g., Nail Technician" required>
                <div id="providerTypeName-msg" class="validation-msg">Provider type name is required</div>
              </div>
              <div class="form-group">
                <label for="providerTypeBehavior">Setup Style</label>
                <select id="providerTypeBehavior" name="behavior">
                  <option value="standard">Standard service list</option>
                  <option value="barber_variations">Grouped variations (barber)</option>
                </select>
              </div>
            </div>
            <div class="form-row">
              <div class="form-group">
                <label for="providerTypeSort">Display Order</label>
                <input type="number" id="providerTypeSort" name="sortOrder" value="0" min="0">
              </div>
              <div class="form-group" style="display:flex;align-items:flex-end;padding-bottom:8px;">
                <label style="display:flex;align-items:center;gap:8px;margin:0;">
                  <input type="checkbox" name="isActive" value="true" checked style="width:auto;">
                  Active for new registrations
                </label>
              </div>
            </div>
            <button type="submit" id="providerTypeBtn" class="btn btn-success">Add Provider Type</button>
          </form>
        </div>
      </div>

      <div class="settings-card full-width">
        <div class="card-header">
          <h3>💳 Subscription Plans</h3>
        </div>
        <div class="card-body">
          <table style="margin-bottom: 24px;">
            <thead>
              <tr>
                <th>Plan Name</th>
                <th>Duration</th>
                <th>Price</th>
                <th>Description</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              ${subscriptionFees.length > 0 ? feeRows : '<tr><td colspan="5" style="text-align: center;">No subscription plans yet</td></tr>'}
            </tbody>
          </table>
          
          <h4 style="font-size: 16px; color: #333; margin-bottom: 16px;">Add New Plan</h4>
          <form method="POST" action="/admin/settings/subscription-fees" id="planForm">
            <div class="form-row">
              <div class="form-group">
                <label for="name">Plan Name</label>
                <input type="text" id="name" name="name" placeholder="e.g., Monthly" required>
                <div id="name-msg" class="validation-msg">Plan name is required</div>
              </div>
              <div class="form-group">
                <label for="durationDays">Duration (Days)</label>
                <input type="number" id="durationDays" name="durationDays" placeholder="30" required min="1">
                <div id="durationDays-msg" class="validation-msg">Must be at least 1 day</div>
              </div>
            </div>
            <div class="form-row">
              <div class="form-group">
                <label for="price">Price ($)</label>
                <input type="number" id="price" name="price" placeholder="10.00" required min="0" step="0.01">
                <div id="price-msg" class="validation-msg">Price must be 0 or more</div>
              </div>
              <div class="form-group">
                <label for="description">Description</label>
                <input type="text" id="description" name="description" placeholder="Optional description">
              </div>
            </div>
            <button type="submit" id="planBtn" class="btn btn-success">Add Subscription Plan</button>
          </form>
        </div>
      </div>
    </div>
  </div>
  
  <!-- Edit Modal -->
  <div id="editModal" class="modal">
    <div class="modal-content">
      <div class="modal-header">
        <h3>Edit Subscription Plan</h3>
      </div>
      <form id="editForm" method="POST" action="">
        <div class="form-group">
          <label for="editName">Plan Name</label>
          <input type="text" id="editName" name="name" required>
          <div id="editName-msg" class="validation-msg">Plan name is required</div>
        </div>
        <div class="form-group">
          <label for="editDuration">Duration (Days)</label>
          <input type="number" id="editDuration" name="durationDays" required min="1">
          <div id="editDuration-msg" class="validation-msg">Must be at least 1 day</div>
        </div>
        <div class="form-group">
          <label for="editPrice">Price ($)</label>
          <input type="number" id="editPrice" name="price" required min="0" step="0.01">
          <div id="editPrice-msg" class="validation-msg">Price must be 0 or more</div>
        </div>
        <div class="form-group">
          <label for="editDescription">Description</label>
          <input type="text" id="editDescription" name="description">
        </div>
        <div style="display: flex; gap: 12px;">
          <button type="submit" id="editBtn" class="btn btn-primary">Save Changes</button>
          <button type="button" onclick="closeEditModal()" class="btn" style="background: #e5e7eb; color: #374151;">Cancel</button>
        </div>
      </form>
    </div>
  </div>

  <!-- Service Provider Type Edit Modal -->
  <div id="providerTypeModal" class="modal">
    <div class="modal-content">
      <div class="modal-header">
        <h3>Edit Service Provider Type</h3>
      </div>
      <form id="providerTypeEditForm" method="POST" action="">
        <div class="form-group">
          <label for="editProviderTypeName">Provider Type Name</label>
          <input type="text" id="editProviderTypeName" name="name" required>
          <div id="editProviderTypeName-msg" class="validation-msg">Provider type name is required</div>
        </div>
        <div class="form-group">
          <label for="editProviderTypeBehavior">Setup Style</label>
          <select id="editProviderTypeBehavior" name="behavior">
            <option value="standard">Standard service list</option>
            <option value="barber_variations">Grouped variations (barber)</option>
          </select>
        </div>
        <div class="form-row">
          <div class="form-group">
            <label for="editProviderTypeSort">Display Order</label>
            <input type="number" id="editProviderTypeSort" name="sortOrder" min="0">
          </div>
          <div class="form-group" style="display:flex;align-items:flex-end;padding-bottom:8px;">
            <label style="display:flex;align-items:center;gap:8px;margin:0;">
              <input type="checkbox" id="editProviderTypeActive" name="isActive" value="true">
              Active for new registrations
            </label>
          </div>
        </div>
        <div style="display: flex; gap: 12px;">
          <button type="submit" id="providerTypeEditBtn" class="btn btn-primary">Save Changes</button>
          <button type="button" onclick="closeProviderTypeModal()" class="btn" style="background: #e5e7eb; color: #374151;">Cancel</button>
        </div>
      </form>
    </div>
  </div>
  
  <script>
    function togglePass(id, el) {
      const input = document.getElementById(id);
      const type = input.getAttribute('type') === 'password' ? 'text' : 'password';
      input.setAttribute('type', type);
      el.textContent = type === 'password' ? '👁️' : '🙈';
    }

    function openEditModal(id, name, duration, price, description) {
      document.getElementById('editForm').action = '/admin/settings/subscription-fees/' + id + '/update';
      document.getElementById('editName').value = name;
      document.getElementById('editDuration').value = duration;
      document.getElementById('editPrice').value = price;
      document.getElementById('editDescription').value = description;
      document.getElementById('editModal').classList.add('active');
      validateEditForm();
    }
    
    function closeEditModal() {
      document.getElementById('editModal').classList.remove('active');
    }

    function openProviderTypeModal(btn) {
      const form = document.getElementById('providerTypeEditForm');
      form.action = '/admin/settings/service-provider-types/' + btn.dataset.id + '/update';
      document.getElementById('editProviderTypeName').value = btn.dataset.name || '';
      document.getElementById('editProviderTypeBehavior').value = btn.dataset.behavior || 'standard';
      document.getElementById('editProviderTypeSort').value = btn.dataset.sort || 0;
      document.getElementById('editProviderTypeActive').checked = btn.dataset.active === 'true';
      document.getElementById('providerTypeModal').classList.add('active');
      validateProviderTypeEditForm();
    }

    function closeProviderTypeModal() {
      document.getElementById('providerTypeModal').classList.remove('active');
    }

    document.getElementById('providerTypeModal').addEventListener('click', function(e) {
      if (e.target === this) closeProviderTypeModal();
    });
    
    // Close modal on outside click
    document.getElementById('editModal').addEventListener('click', function(e) {
      if (e.target === this) closeEditModal();
    });

    // Real-time Validation Logic
    function validate(input, msgId, condition) {
      const msg = document.getElementById(msgId);
      if (!condition) {
        input.classList.add('invalid');
        input.classList.remove('valid');
        if (msg) msg.style.display = 'block';
        return false;
      } else {
        input.classList.remove('invalid');
        input.classList.add('valid');
        if (msg) msg.style.display = 'none';
        return true;
      }
    }

    // Password Form Validation
    const passwordForm = document.getElementById('passwordForm');
    const currentPass = document.getElementById('currentPassword');
    const newPass = document.getElementById('newPassword');
    const confirmPass = document.getElementById('confirmPassword');
    const passwordBtn = document.getElementById('passwordBtn');

    function validatePasswordForm() {
      const v1 = validate(currentPass, 'currentPassword-msg', currentPass.value.length > 0);
      const v2 = validate(newPass, 'newPassword-msg', newPass.value.length >= 6);
      const v3 = validate(confirmPass, 'confirmPassword-msg', confirmPass.value === newPass.value && confirmPass.value.length > 0);
      passwordBtn.disabled = !(v1 && v2 && v3);
    }

    [currentPass, newPass, confirmPass].forEach(el => el.addEventListener('input', validatePasswordForm));

    // Trial Form Validation
    const trialForm = document.getElementById('trialForm');
    const trialDays = document.getElementById('trialDays');
    const trialBtn = document.getElementById('trialBtn');

    function validateTrialForm() {
      const val = parseInt(trialDays.value);
      const isValid = !isNaN(val) && val >= 1 && val <= 365;
      validate(trialDays, 'trialDays-msg', isValid);
      trialBtn.disabled = !isValid;
    }

    trialDays.addEventListener('input', validateTrialForm);

    // Reschedule Limit Form Validation
    const maxReschedulesInput = document.getElementById('maxReschedules');
    const rescheduleLimitBtn = document.getElementById('rescheduleLimitBtn');

    function validateRescheduleLimitForm() {
      const val = parseInt(maxReschedulesInput.value, 10);
      const isValid = !isNaN(val) && val >= 0 && val <= 50;
      validate(maxReschedulesInput, 'maxReschedules-msg', isValid);
      rescheduleLimitBtn.disabled = !isValid;
    }

    maxReschedulesInput.addEventListener('input', validateRescheduleLimitForm);

    // Plan Form Validation
    const planForm = document.getElementById('planForm');
    const planName = document.getElementById('name');
    const planDuration = document.getElementById('durationDays');
    const planPrice = document.getElementById('price');
    const planBtn = document.getElementById('planBtn');

    function validatePlanForm() {
      const v1 = validate(planName, 'name-msg', planName.value.trim().length > 0);
      const v2 = validate(planDuration, 'durationDays-msg', parseInt(planDuration.value) >= 1);
      const v3 = validate(planPrice, 'price-msg', parseFloat(planPrice.value) >= 0);
      planBtn.disabled = !(v1 && v2 && v3);
    }

    [planName, planDuration, planPrice].forEach(el => el.addEventListener('input', validatePlanForm));

    // Service Provider Type Form Validation
    const providerTypeName = document.getElementById('providerTypeName');
    const providerTypeBtn = document.getElementById('providerTypeBtn');

    function validateProviderTypeForm() {
      const isValid = providerTypeName.value.trim().length >= 2;
      validate(providerTypeName, 'providerTypeName-msg', isValid);
      providerTypeBtn.disabled = !isValid;
    }

    providerTypeName.addEventListener('input', validateProviderTypeForm);

    // Provider Type Edit Form Validation
    const editProviderTypeName = document.getElementById('editProviderTypeName');
    const providerTypeEditBtn = document.getElementById('providerTypeEditBtn');

    function validateProviderTypeEditForm() {
      const isValid = editProviderTypeName.value.trim().length >= 2;
      validate(editProviderTypeName, 'editProviderTypeName-msg', isValid);
      providerTypeEditBtn.disabled = !isValid;
    }

    editProviderTypeName.addEventListener('input', validateProviderTypeEditForm);

    // Edit Form Validation
    const editForm = document.getElementById('editForm');
    const editName = document.getElementById('editName');
    const editDuration = document.getElementById('editDuration');
    const editPrice = document.getElementById('editPrice');
    const editBtn = document.getElementById('editBtn');

    function validateEditForm() {
      const v1 = validate(editName, 'editName-msg', editName.value.trim().length > 0);
      const v2 = validate(editDuration, 'editDuration-msg', parseInt(editDuration.value) >= 1);
      const v3 = validate(editPrice, 'editPrice-msg', parseFloat(editPrice.value) >= 0);
      editBtn.disabled = !(v1 && v2 && v3);
    }

    [editName, editDuration, editPrice].forEach(el => el.addEventListener('input', validateEditForm));

    // Initial validation
    validatePasswordForm();
    validateTrialForm();
    validatePlanForm();
    validateProviderTypeForm();
  </script>
</body>
</html>`;
}

function escapeHtml(text) {
  if (!text) return '';
  const div = { toString: () => text };
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#039;');
}

function formatDate(dateString) {
  if (!dateString) return 'N/A';
  const date = new Date(dateString);
  return date.toLocaleDateString('en-US', { 
    year: 'numeric', 
    month: 'short', 
    day: 'numeric' 
  });
}

router._test = {
  getSalonDetailPage,
  getAllSalonsPage,
  getSubscriptionsPage,
  getSettingsPage,
  getLoginPage,
  getVerifyOtpPage,
  renderToastMarkup,
  setFlashToast,
  consumeFlashToast,
};

module.exports = router;
