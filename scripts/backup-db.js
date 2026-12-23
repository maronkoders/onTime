require('dotenv').config();
const fs = require('fs');
const path = require('path');
const db = require('../config/db');

const BACKUP_TABLES = [
  'tenants',
  'services',
  'appointments',
  'clients',
  'subscriptions',
  'subscription_fees',
  'revenue_records',
  'system_settings',
  'super_admins',
  'schema_migrations',
];

async function runBackup() {
  const envName = (process.env.APP_ENV || process.env.NODE_ENV || 'development').toLowerCase();
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupDir = path.join(__dirname, '..', 'backups');
  fs.mkdirSync(backupDir, { recursive: true });

  const snapshot = {
    created_at: new Date().toISOString(),
    environment: envName,
    db_host: db.dbHost || 'unknown',
    tables: {},
  };

  console.log(`📦 Starting OnTime database snapshot (${envName} @ ${snapshot.db_host})...`);

  for (const table of BACKUP_TABLES) {
    try {
      const res = await db.query(`SELECT * FROM ${table}`);
      snapshot.tables[table] = res.rows;
      console.log(`   ✅ ${table}: ${res.rows.length} row(s)`);
    } catch (err) {
      if (err.code === '42P01') {
        console.log(`   ⏭️  ${table}: table not present, skipping`);
      } else {
        throw err;
      }
    }
  }

  const outPath = path.join(backupDir, `ontime_backup_${envName}_${timestamp}.json`);
  fs.writeFileSync(outPath, JSON.stringify(snapshot, null, 2), 'utf8');
  const sizeKb = (fs.statSync(outPath).size / 1024).toFixed(1);
  console.log(`\n✅ Backup saved: ${outPath} (${sizeKb} KB)`);
  return outPath;
}

if (require.main === module) {
  runBackup()
    .then(() => process.exit(0))
    .catch((err) => {
      console.error('❌ Backup failed:', err.message);
      process.exit(1);
    });
}

module.exports = { runBackup };
