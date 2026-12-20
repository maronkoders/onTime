/**
 * PostgreSQL-backed Authentication State for @whiskeysockets/baileys (v7+)
 *
 * Persists WhatsApp Web multi-device credentials and Signal keys in the
 * `whatsapp_auth_state` PostgreSQL table so ephemeral hosts (Render Free,
 * Koyeb, Railway without volumes) never lose WhatsApp pairing on restart.
 */

const db = require('../config/db');
const logger = require('../utils/logger');

async function ensureAuthTable() {
  await db.query(`
    CREATE TABLE IF NOT EXISTS whatsapp_auth_state (
      key_type VARCHAR(64) NOT NULL,
      key_id TEXT NOT NULL,
      value TEXT NOT NULL,
      updated_at TIMESTAMP DEFAULT NOW(),
      PRIMARY KEY (key_type, key_id)
    )
  `);
}

async function clearPostgresAuthState() {
  try {
    await ensureAuthTable();
    await db.query('DELETE FROM whatsapp_auth_state');
    logger.info('Cleared Baileys auth state from PostgreSQL');
  } catch (err) {
    logger.error(`Failed to clear Baileys auth state: ${err.message}`);
    throw err;
  }
}

async function usePostgresAuthState(baileys) {
  const { BufferJSON, initAuthCreds, proto } = baileys;
  await ensureAuthTable();

  const readRecord = async (type, id) => {
    const res = await db.query(
      'SELECT value FROM whatsapp_auth_state WHERE key_type = $1 AND key_id = $2',
      [type, id]
    );
    if (!res.rows[0]) return null;
    try {
      return JSON.parse(res.rows[0].value, BufferJSON.reviver);
    } catch (err) {
      logger.error(`Corrupt Baileys auth record (${type}/${id}): ${err.message}`);
      return null;
    }
  };

  const writeRecord = async (type, id, data) => {
    const serialized = JSON.stringify(data, BufferJSON.replacer);
    await db.query(
      `INSERT INTO whatsapp_auth_state (key_type, key_id, value, updated_at)
       VALUES ($1, $2, $3, NOW())
       ON CONFLICT (key_type, key_id)
       DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
      [type, id, serialized]
    );
  };

  const creds = (await readRecord('creds', 'main')) || initAuthCreds();

  return {
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          if (!ids || ids.length === 0) return {};
          const res = await db.query(
            'SELECT key_id, value FROM whatsapp_auth_state WHERE key_type = $1 AND key_id = ANY($2::text[])',
            [type, ids]
          );
          const data = {};
          for (const row of res.rows) {
            try {
              let value = JSON.parse(row.value, BufferJSON.reviver);
              if (type === 'app-state-sync-key' && value) {
                value = proto.Message.AppStateSyncKeyData.fromObject(value);
              }
              if (value !== null && value !== undefined) {
                data[row.key_id] = value;
              }
            } catch (err) {
              logger.error(`Failed to parse Baileys key ${type}/${row.key_id}: ${err.message}`);
            }
          }
          return data;
        },

        set: async (data) => {
          const client = await db.getClient();
          try {
            await client.query('BEGIN');
            for (const type of Object.keys(data)) {
              const entries = data[type];
              if (!entries) continue;
              for (const id of Object.keys(entries)) {
                const value = entries[id];
                if (value !== null && value !== undefined) {
                  const serialized = JSON.stringify(value, BufferJSON.replacer);
                  await client.query(
                    `INSERT INTO whatsapp_auth_state (key_type, key_id, value, updated_at)
                     VALUES ($1, $2, $3, NOW())
                     ON CONFLICT (key_type, key_id)
                     DO UPDATE SET value = EXCLUDED.value, updated_at = NOW()`,
                    [type, id, serialized]
                  );
                } else {
                  await client.query(
                    'DELETE FROM whatsapp_auth_state WHERE key_type = $1 AND key_id = $2',
                    [type, id]
                  );
                }
              }
            }
            await client.query('COMMIT');
          } catch (err) {
            await client.query('ROLLBACK');
            logger.error(`Baileys keys.set transaction failed: ${err.message}`);
            throw err;
          } finally {
            client.release();
          }
        },

        clear: async () => {
          await db.query("DELETE FROM whatsapp_auth_state WHERE key_type <> 'creds'");
        },

        list: async function* (type) {
          const res = await db.query(
            'SELECT key_id, value FROM whatsapp_auth_state WHERE key_type = $1',
            [type]
          );
          for (const row of res.rows) {
            let value = JSON.parse(row.value, BufferJSON.reviver);
            if (type === 'app-state-sync-key' && value) {
              value = proto.Message.AppStateSyncKeyData.fromObject(value);
            }
            if (value !== null && value !== undefined) {
              yield [row.key_id, value];
            }
          }
        },

        listIds: async function* (type) {
          const res = await db.query(
            'SELECT key_id FROM whatsapp_auth_state WHERE key_type = $1',
            [type]
          );
          for (const row of res.rows) {
            yield row.key_id;
          }
        },
      },
    },

    saveCreds: async () => {
      await writeRecord('creds', 'main', creds);
    },
  };
}

module.exports = {
  usePostgresAuthState,
  clearPostgresAuthState,
};
