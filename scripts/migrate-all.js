require('dotenv').config();
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const db = require('../config/db');
const bcrypt = require('bcryptjs');

// Forward-only migration registry (NEVER edit or reorder already-applied files; always append a new file)
const migrations = [
  {
    name: 'Base Schema',
    file: 'schema.sql',
    description: 'Creates tenants, services, appointments tables'
  },
  {
    name: 'Tenant Subscription Columns',
    file: 'migration_add_subscription.sql',
    description: 'Adds subscription columns to tenants table'
  },
  {
    name: 'Subscription Fees',
    file: 'migration_subscription_fees.sql',
    description: 'Creates subscription_fees table with default plans',
    seedFunction: deduplicateSubscriptionFees
  },
  {
    name: 'Subscriptions',
    file: 'migration_subscriptions.sql',
    description: 'Creates subscriptions table for tracking tenant subscriptions',
    seedFunction: seedSubscriptions
  },
  {
    name: 'Revenue Records',
    file: 'migration_revenue_records.sql',
    description: 'Creates revenue_records table for tracking revenue'
  },
  {
    name: 'Clients Table',
    file: 'migration_clients.sql',
    description: 'Creates clients table for returning client recognition'
  },
  {
    name: 'Reschedule Count',
    file: 'migration_reschedule_count.sql',
    description: 'Adds reschedule_count column to appointments table'
  },
  {
    name: 'Appointments Updated At',
    file: 'migration_appointments_updated_at.sql',
    description: 'Adds updated_at column to appointments table (needed for rescheduling)'
  },
  {
    name: 'Super Admins',
    file: 'migration_super_admins.sql',
    description: 'Creates super_admins table for web dashboard authentication',
    seedFunction: seedSuperAdmins
  },
  {
    name: 'Customer Reminders Setting',
    file: 'migration_customer_reminders.sql',
    description: 'Adds send_customer_reminders column to tenants table'
  },
  {
    name: 'WhatsApp Baileys Auth State',
    file: 'migration_whatsapp_auth.sql',
    description: 'Creates whatsapp_auth_state table for persistent Baileys sessions in PostgreSQL',
    seedFunction: ensureSystemSettingsDescription
  },
  {
    name: 'Persistent PostgreSQL Sessions',
    file: 'migration_sessions.sql',
    description: 'Creates user_sessions and admin_sessions tables in PostgreSQL'
  },
  {
    name: 'Booking Deposits & POP Verification',
    file: 'migration_booking_deposits.sql',
    description: 'Adds per-salon deposit settings and appointment POP verification columns'
  },
  {
    name: 'Short Setup Link Tokens',
    file: 'migration_setup_tokens.sql',
    description: 'Creates setup_tokens table for short 12-character /s/<token> links'
  },
  {
    name: 'Appointment Lifecycle & Cancellation Reasons',
    file: 'migration_appointment_lifecycle.sql',
    description: 'Adds cancellation_reason, cancelled_by, cancelled_at, and completed_at to appointments'
  },
  {
    name: 'Service Provider Types & Barber Service Variations',
    file: 'migration_service_provider_types.sql',
    description: 'Adds admin-managed service provider types, tenant assignment, and service grouping metadata'
  },
  {
    name: 'Tenant GPS Location Coordinates',
    file: 'migration_tenant_gps_location.sql',
    description: 'Adds latitude and longitude columns to tenants for WhatsApp shared GPS pins'
  },
  {
    name: 'Super Admin Email Login & OTP Verification',
    file: 'migration_super_admin_email_auth.sql',
    description: 'Adds email and OTP verification columns to super_admins for email-based login'
  }
];

// Patterns that can destroy live user data if accidentally added to a migration
const DESTRUCTIVE_SQL_PATTERNS = [
  /\bDROP\s+TABLE\b/i,
  /\bDROP\s+SCHEMA\b/i,
  /\bDROP\s+DATABASE\b/i,
  /\bDROP\s+COLUMN\b/i,
  /\bTRUNCATE\b/i,
  /\bDELETE\s+FROM\b/i,
];

