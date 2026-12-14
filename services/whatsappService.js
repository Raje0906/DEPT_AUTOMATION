const path = require('path');
const fs = require('fs');
const pool = require('../db/pool');
const { createPostgresAuthState, hasSavedCredentials } = require('./whatsappAuthStore');

// Legacy local folder (cleaned up only on explicit WhatsApp logout if present)
const LEGACY_SESSION_DIR = path.join(__dirname, '..', 'data', 'whatsapp_session');
const WHATSAPP_SESSION_ID = process.env.WHATSAPP_SESSION_ID || 'default';

// ─── STRICT TESTING WHITELIST ────────────────────────────────────────────────
// The user specified that notifications must ONLY be sent to these 4 students:
const ALLOWED_ENROLLMENTS = new Set([
  'F23112050', // RAJE ADITYA YOGESH
  'F23112035', // PAL NIHAR NIKHIL
  'F23112061', // HOLE ANSHU NITIN
  'F23112151', // SOHAM ATUL SHELKE
]);

// Known verified mobile numbers for the allowed students and faculty
const ALLOWED_PHONE_NUMBERS = new Set([
  '9699616876', // Aditya Raje
  '9970024032', // Aditya Raje (alternate)
  '9404241539', // Nihar Pal
  '8446016602', // Anshu Hole
  '9970024042', // Soham Shelke
  '8830673864', // Faculty CYV (Ms. C. Y. Vakte)
]);

// Allowed Faculty IDs for testing
const ALLOWED_FACULTY_IDS = new Set([
  'CYV', // Ms. C. Y. Vakte
]);

let sock = null;
let connectionState = 'DISCONNECTED'; // 'DISCONNECTED' | 'CONNECTING' | 'QR_READY' | 'CONNECTED'
let latestQr = null;
let connectedUser = null;
let reconnectTimer = null;
let initPromise = null;
const openWaiters = new Set();

function resolveOpenWaiters(isOpen, reason = null) {
  for (const resolve of Array.from(openWaiters)) {
    openWaiters.delete(resolve);
    resolve({ ok: isOpen, reason });
  }
}

function waitForSocketOpen(timeoutMs = 15000) {
  if (connectionState === 'CONNECTED' && sock) {
    return Promise.resolve({ ok: true });
  }
  if (connectionState === 'QR_READY') {
    return Promise.resolve({ ok: false, reason: 'QR_READY' });
  }
  return new Promise((resolve) => {
    let settled = false;
    const done = (result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      openWaiters.delete(done);
      resolve(result);
    };
    const timer = setTimeout(() => done({ ok: false, reason: 'TIMEOUT' }), timeoutMs);
    openWaiters.add(done);
  });
}

/**
 * Checks if a recipient is allowed under the current test whitelist
 */
function isAllowedRecipient({ enrollment_no, phone, employee_id }) {
  if (enrollment_no && ALLOWED_ENROLLMENTS.has(String(enrollment_no).trim().toUpperCase())) {
    return true;
  }
  if (employee_id && ALLOWED_FACULTY_IDS.has(String(employee_id).trim().toUpperCase())) {
    return true;
  }
  if (phone) {
    const clean = String(phone).replace(/\D/g, '').slice(-10);
    if (ALLOWED_PHONE_NUMBERS.has(clean)) {
      return true;
    }
  }
  return false;
}

/**
 * Clean phone number to 10 digits
 */
function cleanPhoneNumber(phone) {
  if (!phone) return null;
  const digits = String(phone).replace(/\D/g, '').slice(-10);
  return digits.length === 10 ? digits : null;
}

/**
 * Initialize Baileys WhatsApp Connection
 */
