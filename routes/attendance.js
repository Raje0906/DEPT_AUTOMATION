const express = require('express');
const multer = require('multer');
const pool = require('../db/pool');
const ttlCache = require('../services/ttlCache');
const { verifyToken, requireRole } = require('../middleware/auth');
const { z, validateBody, validateIntParam, spreadsheetFileFilter } = require('../middleware/validate');
const {
  ROLL_NO_ORDER_SQL,
  normalizeDivisionName,
  getIsoDayOfWeek,
  getTodayDateString,
  calculateAttendancePercentage,
  computeRecoveryAdvisor,
  getAttendanceSettings,
  getReferenceCatalog,
  getRosterForSlot,
  getFacultyTodaySchedule,
  rollupMonthlyAttendanceForScope,
  upsertAttendanceSession,
  importMonthlyAttendanceExcel,
  syncTermWorkAttendanceMarks,
} = require('../services/attendanceService');
const { runDefaulterAudit } = require('../services/attendanceAgent');
const { notifyDefaulterStudents } = require('../services/attendanceNotificationService');
const {
  findFreeFacultyForSlot,
  createProxyRequest,
  respondToProxyRequest,
  getProxyRequestsForFaculty,
} = require('../services/proxyService');

const router = express.Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: spreadsheetFileFilter,
});

const saveSessionSchema = z.object({
  client_uid: z.string().max(100).optional().nullable(),
  timetable_slot_id: z.number().int().positive().optional().nullable(),
  subject_id: z.number().int().positive().optional().nullable(),
  subject_label: z.string().trim().min(1).max(100),
  scheduled_faculty_id: z.number().int().positive().optional().nullable(),
  semester: z.coerce.number().int().min(1).max(8).default(5),
  academic_year: z.string().trim().min(4).max(20).default('2026-27'),
  division: z.string().trim().min(1).max(30),
  lab_batch: z.string().trim().max(20).default('ALL'),
  session_type: z.enum(['THEORY', 'PRACTICAL', 'TUTORIAL', 'PROJECT', 'COUNSELLING', 'EXTRA']).default('THEORY'),
  session_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  start_time: z.string().max(10).optional().nullable(),
  end_time: z.string().max(10).optional().nullable(),
  room_no: z.string().max(40).optional().nullable(),
  lecture_units: z.coerce.number().int().min(1).max(6).default(1),
  topic_covered: z.string().max(500).default(''),
  is_extra_class: z.boolean().default(false),
  status: z.enum(['CONDUCTED', 'CANCELLED', 'LOCKED']).default('CONDUCTED'),
  records: z.array(z.object({
    student_id: z.number().int().positive(),
    status: z.enum(['PRESENT', 'ABSENT', 'LATE', 'ON_DUTY', 'MEDICAL']),
    remarks: z.string().max(250).optional().nullable(),
  })).default([]),
});

const leaveSchema = z.object({
  leave_type: z.enum(['MEDICAL', 'ON_DUTY', 'EVENT']),
  from_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  to_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reason: z.string().trim().min(3).max(1000),
  proof_url: z.string().max(500).default(''),
  academic_year: z.string().trim().min(4).max(20).default('2026-27'),
});

const proxyRequestSchema = z.object({
  timetable_slot_id: z.coerce.number().int().positive(),
  target_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  target_faculty_id: z.coerce.number().int().positive().optional().nullable(),
  candidate_faculty_ids: z.array(z.coerce.number().int().positive()).default([]),
  request_mode: z.enum(['PROXY', 'SWAP']).default('PROXY'),
  swap_slot_id: z.coerce.number().int().positive().optional().nullable(),
  swap_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  reason: z.string().trim().min(2).max(200).default('Absent / On Duty'),
});

const proxyRespondSchema = z.object({
  action: z.enum(['ACCEPTED', 'DECLINED', 'CANCELLED']),
});

router.use(verifyToken);

async function verifyClassTeacherOrHod(req, division) {
  if (req.user.role === 'hod') return true;
  if (req.user.role !== 'faculty' || !req.user.faculty_id) return false;
  const normDiv = normalizeDivisionName(division);
  const ct = await pool.query(
    `SELECT 1 FROM class_teachers WHERE faculty_id = $1 AND LOWER(TRIM(class_name)) = LOWER(TRIM($2))`,
    [req.user.faculty_id, normDiv]
  );
  return ct.rows.length > 0;
}

// ═══════════════════════════════════════════════════════════════════════════════
// 1. FACULTY PWA DAILY ATTENDANCE & SUBJECT REGISTER
// ═══════════════════════════════════════════════════════════════════════════════

// GET /api/attendance/today
router.get('/today', requireRole('faculty', 'hod'), async (req, res) => {
  try {
    const academicYear = req.query.academic_year || '2026-27';
    const dateStr = req.query.date || getTodayDateString();
    const facultyId = req.query.faculty_id ? Number(req.query.faculty_id) : req.user.faculty_id;

    const [schedule, catalog] = await Promise.all([
      getFacultyTodaySchedule({ facultyId, dateStr, academicYear }),
      getReferenceCatalog(),
    ]);

    res.json({
      ...schedule,
      subjects: catalog.subjects,
      divisions: catalog.divisions,
    });
  } catch (err) {
    console.error('[Attendance] Today schedule error:', err.message);
    res.status(500).json({ error: 'Failed to load today schedule' });
  }
});

// GET /api/attendance/roster
router.get('/roster', requireRole('faculty', 'hod'), async (req, res) => {
  try {
    const { division, lab_batch = 'ALL' } = req.query;
    if (!division) return res.status(400).json({ error: 'division is required' });
    const students = await getRosterForSlot({ division, labBatch: lab_batch });
    res.json({ division: normalizeDivisionName(division), lab_batch, students });
  } catch (err) {
    console.error('[Attendance] Roster error:', err.message);
    res.status(500).json({ error: 'Failed to load student roster' });
  }
});

