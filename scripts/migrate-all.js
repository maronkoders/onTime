require('dotenv').config();
const fs = require('fs');
const path = require('path');
const db = require('../config/db');
const bcrypt = require('bcryptjs');

// Migration order - dependencies first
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
  }
];

async function executeSqlFile(filename) {
  const sqlFile = path.join(__dirname, '..', 'sql', filename);
  const sql = fs.readFileSync(sqlFile, 'utf8');
  
  // Split by semicolon and filter out empty statements
  const statements = sql
    .split(';')
    .map(s => s.trim())
    .filter(s => s.length > 0);
  
  for (const statement of statements) {
    if (statement) {
      await db.query(statement);
    }
  }
}

async function seedSubscriptions() {
  console.log('  🌱 Seeding subscriptions for existing tenants...');
  
  // Get all existing tenants
  const tenantsResult = await db.query('SELECT id, is_active, trial_ends_at, subscription_ends_at, created_at FROM tenants');
  const tenants = tenantsResult.rows;
  
  console.log(`     Found ${tenants.length} tenants to process...`);
  
  let seededCount = 0;
  let skippedCount = 0;
  
  for (const tenant of tenants) {
    // Check if tenant already has a subscription record
    const existingSub = await db.query(
      'SELECT id FROM subscriptions WHERE tenant_id = $1 LIMIT 1',
      [tenant.id]
    );
    
    if (existingSub.rows.length > 0) {
      skippedCount++;
      continue;
    }
    
    // Determine subscription details based on tenant's current status
    let startDate = tenant.created_at || new Date();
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
    
    // Insert subscription record
    await db.query(
      `INSERT INTO subscriptions (tenant_id, start_date, expiry_date, subscription_status, created_at, updated_at)
       VALUES ($1, $2, $3, $4, NOW(), NOW())`,
      [tenant.id, startDate, expiryDate, status]
    );
    
    seededCount++;
  }
  
  console.log(`     ✅ Seeded: ${seededCount}, Skipped: ${skippedCount}`);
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
  console.log('  🌱 Seeding initial super admin...');

  const username = process.env.SUPER_ADMIN_USERNAME || 'hyfos';
  const password = process.env.SUPER_ADMIN_PASSWORD || 'hyfos2305';

  if (process.env.NODE_ENV === 'production' && !process.env.SUPER_ADMIN_PASSWORD) {
    console.warn('     ⚠️  WARNING: SUPER_ADMIN_PASSWORD is not set in production! Change the default password immediately via /admin/settings.');
  }

  // Check if any super admin already exists with this username
  const existingAdmin = await db.query(
    'SELECT id FROM super_admins WHERE username = $1',
    [username]
  );

  if (existingAdmin.rows.length > 0) {
    console.log(`     ⏭️  Super admin "${username}" already exists, skipping`);
    return;
  }

  const passwordHash = await bcrypt.hash(password, 10);

  await db.query(
    'INSERT INTO super_admins (username, password_hash) VALUES ($1, $2)',
    [username, passwordHash]
  );

  console.log(`     ✅ Created super admin: ${username}`);
}

async function runMigrations() {
  console.log('🚀 Starting database migrations...\n');
  
  try {
    for (let i = 0; i < migrations.length; i++) {
      const migration = migrations[i];
      console.log(`${i + 1}/${migrations.length}. ${migration.name}`);
      console.log(`   ${migration.description}`);
      
      try {
        await executeSqlFile(migration.file);
        console.log('   ✅ Migration successful');
        
        // Run seed function if exists
        if (migration.seedFunction) {
          await migration.seedFunction();
        }
      } catch (err) {
        // Check if error is because table/column already exists
        if (err.message.includes('already exists') || err.message.includes('duplicate')) {
          console.log('   ⏭️  Already applied, skipping');
        } else {
          throw err;
        }
      }
      
      console.log('');
    }
    
    console.log('✅ All migrations completed successfully!');
    return true;
  } catch (err) {
    console.error('\n❌ Migration failed:', err.message);
    throw err;
  }
}

// Only run automatically if called directly
if (require.main === module) {
  runMigrations()
    .then(() => process.exit(0))
    .catch(() => process.exit(1));
}

module.exports = { runMigrations };
