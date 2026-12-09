const express = require('express');
const pool = require('../db/pool');
const { verifyToken, requireRole } = require('../middleware/auth');
const { parseTimeToMinutes } = require('../services/bookingService');
const { generateSeatingChart, assignInvigilators } = require('../services/examPlannerService');

const router = express.Router();
router.use(verifyToken);

// ─── GET /api/exam-planner/meta ──────────────────────────────────────────────
router.get('/meta', async (req, res) => {
  try {
    const [divisionsRes, roomsRes, facultyRes] = await Promise.all([
      pool.query(
        `SELECT division, current_semester AS semester, COUNT(*)::int AS student_count
         FROM students
         WHERE division IS NOT NULL AND TRIM(division) <> ''
         GROUP BY division, current_semester
         ORDER BY current_semester ASC, division ASC`
      ),
      pool.query(
        `SELECT id, name, code, category, capacity, location
         FROM department_resources
         WHERE is_active = TRUE AND category IN ('CLASSROOM','LAB','SEMINAR_HALL')
         ORDER BY category ASC, code ASC`
      ),
      pool.query(
        `SELECT f.id, f.employee_id, u.name, f.designation
         FROM faculty f
         JOIN users u ON u.id = f.user_id
         WHERE u.is_active = TRUE
         ORDER BY f.employee_id ASC`
      ),
    ]);

    res.json({
      divisions: divisionsRes.rows,
      rooms: roomsRes.rows,
      faculty: facultyRes.rows,
    });
  } catch (err) {
    console.error('[ExamPlanner] GET /meta error:', err.message);
    res.status(500).json({ error: 'Failed to load exam planner metadata' });
  }
});

// ─── GET /api/exam-planner/plans ─────────────────────────────────────────────
router.get('/plans', async (req, res) => {
  try {
    const isStudent = req.user.role === 'student';
    const plansRes = await pool.query(
      `SELECT ep.*, u.name AS created_by_name
       FROM exam_plans ep
       LEFT JOIN users u ON u.id = ep.created_by
       ${isStudent ? `WHERE ep.status = 'PUBLISHED'` : ''}
       ORDER BY ep.exam_date DESC, ep.created_at DESC`
    );

    const plans = plansRes.rows;

    if (isStudent && req.user.student_id && plans.length > 0) {
      const planIds = plans.map((p) => p.id);
      const seatsRes = await pool.query(
        `SELECT plan_id, room_no, bench_row, bench_col, seat_position, seat_label, roll_no, division
         FROM exam_seating_allocations
         WHERE student_id = $1 AND plan_id = ANY($2)`,
        [req.user.student_id, planIds]
      );
      const seatByPlan = new Map(seatsRes.rows.map((r) => [r.plan_id, r]));
      return res.json({
        plans: plans.map((p) => ({ ...p, my_seat: seatByPlan.get(p.id) || null })),
      });
    }

    if (req.user.role === 'faculty' && req.user.faculty_id && plans.length > 0) {
      const planIds = plans.map((p) => p.id);
      const dutiesRes = await pool.query(
        `SELECT plan_id, room_no, duty_role, status
         FROM exam_invigilation_duties
         WHERE faculty_id = $1 AND plan_id = ANY($2)`,
        [req.user.faculty_id, planIds]
      );
      const dutyByPlan = new Map(dutiesRes.rows.map((r) => [r.plan_id, r]));
      return res.json({
        plans: plans.map((p) => ({ ...p, my_duty: dutyByPlan.get(p.id) || null })),
      });
    }

    res.json({ plans });
  } catch (err) {
    console.error('[ExamPlanner] GET /plans error:', err.message);
    res.status(500).json({ error: 'Failed to load exam plans' });
  }
});