async function initWhatsApp(options = { printTerminalQr: true }) {
  if (connectionState === 'CONNECTED' && sock) {
    return { status: connectionState, qr: latestQr };
  }
  if (initPromise) {
    return initPromise;
  }

  initPromise = (async () => {
    try {
      if (reconnectTimer) {
        clearTimeout(reconnectTimer);
        reconnectTimer = null;
      }
      if (sock) {
        try {
          sock.ev?.removeAllListeners();
          sock.end?.(undefined);
        } catch {
          // Ignore old socket cleanup errors
        }
        sock = null;
      }

      connectionState = 'CONNECTING';

      const baileys = await import('@whiskeysockets/baileys');
      const { makeWASocket, DisconnectReason, fetchLatestBaileysVersion } = baileys;
      const { Boom } = await import('@hapi/boom');
      const qrcode = (await import('qrcode-terminal')).default;
      const pino = (await import('pino')).default;

      const { state, saveCreds, clearSession, flushPendingWrites } = await createPostgresAuthState({
        queryFn: pool.query.bind(pool),
        baileys,
        sessionId: WHATSAPP_SESSION_ID,
      });
      let version;
      try {
        const v = await fetchLatestBaileysVersion();
        version = v.version;
      } catch {
        version = [2, 3000, 1043857760];
      }

      console.log(`[WhatsApp] Connecting with Baileys v${version.join('.')} (PostgreSQL session: ${WHATSAPP_SESSION_ID})...`);

      const currentSock = makeWASocket({
        version,
        auth: state,
        logger: pino({ level: 'silent' }),
        printQRInTerminal: false,
        browser: ['Ubuntu', 'Chrome', '120.0.0.0'],
      });
      sock = currentSock;

      currentSock.ev.on('creds.update', () => {
        if (sock !== currentSock) return;
        saveCreds().catch((err) => {
          console.error('[WhatsApp] Error saving credentials to PostgreSQL:', err.message);
        });
      });

      if (currentSock.ws) {
        currentSock.ws.on('error', (err) => {
          if (sock !== currentSock) return;
          console.warn('[WhatsApp WS Error]', err.message);
        });
      }

      currentSock.ev.on('connection.update', async (update) => {
        if (sock !== currentSock) return;
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
          latestQr = qr;
          connectionState = 'QR_READY';
          resolveOpenWaiters(false, 'QR_READY');
          console.log('\n[WhatsApp] ═══════════════════════════════════════════════════════');
          console.log('[WhatsApp] SCAN THIS QR CODE ON YOUR PHONE TO LINK WHATSAPP:');
          console.log('[WhatsApp] ═══════════════════════════════════════════════════════\n');
          if (options.printTerminalQr) {
            qrcode.generate(qr, { small: true });
          }
        }

        if (connection === 'open') {
          await flushPendingWrites();
          if (sock !== currentSock) return;
          connectionState = 'CONNECTED';
          latestQr = null;
          connectedUser = currentSock.user ? currentSock.user.id.split(':')[0] : 'Linked';
          console.log(`\n[WhatsApp] Connected successfully! Active account: ${connectedUser}`);
          console.log(`[WhatsApp] Whitelist active: ${Array.from(ALLOWED_ENROLLMENTS).join(', ')}\n`);
          resolveOpenWaiters(true);
        }

        if (connection === 'close') {
          const statusCode = lastDisconnect?.error instanceof Boom
            ? lastDisconnect.error.output?.statusCode
            : lastDisconnect?.error?.output?.statusCode ?? null;

          const isLoggedOut = statusCode === DisconnectReason.loggedOut;
          const isRestartRequired = statusCode === DisconnectReason.restartRequired;
          console.warn(`[WhatsApp] Connection closed. (Code: ${statusCode ?? 'N/A'}, Reason: ${lastDisconnect?.error?.message || 'Unknown'})`);

          // Ensure newly scanned creds/keys finish flushing to Postgres before reconnecting
          await flushPendingWrites();
          if (sock !== currentSock) return;

          sock = null;
          connectedUser = null;
          connectionState = isRestartRequired ? 'CONNECTING' : 'DISCONNECTED';

          if (isLoggedOut) {
            latestQr = null;
            console.warn('[WhatsApp] Session logged out. Removing invalid credentials to generate fresh QR...');
            try {
              await clearSession();
              if (fs.existsSync(LEGACY_SESSION_DIR)) {
                for (const file of fs.readdirSync(LEGACY_SESSION_DIR)) {
                  fs.unlinkSync(path.join(LEGACY_SESSION_DIR, file));
                }
              }
            } catch (e) {
              console.error('[WhatsApp] Error clearing session store:', e.message);
            }
            resolveOpenWaiters(false, 'LOGGED_OUT');
          }

          // Restart immediately on 515 restartRequired (normal right after QR scan), else wait 3s
          const delayMs = isRestartRequired ? 300 : 3000;
          if (reconnectTimer) clearTimeout(reconnectTimer);
          reconnectTimer = setTimeout(() => {
            reconnectTimer = null;
            console.log('[WhatsApp] Attempting reconnection...');
            initWhatsApp(options).catch((err) => {
              console.error('[WhatsApp] Reconnect error:', err.message);
            });
          }, delayMs);
        }
      });

      return { status: connectionState, qr: latestQr };
    } catch (err) {
      connectionState = 'DISCONNECTED';
      resolveOpenWaiters(false, 'INIT_ERROR');
      console.error('[WhatsApp Init Error]', err);
      throw err;
    } finally {
      initPromise = null;
    }
  })();

  return initPromise;
}

