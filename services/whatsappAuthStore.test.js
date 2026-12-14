const test = require('node:test');
const assert = require('node:assert/strict');
const { createPostgresAuthState, hasSavedCredentials } = require('./whatsappAuthStore');

function createInMemoryAuthQuery() {
  const rows = new Map(); // `${session_id}::${key_id}` -> data_json

  const queryFn = async (sql, params = []) => {
    const normalizedSql = String(sql).trim();

    if (/^CREATE TABLE IF NOT EXISTS whatsapp_auth_state/i.test(normalizedSql)) {
      return { rows: [] };
    }

    if (/SELECT 1 FROM whatsapp_auth_state WHERE session_id = \$1 AND key_id = 'creds'/i.test(normalizedSql)) {
      const [sessionId] = params;
      return { rows: rows.has(`${sessionId}::creds`) ? [{ '?column?': 1 }] : [] };
    }

    if (/SELECT data_json FROM whatsapp_auth_state WHERE session_id = \$1 AND key_id = \$2/i.test(normalizedSql)) {
      const [sessionId, keyId] = params;
      const val = rows.get(`${sessionId}::${keyId}`);
      return { rows: val !== undefined ? [{ data_json: val }] : [] };
    }

    if (/SELECT key_id, data_json\s+FROM whatsapp_auth_state\s+WHERE session_id = \$1 AND key_id = ANY\(\$2::text\[\]\)/i.test(normalizedSql)) {
      const [sessionId, keyIds] = params;
      const matched = [];
      for (const keyId of keyIds || []) {
        const val = rows.get(`${sessionId}::${keyId}`);
        if (val !== undefined) {
          matched.push({ key_id: keyId, data_json: val });
        }
      }
      return { rows: matched };
    }

    if (/INSERT INTO whatsapp_auth_state[\s\S]*FROM UNNEST\(\$2::text\[\], \$3::text\[\]\)/i.test(normalizedSql)) {
      const [sessionId, keyIds, dataJsons] = params;
      for (let i = 0; i < (keyIds || []).length; i++) {
        rows.set(`${sessionId}::${keyIds[i]}`, dataJsons[i]);
      }
      return { rows: [] };
    }

    if (/INSERT INTO whatsapp_auth_state[\s\S]*VALUES \(\$1, 'creds', \$2/i.test(normalizedSql)) {
      const [sessionId, dataJson] = params;
      rows.set(`${sessionId}::creds`, dataJson);
      return { rows: [] };
    }

    if (/DELETE FROM whatsapp_auth_state\s+WHERE session_id = \$1 AND key_id = ANY\(\$2::text\[\]\)/i.test(normalizedSql)) {
      const [sessionId, keyIds] = params;
      for (const keyId of keyIds || []) {
        rows.delete(`${sessionId}::${keyId}`);
      }
      return { rows: [] };
    }

    if (/DELETE FROM whatsapp_auth_state WHERE session_id = \$1$/i.test(normalizedSql)) {
      const [sessionId] = params;
      for (const k of Array.from(rows.keys())) {
        if (k.startsWith(`${sessionId}::`)) {
          rows.delete(k);
        }
      }
      return { rows: [] };
    }

    throw new Error(`Unexpected SQL in mock: ${normalizedSql}`);
  };

  return { queryFn, rows };
}

test('createPostgresAuthState persists creds, Signal keys, and Buffer fields across simulated redeploys', async () => {
  const baileys = await import('@whiskeysockets/baileys');
  const { queryFn, rows } = createInMemoryAuthQuery();

  assert.equal(await hasSavedCredentials({ queryFn, sessionId: 'prod' }), false);

  // First boot (empty DB) initializes fresh creds and saves them
  const firstBoot = await createPostgresAuthState({
    queryFn,
    baileys,
    sessionId: 'prod',
  });
  firstBoot.state.creds.me = { id: '919999999999:1@s.whatsapp.net', name: 'Dept Bot' };
  await firstBoot.saveCreds();

  assert.equal(await hasSavedCredentials({ queryFn, sessionId: 'prod' }), true);

  const preKeyPayload = {
    keyPair: {
      public: Buffer.from('01020304', 'hex'),
      private: Buffer.from('05060708', 'hex'),
    },
  };
  await firstBoot.state.keys.set({
    'pre-key': {
      '1': preKeyPayload,
      '2': { marker: 'to-delete' },
    },
    'app-state-sync-key': {
      k1: { keyData: Buffer.from('aabbccdd', 'hex') },
    },
  });
  await firstBoot.state.keys.set({
    'pre-key': { '2': null },
  });
  await firstBoot.flushPendingWrites();

  // Simulated Render redeploy: new in-memory adapter reading the same PostgreSQL rows
  const secondBoot = await createPostgresAuthState({
    queryFn,
    baileys,
    sessionId: 'prod',
  });

  assert.equal(secondBoot.state.creds.me?.id, '919999999999:1@s.whatsapp.net');
  assert.ok(Buffer.isBuffer(secondBoot.state.creds.noiseKey.public));
  assert.deepEqual(
    secondBoot.state.creds.noiseKey.public,
    firstBoot.state.creds.noiseKey.public
  );

  const fetchedPreKeys = await secondBoot.state.keys.get('pre-key', ['1', '2', 'missing']);
  assert.ok(Buffer.isBuffer(fetchedPreKeys['1'].keyPair.public));
  assert.equal(fetchedPreKeys['1'].keyPair.public.toString('hex'), '01020304');
  assert.equal(fetchedPreKeys['2'], null);
  assert.equal(fetchedPreKeys['missing'], null);

  const fetchedSyncKeys = await secondBoot.state.keys.get('app-state-sync-key', ['k1']);
  assert.equal(
    Buffer.from(fetchedSyncKeys.k1.keyData).toString('hex'),
    'aabbccdd'
  );

  // Separate sessionId isolation + clearSession cleanup
  const otherBoot = await createPostgresAuthState({
    queryFn,
    baileys,
    sessionId: 'local-dev',
  });
  await otherBoot.saveCreds();
  assert.ok(rows.has('local-dev::creds'));

  await secondBoot.clearSession();
  assert.equal(rows.has('prod::creds'), false);
  assert.equal(rows.has('prod::pre-key:1'), false);
  assert.equal(rows.has('local-dev::creds'), true);
});
