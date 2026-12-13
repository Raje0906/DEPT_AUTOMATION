const express = require('express');
const pool = require('../db/pool');
const { verifyToken, requireRole } = require('../middleware/auth');
const { normalizeDivisionName, ROLL_NO_ORDER_SQL } = require('../services/attendanceService');
const ttlCache = require('../services/ttlCache');

const TIMETABLE_TTL_MS = 10 * 60 * 1000;

const router = express.Router();
router.use(verifyToken);

async function canManageDivision(req, division) {
  if (req.user.role === 'hod') return true;
  if (req.user.role !== 'faculty' || !req.user.faculty_id) return false;
  const normDiv = normalizeDivisionName(division);
  const ct = await pool.query(
    `SELECT 1 FROM class_teachers WHERE faculty_id = $1 AND LOWER(TRIM(class_name)) = LOWER(TRIM($2))`,
    [req.user.faculty_id, normDiv]
  );
  return ct.rows.length > 0;
}

// ─── GET /api/timetable ───────────────────────────────────────────────────────
router.get('/', async (req, res) => {
  try {
    const academicYear = req.query.academic_year || '2026-27';
    const semester = req.query.semester ? Number(req.query.semester) : null;
    const division = req.query.division ? normalizeDivisionName(req.query.division) : null;
    const facultyIdParam = req.query.faculty_id;

    const params = [academicYear];
    let sql = `
      SELECT ts.*,
             sub.code AS subject_code,
             sub.name AS subject_name,
             f.employee_id AS primary_faculty_abbr,
             u.name AS primary_faculty_name
      FROM timetable_slots ts
      LEFT JOIN subjects sub ON sub.id = ts.subject_id
      LEFT JOIN faculty f ON f.id = ts.faculty_id
      LEFT JOIN users u ON u.id = f.user_id
      WHERE ts.academic_year = $1 AND ts.is_active = TRUE
    `;

    if (semester) {
      params.push(semester);
      sql += ` AND ts.semester = $${params.length}`;
    }
    if (division && division !== 'ALL') {
      params.push(division);
      sql += ` AND LOWER(TRIM(ts.division)) = LOWER(TRIM($${params.length}))`;
    }
    if (facultyIdParam) {
      const targetFacId = facultyIdParam === 'me' ? req.user.faculty_id : Number(facultyIdParam);
      if (targetFacId) {
        params.push(targetFacId);
        sql += ` AND (ts.faculty_id = $${params.length} OR $${params.length} = ANY(ts.co_faculty_ids))`;
      }
    }

    sql += ` ORDER BY ts.division ASC, ts.day_of_week ASC, ts.slot_number ASC, ts.lab_batch ASC`;

    const cacheKey = `timetable:${academicYear}:${semester || 'all'}:${division || 'all'}:${req.query.faculty_id === 'me' ? req.user.faculty_id : (req.query.faculty_id || 'all')}`;
    const payload = await ttlCache.getOrSet(cacheKey, TIMETABLE_TTL_MS, async () => {
      const [slotsRes, holidaysRes, subjectsRes, facultyRes] = await Promise.all([
        pool.query(sql, params),
        pool.query(
          `SELECT * FROM academic_holidays WHERE academic_year = $1 ORDER BY holiday_date ASC`,
          [academicYear]
        ),
        pool.query(`SELECT id, code, name, semester, subject_type FROM subjects ORDER BY semester, code`),
        pool.query(
          `SELECT f.id, f.employee_id, u.name, f.designation
           FROM faculty f JOIN users u ON u.id = f.user_id
           ORDER BY f.employee_id ASC`
        ),
      ]);

      return {
        academic_year: academicYear,
        slots: slotsRes.rows,
        holidays: holidaysRes.rows,
        subjects: subjectsRes.rows,
        faculty: facultyRes.rows,
      };
    });

    res.json(payload);
  } catch (err) {
    console.error('[Timetable] GET error:', err.message);
    res.status(500).json({ error: 'Failed to load timetable' });
  }
});