// POST /api/attendance/sessions (PWA Online + Offline Sync Endpoint)
router.post('/sessions', requireRole('faculty', 'hod'), validateBody(saveSessionSchema), async (req, res) => {
  try {
    const {
      client_uid,
      timetable_slot_id = null,
      subject_id = null,
      subject_label,
      scheduled_faculty_id = null,
      semester = 5,
      academic_year = '2026-27',
      division,
      lab_batch = 'ALL',
      session_type = 'THEORY',
      session_date,
      start_time = null,
      end_time = null,
      room_no = null,
      lecture_units = 1,
      topic_covered = '',
      is_extra_class = false,
      status = 'CONDUCTED',
      records = [],
    } = req.body;

    if (!division || !subject_label || !session_date) {
      return res.status(400).json({ error: 'division, subject_label, and session_date are required.' });
    }

    // Check edit window if modifying an existing timetable slot session
    if (timetable_slot_id && req.user.role !== 'hod') {
      const existing = await pool.query(
        `SELECT created_at, status FROM attendance_sessions WHERE timetable_slot_id = $1 AND session_date = $2`,
        [timetable_slot_id, session_date]
      );
      if (existing.rows.length > 0) {
        const settings = await getAttendanceSettings(academic_year, semester);
        const ageHours = (Date.now() - new Date(existing.rows[0].created_at).getTime()) / 3600000;
        if (ageHours > settings.edit_window_hours && !(await verifyClassTeacherOrHod(req, division))) {
          return res.status(403).json({
            error: `Edit window (${settings.edit_window_hours}h) expired. Contact Class Teacher or HOD to modify.`,
          });
        }
      }
    }

    const result = await upsertAttendanceSession({
      clientUid: client_uid,
      timetableSlotId: timetable_slot_id,
      subjectId: subject_id,
      subjectLabel: subject_label,
      scheduledFacultyId: scheduled_faculty_id || req.user.faculty_id,
      markedByFacultyId: req.user.faculty_id,
      markedByUserId: req.user.id,
      semester,
      academicYear: academic_year,
      division,
      labBatch: lab_batch,
      sessionType: session_type,
      sessionDate: session_date,
      startTime: start_time,
      endTime: end_time,
      roomNo: room_no,
      lectureUnits: lecture_units,
      topicCovered: topic_covered,
      isExtraClass: is_extra_class,
      status,
      records,
    });

    res.json({ success: true, ...result });
    ttlCache.invalidate('att:');
  } catch (err) {
    console.error('[Attendance] Save session error:', err.message);
    res.status(err.statusCode || 500).json({ error: err.statusCode && err.statusCode < 500 ? err.message : 'Failed to save attendance session' });
  }
});

// GET /api/attendance/sessions
router.get('/sessions', requireRole('faculty', 'hod'), async (req, res) => {
  try {
    const { division, subject_id, date_from, date_to, mine_only } = req.query;
    const params = [];
    let sql = `
      SELECT sess.*,
             sub.code AS subject_code, sub.name AS subject_name,
             u.name AS marked_by_name, f.employee_id AS marked_by_abbr,
             (SELECT COUNT(*) FROM attendance_records ar WHERE ar.session_id = sess.id AND ar.status IN ('PRESENT','LATE','ON_DUTY','MEDICAL'))::int AS present_count,
             (SELECT COUNT(*) FROM attendance_records ar WHERE ar.session_id = sess.id)::int AS total_marked
      FROM attendance_sessions sess
      LEFT JOIN subjects sub ON sub.id = sess.subject_id
      LEFT JOIN faculty f ON f.id = sess.marked_by_faculty_id
      LEFT JOIN users u ON u.id = f.user_id
      WHERE 1=1
    `;
    if (division && division !== 'ALL') {
      params.push(normalizeDivisionName(division));
      sql += ` AND LOWER(TRIM(sess.division)) = LOWER(TRIM($${params.length}))`;
    }
    if (subject_id) {
      params.push(Number(subject_id));
      sql += ` AND sess.subject_id = $${params.length}`;
    }
    if (date_from) {
      params.push(date_from);
      sql += ` AND sess.session_date >= $${params.length}`;
    }
    if (date_to) {
      params.push(date_to);
      sql += ` AND sess.session_date <= $${params.length}`;
    }
    if (mine_only === 'true' && req.user.faculty_id) {
      params.push(req.user.faculty_id);
      sql += ` AND sess.marked_by_faculty_id = $${params.length}`;
    }

    sql += ` ORDER BY sess.session_date DESC, sess.start_time DESC LIMIT 100`;
    const result = await pool.query(sql, params);
    res.json({ sessions: result.rows });
  } catch (err) {
    console.error('[Attendance] List sessions error:', err.message);
    res.status(500).json({ error: 'Failed to load sessions' });
  }
});

// GET /api/attendance/subject-register
router.get('/subject-register', requireRole('faculty', 'hod'), async (req, res) => {
  try {
    const { subject_id, division, academic_year = '2026-27', semester = 5, month } = req.query;
    if (!subject_id || !division) {
      return res.status(400).json({ error: 'subject_id and division are required' });
    }
    const normDiv = normalizeDivisionName(division);
    const params = [Number(subject_id), normDiv, academic_year, Number(semester)];
    let monthClause = '';
    if (month) {
      params.push(month);
      monthClause = ` AND sma.month = $${params.length}`;
    }

    const resRows = await pool.query(
      `SELECT s.id AS student_id, s.roll_no, s.enrollment_no,
              COALESCE(NULLIF(s.university_prn, ''), CASE WHEN s.enrollment_no ~ '^7[0-9A-Za-z]+$' THEN UPPER(TRIM(s.enrollment_no)) ELSE NULL END) AS university_prn,
              COALESCE(s.lab_batch, 'ALL') AS lab_batch, u.name,
              COALESCE(SUM(sma.total_lectures), 0)::int AS total_lectures,
              COALESCE(SUM(sma.attended_lectures), 0)::int AS attended_lectures,
              COALESCE(SUM(sma.od_medical_lectures), 0)::int AS od_medical_lectures
       FROM students s
       JOIN users u ON u.id = s.user_id
       LEFT JOIN student_monthly_attendance sma
         ON sma.student_id = s.id
         AND sma.subject_id = $1
         AND sma.academic_year = $3
         AND sma.semester = $4
         AND sma.session_type = 'ALL'
         ${monthClause}
       WHERE LOWER(TRIM(s.division)) = LOWER(TRIM($2))
       GROUP BY s.id, s.roll_no, s.enrollment_no, s.university_prn, s.lab_batch, u.name
       ORDER BY ${ROLL_NO_ORDER_SQL}`,
      params
    );

    const students = resRows.rows.map(r => {
      const calc = calculateAttendancePercentage(r.attended_lectures, r.total_lectures, r.od_medical_lectures, true);
      return { ...r, ...calc };
    });

    res.json({ division: normDiv, subject_id: Number(subject_id), students });
  } catch (err) {
    console.error('[Attendance] Subject register error:', err.message);
    res.status(500).json({ error: 'Failed to load subject register' });
  }
});