function assertMigrationIsNonDestructive(filename, sql) {
  // Strip SQL comments before scanning (unless explicitly opted in with -- @allow-destructive)
  if (/--\s*@allow-destructive\b/i.test(sql)) {
    return;
  }
  const stripped = sql
    .replace(/--.*$/gm, '')
    .replace(/\/\*[\s\S]*?\*\//g, '');

  for (const pattern of DESTRUCTIVE_SQL_PATTERNS) {
    if (pattern.test(stripped)) {
      throw new Error(
        `BLOCKED destructive SQL (${pattern.source}) in ${filename}. ` +
        `Production migrations must be additive/non-destructive (ADD COLUMN / CREATE TABLE). ` +
        `If intentionally required after backup, mark the file with "-- @allow-destructive".`
      );
    }
  }
}

function sha256(content) {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

async function ensureMigrationsTable() {
  await db.query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id SERIAL PRIMARY KEY,
      filename VARCHAR(255) UNIQUE NOT NULL,
      name VARCHAR(255) NOT NULL,
      checksum VARCHAR(64) NOT NULL,
      applied_at TIMESTAMP DEFAULT NOW()
    )
  `);
}

async function getAppliedMigrations() {
  const res = await db.query('SELECT filename, checksum FROM schema_migrations');
  return new Map(res.rows.map((r) => [r.filename, r.checksum]));
}

async function executeSqlFileTransactional(filename, sql) {
  const statements = sql
    .split(';')
    .map((s) => s.trim())
    .filter((s) => s.length > 0);

  const client = await db.getClient();
  try {
    await client.query('BEGIN');
    for (const statement of statements) {
      if (!statement) continue;
      // Use a savepoint per statement so idempotent "already exists" on legacy DBs never aborts the whole transaction
      await client.query('SAVEPOINT stmt_sp');
      try {
        await client.query(statement);
        await client.query('RELEASE SAVEPOINT stmt_sp');
      } catch (stmtErr) {
        await client.query('ROLLBACK TO SAVEPOINT stmt_sp');
        if (
          stmtErr.code === '42P07' || // duplicate_table
          stmtErr.code === '42701' || // duplicate_column
          stmtErr.code === '42710' || // duplicate_object
          /already exists|duplicate/i.test(stmtErr.message)
        ) {
          // Safe idempotent skip for legacy databases adopting schema_migrations for the first time
        } else {
          throw stmtErr;
        }
      }
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function seedSubscriptions() {
  const tenantsResult = await db.query(
    'SELECT id, is_active, trial_ends_at, subscription_ends_at, created_at FROM tenants'
  );
  const tenants = tenantsResult.rows;

  let seededCount = 0;
  for (const tenant of tenants) {
    const existingSub = await db.query(
      'SELECT id FROM subscriptions WHERE tenant_id = $1 LIMIT 1',
      [tenant.id]
    );
    if (existingSub.rows.length > 0) continue;

    const startDate = tenant.created_at || new Date();
    let expiryDate;
    let status = 'trial';

    if (tenant.trial_ends_at) {
      expiryDate = tenant.trial_ends_at;
    } else if (tenant.subscription_ends_at) {
      expiryDate = tenant.subscription_ends_at;
      status = 'active';
    } else {
      expiryDate = new Date(Date.now() + 14 * 24 * 60 * 60 * 1000);
    }

    await db.query(
      `INSERT INTO subscriptions (tenant_id, start_date, expiry_date, subscription_status, created_at, updated_at)
       VALUES ($1, $2, $3, $4, NOW(), NOW())`,
      [tenant.id, startDate, expiryDate, status]
    );
    seededCount++;
  }
  if (seededCount > 0) {
    console.log(`     ✅ Seeded subscriptions for ${seededCount} tenant(s)`);
  }
}

async function deduplicateSubscriptionFees() {
  await db.query(`
    DELETE FROM subscription_fees a
    USING subscription_fees b
    WHERE a.id > b.id AND a.name = b.name
  `);
  await db.query('CREATE UNIQUE INDEX IF NOT EXISTS idx_subscription_fees_name ON subscription_fees(name)');
}

async function ensureSystemSettingsDescription() {
  await db.query('ALTER TABLE system_settings ADD COLUMN IF NOT EXISTS description TEXT');
}

async function seedSuperAdmins() {
  const username = process.env.SUPER_ADMIN_USERNAME || 'hyfos';
  const password = process.env.SUPER_ADMIN_PASSWORD || 'hyfos2305';

  if (process.env.NODE_ENV === 'production' && !process.env.SUPER_ADMIN_PASSWORD) {
    console.warn('     ⚠️  WARNING: SUPER_ADMIN_PASSWORD is not set in production! Change the default password immediately via /admin/settings.');
  }

  const existingAdmin = await db.query(
    'SELECT id FROM super_admins WHERE username = $1',
    [username]
  );
  if (existingAdmin.rows.length > 0) return;

  const passwordHash = await bcrypt.hash(password, 10);
  await db.query(
    'INSERT INTO super_admins (username, password_hash) VALUES ($1, $2)',
    [username, passwordHash]
  );
  console.log(`     ✅ Created initial super admin: ${username}`);
}

async function runMigrations() {
  console.log('🚀 Checking database migrations (forward-only, non-destructive)...');

  try {
    await ensureMigrationsTable();
    const applied = await getAppliedMigrations();
    let newlyApplied = 0;

    for (let i = 0; i < migrations.length; i++) {
      const migration = migrations[i];
      const sqlPath = path.join(__dirname, '..', 'sql', migration.file);
      const sql = fs.readFileSync(sqlPath, 'utf8');
      const checksum = sha256(sql);

      if (applied.has(migration.file)) {
        const recordedChecksum = applied.get(migration.file);
        if (recordedChecksum !== checksum) {
          console.warn(
            `⚠️  Migration "${migration.file}" was modified after being applied. ` +
            `Skipping re-run to protect existing data — create a new migration file for schema changes.`
          );
        }
        continue;
      }

      // Guardrail: reject destructive SQL before touching the database
      assertMigrationIsNonDestructive(migration.file, sql);

      console.log(`  [${i + 1}/${migrations.length}] Applying ${migration.name} (${migration.file})...`);
      await executeSqlFileTransactional(migration.file, sql);

      if (migration.seedFunction) {
        await migration.seedFunction();
      }

      await db.query(
        `INSERT INTO schema_migrations (filename, name, checksum)
         VALUES ($1, $2, $3)
         ON CONFLICT (filename) DO NOTHING`,
        [migration.file, migration.name, checksum]
      );

      newlyApplied++;
      console.log(`  ✅ Applied ${migration.file}`);
    }

    if (newlyApplied === 0) {
      console.log(`✅ Database schema up to date (${migrations.length}/${migrations.length} migrations already applied)`);
    } else {
      console.log(`✅ Applied ${newlyApplied} new migration(s) cleanly (${migrations.length} total tracked)`);
    }
    return true;
  } catch (err) {
    console.error('\n❌ Migration failed (rolled back safely):', err.message);
    throw err;
  }
}

if (require.main === module) {
  runMigrations()
    .then(() => process.exit(0))
    .catch(() => process.exit(1));
}

module.exports = { runMigrations, assertMigrationIsNonDestructive, migrations };
