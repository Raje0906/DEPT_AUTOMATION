const express = require('express');
const router = express.Router();
const { verifyToken, requireRole } = require('../middleware/auth');
const { z, validateBody } = require('../middleware/validate');
const whatsappService = require('../services/whatsappService');

const sendNoticeSchema = z.object({
  enrollment_no: z.string().trim().min(1).max(40),
  title: z.string().trim().max(150).optional().default('Department Alert'),
  message: z.string().trim().min(1).max(2000),
  author: z.string().trim().max(120).optional(),
});

async function dispatchNoticeMessage({ enrollment_no, phone, message, title, author, requesterName }) {
  const rawMsg = message || `Hello! This is an automated test notification from the Department Automation System.`;
  const noticeTitle = (title || 'Department Alert').toUpperCase();
  const authorName = author || requesterName || 'Dr.(Mrs.) N. F. Shaikh';

  const finalMsg = rawMsg.includes('DEPARTMENT NOTICE:')
    ? rawMsg
    : `📢 *DEPARTMENT NOTICE: ${noticeTitle}*\n\n${rawMsg}\n\n— *${authorName}*`;

  if (phone) {
    return whatsappService.sendDirectMessage(phone, finalMsg);
  }
  if (enrollment_no === 'FACULTY_CYV' || enrollment_no === 'CYV') {
    return whatsappService.sendDirectMessage('8830673864', finalMsg);
  }
  return whatsappService.sendStudentNotification(enrollment_no, finalMsg);
}

// ─── GET /api/notifications/whatsapp/status ──────────────────────────────────
router.get('/whatsapp/status', verifyToken, (req, res) => {
  const status = whatsappService.getStatus();
  res.json({ success: true, ...status });
});

// ─── GET /api/notifications/whatsapp/students ────────────────────────────────
router.get('/whatsapp/students', verifyToken, requireRole('hod', 'faculty'), async (req, res) => {
  try {
    const pool = require('../db/pool');
    const result = await pool.query(`
      SELECT s.enrollment_no, s.roll_no, s.division, s.mobile, u.name, u.email
      FROM students s
      JOIN users u ON s.user_id = u.id
      WHERE UPPER(s.enrollment_no) IN ('F23112050', 'F23112035', 'F23112061', 'F23112151')
      ORDER BY s.enrollment_no
    `);

    // Include whitelisted faculty CYV
    const recipients = [
      ...result.rows,
      {
        enrollment_no: 'FACULTY_CYV',
        roll_no: 'CYV',
        division: 'Faculty',
        mobile: '8830673864',
        name: 'Ms. C. Y. Vakte (CYV - Faculty)',
        email: 'cyv@meswadiacoe.edu'
      }
    ];

    res.json({ success: true, students: recipients });
  } catch (err) {
    console.error('[Notifications] Students fetch error:', err.message);
    res.status(500).json({ success: false, error: 'Failed to load recipients' });
  }
});

// ─── POST /api/notifications/whatsapp/init ────────────────────────────────────
// Initializes / reconnects the Baileys client
router.post('/whatsapp/init', verifyToken, requireRole('hod', 'faculty'), async (req, res) => {
  try {
    const result = await whatsappService.initWhatsApp({ printTerminalQr: true });
    res.json({ success: true, message: 'WhatsApp initialized', ...result });
  } catch (err) {
    console.error('[Notifications] WhatsApp init error:', err.message);
    res.status(500).json({ success: false, error: 'Failed to initialize WhatsApp' });
  }
});

// ─── POST /api/notifications/whatsapp/send-test ───────────────────────────────
// Disabled in production
router.post('/whatsapp/send-test', verifyToken, requireRole('hod', 'faculty'), async (req, res) => {
  if (process.env.NODE_ENV === 'production') {
    return res.status(403).json({ error: 'Test endpoint is disabled in production.' });
  }
  const { enrollment_no, phone, message, title, author } = req.body;
  if (!enrollment_no && !phone) {
    return res.status(400).json({ error: 'enrollment_no or phone is required.' });
  }

  const result = await dispatchNoticeMessage({
    enrollment_no,
    phone,
    message,
    title,
    author,
    requesterName: req.user?.name,
  });

  if (!result.success) {
    return res.status(result.blocked ? 403 : 500).json(result);
  }
  res.json(result);
});

// ─── POST /api/notifications/whatsapp/send-notice ─────────────────────────────
// Production-safe custom department notice endpoint (strictly whitelisted recipients)
router.post('/whatsapp/send-notice', verifyToken, requireRole('hod', 'faculty'), validateBody(sendNoticeSchema), async (req, res) => {
  const { enrollment_no, message, title, author } = req.body;
  const result = await dispatchNoticeMessage({
    enrollment_no,
    message,
    title,
    author,
    requesterName: req.user?.name,
  });

  if (!result.success) {
    return res.status(result.blocked ? 403 : 500).json(result);
  }
  res.json(result);
});

// ─── POST /api/notifications/whatsapp/send-defaulter ──────────────────────────
// Send defaulter alert to a whitelisted student
router.post('/whatsapp/send-defaulter', verifyToken, requireRole('hod', 'faculty'), async (req, res) => {
  const { enrollment_no, overallPercentage, shortfalls } = req.body;
  if (!enrollment_no || overallPercentage === undefined) {
    return res.status(400).json({ error: 'enrollment_no and overallPercentage are required.' });
  }

  const result = await whatsappService.sendDefaulterAlert({
    enrollmentNo: enrollment_no,
    overallPercentage,
    shortfalls: shortfalls || [],
  });

  if (!result.success) {
    return res.status(result.blocked ? 403 : 500).json(result);
  }
  res.json(result);
});

// ─── POST /api/notifications/whatsapp/send-result ─────────────────────────────
// Send semester result alert to a whitelisted student
router.post('/whatsapp/send-result', verifyToken, requireRole('hod', 'faculty'), async (req, res) => {
  const { enrollment_no, semester, sgpa, resultStatus } = req.body;
  if (!enrollment_no || !semester) {
    return res.status(400).json({ error: 'enrollment_no and semester are required.' });
  }

  const result = await whatsappService.sendResultAlert({
    enrollmentNo: enrollment_no,
    semester,
    sgpa,
    resultStatus,
  });

  if (!result.success) {
    return res.status(result.blocked ? 403 : 500).json(result);
  }
  res.json(result);
});

// ─── POST /api/notifications/whatsapp/broadcast ───────────────────────────────
// Send announcement notice to all whitelisted recipients
router.post('/whatsapp/broadcast', verifyToken, requireRole('hod'), async (req, res) => {
  const { title, message, author } = req.body;
  if (!title || !message) {
    return res.status(400).json({ error: 'title and message are required.' });
  }

  const results = await whatsappService.sendBroadcastNotice({
    title,
    message,
    authorName: author || req.user.name || 'Dr.(Mrs.) N. F. Shaikh',
  });

  const anySuccess = results.some(r => r.success);
  if (!anySuccess && results.length > 0) {
    return res.status(results[0].blocked ? 403 : 500).json({
      success: false,
      error: results[0].error || 'Failed to broadcast WhatsApp message',
      results,
    });
  }

  res.json({ success: true, count: results.length, results });
});

module.exports = router;