/**
 * Ensures an active WhatsApp socket is open before sending; if saved credentials exist in
 * PostgreSQL or a 515 restart/reconnect is in progress, wakes/waits up to timeoutMs.
 */
async function ensureConnected(timeoutMs = 15000) {
  if (connectionState === 'CONNECTED' && sock) {
    return { ok: true };
  }
  if (connectionState === 'QR_READY') {
    return { ok: false, error: 'WhatsApp is not connected yet. Please scan the QR code first.' };
  }

  if (!initPromise && !sock) {
    const hasCreds = await hasSavedCredentials({
      queryFn: pool.query.bind(pool),
      sessionId: WHATSAPP_SESSION_ID,
    });
    if (!hasCreds && connectionState === 'DISCONNECTED') {
      return { ok: false, error: 'WhatsApp is not connected yet. Please scan the QR code first.' };
    }
    if (hasCreds) {
      initWhatsApp({ printTerminalQr: false }).catch((err) => {
        console.warn('[WhatsApp] Auto-wake error:', err.message);
      });
    }
  }

  const waited = await waitForSocketOpen(timeoutMs);
  if (waited.ok && connectionState === 'CONNECTED' && sock) {
    return { ok: true };
  }
  return { ok: false, error: 'WhatsApp is not connected yet. Please scan the QR code first.' };
}

/**
 * Returns current status and whitelist
 */
function getStatus() {
  return {
    connectionState,
    isConnected: connectionState === 'CONNECTED',
    hasQr: !!latestQr,
    qr: latestQr,
    connectedUser,
    whitelist: {
      enrollments: Array.from(ALLOWED_ENROLLMENTS),
      phones: Array.from(ALLOWED_PHONE_NUMBERS),
      faculty: Array.from(ALLOWED_FACULTY_IDS),
    },
  };
}

/**
 * Send raw WhatsApp text message with whitelist enforcement
 */