// ─── POST /api/timetable/slots ────────────────────────────────────────────────
router.post('/slots', requireRole('hod', 'faculty'), async (req, res) => {
  try {
    const {
      academic_year = '2026-27',
      semester = 5,
      division,
      day_of_week,
      slot_number,
      start_time,
      end_time,
      subject_id = null,
      subject_label,
      faculty_id = null,
      faculty_abbr = '',
      co_faculty_ids = [],
      session_type = 'THEORY',
      lab_batch = 'ALL',
      room_no = '',
    } = req.body;

    if (!division || !day_of_week || !slot_number || !start_time || !end_time || !subject_label) {
      return res.status(400).json({ error: 'division, day_of_week, slot_number, start_time, end_time, and subject_label are required.' });
    }
    const normDiv = normalizeDivisionName(division);
    if (!(await canManageDivision(req, normDiv))) {
      return res.status(403).json({ error: 'Only HOD or assigned Class Teacher can edit this division timetable.' });
    }

    // Conflict check: same faculty scheduled in another division at the same day & slot
    if (faculty_id) {
      const clash = await pool.query(
        `SELECT division, subject_label, room_no
         FROM timetable_slots
         WHERE academic_year = $1 AND day_of_week = $2 AND slot_number = $3
           AND faculty_id = $4 AND is_active = TRUE
           AND NOT (LOWER(TRIM(division)) = LOWER(TRIM($5)) AND lab_batch = $6)`,
        [academic_year, Number(day_of_week), Number(slot_number), Number(faculty_id), normDiv, lab_batch || 'ALL']
      );
      if (clash.rows.length > 0) {
        return res.status(409).json({
          error: `Faculty clash: already assigned to ${clash.rows[0].division} (${clash.rows[0].subject_label}) in this slot.`,
        });
      }
    }

    const inserted = await pool.query(
      `INSERT INTO timetable_slots
         (academic_year, semester, division, day_of_week, slot_number, start_time, end_time,
          subject_id, subject_label, faculty_id, faculty_abbr, co_faculty_ids, session_type, lab_batch, room_no, is_active)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,TRUE)
       ON CONFLICT (academic_year, semester, division, day_of_week, slot_number, lab_batch, subject_label)
       DO UPDATE SET
         start_time = EXCLUDED.start_time,
         end_time = EXCLUDED.end_time,
         subject_id = EXCLUDED.subject_id,
         faculty_id = EXCLUDED.faculty_id,
         faculty_abbr = EXCLUDED.faculty_abbr,
         co_faculty_ids = EXCLUDED.co_faculty_ids,
         session_type = EXCLUDED.session_type,
         room_no = EXCLUDED.room_no,
         is_active = TRUE
       RETURNING *`,
      [
        academic_year,
        Number(semester),
        normDiv,
        Number(day_of_week),
        Number(slot_number),
        start_time,
        end_time,
        subject_id ? Number(subject_id) : null,
        subject_label.trim(),
        faculty_id ? Number(faculty_id) : null,
        faculty_abbr,
        Array.isArray(co_faculty_ids) ? co_faculty_ids : [],
        session_type,
        lab_batch || 'ALL',
        room_no || '',
      ]
    );

    ttlCache.invalidate('timetable:');
    res.json({ success: true, slot: inserted.rows[0] });
  } catch (err) {
    console.error('[Timetable] Create slot error:', err.message);
    res.status(500).json({ error: 'Failed to save timetable slot' });
  }
});

// ─── DELETE /api/timetable/slots/:id ──────────────────────────────────────────
router.delete('/slots/:id', requireRole('hod'), async (req, res) => {
  try {
    const slotRes = await pool.query(`SELECT * FROM timetable_slots WHERE id = $1`, [req.params.id]);
    if (slotRes.rows.length === 0) return res.status(404).json({ error: 'Timetable slot not found' });

    if (!(await canManageDivision(req, slotRes.rows[0].division))) {
      return res.status(403).json({ error: 'Not authorized to remove this slot' });
    }

    await pool.query(`UPDATE timetable_slots SET is_active = FALSE WHERE id = $1`, [req.params.id]);
    ttlCache.invalidate('timetable:');
    res.json({ success: true });
  } catch (err) {
    console.error('[Timetable] Delete slot error:', err.message);
    res.status(500).json({ error: 'Failed to delete timetable slot' });
  }
});

