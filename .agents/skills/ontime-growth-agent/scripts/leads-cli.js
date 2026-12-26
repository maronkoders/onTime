#!/usr/bin/env node
/**
 * OnTime Growth Agent — Local Leads CLI (JSON + CSV)
 * Stores leads in <repo>/leads/leads.json and syncs <repo>/leads/leads.csv.
 * Zero schema changes required.
 */

const fs = require('fs');
const path = require('path');

const REPO_ROOT = path.resolve(__dirname, '..', '..', '..', '..');
const LEADS_DIR = path.join(REPO_ROOT, 'leads');
const SCREENSHOTS_DIR = path.join(LEADS_DIR, 'screenshots');
const JSON_PATH = path.join(LEADS_DIR, 'leads.json');
const CSV_PATH = path.join(LEADS_DIR, 'leads.csv');

const VALID_CATEGORIES = ['hairdresser', 'nail_tech', 'barber', 'beauty_salon'];
const VALID_PLATFORMS = ['tiktok', 'instagram', 'facebook', 'google_maps', 'other'];
const VALID_STATUSES = [
  'new',
  'drafted',
  'messaged',
  'replied',
  'pitching',
  'ready_to_onboard',
  'onboarded',
  'not_interested',
];

const CSV_COLUMNS = [
  'id',
  'name',
  'phone',
  'category',
  'platform',
  'handle',
  'suburb',
  'specialty',
  'status',
  'screenshot',
  'pitch',
  'last_reply',
  'notes',
  'next_followup',
  'tenant_id',
  'booking_code',
  'wa_web_url',
  'created_at',
  'updated_at',
];

function ensureStore() {
  if (!fs.existsSync(LEADS_DIR)) fs.mkdirSync(LEADS_DIR, { recursive: true });
  if (!fs.existsSync(SCREENSHOTS_DIR)) fs.mkdirSync(SCREENSHOTS_DIR, { recursive: true });
  const gitkeep = path.join(SCREENSHOTS_DIR, '.gitkeep');
  if (!fs.existsSync(gitkeep)) fs.writeFileSync(gitkeep, '', 'utf8');

  if (!fs.existsSync(JSON_PATH)) {
    saveLeads([]);
  } else if (!fs.existsSync(CSV_PATH)) {
    saveLeads(loadLeads());
  }
}

