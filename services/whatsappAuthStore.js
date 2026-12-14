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
 * Creates a Baileys-compatible `{ state, saveCreds, clearSession }` backed by PostgreSQL.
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
  const keyLocks = new Map();

  const withKeyLock = (lockKey, task) => {
    const prev = keyLocks.get(lockKey) || Promise.resolve();
    const run = prev.catch(() => {}).then(task);
    const tail = run.finally(() => {
      if (keyLocks.get(lockKey) === tail) {
        keyLocks.delete(lockKey);
      }
    });
    keyLocks.set(lockKey, tail);
    return run;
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

  const writeRecord = async (keyId, value) => {
    const serialized = JSON.stringify(value, BufferJSON.replacer);
    return withKeyLock(keyId, () =>
      queryFn(
        `INSERT INTO whatsapp_auth_state (session_id, key_id, data_json, updated_at)
         VALUES ($1, $2, $3, NOW())
         ON CONFLICT (session_id, key_id)
         DO UPDATE SET data_json = EXCLUDED.data_json, updated_at = NOW()`,
        [normalizedSessionId, keyId, serialized]
      )
    );
  };

  const removeRecord = async (keyId) =>
    withKeyLock(keyId, () =>
      queryFn(
        `DELETE FROM whatsapp_auth_state WHERE session_id = $1 AND key_id = $2`,
        [normalizedSessionId, keyId]
      )
    );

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
          const tasks = [];
          for (const category of Object.keys(data || {})) {
            const entries = data[category] || {};
            for (const id of Object.keys(entries)) {
              const value = entries[id];
              const keyId = `${category}:${id}`;
              tasks.push(value ? writeRecord(keyId, value) : removeRecord(keyId));
            }
          }
          await Promise.all(tasks);
        },
      },
    },
    saveCreds: async () => writeRecord('creds', creds),
    clearSession: async () => {
      keyLocks.clear();
      await queryFn(
        `DELETE FROM whatsapp_auth_state WHERE session_id = $1`,
        [normalizedSessionId]
      );
    },
  };
}

module.exports = {
  createPostgresAuthState,
};