// ─── GET /api/exam-planner/plans/:id ─────────────────────────────────────────
router.get('/plans/:id', async (req, res) => {
  try {
    const planId = Number(req.params.id);
    const planRes = await pool.query(
      `SELECT ep.*, u.name AS created_by_name
       FROM exam_plans ep
       LEFT JOIN users u ON u.id = ep.created_by
       WHERE ep.id = $1`,
      [planId]
    );
    if (planRes.rows.length === 0) {
      return res.status(404).json({ error: 'Exam plan not found.' });
    }
    const plan = planRes.rows[0];
    if (req.user.role === 'student' && plan.status !== 'PUBLISHED') {
      return res.status(403).json({ error: 'This exam plan has not been published yet.' });
    }

    const [seatingRes, dutiesRes] = await Promise.all([
      pool.query(
        `SELECT * FROM exam_seating_allocations
         WHERE plan_id = $1
         ORDER BY room_no ASC, bench_row ASC, bench_col ASC, seat_position ASC`,
        [planId]
      ),
      pool.query(
        `SELECT eid.*, f.employee_id, f.designation, u.name AS faculty_name, u.email AS faculty_email
         FROM exam_invigilation_duties eid
         JOIN faculty f ON f.id = eid.faculty_id
         JOIN users u ON u.id = f.user_id
         WHERE eid.plan_id = $1
         ORDER BY eid.room_no ASC, eid.duty_role ASC, f.employee_id ASC`,
        [planId]
      ),
    ]);

    res.json({
      plan,
      seating: seatingRes.rows,
      invigilation_duties: dutiesRes.rows,
    });
  } catch (err) {
    console.error('[ExamPlanner] GET /plans/:id error:', err.message);
    res.status(500).json({ error: 'Failed to load exam plan details' });
  }
});