async function sendDirectMessage(phoneNumber, messageText) {
  const clean = cleanPhoneNumber(phoneNumber);
  if (!clean) {
    return { success: false, error: 'Invalid 10-digit phone number' };
  }

  // Whitelist check
  if (!ALLOWED_PHONE_NUMBERS.has(clean)) {
    console.warn(`[WhatsApp Blocked] Phone ${clean} is NOT in the test whitelist! Message cancelled.`);
    return {
      success: false,
      blocked: true,
      error: `Number ${clean} is outside the allowed test whitelist (${Array.from(ALLOWED_PHONE_NUMBERS).join(', ')})`,
    };
  }

  const ready = await ensureConnected(15000);
  if (!ready.ok || !sock) {
    return {
      success: false,
      error: ready.error || 'WhatsApp is not connected yet. Please scan the QR code first.',
      status: connectionState,
    };
  }

  const jid = `91${clean}@s.whatsapp.net`;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const result = await sock.sendMessage(jid, { text: messageText });
      console.log(`[WhatsApp Sent] Delivered to ${jid}`);
      return { success: true, messageId: result.key.id, to: clean };
    } catch (err) {
      const msg = String(err?.message || '');
      const isSocketDrop = /connection closed|not open|stream errored|timed out/i.test(msg);
      if (attempt === 1 && isSocketDrop) {
        console.warn(`[WhatsApp] Socket dropped mid-send (${msg}); reconnecting for retry...`);
        connectionState = 'DISCONNECTED';
        sock = null;
        const retryReady = await ensureConnected(12000);
        if (retryReady.ok && sock) continue;
      }
      console.error(`[WhatsApp Send Error] To: ${clean}`, msg);
      return { success: false, error: msg || 'Failed to send WhatsApp message' };
    }
  }
}

/**
 * Send notification to a student by enrollment_no
 */
async function sendStudentNotification(enrollmentNo, messageText) {
  const normEnrollment = String(enrollmentNo).trim().toUpperCase();

  // Strict whitelist check
  if (!ALLOWED_ENROLLMENTS.has(normEnrollment)) {
    console.warn(`[WhatsApp Blocked] Enrollment ${normEnrollment} is NOT in the test whitelist!`);
    return {
      success: false,
      blocked: true,
      error: `Student ${normEnrollment} is outside the allowed test whitelist (${Array.from(ALLOWED_ENROLLMENTS).join(', ')})`,
    };
  }

  // Look up student contact in database
  const res = await pool.query(
    `SELECT s.enrollment_no, s.mobile, u.name 
     FROM students s 
     JOIN users u ON s.user_id = u.id 
     WHERE UPPER(s.enrollment_no) = $1`,
    [normEnrollment]
  );

  if (res.rows.length === 0) {
    return { success: false, error: `Student ${normEnrollment} not found in database.` };
  }

  const student = res.rows[0];
  const phone = cleanPhoneNumber(student.mobile);

  if (!phone) {
    return { success: false, error: `No valid mobile number configured for student ${student.name} (${normEnrollment}).` };
  }

  return sendDirectMessage(phone, messageText);
}

/**
 * Send Defaulter Notification (Attendance < 75%)
 */
async function sendDefaulterAlert({ enrollmentNo, overallPercentage, shortfalls = [], actionPlan = null }) {
  const norm = String(enrollmentNo).trim().toUpperCase();
  if (!ALLOWED_ENROLLMENTS.has(norm)) {
    return { success: false, blocked: true, error: `Student ${norm} is not in test whitelist.` };
  }

  const res = await pool.query(
    `SELECT s.enrollment_no, s.mobile, s.division, u.name 
     FROM students s 
     JOIN users u ON s.user_id = u.id 
     WHERE UPPER(s.enrollment_no) = $1`,
    [norm]
  );
  if (res.rows.length === 0) return { success: false, error: 'Student not found' };

  const student = res.rows[0];
  let shortfallText = '';
  if (Array.isArray(shortfalls) && shortfalls.length > 0) {
    shortfallText = '\n*Subject Breakdown:*\n' + shortfalls
      .map(s => `• ${s.code || s.name}: ${s.percentage}% (${s.attended}/${s.total})`)
      .join('\n');
  }

  const message = 
    `⚠️ *ATTENDANCE DEFAULTER ALERT — DEPT OF COMPUTER ENGG*\n\n` +
    `Dear *${student.name}* (${student.enrollment_no}, Div: ${student.division}),\n\n` +
    `Your overall monthly attendance stands at *${parseFloat(overallPercentage).toFixed(1)}%*, which is below the mandatory university threshold (*75.0%*).\n` +
    shortfallText + '\n\n' +
    `📋 *Remedial Action Required:*\n` +
    `Please meet your Class Teacher / Mentor to complete your compensatory worksheets and sign the formal undertaking.\n\n` +
    `— *HOD Office & Defaulter Monitoring Cell*`;

  return sendDirectMessage(student.mobile, message);
}