// POST /api/attendance/import (Monthly Excel/CSV fallback)
router.post('/import', requireRole('faculty', 'hod'), upload.single('file'), async (req, res) => {
  try {
    if (!req.file) return res.status(400).json({ error: 'Excel/CSV file is required' });
    const { academic_year = '2026-27', semester = 5, division, month, subject_id, session_type = 'ALL' } = req.body;
    if (!division || !month || !subject_id) {
      return res.status(400).json({ error: 'division, month (YYYY-MM), and subject_id are required' });
    }

    const result = await importMonthlyAttendanceExcel({
      buffer: req.file.buffer,
      academicYear: academic_year,
      semester: Number(semester),
      division,
      month,
      subjectId: Number(subject_id),
      sessionType: session_type,
      uploadedBy: req.user.id,
    });

    res.json({ success: true, ...result });
    ttlCache.invalidate('att:');
  } catch (err) {
    console.error('[Attendance] Import error:', err.message);
    res.status(err.statusCode || 500).json({ error: err.statusCode && err.statusCode < 500 ? err.message : 'Failed to import attendance sheet' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// 2. CLASS TEACHER & HOD MONTHLY ROLLUP, DEFAULTER AUDIT & LEAVES
// ═══════════════════════════════════════════════════════════════════════════════

// POST /api/attendance/rollup
router.post('/rollup', requireRole('faculty', 'hod'), async (req, res) => {
  try {
    const { academic_year = '2026-27', semester = 5, division, month } = req.body;
    if (!division || !month) return res.status(400).json({ error: 'division and month are required' });
    if (!(await verifyClassTeacherOrHod(req, division))) {
      return res.status(403).json({ error: 'Access restricted to assigned Class Teacher or HOD.' });
    }
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      const result = await rollupMonthlyAttendanceForScope(client, {
        academicYear: academic_year,
        semester,
        division,
        month,
        userId: req.user.id,
      });
      await client.query('COMMIT');
      ttlCache.invalidate('att:');
      res.json({ success: true, ...result });
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }
  } catch (err) {
    console.error('[Attendance] Rollup error:', err.message);
    res.status(500).json({ error: 'Failed to roll up monthly attendance' });
  }
});

// POST /api/attendance/audit/run
router.post('/audit/run', requireRole('faculty', 'hod'), async (req, res) => {
  try {
    const { division, month, academic_year = '2026-27', semester = 5 } = req.body;
    if (!division || !month) return res.status(400).json({ error: 'division and month are required' });
    if (!(await verifyClassTeacherOrHod(req, division))) {
      return res.status(403).json({ error: 'Access restricted to assigned Class Teacher or HOD.' });
    }

    // Ensure daily sessions are rolled up into student_monthly_attendance first
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      await rollupMonthlyAttendanceForScope(client, { academicYear: academic_year, semester, division, month, userId: req.user.id });
      await client.query('COMMIT');
    } catch (e) {
      await client.query('ROLLBACK');
      throw e;
    } finally {
      client.release();
    }

    const audit = await runDefaulterAudit({ division, month, academicYear: academic_year, semester });
    res.json({ success: true, ...audit });
  } catch (err) {
    console.error('[Attendance] Audit run error:', err.message);
    res.status(500).json({ error: 'Failed to execute defaulter audit' });
  }
});

// GET /api/attendance/audit
router.get('/audit', requireRole('faculty', 'hod'), async (req, res) => {
  try {
    const division = normalizeDivisionName(req.query.division || 'TE Comp 1');
    const month = req.query.month || getTodayDateString().slice(0, 7);
    const academicYear = req.query.academic_year || '2026-27';

    if (!(await verifyClassTeacherOrHod(req, division))) {
      return res.status(403).json({ error: 'Access restricted to assigned Class Teacher or HOD.' });
    }

    const [auditsRes, ledgerRes] = await Promise.all([
      pool.query(
        `SELECT ada.*, s.roll_no, s.enrollment_no,
                COALESCE(NULLIF(s.university_prn, ''), CASE WHEN s.enrollment_no ~ '^7[0-9A-Za-z]+$' THEN UPPER(TRIM(s.enrollment_no)) ELSE NULL END) AS university_prn,
                s.mobile, u.name, u.email
         FROM attendance_defaulter_audits ada
         JOIN students s ON s.id = ada.student_id
         JOIN users u ON u.id = s.user_id
         WHERE LOWER(TRIM(ada.division)) = LOWER(TRIM($1))
           AND ada.month = $2 AND ada.academic_year = $3
         ORDER BY ada.overall_percentage ASC, ${ROLL_NO_ORDER_SQL}`,
        [division, month, academicYear]
      ),
      pool.query(
        `SELECT s.id AS student_id, s.roll_no, s.enrollment_no,
                COALESCE(NULLIF(s.university_prn, ''), CASE WHEN s.enrollment_no ~ '^7[0-9A-Za-z]+$' THEN UPPER(TRIM(s.enrollment_no)) ELSE NULL END) AS university_prn,
                u.name,
                COALESCE(SUM(sma.total_lectures), 0)::int AS total_lectures,
                COALESCE(SUM(sma.attended_lectures), 0)::int AS attended_lectures,
                COALESCE(SUM(sma.od_medical_lectures), 0)::int AS od_lectures
         FROM students s
         JOIN users u ON u.id = s.user_id
         LEFT JOIN student_monthly_attendance sma
           ON sma.student_id = s.id AND sma.month = $2 AND sma.academic_year = $3 AND sma.session_type = 'ALL'
         WHERE LOWER(TRIM(s.division)) = LOWER(TRIM($1))
         GROUP BY s.id, s.roll_no, s.enrollment_no, s.university_prn, u.name
         ORDER BY ${ROLL_NO_ORDER_SQL}`,
        [division, month, academicYear]
      ),
    ]);

    const studentsOverview = ledgerRes.rows.map(r => ({
      ...r,
      ...calculateAttendancePercentage(r.attended_lectures, r.total_lectures, r.od_lectures, true),
    }));

    res.json({
      division,
      month,
      academic_year: academicYear,
      audits: auditsRes.rows,
      studentsOverview,
    });
  } catch (err) {
    console.error('[Attendance] Get audit error:', err.message);
    res.status(500).json({ error: 'Failed to load defaulter audit' });
  }
});

// PUT /api/attendance/audit/:auditId/action-plan
router.put('/audit/:auditId/action-plan', requireRole('faculty', 'hod'), validateIntParam('auditId'), async (req, res) => {
  try {
    const existing = await pool.query(`SELECT * FROM attendance_defaulter_audits WHERE id = $1`, [req.params.auditId]);
    if (existing.rows.length === 0) return res.status(404).json({ error: 'Audit record not found' });
    if (!(await verifyClassTeacherOrHod(req, existing.rows[0].division))) {
      return res.status(403).json({ error: 'Not authorized to edit this division audit' });
    }

    const { ai_pattern_analysis, action_plan, undertaking_status } = req.body;
    const updated = await pool.query(
      `UPDATE attendance_defaulter_audits
       SET ai_pattern_analysis = COALESCE($1, ai_pattern_analysis),
           action_plan = COALESCE($2::jsonb, action_plan),
           undertaking_status = COALESCE($3, undertaking_status),
           updated_at = NOW()
       WHERE id = $4
       RETURNING *`,
      [
        ai_pattern_analysis ?? null,
        action_plan ? JSON.stringify(action_plan) : null,
        undertaking_status ?? null,
        req.params.auditId,
      ]
    );
    res.json({ success: true, audit: updated.rows[0] });
  } catch (err) {
    console.error('[Attendance] Update action plan error:', err.message);
    res.status(500).json({ error: 'Failed to update action plan' });
  }
});

// POST /api/attendance/audit/publish
router.post('/audit/publish', requireRole('faculty', 'hod'), async (req, res) => {
  try {
    const { division, month, academic_year = '2026-27' } = req.body;
    const normDiv = normalizeDivisionName(division);
    if (!(await verifyClassTeacherOrHod(req, normDiv))) {
      return res.status(403).json({ error: 'Access restricted to assigned Class Teacher or HOD.' });
    }

    const newStatus = req.user.role === 'hod' ? 'PUBLISHED' : 'PUBLISHED';
    const result = await pool.query(
      `UPDATE attendance_defaulter_audits
       SET audit_status = $1, approved_by = $2, published_at = NOW(), updated_at = NOW()
       WHERE LOWER(TRIM(division)) = LOWER(TRIM($3)) AND month = $4 AND academic_year = $5
       RETURNING id`,
      [newStatus, req.user.id, normDiv, month, academic_year]
    );
    res.json({ success: true, publishedCount: result.rowCount });
  } catch (err) {
    console.error('[Attendance] Publish audit error:', err.message);
    res.status(500).json({ error: 'Failed to publish defaulter audit' });
  }
});

// POST /api/attendance/notify-defaulters
router.post('/notify-defaulters', requireRole('faculty', 'hod'), async (req, res) => {
  try {
    const { division, month, academic_year = '2026-27', channels = ['whatsapp'] } = req.body;
    const normDiv = normalizeDivisionName(division);
    if (!(await verifyClassTeacherOrHod(req, normDiv))) {
      return res.status(403).json({ error: 'Access restricted to assigned Class Teacher or HOD.' });
    }

    const auditsRes = await pool.query(
      `SELECT ada.*, s.enrollment_no,
              COALESCE(NULLIF(s.university_prn, ''), CASE WHEN s.enrollment_no ~ '^7[0-9A-Za-z]+$' THEN UPPER(TRIM(s.enrollment_no)) ELSE NULL END) AS university_prn,
              s.roll_no, s.mobile, u.name, u.email
       FROM attendance_defaulter_audits ada
       JOIN students s ON s.id = ada.student_id
       JOIN users u ON u.id = s.user_id
       WHERE LOWER(TRIM(ada.division)) = LOWER(TRIM($1))
         AND ada.month = $2 AND ada.academic_year = $3`,
      [normDiv, month, academic_year]
    );

    const deliveryResults = await notifyDefaulterStudents(auditsRes.rows, { channels });
    res.json({ success: true, total: auditsRes.rows.length, results: deliveryResults });
  } catch (err) {
    console.error('[Attendance] Notify defaulters error:', err.message);
    res.status(500).json({ error: 'Failed to send notifications' });
  }
});

// GET /api/attendance/recovery-comparison
router.get('/recovery-comparison', requireRole('faculty', 'hod'), async (req, res) => {
  try {
    const { division, academic_year = '2026-27' } = req.query;
    const params = [academic_year];
    let divFilter = '';
    if (division && division !== 'ALL') {
      params.push(normalizeDivisionName(division));
      divFilter = ` AND LOWER(TRIM(division)) = LOWER(TRIM($${params.length}))`;
    }

    const trendRes = await pool.query(
      `SELECT month, division,
              COUNT(*)::int AS total_defaulters,
              COUNT(*) FILTER (WHERE defaulter_tier = 'CRITICAL')::int AS critical_count,
              COUNT(*) FILTER (WHERE defaulter_tier = 'HIGH')::int AS high_count,
              COUNT(*) FILTER (WHERE defaulter_tier = 'BORDERLINE')::int AS borderline_count,
              ROUND(AVG(overall_percentage), 2) AS avg_defaulter_pct
       FROM attendance_defaulter_audits
       WHERE academic_year = $1 ${divFilter}
       GROUP BY month, division
       ORDER BY month ASC, division ASC`,
      params
    );
    res.json({ trends: trendRes.rows });
  } catch (err) {
    console.error('[Attendance] Recovery comparison error:', err.message);
    res.status(500).json({ error: 'Failed to load recovery comparison' });
  }
});

// GET & PUT Leave Requests (Class Teacher / HOD)
router.get('/leaves', requireRole('faculty', 'hod'), async (req, res) => {
  try {
    const { division, status } = req.query;
    const params = [];
    let sql = `
      SELECT lr.*, s.roll_no, s.enrollment_no,
             COALESCE(NULLIF(s.university_prn, ''), CASE WHEN s.enrollment_no ~ '^7[0-9A-Za-z]+$' THEN UPPER(TRIM(s.enrollment_no)) ELSE NULL END) AS university_prn,
             u.name AS student_name
      FROM attendance_leave_requests lr
      JOIN students s ON s.id = lr.student_id
      JOIN users u ON u.id = s.user_id
      WHERE 1=1
    `;
    if (division && division !== 'ALL') {
      params.push(normalizeDivisionName(division));
      sql += ` AND LOWER(TRIM(lr.division)) = LOWER(TRIM($${params.length}))`;
    }
    if (status && status !== 'ALL') {
      params.push(status);
      sql += ` AND lr.status = $${params.length}`;
    }
    sql += ` ORDER BY lr.created_at DESC LIMIT 100`;
    const result = await pool.query(sql, params);
    res.json({ leaves: result.rows });
  } catch (err) {
    console.error('[Attendance] Leaves fetch error:', err.message);
    res.status(500).json({ error: 'Failed to load leave requests' });
  }
});

router.put('/leaves/:id/decide', requireRole('faculty', 'hod'), validateIntParam('id'), async (req, res) => {
  try {
    const { status, reviewer_remarks = '' } = req.body;
    if (!['APPROVED', 'REJECTED'].includes(status)) {
      return res.status(400).json({ error: 'status must be APPROVED or REJECTED' });
    }

    const lrRes = await pool.query(`SELECT * FROM attendance_leave_requests WHERE id = $1`, [req.params.id]);
    if (lrRes.rows.length === 0) return res.status(404).json({ error: 'Leave request not found' });
    const leave = lrRes.rows[0];

    if (!(await verifyClassTeacherOrHod(req, leave.division))) {
      return res.status(403).json({ error: 'Only assigned Class Teacher or HOD can decide leave requests.' });
    }

    const updated = await pool.query(
      `UPDATE attendance_leave_requests
       SET status = $1, reviewer_remarks = $2, reviewed_by = $3, reviewed_at = NOW()
       WHERE id = $4
       RETURNING *`,
      [status, reviewer_remarks, req.user.id, req.params.id]
    );

    // Re-rollup affected month(s) when approved
    if (status === 'APPROVED') {
      const month = String(leave.from_date).slice(0, 7);
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await rollupMonthlyAttendanceForScope(client, {
          academicYear: leave.academic_year,
          semester: leave.semester,
          division: leave.division,
          month,
          userId: req.user.id,
        });
        await client.query('COMMIT');
      } finally {
        client.release();
      }
    }

    res.json({ success: true, leave: updated.rows[0] });
    ttlCache.invalidate('att:');
  } catch (err) {
    console.error('[Attendance] Decide leave error:', err.message);
    res.status(500).json({ error: 'Failed to update leave status' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// 3. HOD OVERVIEW, COMPLIANCE, SETTINGS & TERM WORK SYNC
// ═══════════════════════════════════════════════════════════════════════════════

router.get('/hod/overview', requireRole('hod'), async (req, res) => {
  try {
    const academicYear = req.query.academic_year || '2026-27';
    const month = req.query.month || getTodayDateString().slice(0, 7);

    const [divStatsRes, auditStatsRes] = await Promise.all([
      pool.query(
        `SELECT s.division,
                COUNT(DISTINCT s.id)::int AS total_students,
                COALESCE(ROUND(AVG(
                  CASE WHEN sma.total_lectures > 0
                    THEN LEAST(100.0, ((sma.attended_lectures + sma.od_medical_lectures)::numeric / sma.total_lectures) * 100.0)
                    ELSE NULL END
                ), 2), 0) AS avg_attendance_pct
         FROM students s
         LEFT JOIN student_monthly_attendance sma
           ON sma.student_id = s.id AND sma.month = $1 AND sma.academic_year = $2 AND sma.session_type = 'ALL'
         WHERE s.division LIKE '%Comp%'
         GROUP BY s.division
         ORDER BY s.division ASC`,
        [month, academicYear]
      ),
      pool.query(
        `SELECT division,
                COUNT(*)::int AS defaulter_count,
                COUNT(*) FILTER (WHERE defaulter_tier = 'CRITICAL')::int AS critical_count,
                COUNT(*) FILTER (WHERE defaulter_tier = 'HIGH')::int AS high_count,
                COUNT(*) FILTER (WHERE defaulter_tier = 'BORDERLINE')::int AS borderline_count,
                COUNT(*) FILTER (WHERE audit_status = 'PUBLISHED')::int AS published_count
         FROM attendance_defaulter_audits
         WHERE month = $1 AND academic_year = $2
         GROUP BY division`,
        [month, academicYear]
      ),
    ]);

    const auditMap = new Map(auditStatsRes.rows.map(r => [r.division, r]));
    const divisions = divStatsRes.rows.map(d => ({
      ...d,
      ...(auditMap.get(d.division) || {
        defaulter_count: 0,
        critical_count: 0,
        high_count: 0,
        borderline_count: 0,
        published_count: 0,
      }),
    }));

    res.json({ academic_year: academicYear, month, divisions });
  } catch (err) {
    console.error('[Attendance] HOD overview error:', err.message);
    res.status(500).json({ error: 'Failed to load HOD attendance overview' });
  }
});

router.get('/hod/compliance', requireRole('hod'), async (req, res) => {
  try {
    const academicYear = req.query.academic_year || '2026-27';
    const dateStr = req.query.date || getTodayDateString();
    const dayOfWeek = getIsoDayOfWeek(dateStr);

    const resRows = await pool.query(
      `SELECT ts.id AS timetable_slot_id, ts.division, ts.slot_number, ts.start_time, ts.end_time,
              ts.subject_label, ts.session_type, ts.lab_batch, ts.room_no, ts.faculty_abbr,
              u.name AS faculty_name,
              sess.id AS session_id, sess.status AS session_status, sess.created_at AS marked_at
       FROM timetable_slots ts
       LEFT JOIN faculty f ON f.id = ts.faculty_id
       LEFT JOIN users u ON u.id = f.user_id
       LEFT JOIN attendance_sessions sess
         ON sess.timetable_slot_id = ts.id AND sess.session_date = $2
       WHERE ts.academic_year = $1 AND ts.day_of_week = $3 AND ts.is_active = TRUE
       ORDER BY ts.division ASC, ts.slot_number ASC, ts.lab_batch ASC`,
      [academicYear, dateStr, dayOfWeek]
    );

    const total = resRows.rows.length;
    const marked = resRows.rows.filter(r => r.session_id).length;
    res.json({
      date: dateStr,
      day_of_week: dayOfWeek,
      total_scheduled: total,
      marked_count: marked,
      pending_count: total - marked,
      slots: resRows.rows,
    });
  } catch (err) {
    console.error('[Attendance] HOD compliance error:', err.message);
    res.status(500).json({ error: 'Failed to load faculty compliance' });
  }
});

router.get('/settings', async (req, res) => {
  try {
    const academicYear = req.query.academic_year || '2026-27';
    const semester = Number(req.query.semester || 5);
    const settings = await getAttendanceSettings(academicYear, semester);
    res.json({ settings });
  } catch (err) {
    res.status(500).json({ error: 'Failed to load settings' });
  }
});

router.put('/settings', requireRole('hod'), async (req, res) => {
  try {
    const {
      academic_year = '2026-27',
      semester = 5,
      min_threshold = 75,
      critical_threshold = 50,
      high_threshold = 65,
      edit_window_hours = 48,
      include_od_in_percentage = true,
      auto_sync_term_work = false,
    } = req.body;

    const result = await pool.query(
      `INSERT INTO attendance_settings
         (academic_year, semester, min_threshold, critical_threshold, high_threshold,
          edit_window_hours, include_od_in_percentage, auto_sync_term_work, updated_by, updated_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NOW())
       ON CONFLICT (academic_year, semester)
       DO UPDATE SET
         min_threshold = EXCLUDED.min_threshold,
         critical_threshold = EXCLUDED.critical_threshold,
         high_threshold = EXCLUDED.high_threshold,
         edit_window_hours = EXCLUDED.edit_window_hours,
         include_od_in_percentage = EXCLUDED.include_od_in_percentage,
         auto_sync_term_work = EXCLUDED.auto_sync_term_work,
         updated_by = EXCLUDED.updated_by,
         updated_at = NOW()
       RETURNING *`,
      [
        academic_year,
        Number(semester),
        Number(min_threshold),
        Number(critical_threshold),
        Number(high_threshold),
        Number(edit_window_hours),
        Boolean(include_od_in_percentage),
        Boolean(auto_sync_term_work),
        req.user.id,
      ]
    );
    require('../services/ttlCache').invalidate(`settings:${academic_year}:${Number(semester)}`);
    res.json({ success: true, settings: result.rows[0] });
  } catch (err) {
    console.error('[Attendance] Save settings error:', err.message);
    res.status(500).json({ error: 'Failed to update settings' });
  }
});

router.post('/sync-term-work', requireRole('hod', 'faculty'), async (req, res) => {
  try {
    const { academic_year = '2026-27', semester = 5, division } = req.body;
    if (!division) return res.status(400).json({ error: 'division is required' });
    if (!(await verifyClassTeacherOrHod(req, division))) {
      return res.status(403).json({ error: 'Only HOD or assigned Class Teacher can sync Term Work marks.' });
    }
    const result = await syncTermWorkAttendanceMarks({
      academicYear: academic_year,
      semester,
      division,
      facultyId: req.user.faculty_id,
    });
    res.json({ success: true, ...result });
    ttlCache.invalidate('att:');
  } catch (err) {
    console.error('[Attendance] Term Work sync error:', err.message);
    res.status(500).json({ error: 'Failed to sync Term Work attendance marks' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// 4. STUDENT DAILY & MONTHLY SELF-SERVICE ENDPOINTS
// ═══════════════════════════════════════════════════════════════════════════════

async function getAuthenticatedStudent(userId) {
  const res = await pool.query(
    `SELECT s.*, u.name, u.email, u.department
     FROM students s JOIN users u ON u.id = s.user_id WHERE s.user_id = $1`,
    [userId]
  );
  return res.rows[0] || null;
}

// GET /api/attendance/student/today
router.get('/student/today', requireRole('student'), async (req, res) => {
  try {
    const student = await getAuthenticatedStudent(req.user.id);
    if (!student) return res.status(404).json({ error: 'Student profile not found' });

    const dateStr = req.query.date || getTodayDateString();
    const academicYear = req.query.academic_year || '2026-27';
    const dayOfWeek = getIsoDayOfWeek(dateStr);

    const payload = await ttlCache.getOrSet(
      `att:today:${req.user.id}:${dateStr}:${academicYear}`,
      45 * 1000,
      async () => {
        const [holidayRes, slotsRes] = await Promise.all([
          pool.query(
            `SELECT title, applies_to_division FROM academic_holidays WHERE holiday_date = $1 AND academic_year = $2`,
            [dateStr, academicYear]
          ),
          pool.query(
            `SELECT ts.id AS timetable_slot_id, ts.slot_number, ts.start_time, ts.end_time,
                    ts.subject_id, ts.subject_label, ts.session_type, ts.lab_batch, ts.room_no, ts.faculty_abbr,
                    u.name AS faculty_name,
                    sess.id AS session_id, sess.status AS session_status, sess.topic_covered,
                    ar.status AS attendance_status, ar.remarks
             FROM timetable_slots ts
             LEFT JOIN faculty f ON f.id = ts.faculty_id
             LEFT JOIN users u ON u.id = f.user_id
             LEFT JOIN attendance_sessions sess
               ON sess.timetable_slot_id = ts.id AND sess.session_date = $2
             LEFT JOIN attendance_records ar
               ON ar.session_id = sess.id AND ar.student_id = $5
             WHERE ts.academic_year = $1
               AND LOWER(TRIM(ts.division)) = LOWER(TRIM($3))
               AND ts.day_of_week = $4
               AND ts.is_active = TRUE
               AND (ts.lab_batch = 'ALL' OR $6 = '' OR UPPER(TRIM(ts.lab_batch)) = UPPER(TRIM($6)))
             ORDER BY ts.slot_number ASC`,
            [academicYear, dateStr, student.division, dayOfWeek, student.id, student.lab_batch || '']
          ),
        ]);

        return {
          student,
          date: dateStr,
          day_of_week: dayOfWeek,
          holidays: holidayRes.rows,
          slots: slotsRes.rows,
        };
      }
    );

    res.json(payload);
  } catch (err) {
    console.error('[Attendance] Student today error:', err.message);
    res.status(500).json({ error: 'Failed to load today classes' });
  }
});

// GET /api/attendance/student/daily
router.get('/student/daily', requireRole('student'), async (req, res) => {
  try {
    const student = await getAuthenticatedStudent(req.user.id);
    if (!student) return res.status(404).json({ error: 'Student profile not found' });

    const month = req.query.month || getTodayDateString().slice(0, 7);
    const academicYear = req.query.academic_year || '2026-27';

    const recordsRes = await pool.query(
      `SELECT sess.id AS session_id, sess.session_date, sess.start_time, sess.end_time,
              sess.subject_label, sess.session_type, sess.lab_batch, sess.room_no,
              sess.topic_covered, sess.lecture_units, sess.status AS session_status,
              sub.code AS subject_code, sub.name AS subject_name,
              f.employee_id AS faculty_abbr, u.name AS faculty_name,
              ar.status AS attendance_status, ar.remarks
       FROM attendance_records ar
       JOIN attendance_sessions sess ON sess.id = ar.session_id
       LEFT JOIN subjects sub ON sub.id = sess.subject_id
       LEFT JOIN faculty f ON f.id = sess.marked_by_faculty_id
       LEFT JOIN users u ON u.id = f.user_id
       WHERE ar.student_id = $1
         AND sess.academic_year = $2
         AND TO_CHAR(sess.session_date, 'YYYY-MM') = $3
       ORDER BY sess.session_date DESC, sess.start_time ASC`,
      [student.id, academicYear, month]
    );

    res.json({ month, records: recordsRes.rows });
  } catch (err) {
    console.error('[Attendance] Student daily error:', err.message);
    res.status(500).json({ error: 'Failed to load daily attendance' });
  }
});

// GET /api/attendance/student/summary
router.get('/student/summary', requireRole('student'), async (req, res) => {
  try {
    const student = await getAuthenticatedStudent(req.user.id);
    if (!student) return res.status(404).json({ error: 'Student profile not found' });

    const academicYear = req.query.academic_year || '2026-27';
    const payload = await ttlCache.getOrSet(
      `att:summary:${req.user.id}:${academicYear}`,
      60 * 1000,
      async () => {
        const [settings, subjRes] = await Promise.all([
          getAttendanceSettings(academicYear, student.current_semester),
          pool.query(
            `SELECT sub.id AS subject_id, sub.code AS subject_code, sub.name AS subject_name, sub.subject_type,
                    COALESCE(SUM(sma.total_lectures), 0)::int AS total_lectures,
                    COALESCE(SUM(sma.attended_lectures), 0)::int AS attended_lectures,
                    COALESCE(SUM(sma.od_medical_lectures), 0)::int AS od_lectures
             FROM student_monthly_attendance sma
             JOIN subjects sub ON sub.id = sma.subject_id
             WHERE sma.student_id = $1 AND sma.academic_year = $2 AND sma.session_type = 'ALL'
             GROUP BY sub.id, sub.code, sub.name, sub.subject_type
             ORDER BY sub.code ASC`,
            [student.id, academicYear]
          ),
        ]);

        let overallTotal = 0;
        let overallAttended = 0;
        let overallOd = 0;

        const subjects = subjRes.rows.map(r => {
          overallTotal += r.total_lectures;
          overallAttended += r.attended_lectures;
          overallOd += r.od_lectures;
          const calc = calculateAttendancePercentage(
            r.attended_lectures,
            r.total_lectures,
            r.od_lectures,
            settings.include_od_in_percentage
          );
          const advisor = computeRecoveryAdvisor(calc.attendedEffective, calc.total, settings.min_threshold);
          return { ...r, ...calc, ...advisor };
        });

        const overallCalc = calculateAttendancePercentage(
          overallAttended,
          overallTotal,
          overallOd,
          settings.include_od_in_percentage
        );
        const overallAdvisor = computeRecoveryAdvisor(
          overallCalc.attendedEffective,
          overallCalc.total,
          settings.min_threshold
        );

        return {
          student,
          settings,
          overall: { ...overallCalc, ...overallAdvisor },
          subjects,
        };
      }
    );

    res.json(payload);
  } catch (err) {
    console.error('[Attendance] Student summary error:', err.message);
    res.status(500).json({ error: 'Failed to load attendance summary' });
  }
});

// GET /api/attendance/student/defaulter-status
router.get('/student/defaulter-status', requireRole('student'), async (req, res) => {
  try {
    const student = await getAuthenticatedStudent(req.user.id);
    if (!student) return res.status(404).json({ error: 'Student profile not found' });

    const [auditsRes, leavesRes] = await Promise.all([
      pool.query(
        `SELECT * FROM attendance_defaulter_audits
         WHERE student_id = $1 AND audit_status = 'PUBLISHED'
         ORDER BY month DESC`,
        [student.id]
      ),
      pool.query(
        `SELECT * FROM attendance_leave_requests WHERE student_id = $1 ORDER BY created_at DESC`,
        [student.id]
      ),
    ]);

    res.json({ audits: auditsRes.rows, leaves: leavesRes.rows });
  } catch (err) {
    console.error('[Attendance] Student defaulter status error:', err.message);
    res.status(500).json({ error: 'Failed to load defaulter status' });
  }
});

// POST /api/attendance/student/leaves
router.post('/student/leaves', requireRole('student'), validateBody(leaveSchema), async (req, res) => {
  try {
    const student = await getAuthenticatedStudent(req.user.id);
    if (!student) return res.status(404).json({ error: 'Student profile not found' });

    const { leave_type, from_date, to_date, reason, proof_url = '', academic_year = '2026-27' } = req.body;
    if (!leave_type || !from_date || !to_date || !reason) {
      return res.status(400).json({ error: 'leave_type, from_date, to_date, and reason are required' });
    }

    const inserted = await pool.query(
      `INSERT INTO attendance_leave_requests
         (student_id, division, academic_year, semester, leave_type, from_date, to_date, reason, proof_url)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       RETURNING *`,
      [student.id, student.division, academic_year, student.current_semester, leave_type, from_date, to_date, reason.trim(), proof_url]
    );
    res.json({ success: true, leave: inserted.rows[0] });
  } catch (err) {
    console.error('[Attendance] Submit leave error:', err.message);
    res.status(500).json({ error: 'Failed to submit leave request' });
  }
});

// PUT /api/attendance/student/undertaking/:auditId/acknowledge
router.put('/student/undertaking/:auditId/acknowledge', requireRole('student'), validateIntParam('auditId'), async (req, res) => {
  try {
    const student = await getAuthenticatedStudent(req.user.id);
    if (!student) return res.status(404).json({ error: 'Student profile not found' });

    const updated = await pool.query(
      `UPDATE attendance_defaulter_audits
       SET undertaking_status = 'SIGNED', undertaking_signed_at = NOW(), updated_at = NOW()
       WHERE id = $1 AND student_id = $2 AND audit_status = 'PUBLISHED'
       RETURNING *`,
      [req.params.auditId, student.id]
    );
    if (updated.rows.length === 0) {
      return res.status(404).json({ error: 'Published undertaking not found' });
    }
    res.json({ success: true, audit: updated.rows[0] });
  } catch (err) {
    console.error('[Attendance] Acknowledge undertaking error:', err.message);
    res.status(500).json({ error: 'Failed to sign undertaking' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════════
// 6. SMART LECTURE SWAP & PROXY FINDER
// ═══════════════════════════════════════════════════════════════════════════════

// GET /api/attendance/proxy/free-faculty?slot_id=...&date=YYYY-MM-DD
router.get('/proxy/free-faculty', requireRole('faculty', 'hod'), async (req, res) => {
  try {
    const slotId = Number(req.query.slot_id);
    const targetDate = req.query.date || getTodayDateString();
    const academicYear = req.query.academic_year || '2026-27';
    if (!slotId) return res.status(400).json({ error: 'slot_id is required' });
    if (!/^\d{4}-\d{2}-\d{2}$/.test(targetDate)) {
      return res.status(400).json({ error: 'Invalid date format (YYYY-MM-DD expected)' });
    }

    const result = await findFreeFacultyForSlot({
      slotId,
      targetDate,
      academicYear,
      requesterFacultyId: req.user.faculty_id,
    });
    res.json(result);
  } catch (err) {
    console.error('[Proxy] Free faculty lookup error:', err.message);
    res.status(err.status || 500).json({ error: err.message || 'Failed to find available faculty' });
  }
});

// GET /api/attendance/proxy/requests?date=YYYY-MM-DD
router.get('/proxy/requests', requireRole('faculty', 'hod'), async (req, res) => {
  try {
    const facultyId = req.query.faculty_id && req.user.role === 'hod'
      ? Number(req.query.faculty_id)
      : req.user.faculty_id;
    if (!facultyId) return res.json({ incoming: [], outgoing: [] });

    const data = await getProxyRequestsForFaculty({
      facultyId,
      dateStr: req.query.date || null,
    });
    res.json(data);
  } catch (err) {
    console.error('[Proxy] Fetch requests error:', err.message);
    res.status(500).json({ error: 'Failed to load proxy requests' });
  }
});

// POST /api/attendance/proxy/requests
router.post('/proxy/requests', requireRole('faculty', 'hod'), validateBody(proxyRequestSchema), async (req, res) => {
  try {
    const requesterFacultyId = req.user.faculty_id;
    if (!requesterFacultyId) {
      return res.status(403).json({ error: 'Faculty profile required to request proxy' });
    }
    const created = await createProxyRequest({
      timetableSlotId: req.body.timetable_slot_id,
      targetDate: req.body.target_date,
      requestedByFacultyId: requesterFacultyId,
      targetFacultyId: req.body.target_faculty_id,
      candidateFacultyIds: req.body.candidate_faculty_ids,
      requestMode: req.body.request_mode,
      swapSlotId: req.body.swap_slot_id,
      swapDate: req.body.swap_date,
      reason: req.body.reason,
      isHod: req.user.role === 'hod',
    });
    res.json({ success: true, request: created });
  } catch (err) {
    console.error('[Proxy] Create request error:', err.message);
    res.status(err.status || 500).json({ error: err.message || 'Failed to create proxy request' });
  }
});

// POST /api/attendance/proxy/requests/:id/respond
router.post('/proxy/requests/:id/respond', requireRole('faculty', 'hod'), validateIntParam('id'), validateBody(proxyRespondSchema), async (req, res) => {
  try {
    const facultyId = req.user.faculty_id;
    if (!facultyId) {
      return res.status(403).json({ error: 'Faculty profile required to respond to proxy' });
    }
    const updated = await respondToProxyRequest({
      requestId: req.params.id,
      facultyId,
      action: req.body.action,
      isHod: req.user.role === 'hod',
    });
    res.json({ success: true, request: updated });
  } catch (err) {
    console.error('[Proxy] Respond error:', err.message);
    res.status(err.status || 500).json({ error: err.message || 'Failed to update proxy request' });
  }
});

module.exports = router;