// ─── POST /api/exam-planner/plans/generate ───────────────────────────────────
router.post('/plans/generate', requireRole('hod', 'faculty'), async (req, res) => {
  const client = await pool.connect();
  try {
    const {
      title,
      exam_type = 'UT1',
      academic_year = '2026-27',
      exam_date,
      start_time = '10:00',
      end_time = '11:30',
      divisions = [],
      rooms = [],
      invigilators_per_room = 1,
      publish = false,
    } = req.body || {};

    if (!title || !exam_date || !Array.isArray(divisions) || divisions.length === 0 || !Array.isArray(rooms) || rooms.length === 0) {
      return res.status(400).json({
        error: 'title, exam_date, at least one division, and at least one room are required.',
      });
    }

    const validTypes = ['UT1', 'UT2', 'MOCK', 'INSEM', 'ENDSEM'];
    if (!validTypes.includes(exam_type)) {
      return res.status(400).json({ error: 'Invalid exam_type.' });
    }

    const startMins = parseTimeToMinutes(start_time);
    const endMins = parseTimeToMinutes(end_time);
    if (startMins === null || endMins === null || startMins >= endMins) {
      return res.status(400).json({ error: 'Valid start_time and end_time required (end_time must be after start_time).' });
    }

    const [studentsRes, facultyRes, slotsRes, historyRes] = await Promise.all([
      pool.query(
        `SELECT s.id, s.roll_no, s.enrollment_no, s.division, s.current_semester AS semester, u.name
         FROM students s
         JOIN users u ON u.id = s.user_id
         WHERE u.is_active = TRUE AND s.division = ANY($1)`,
        [divisions]
      ),
      pool.query(
        `SELECT f.id, f.employee_id, f.designation, u.name, u.email
         FROM faculty f
         JOIN users u ON u.id = f.user_id
         WHERE u.is_active = TRUE
         ORDER BY f.employee_id ASC`
      ),
      pool.query(
        `SELECT * FROM timetable_slots WHERE academic_year = $1 AND is_active = TRUE`,
        [academic_year]
      ),
      pool.query(
        `SELECT eid.faculty_id, COUNT(*)::int AS cnt
         FROM exam_invigilation_duties eid
         JOIN exam_plans ep ON ep.id = eid.plan_id
         WHERE ep.academic_year = $1
         GROUP BY eid.faculty_id`,
        [academic_year]
      ),
    ]);

    if (studentsRes.rows.length === 0) {
      return res.status(400).json({ error: 'No active students found in the selected divisions.' });
    }

    const historicalCounts = {};
    for (const row of historyRes.rows) {
      historicalCounts[row.faculty_id] = row.cnt;
    }

    const normalizedRooms = rooms.map((r) => ({
      room_no: String(r.room_no || r.code || 'Room').trim(),
      rows: Math.max(1, Number(r.rows) || 6),
      cols: Math.max(1, Number(r.cols) || 5),
      seats_per_bench: Math.max(1, Math.min(3, Number(r.seats_per_bench) || 2)),
    }));

    const seatingResult = generateSeatingChart(studentsRes.rows, normalizedRooms);
    const invigResult = assignInvigilators({
      rooms: normalizedRooms,
      facultyList: facultyRes.rows,
      timetableSlots: slotsRes.rows,
      historicalCounts,
      examDate: exam_date,
      startTime: start_time,
      endTime: end_time,
      invigilatorsPerRoom: invigilators_per_room,
    });

    const totalCapacity = seatingResult.roomSummaries.reduce((acc, r) => acc + r.capacity, 0);
    const summary = {
      total_students: studentsRes.rows.length,
      seated_students: seatingResult.allocations.length,
      unseated_count: seatingResult.unseatedStudents.length,
      total_capacity: totalCapacity,
      room_summaries: seatingResult.roomSummaries,
      adjacency_stats: seatingResult.adjacencyStats,
      invigilators_assigned: invigResult.duties.length,
      clashed_faculty_skipped: invigResult.clashedFaculty,
      shortfall_rooms: invigResult.shortfallRooms,
    };

    await client.query('BEGIN');

    const planInsert = await client.query(
      `INSERT INTO exam_plans
         (title, exam_type, academic_year, exam_date, start_time, end_time, divisions, rooms, status, summary, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10::jsonb,$11)
       RETURNING *`,
      [
        title.trim(),
        exam_type,
        academic_year,
        exam_date,
        start_time.trim(),
        end_time.trim(),
        divisions,
        JSON.stringify(normalizedRooms),
        publish ? 'PUBLISHED' : 'DRAFT',
        JSON.stringify(summary),
        req.user.id,
      ]
    );
    const plan = planInsert.rows[0];

    // Batch-insert seating allocations cleanly
    if (seatingResult.allocations.length > 0) {
      const vals = [];
      const tuples = seatingResult.allocations.map((a, idx) => {
        const b = idx * 12;
        vals.push(
          plan.id,
          a.room_no,
          a.bench_row,
          a.bench_col,
          a.seat_position,
          a.seat_label,
          a.student_id,
          a.roll_no,
          a.enrollment_no,
          a.student_name,
          a.division,
          a.semester
        );
        return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8},$${b + 9},$${b + 10},$${b + 11},$${b + 12})`;
      });
      await client.query(
        `INSERT INTO exam_seating_allocations
           (plan_id, room_no, bench_row, bench_col, seat_position, seat_label, student_id, roll_no, enrollment_no, student_name, division, semester)
         VALUES ${tuples.join(', ')}`,
        vals
      );
    }

    for (const d of invigResult.duties) {
      await client.query(
        `INSERT INTO exam_invigilation_duties
           (plan_id, room_no, faculty_id, duty_role, clash_checked, historical_duty_count)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [plan.id, d.room_no, d.faculty_id, d.duty_role, true, d.historical_duty_count]
      );
    }

    await client.query('COMMIT');

    res.status(201).json({
      plan,
      seating: seatingResult.allocations,
      unseated_students: seatingResult.unseatedStudents,
      invigilation_duties: invigResult.duties,
      clashed_faculty: invigResult.clashedFaculty,
      shortfall_rooms: invigResult.shortfallRooms,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[ExamPlanner] POST /plans/generate error:', err.message);
    res.status(500).json({ error: 'Failed to generate exam seating & invigilation plan' });
  } finally {
    client.release();
  }
});

// ─── PATCH /api/exam-planner/plans/:id/publish ───────────────────────────────
router.patch('/plans/:id/publish', requireRole('hod', 'faculty'), async (req, res) => {
  try {
    const planId = Number(req.params.id);
    const { status } = req.body || {};
    const targetStatus = status === 'DRAFT' ? 'DRAFT' : 'PUBLISHED';

    const result = await pool.query(
      `UPDATE exam_plans SET status = $1, updated_at = NOW() WHERE id = $2 RETURNING *`,
      [targetStatus, planId]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: 'Exam plan not found.' });
    }
    res.json({ plan: result.rows[0] });
  } catch (err) {
    console.error('[ExamPlanner] PATCH /plans/:id/publish error:', err.message);
    res.status(500).json({ error: 'Failed to update plan status' });
  }
});

// ─── DELETE /api/exam-planner/plans/:id ──────────────────────────────────────
router.delete('/plans/:id', requireRole('hod', 'faculty'), async (req, res) => {
  try {
    const planId = Number(req.params.id);
    const existing = await pool.query(`SELECT created_by FROM exam_plans WHERE id = $1`, [planId]);
    if (existing.rows.length === 0) {
      return res.status(404).json({ error: 'Exam plan not found.' });
    }
    if (req.user.role !== 'hod' && Number(existing.rows[0].created_by) !== Number(req.user.id)) {
      return res.status(403).json({ error: 'Only HOD or the plan creator can delete this plan.' });
    }
    await pool.query(`DELETE FROM exam_plans WHERE id = $1`, [planId]);
    res.json({ success: true });
  } catch (err) {
    console.error('[ExamPlanner] DELETE /plans/:id error:', err.message);
    res.status(500).json({ error: 'Failed to delete exam plan' });
  }
});

module.exports = router;
