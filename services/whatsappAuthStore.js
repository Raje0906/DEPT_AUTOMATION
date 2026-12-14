/**
 * PostgreSQL-backed auth state adapter for @whiskeysockets/baileys.
 * Replaces ephemeral local filesystem storage so linked WhatsApp sessions
 * survive container restarts and cloud redeploys without rescanning QR codes.
 */

const CREATE_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS whatsapp_auth_state (
    session_id VARCHAR(64)  NOT NULL DEFAULT 'default',
    key_id     VARCHAR(255) NOT NULL,
    data_json  TEXT         NOT NULL,
    updated_at TIMESTAMPTZ  DEFAULT NOW(),
    PRIMARY KEY (session_id, key_id)
  )
`;

/**
 * Checks whether saved Baileys credentials already exist in PostgreSQL for a sessionId.
 */
async function hasSavedCredentials({ queryFn, sessionId = 'default' }) {
  if (typeof queryFn !== 'function') return false;
  const normalizedSessionId = String(sessionId || 'default').trim().slice(0, 64) || 'default';
  try {
    await queryFn(CREATE_TABLE_SQL);
    const res = await queryFn(
      `SELECT 1 FROM whatsapp_auth_state WHERE session_id = $1 AND key_id = 'creds' LIMIT 1`,
      [normalizedSessionId]
    );
    return Boolean(res?.rows?.length);
  } catch {
    return false;
  }
}

/**
 * Creates a Baileys-compatible `{ state, saveCreds, clearSession, flushPendingWrites }` backed by PostgreSQL.
 */
async function createPostgresAuthState({
  queryFn,
  baileys,
  sessionId = 'default',
}) {
  if (typeof queryFn !== 'function') {
    throw new Error('queryFn is required for createPostgresAuthState');
  }
  const { BufferJSON, initAuthCreds, proto } = baileys || {};
  if (!BufferJSON || typeof initAuthCreds !== 'function') {
    throw new Error('Valid Baileys exports (BufferJSON, initAuthCreds) are required');
  }

  const normalizedSessionId = String(sessionId || 'default').trim().slice(0, 64) || 'default';

  // Serialize writes on a single queue and batch keys.set so QR pairing never floods DB pool connections
  let writeQueue = Promise.resolve();
  const enqueueWrite = (task) => {
    const next = writeQueue.catch(() => {}).then(task);
    writeQueue = next;
    return next;
  };

  await queryFn(CREATE_TABLE_SQL);

  const readRecord = async (keyId) => {
    const res = await queryFn(
      `SELECT data_json FROM whatsapp_auth_state WHERE session_id = $1 AND key_id = $2`,
      [normalizedSessionId, keyId]
    );
    if (!res?.rows?.length) return null;
    return JSON.parse(res.rows[0].data_json, BufferJSON.reviver);
  };

  const creds = (await readRecord('creds')) || initAuthCreds();

  return {
    state: {
      creds,
      keys: {
        get: async (type, ids) => {
          const data = {};
          const uniqueIds = Array.from(new Set(ids || []));
          if (uniqueIds.length === 0) return data;

          const keyIds = uniqueIds.map((id) => `${type}:${id}`);
          const res = await queryFn(
            `SELECT key_id, data_json
             FROM whatsapp_auth_state
             WHERE session_id = $1 AND key_id = ANY($2::text[])`,
            [normalizedSessionId, keyIds]
          );

          const rawByKey = new Map();
          for (const row of res?.rows || []) {
            rawByKey.set(row.key_id, row.data_json);
          }

          for (const id of uniqueIds) {
            const raw = rawByKey.get(`${type}:${id}`);
            let value = raw ? JSON.parse(raw, BufferJSON.reviver) : null;
            if (type === 'app-state-sync-key' && value && proto?.Message?.AppStateSyncKeyData) {
              value = proto.Message.AppStateSyncKeyData.fromObject(value);
            }
            data[id] = value;
          }

          return data;
        },
        set: async (data) => {
          const upsertKeys = [];
          const upsertJsons = [];
          const deleteKeys = [];

          for (const category of Object.keys(data || {})) {
            const entries = data[category] || {};
            for (const id of Object.keys(entries)) {
              const value = entries[id];
              const keyId = `${category}:${id}`;
              if (value) {
                upsertKeys.push(keyId);
                upsertJsons.push(JSON.stringify(value, BufferJSON.replacer));
              } else {
                deleteKeys.push(keyId);
              }
            }
          }

          if (upsertKeys.length === 0 && deleteKeys.length === 0) return;

          await enqueueWrite(async () => {
            if (upsertKeys.length > 0) {
              await queryFn(
                `INSERT INTO whatsapp_auth_state (session_id, key_id, data_json, updated_at)
                 SELECT $1, k, d, NOW()
                 FROM UNNEST($2::text[], $3::text[]) AS t(k, d)
                 ON CONFLICT (session_id, key_id)
                 DO UPDATE SET data_json = EXCLUDED.data_json, updated_at = NOW()`,
                [normalizedSessionId, upsertKeys, upsertJsons]
              );
            }
            if (deleteKeys.length > 0) {
              await queryFn(
                `DELETE FROM whatsapp_auth_state
                 WHERE session_id = $1 AND key_id = ANY($2::text[])`,
                [normalizedSessionId, deleteKeys]
              );
            }
          });
        },
      },
    },
    saveCreds: async () =>
      enqueueWrite(() =>
        queryFn(
          `INSERT INTO whatsapp_auth_state (session_id, key_id, data_json, updated_at)
           VALUES ($1, 'creds', $2, NOW())
           ON CONFLICT (session_id, key_id)
           DO UPDATE SET data_json = EXCLUDED.data_json, updated_at = NOW()`,
          [normalizedSessionId, JSON.stringify(creds, BufferJSON.replacer)]
        )
      ),
    flushPendingWrites: async () => {
      await writeQueue.catch(() => {});
    },
    clearSession: async () => {
      await enqueueWrite(() =>
        queryFn(
          `DELETE FROM whatsapp_auth_state WHERE session_id = $1`,
          [normalizedSessionId]
        )
      );
    },
  };
}

module.exports = {
  createPostgresAuthState,
  hasSavedCredentials,
};