/**
 * Send Result Publication Notification
 */
async function sendResultAlert({ enrollmentNo, semester, sgpa, resultStatus }) {
  const norm = String(enrollmentNo).trim().toUpperCase();
  if (!ALLOWED_ENROLLMENTS.has(norm)) {
    return { success: false, blocked: true, error: `Student ${norm} is not in test whitelist.` };
  }

  const res = await pool.query(
    `SELECT s.enrollment_no, s.mobile, u.name 
     FROM students s 
     JOIN users u ON s.user_id = u.id 
     WHERE UPPER(s.enrollment_no) = $1`,
    [norm]
  );
  if (res.rows.length === 0) return { success: false, error: 'Student not found' };
  const student = res.rows[0];

  const message =
    `📢 *SEMESTER RESULT PUBLISHED — DEPT OF COMPUTER ENGG*\n\n` +
    `Dear *${student.name}* (${student.enrollment_no}),\n\n` +
    `Your Semester *${semester}* examination results are now published.\n\n` +
    `📊 *SGPA:* ${sgpa ? Number(sgpa).toFixed(2) : 'N/A'}\n` +
    `🏆 *Result Status:* ${resultStatus || 'PASSED'}\n\n` +
    `You can log in to the Department Automation Portal to view and download your detailed statement of marks.\n\n` +
    `— *Examination Coordinator & HOD*`;

  return sendDirectMessage(student.mobile, message);
}

/**
 * Send Broadcast Announcement (Delivers to whitelisted students & faculty)
 */
async function sendBroadcastNotice({ title = 'DEPARTMENT ALERT', message, authorName = 'Dr.(Mrs.) N. F. Shaikh' }) {
  const ready = await ensureConnected(15000);
  if (!ready.ok) {
    return [{
      enrollment_no: 'BROADCAST',
      success: false,
      error: ready.error,
      status: connectionState,
    }];
  }

  const results = [];
  const enrollments = Array.from(ALLOWED_ENROLLMENTS);

  const text = message.includes('DEPARTMENT NOTICE:')
    ? message
    : `📢 *DEPARTMENT NOTICE: ${title.toUpperCase()}*\n\n` +
      `${message}\n\n` +
      `— *${authorName}*`;

  for (const enr of enrollments) {
    const res = await sendStudentNotification(enr, text);
    results.push({ enrollment_no: enr, ...res });
  }

  // Also deliver to whitelisted faculty CYV
  const cyvRes = await sendDirectMessage('8830673864', text);
  results.push({ enrollment_no: 'FACULTY_CYV', ...cyvRes });

  return results;
}

/**
 * Send notification to a faculty member by employee_id or initials
 */
async function sendFacultyNotification(employeeId, messageText) {
  const normId = String(employeeId).trim().toUpperCase();
  if (normId === 'CYV' || ALLOWED_FACULTY_IDS.has(normId)) {
    return sendDirectMessage('8830673864', messageText);
  }
  return { success: false, blocked: true, error: `Faculty ${normId} is not in test whitelist.` };
}

module.exports = {
  initWhatsApp,
  getStatus,
  sendDirectMessage,
  sendStudentNotification,
  sendFacultyNotification,
  sendDefaulterAlert,
  sendResultAlert,
  sendBroadcastNotice,
  ALLOWED_ENROLLMENTS,
  ALLOWED_PHONE_NUMBERS,
  ALLOWED_FACULTY_IDS,
};