function loadLeads() {
  ensureStore();
  try {
    const raw = fs.readFileSync(JSON_PATH, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (err) {
    console.error(`Error reading ${JSON_PATH}: ${err.message}`);
    process.exit(1);
  }
}

function csvEscape(val) {
  const s = val === null || val === undefined ? '' : String(val);
  if (/[",\r\n]/.test(s)) {
    return '"' + s.replace(/"/g, '""') + '"';
  }
  return s;
}

function saveLeads(leads) {
  if (!fs.existsSync(LEADS_DIR)) fs.mkdirSync(LEADS_DIR, { recursive: true });
  fs.writeFileSync(JSON_PATH, JSON.stringify(leads, null, 2) + '\n', 'utf8');

  const lines = [CSV_COLUMNS.join(',')];
  for (const lead of leads) {
    lines.push(CSV_COLUMNS.map((col) => csvEscape(lead[col])).join(','));
  }
  fs.writeFileSync(CSV_PATH, lines.join('\n') + '\n', 'utf8');
}

/**
 * Normalize Zimbabwe (and international) phone numbers to +263XXXXXXXXX format.
 */
function normalizeZwPhone(input) {
  if (!input) return '';
  let digits = String(input).replace(/[^\d+]/g, '');

  // Strip leading +
  if (digits.startsWith('+')) digits = digits.slice(1);
  // Strip 00 international prefix
  if (digits.startsWith('00')) digits = digits.slice(2);

  // Local Zimbabwe mobile formats: 077..., 078..., 071..., 073... (10 digits)
  if (/^0[7]\d{8}$/.test(digits)) {
    digits = '263' + digits.slice(1);
  } else if (/^[7]\d{8}$/.test(digits)) {
    // Missing leading 0 (9 digits like 771234567)
    digits = '263' + digits;
  }

  return digits ? `+${digits}` : '';
}

function buildWaWebUrl(phone, text = '') {
  const digits = String(phone || '').replace(/[^\d]/g, '');
  if (!digits) return '';
  const base = `https://web.whatsapp.com/send?phone=${digits}`;
  return text ? `${base}&text=${encodeURIComponent(text)}` : base;
}

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const tok = argv[i];
    if (tok.startsWith('--')) {
      const key = tok.slice(2);
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        args[key] = true;
      } else {
        args[key] = next;
        i++;
      }
    } else {
      args._.push(tok);
    }
  }
  return args;
}

function nextId(leads) {
  let max = 0;
  for (const l of leads) {
    const m = String(l.id || '').match(/^L(\d+)$/);
    if (m) max = Math.max(max, parseInt(m[1], 10));
  }
  return `L${String(max + 1).padStart(4, '0')}`;
}

function todayIso() {
  return new Date().toISOString().split('T')[0];
}

function cmdInit() {
  ensureStore();
  console.log(JSON.stringify({
    ok: true,
    leads_json: JSON_PATH,
    leads_csv: CSV_PATH,
    screenshots_dir: SCREENSHOTS_DIR,
  }, null, 2));
}

function cmdAdd(args) {
  let payload = args;
  if (args['json-file']) {
    payload = JSON.parse(fs.readFileSync(args['json-file'], 'utf8'));
  }

  const items = Array.isArray(payload) ? payload : [payload];
  const leads = loadLeads();
  const added = [];
  const duplicates = [];

  for (const item of items) {
    const phone = normalizeZwPhone(item.phone);
    if (!phone || phone.length < 10) {
      console.error(`Skipping invalid phone: "${item.phone}" (name: "${item.name || ''}")`);
      continue;
    }

    const existing = leads.find((l) => l.phone === phone);
    if (existing) {
      duplicates.push({ phone, existing_id: existing.id, existing_name: existing.name });
      continue;
    }

    const category = VALID_CATEGORIES.includes(item.category) ? item.category : 'hairdresser';
    const platform = VALID_PLATFORMS.includes(item.platform) ? item.platform : 'tiktok';
    const status = VALID_STATUSES.includes(item.status) ? item.status : (item.pitch ? 'drafted' : 'new');
    const pitch = item.pitch || '';
    const now = new Date().toISOString();

    const record = {
      id: nextId(leads),
      name: (item.name || 'Unknown Stylist').trim(),
      phone,
      category,
      platform,
      handle: (item.handle || '').trim(),
      suburb: (item.suburb || 'Harare').trim(),
      specialty: (item.specialty || '').trim(),
      status,
      screenshot: (item.screenshot || '').trim(),
      pitch,
      last_reply: '',
      notes: (item.notes || '').trim(),
      next_followup: item.next_followup || '',
      tenant_id: null,
      booking_code: '',
      wa_web_url: buildWaWebUrl(phone, pitch),
      created_at: now,
      updated_at: now,
    };

    leads.push(record);
    added.push(record);
  }

  saveLeads(leads);
  console.log(JSON.stringify({ ok: true, added_count: added.length, duplicate_count: duplicates.length, added, duplicates }, null, 2));
}

function cmdList(args) {
  let leads = loadLeads();
  if (args.status) leads = leads.filter((l) => l.status === args.status);
  if (args.category) leads = leads.filter((l) => l.category === args.category);
  if (args.platform) leads = leads.filter((l) => l.platform === args.platform);
  if (args.phone) {
    const norm = normalizeZwPhone(args.phone);
    leads = leads.filter((l) => l.phone === norm);
  }
  if (args.limit) leads = leads.slice(0, parseInt(args.limit, 10));

  console.log(JSON.stringify({ count: leads.length, leads }, null, 2));
}

function cmdUpdate(args) {
  const leads = loadLeads();
  let lead = null;
  if (args.id) {
    lead = leads.find((l) => l.id === args.id);
  } else if (args.phone) {
    const norm = normalizeZwPhone(args.phone);
    lead = leads.find((l) => l.phone === norm);
  }

  if (!lead) {
    console.error('Lead not found. Provide --id <L0001> or --phone <+263...>');
    process.exit(1);
  }

  if (args.status) {
    if (!VALID_STATUSES.includes(args.status)) {
      console.error(`Invalid status "${args.status}". Valid: ${VALID_STATUSES.join(', ')}`);
      process.exit(1);
    }
    lead.status = args.status;
    if (args.status === 'messaged' && !args['next-followup']) {
      const d = new Date();
      d.setDate(d.getDate() + 3);
      lead.next_followup = d.toISOString().split('T')[0];
    }
  }
  if (args.name !== undefined) lead.name = args.name;
  if (args.suburb !== undefined) lead.suburb = args.suburb;
  if (args.specialty !== undefined) lead.specialty = args.specialty;
  if (args.screenshot !== undefined) lead.screenshot = args.screenshot;
  if (args.pitch !== undefined) {
    lead.pitch = args.pitch;
    lead.wa_web_url = buildWaWebUrl(lead.phone, lead.pitch);
  }
  if (args['last-reply'] !== undefined) lead.last_reply = args['last-reply'];
  if (args.notes !== undefined) lead.notes = args.notes;
  if (args['next-followup'] !== undefined) lead.next_followup = args['next-followup'];
  if (args['tenant-id'] !== undefined) lead.tenant_id = parseInt(args['tenant-id'], 10);
  if (args['booking-code'] !== undefined) lead.booking_code = args['booking-code'];
  lead.updated_at = new Date().toISOString();

  saveLeads(leads);
  console.log(JSON.stringify({ ok: true, lead }, null, 2));
}

function cmdDueFollowups() {
  const leads = loadLeads();
  const today = todayIso();
  const due = leads.filter((l) => {
    if (['onboarded', 'not_interested'].includes(l.status)) return false;
    if (l.next_followup && l.next_followup <= today) return true;
    return false;
  });
  console.log(JSON.stringify({ today, due_count: due.length, due }, null, 2));
}

function cmdStats() {
  const leads = loadLeads();
  const today = todayIso();
  const byStatus = {};
  const byCategory = {};
  const byPlatform = {};
  let messagedToday = 0;

  for (const l of leads) {
    byStatus[l.status] = (byStatus[l.status] || 0) + 1;
    byCategory[l.category] = (byCategory[l.category] || 0) + 1;
    byPlatform[l.platform] = (byPlatform[l.platform] || 0) + 1;
    if (l.status === 'messaged' && String(l.updated_at || '').startsWith(today)) {
      messagedToday++;
    }
  }

  const dailyCap = 20;
  console.log(JSON.stringify({
    total_leads: leads.length,
    messaged_today: messagedToday,
    remaining_today_cap: Math.max(0, dailyCap - messagedToday),
    by_status: byStatus,
    by_category: byCategory,
    by_platform: byPlatform,
  }, null, 2));
}

function cmdWaUrl(args) {
  const leads = loadLeads();
  let phone = args.phone ? normalizeZwPhone(args.phone) : '';
  let text = args.text || '';

  if (args.id) {
    const lead = leads.find((l) => l.id === args.id);
    if (!lead) {
      console.error(`Lead ${args.id} not found.`);
      process.exit(1);
    }
    phone = lead.phone;
    text = args.text !== undefined ? args.text : (lead.pitch || '');
  }

  if (!phone) {
    console.error('Provide --id <L0001> or --phone <number>');
    process.exit(1);
  }
  console.log(JSON.stringify({
    phone,
    wa_web_url: buildWaWebUrl(phone, text),
  }, null, 2));
}

async function cmdSyncTenants() {
  const leads = loadLeads();
  require('dotenv').config({ path: path.join(REPO_ROOT, '.env') });
  const db = require(path.join(REPO_ROOT, 'config', 'db'));
  try {
    const res = await db.query('SELECT id, name, owner_phone, booking_code, subscription_status FROM tenants');
    const tenantByPhone = new Map();
    for (const t of res.rows) {
      tenantByPhone.set(normalizeZwPhone(t.owner_phone), t);
    }

    const synced = [];
    for (const l of leads) {
      const match = tenantByPhone.get(l.phone);
      if (match && (l.status !== 'onboarded' || l.tenant_id !== match.id)) {
        l.status = 'onboarded';
        l.tenant_id = match.id;
        l.booking_code = match.booking_code;
        l.updated_at = new Date().toISOString();
        synced.push({ lead_id: l.id, name: l.name, tenant_id: match.id, booking_code: match.booking_code });
      }
    }

    saveLeads(leads);
    console.log(JSON.stringify({ ok: true, tenants_checked: res.rows.length, newly_synced: synced }, null, 2));
  } finally {
    await db.pool.end();
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const cmd = args._[0];

  switch (cmd) {
    case 'init': return cmdInit();
    case 'add': return cmdAdd(args);
    case 'list': return cmdList(args);
    case 'update': return cmdUpdate(args);
    case 'due-followups': return cmdDueFollowups();
    case 'stats': return cmdStats();
    case 'wa-url': return cmdWaUrl(args);
    case 'sync-tenants': return await cmdSyncTenants();
    default:
      console.log(`OnTime Growth Agent — Leads CLI
Commands:
  init                                    Initialize leads/leads.json, leads.csv & screenshots/
  add --name ... --phone ... [options]    Add lead (or --json-file batch.json)
  list [--status ...] [--category ...]    List leads
  update --id L0001 [--status ...]        Update lead fields/pitch/notes/followup
  due-followups                           Show leads due for follow-up today
  wa-url --id L0001 [--text "..."]        Generate WhatsApp Web compose URL (pre-fills input)
  sync-tenants                            Sync local leads with OnTime PostgreSQL tenants
  stats                                   Show funnel summary & daily anti-ban cap`);
  }
}

main().catch((err) => {
  console.error('Error:', err.message);
  process.exit(1);
});
