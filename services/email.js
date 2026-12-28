const nodemailer = require('nodemailer');
const systemSettingsModel = require('../models/systemSettings');
const logger = require('../utils/logger');

const EMAIL_SETTING_KEYS = {
  host: 'smtp_host',
  port: 'smtp_port',
  secure: 'smtp_secure',
  user: 'smtp_user',
  pass: 'smtp_pass',
  from: 'smtp_from',
  otpEnabled: 'email_login_otp_enabled',
};

async function getEmailConfig() {
  const [host, port, secure, user, pass, from, otpEnabled] = await Promise.all([
    systemSettingsModel.getSetting(EMAIL_SETTING_KEYS.host).catch(() => null),
    systemSettingsModel.getSetting(EMAIL_SETTING_KEYS.port).catch(() => null),
    systemSettingsModel.getSetting(EMAIL_SETTING_KEYS.secure).catch(() => null),
    systemSettingsModel.getSetting(EMAIL_SETTING_KEYS.user).catch(() => null),
    systemSettingsModel.getSetting(EMAIL_SETTING_KEYS.pass).catch(() => null),
    systemSettingsModel.getSetting(EMAIL_SETTING_KEYS.from).catch(() => null),
    systemSettingsModel.getSetting(EMAIL_SETTING_KEYS.otpEnabled).catch(() => null),
  ]);

  const resolvedHost = (host || process.env.SMTP_HOST || '').trim();
  const resolvedPort = parseInt(port || process.env.SMTP_PORT || '587', 10) || 587;
  const resolvedSecure =
    secure !== null && secure !== ''
      ? secure === 'true'
      : String(process.env.SMTP_SECURE || '').toLowerCase() === 'true' || resolvedPort === 465;
  const resolvedUser = (user || process.env.SMTP_USER || '').trim();
  const resolvedPass = pass || process.env.SMTP_PASS || '';
  const resolvedFrom = (from || process.env.SMTP_FROM || resolvedUser || 'OnTime <noreply@ontime.app>').trim();
  const resolvedOtpEnabled = otpEnabled !== null && otpEnabled !== '' ? otpEnabled === 'true' : true;

  return {
    host: resolvedHost,
    port: resolvedPort,
    secure: resolvedSecure,
    user: resolvedUser,
    pass: resolvedPass,
    hasPassword: Boolean(resolvedPass),
    from: resolvedFrom,
    otpEnabled: resolvedOtpEnabled,
    isConfigured: Boolean(resolvedHost && resolvedUser && resolvedPass),
  };
}

async function saveEmailConfig({ host, port, secure, user, pass, from, otpEnabled }) {
  const cleanHost = String(host || '').trim();
  const portNum = parseInt(port, 10) || 587;
  if (portNum < 1 || portNum > 65535) {
    throw new Error('SMTP port must be between 1 and 65535');
  }
  const cleanUser = String(user || '').trim();
  const cleanFrom = String(from || '').trim() || cleanUser;
  const cleanSecure = Boolean(secure);
  const cleanOtpEnabled = otpEnabled !== false && otpEnabled !== 'false';

  const tasks = [
    systemSettingsModel.setSetting(EMAIL_SETTING_KEYS.host, cleanHost, 'SMTP server hostname'),
    systemSettingsModel.setSetting(EMAIL_SETTING_KEYS.port, String(portNum), 'SMTP server port'),
    systemSettingsModel.setSetting(EMAIL_SETTING_KEYS.secure, String(cleanSecure), 'Use TLS/SSL for SMTP'),
    systemSettingsModel.setSetting(EMAIL_SETTING_KEYS.user, cleanUser, 'SMTP username'),
    systemSettingsModel.setSetting(EMAIL_SETTING_KEYS.from, cleanFrom, 'Sender email address'),
    systemSettingsModel.setSetting(
      EMAIL_SETTING_KEYS.otpEnabled,
      String(cleanOtpEnabled),
      'Require email OTP verification code on Super Admin login'
    ),
  ];

  // Only overwrite password if a non-empty value was provided
  if (typeof pass === 'string' && pass.trim() !== '') {
    tasks.push(systemSettingsModel.setSetting(EMAIL_SETTING_KEYS.pass, pass.trim(), 'SMTP password or app password'));
  }

  await Promise.all(tasks);
  return getEmailConfig();
}

function maskEmail(email) {
  if (!email || !email.includes('@')) return email || '';
  const [local, domain] = email.split('@');
  if (local.length <= 2) return `${local[0] || '*'}*@${domain}`;
  return `${local.slice(0, 2)}${'*'.repeat(Math.min(local.length - 2, 5))}@${domain}`;
}

async function sendEmail({ to, subject, text, html }) {
  const config = await getEmailConfig();
  if (!config.isConfigured) {
    throw new Error('Email (SMTP) is not configured yet. Configure SMTP host, username, and password in Settings.');
  }

  const transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: {
      user: config.user,
      pass: config.pass,
    },
    connectionTimeout: 10000,
    greetingTimeout: 10000,
    socketTimeout: 15000,
  });

  const info = await transporter.sendMail({
    from: config.from,
    to,
    subject,
    text,
    html,
  });

  logger.info(`Email sent to ${to} (subject: "${subject}", messageId: ${info.messageId})`);
  return info;
}

async function sendLoginVerificationCode({ to, code, username, expiresMinutes = 10 }) {
  const subject = `Your OnTime Admin Login Code: ${code}`;
  const text =
    `Hi ${username || 'Admin'},\n\n` +
    `Your OnTime Super Admin login verification code is: ${code}\n\n` +
    `This code expires in ${expiresMinutes} minutes.\n` +
    `If you did not try to sign in, please change your password immediately.\n\n` +
    `— OnTime`;

  const html = `
    <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; background: #f8fafc; border-radius: 12px;">
      <div style="background: linear-gradient(135deg, #667eea 0%, #764ba2 100%); color: white; padding: 20px 24px; border-radius: 10px 10px 0 0;">
        <h2 style="margin: 0; font-size: 20px;">💇‍♀️ OnTime Super Admin</h2>
        <p style="margin: 4px 0 0; opacity: 0.9; font-size: 13px;">Login Verification Code</p>
      </div>
      <div style="background: white; padding: 24px; border-radius: 0 0 10px 10px; border: 1px solid #e2e8f0; border-top: none;">
        <p style="color: #334155; font-size: 15px; margin: 0 0 16px;">Hi <strong>${username || 'Admin'}</strong>,</p>
        <p style="color: #475569; font-size: 14px; margin: 0 0 20px;">Use the verification code below to complete your sign-in:</p>
        <div style="background: #f1f5f9; border: 1px dashed #94a3b8; border-radius: 10px; padding: 18px; text-align: center; margin-bottom: 20px;">
          <span style="font-size: 32px; font-weight: 700; letter-spacing: 8px; color: #1e293b;">${code}</span>
        </div>
        <p style="color: #64748b; font-size: 13px; margin: 0;">This code expires in <strong>${expiresMinutes} minutes</strong>. If you did not request this sign-in, please update your password immediately.</p>
      </div>
    </div>
  `;

  return sendEmail({ to, subject, text, html });
}

module.exports = {
  EMAIL_SETTING_KEYS,
  getEmailConfig,
  saveEmailConfig,
  maskEmail,
  sendEmail,
  sendLoginVerificationCode,
};
