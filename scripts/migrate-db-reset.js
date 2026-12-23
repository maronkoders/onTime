require('dotenv').config();
const db = require('../config/db');
const { runMigrations } = require('./migrate-all');

/**
 * DEV-ONLY Database Reset Script
 *
 * Strictly blocked in production environments and requires an explicit
 * CLI confirmation flag (`--confirm-reset-dev`) so live data can NEVER
 * be dropped by accident.
 */
async function main() {
  const nodeEnv = (process.env.NODE_ENV || '').toLowerCase();
  const appEnv = (process.env.APP_ENV || '').toLowerCase();
  const isProdRender = Boolean(process.env.RENDER || process.env.RENDER_EXTERNAL_URL);

  if (nodeEnv === 'production' || appEnv === 'production' || isProdRender) {
    console.error('🛑 BLOCKED: migrate-db-reset CANNOT run in a production environment!');
    process.exit(1);
  }

  if (!process.argv.includes('--confirm-reset-dev')) {
    console.error('⚠️  Refusing to reset database without explicit confirmation flag.');
    console.error('   This command drops ALL tables and is strictly for DEV databases.');
    console.error('   Run: node scripts/migrate-db-reset.js --confirm-reset-dev');
    process.exit(1);
  }

  console.log('⚠️  DEV RESET: Dropping all tables in development database...');

  const tables = [
    'setup_tokens',
    'admin_sessions',
    'user_sessions',
    'whatsapp_auth_state',
    'revenue_records',
    'subscriptions',
    'subscription_fees',
    'appointments',
    'clients',
    'services',
    'tenants',
    'system_settings',
    'super_admins',
    'schema_migrations',
  ];

  try {
    for (const table of tables) {
      await db.query(`DROP TABLE IF EXISTS ${table} CASCADE`);
      console.log(`   ✅ Dropped ${table}`);
    }

    console.log('\n🚀 Re-running forward-only migrations...');
    await runMigrations();
    console.log('\n✅ Development database reset completed!');
    process.exit(0);
  } catch (err) {
    console.error('\n❌ Database reset failed:', err.message);
    process.exit(1);
  }
}

main();