// ─── HOLIDAYS ─────────────────────────────────────────────────────────────────
router.post('/holidays', requireRole('hod', 'faculty'), async (req, res) => {
  try {
    const { holiday_date, academic_year = '2026-27', title, applies_to_division = 'ALL' } = req.body;
    if (!holiday_date || !title) {
      return res.status(400).json({ error: 'holiday_date and title are required' });
    }
    const result = await pool.query(
      `INSERT INTO academic_holidays (holiday_date, academic_year, title, applies_to_division, created_by)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (holiday_date, academic_year, applies_to_division)
       DO UPDATE SET title = EXCLUDED.title
       RETURNING *`,
      [holiday_date, academic_year, title.trim(), applies_to_division, req.user.id]
    );
    ttlCache.invalidate('timetable:');
    ttlCache.invalidate('holidays:');
    res.json({ success: true, holiday: result.rows[0] });
  } catch (err) {
    console.error('[Timetable] Holiday error:', err.message);
    res.status(500).json({ error: 'Failed to save holiday' });
  }
});

router.delete('/holidays/:id', requireRole('hod', 'faculty'), async (req, res) => {
  try {
    await pool.query(`DELETE FROM academic_holidays WHERE id = $1`, [req.params.id]);
    ttlCache.invalidate('timetable:');
    ttlCache.invalidate('holidays:');
    res.json({ success: true });
  } catch (err) {
    console.error('[Timetable] Delete holiday error:', err.message);
    res.status(500).json({ error: 'Failed to delete holiday' });
  }
});

// ─── LAB BATCHES ──────────────────────────────────────────────────────────────
router.get('/students/lab-batches', requireRole('hod', 'faculty'), async (req, res) => {
  try {
    const division = normalizeDivisionName(req.query.division || 'TE Comp 1');
    const result = await pool.query(
      `SELECT s.id, s.roll_no, s.enrollment_no,
              COALESCE(NULLIF(s.university_prn, ''), CASE WHEN s.enrollment_no ~ '^7[0-9A-Za-z]+$' THEN UPPER(TRIM(s.enrollment_no)) ELSE NULL END) AS university_prn,
              s.division, COALESCE(s.lab_batch, '') AS lab_batch, u.name
       FROM students s JOIN users u ON u.id = s.user_id
       WHERE LOWER(TRIM(s.division)) = LOWER(TRIM($1))
       ORDER BY ${ROLL_NO_ORDER_SQL}, u.name ASC`,
      [division]
    );
    res.json({ division, students: result.rows });
  } catch (err) {
    console.error('[Timetable] Get lab batches error:', err.message);
    res.status(500).json({ error: 'Failed to load student lab batches' });
  }
});

router.put('/students/lab-batches', requireRole('hod', 'faculty'), async (req, res) => {
  try {
    const { division, assignments = [] } = req.body;
    const normDiv = normalizeDivisionName(division);
    if (!(await canManageDivision(req, normDiv))) {
      return res.status(403).json({ error: 'Only HOD or Class Teacher can update lab batches.' });
    }

    if (assignments.length > 0) {
      await pool.query(
        `UPDATE students AS s
         SET lab_batch = NULLIF(t.lab_batch, '')
         FROM UNNEST($1::int[], $2::text[]) AS t(id, lab_batch)
         WHERE s.id = t.id AND LOWER(TRIM(s.division)) = LOWER(TRIM($3))`,
        [
          assignments.map(a => Number(a.student_id)),
          assignments.map(a => a.lab_batch || ''),
          normDiv,
        ]
      );
    }
    ttlCache.invalidate(`roster:${normDiv}:`);
    res.json({ success: true, updated: assignments.length });
  } catch (err) {
    console.error('[Timetable] Update lab batches error:', err.message);
    res.status(500).json({ error: 'Failed to update lab batches' });
  }
});

module.exports = router;
