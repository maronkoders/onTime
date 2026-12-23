require('dotenv').config();
const { Pool, types } = require('pg');
const fs = require('fs');
const path = require('path');
const logger = require('../utils/logger');

// Force pg to interpret TIMESTAMP WITHOUT TIME ZONE as UTC
// OID 1114 = timestamp without time zone
// Without this, pg uses the local machine timezone, causing offset bugs
types.setTypeParser(1114, (str) => new Date(str + 'Z'));

const dbUrl = process.env.DATABASE_URL || '';

function shouldUseSsl(url) {
  if (!url) return false;
  if (process.env.DB_SSL === 'false') return false;
  if (process.env.DB_SSL === 'true') return true;
  if (/sslmode=disable/i.test(url)) return false;
  if (/sslmode=(require|verify-ca|verify-full)/i.test(url)) return true;
  // Enable SSL automatically for any non-local hosted PostgreSQL (Neon, Render, Supabase, Railway, Aiven, etc.)
  const isLocal = /@(localhost|127\.0\.0\.1|::1)(:|\/|$)/i.test(url);
  return !isLocal;
}

const useSsl = shouldUseSsl(dbUrl);

function sanitizeConnectionString(url) {
  if (!url) return url;
  try {
    const parsed = new URL(url);
    parsed.searchParams.delete('channel_binding');
    if (useSsl) parsed.searchParams.delete('sslmode');
    return parsed.toString();
  } catch (_) {
    return url;
  }
}

function extractSafeHost(url) {
  if (!url) return 'not-configured';
  try {
    const parsed = new URL(url);
    return `${parsed.hostname}/${parsed.pathname.replace(/^\//, '')}`;
  } catch (_) {
    return 'unknown-host';
  }
}

const dbHost = extractSafeHost(dbUrl);
const appEnv = process.env.APP_ENV || process.env.NODE_ENV || 'development';

logger.info(`PostgreSQL pool configured (env: ${appEnv}, host: ${dbHost}, SSL: ${useSsl ? 'enabled' : 'disabled'})`);

const pool = new Pool({
  connectionString: sanitizeConnectionString(dbUrl),
  ssl: useSsl ? { rejectUnauthorized: false } : false,
  max: 10,
  idleTimeoutMillis: 30000,
  connectionTimeoutMillis: 15000,
});

pool.on('error', (err) => {
  logger.error('Unexpected PostgreSQL pool error', err);
});

async function query(text, params) {
  const start = Date.now();
  try {
    const result = await pool.query(text, params);
    const duration = Date.now() - start;
    logger.debug(`Query executed in ${duration}ms: ${text.substring(0, 80)}`);
    return result;
  } catch (err) {
    logger.error(`Query error: ${err.message}`, { text, params });
    throw err;
  }
}

async function initDatabase() {
  try {
    const schemaPath = path.join(__dirname, '..', 'sql', 'schema.sql');
    const schema = fs.readFileSync(schemaPath, 'utf-8');
    await pool.query(schema);
    logger.info('Database schema initialized successfully');
  } catch (err) {
    logger.error('Failed to initialize database schema', err);
    throw err;
  }
}

async function getClient() {
  return pool.connect();
}

module.exports = { query, initDatabase, getClient, pool, dbHost };
