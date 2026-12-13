const express = require('express');
const pool = require('../db/pool');
const { verifyToken } = require('../middleware/auth');
const { parseTimeToMinutes, timesOverlap } = require('../services/bookingService');
const {
  generateSeatingChart,
  assignInvigilators,
  getFreeAndBusyFaculty,
  isExamCoordinator,
} = require('../services/examPlannerService');

const router = express.Router();
router.use(verifyToken);

async function attachExamCoordinatorFlag(req, res, next) {
  try {
    if (req.user?.role === 'faculty') {
      const r = await pool.query(
        `SELECT f.id AS faculty_id,
                (
                  COALESCE(f.is_exam_coordinator, FALSE)
                  OR EXISTS (
                    SELECT 1 FROM coordinator_assignments ca
                    WHERE ca.faculty_id = f.id AND ca.role_type = 'EXAM_COORDINATOR' AND ca.is_active = TRUE
                  )
                ) AS is_exam_coordinator
         FROM faculty f
         WHERE f.user_id = $1
         LIMIT 1`,
        [req.user.id]
      );
      if (r.rows[0]) {
        req.user.faculty_id = Number(r.rows[0].faculty_id);
        req.user.is_exam_coordinator = Boolean(r.rows[0].is_exam_coordinator);
      } else {
        req.user.is_exam_coordinator = false;
      }
    }
    return next();
  } catch (err) {
    console.error('[ExamPlanner] Coordinator flag check error:', err.message);
    return next();
  }
}

router.use(attachExamCoordinatorFlag);

function requireExamCoordinator(req, res, next) {
  if (!req.user) {
    return res.status(401).json({ error: 'Authentication required' });
  }
  if (!isExamCoordinator(req.user)) {
    return res.status(403).json({
      error: 'Access denied: Only the HOD-assigned Examination Coordinator or HOD can create exam plans or assign invigilators.',
    });
  }
  return next();
}

async function resolveFacultyId(user) {
  if (!user) return null;
  if (user.faculty_id) return Number(user.faculty_id);
  const res = await pool.query(`SELECT id FROM faculty WHERE user_id = $1 LIMIT 1`, [user.id]);
  return res.rows[0] ? Number(res.rows[0].id) : null;
}

async function fetchSchedulingContext(academicYear, examDate) {
  const [facultyRes, slotsRes, historyRes, dateDutiesRes] = await Promise.all([
    pool.query(
      `SELECT f.id, f.employee_id, f.designation, u.name, u.email
       FROM faculty f
       JOIN users u ON u.id = f.user_id
       WHERE u.is_active = TRUE
       ORDER BY f.employee_id ASC`
    ),
    pool.query(
      `SELECT * FROM timetable_slots WHERE academic_year = $1 AND is_active = TRUE`,
      [academicYear]
    ),
    pool.query(
      `SELECT eid.faculty_id, COUNT(*)::int AS cnt
       FROM exam_invigilation_duties eid
       JOIN exam_plans ep ON ep.id = eid.plan_id
       WHERE ep.academic_year = $1
       GROUP BY eid.faculty_id`,
      [academicYear]
    ),
    examDate
      ? pool.query(
          `SELECT eid.plan_id, eid.faculty_id, eid.room_no, ep.title, ep.exam_date, ep.start_time, ep.end_time
           FROM exam_invigilation_duties eid
           JOIN exam_plans ep ON ep.id = eid.plan_id
           WHERE ep.exam_date = $1`,
          [examDate]
        )
      : Promise.resolve({ rows: [] }),
  ]);

  const historicalCounts = {};
  for (const row of historyRes.rows) {
    historicalCounts[row.faculty_id] = row.cnt;
  }

  return {
    facultyList: facultyRes.rows,
    timetableSlots: slotsRes.rows,
    historicalCounts,
    existingExamDuties: dateDutiesRes.rows,
  };
}

function validateManualInvigilators(manualList, freeFaculty, busyFaculty) {
  const freeById = new Map(freeFaculty.map((f) => [Number(f.id), f]));
  const busyById = new Map(busyFaculty.map((b) => [Number(b.faculty_id), b]));
  const seenFaculty = new Set();

  for (const item of manualList || []) {
    const fid = Number(item.faculty_id);
    if (!fid) continue;
    if (seenFaculty.has(fid)) {
      const f = freeById.get(fid);
      return `Teacher ${f?.name || fid} cannot be assigned to multiple rooms in the same exam.`;
    }
    if (!freeById.has(fid)) {
      const busy = busyById.get(fid);
      if (busy) {
        const reason = busy.clashes?.[0]
          ? `teaching ${busy.clashes[0].division} (${busy.clashes[0].start_time}-${busy.clashes[0].end_time})`
          : busy.exam_clashes?.[0]
          ? `already assigned to Room ${busy.exam_clashes[0].room_no} (${busy.exam_clashes[0].title})`
          : 'busy in this slot';
        return `${busy.name} (${busy.employee_id}) is not free at this time: ${reason}.`;
      }
      return `Selected faculty (ID ${fid}) is not available.`;
    }
    seenFaculty.add(fid);
  }
  return null;
}

const YEAR_SEMESTERS = {
  SE: [3, 4],
  TE: [5, 6],
  BE: [7, 8],
};

function getYearGroup(division, semester) {
  const d = String(division || '').trim().toUpperCase();
  if (d.startsWith('SE')) return 'SE';
  if (d.startsWith('TE')) return 'TE';
  if (d.startsWith('BE')) return 'BE';
  const sem = Number(semester);
  if (sem <= 4) return 'SE';
  if (sem <= 6) return 'TE';
  return 'BE';
}

function deriveActiveSemesters(divisions) {
  const counts = { SE: new Map(), TE: new Map(), BE: new Map() };
  for (const d of divisions || []) {
    const yg = getYearGroup(d.division, d.semester);
    const sem = Number(d.semester);
    if (!YEAR_SEMESTERS[yg]?.includes(sem)) continue;
    counts[yg].set(sem, (counts[yg].get(sem) || 0) + Number(d.student_count || 0));
  }
  const active = {};
  for (const yg of ['SE', 'TE', 'BE']) {
    let bestSem = YEAR_SEMESTERS[yg][0];
    let bestCnt = -1;
    for (const [sem, cnt] of counts[yg].entries()) {
      if (cnt > bestCnt) {
        bestCnt = cnt;
        bestSem = sem;
      }
    }
    active[yg] = bestSem;
  }
  return active;
}

// ─── GET /api/exam-planner/meta ──────────────────────────────────────────────
router.get('/meta', requireExamCoordinator, async (req, res) => {
  try {
    const [divisionsRes, roomsRes, facultyRes, subjectsRes] = await Promise.all([
      pool.query(
        `SELECT division, current_semester AS semester, COUNT(*)::int AS student_count
         FROM students
         WHERE division IS NOT NULL AND UPPER(TRIM(division)) ~ '^(SE|TE|BE)(\\s|[0-9]|$)'
         GROUP BY division, current_semester
         ORDER BY current_semester ASC, division ASC`
      ),
      pool.query(
        `SELECT id, name, code, category, capacity, location
         FROM department_resources
         WHERE is_active = TRUE AND category IN ('CLASSROOM','LAB')
         ORDER BY category ASC, code ASC`
      ),
      pool.query(
        `SELECT f.id, f.employee_id, u.name, f.designation
         FROM faculty f
         JOIN users u ON u.id = f.user_id
         WHERE u.is_active = TRUE
         ORDER BY f.employee_id ASC`
      ),
      pool.query(
        `SELECT id, code, name, semester, subject_type FROM subjects ORDER BY semester ASC, code ASC`
      ),
    ]);

    const yearTotals = new Map();
    const mappedDivisions = divisionsRes.rows.map((d) => {
      const yg = getYearGroup(d.division, d.semester);
      yearTotals.set(yg, (yearTotals.get(yg) || 0) + Number(d.student_count || 0));
      return { ...d, year_group: yg };
    });
    const activeSemesters = deriveActiveSemesters(mappedDivisions);

    const yearLabels = {
      SE: 'SE (Second Year)',
      TE: 'TE (Third Year)',
      BE: 'BE (Final Year)',
    };
    const years = ['SE', 'TE', 'BE']
      .filter((y) => yearTotals.has(y))
      .map((y) => ({
        year: y,
        label: yearLabels[y],
        student_count: yearTotals.get(y),
      }));

    res.json({
      years,
      divisions: mappedDivisions,
      rooms: roomsRes.rows,
      faculty: facultyRes.rows,
      subjects: subjectsRes.rows,
      active_semesters: activeSemesters,
      year_semesters: YEAR_SEMESTERS,
    });
  } catch (err) {
    console.error('[ExamPlanner] GET /meta error:', err.message);
    res.status(500).json({ error: 'Failed to load exam planner metadata' });
  }
});

// ─── GET /api/exam-planner/subjects ──────────────────────────────────────────
// Retrieves subjects from DB filtered strictly by semester of the selected year and exam type (written vs practical)
router.get('/subjects', requireExamCoordinator, async (req, res) => {
  try {
    const rawYear = req.query.year_group ? String(req.query.year_group).trim().toUpperCase() : '';
    const rawSem = req.query.semester !== undefined && req.query.semester !== '' ? Number(req.query.semester) : null;
    const rawExamType = req.query.exam_type ? String(req.query.exam_type).trim().toUpperCase() : '';

    if (rawYear && !YEAR_SEMESTERS[rawYear]) {
      return res.status(400).json({ error: 'Invalid year_group. Expected SE, TE, or BE.' });
    }

    let targetSem = rawSem;
    if (targetSem !== null) {
      if (!Number.isInteger(targetSem) || targetSem < 1 || targetSem > 8) {
        return res.status(400).json({ error: 'Invalid semester number.' });
      }
      if (rawYear && !YEAR_SEMESTERS[rawYear].includes(targetSem)) {
        return res.status(400).json({
          error: `Semester ${targetSem} does not belong to ${rawYear} (${YEAR_SEMESTERS[rawYear].join(' / ')}).`,
        });
      }
    } else if (rawYear) {
      const divRes = await pool.query(
        `SELECT current_semester AS semester, COUNT(*)::int AS student_count
         FROM students
         WHERE division IS NOT NULL AND UPPER(TRIM(division)) ~ $1
         GROUP BY current_semester
         ORDER BY student_count DESC LIMIT 1`,
        [`^${rawYear}(\\s|[0-9]|$)`]
      );
      const dbSem = Number(divRes.rows[0]?.semester);
      targetSem = YEAR_SEMESTERS[rawYear].includes(dbSem) ? dbSem : YEAR_SEMESTERS[rawYear][0];
    }

    const params = [];
    const where = [];
    if (targetSem !== null) {
      params.push(targetSem);
      where.push(`semester = $${params.length}`);
    }
    if (['UT', 'UT1', 'UT2', 'MOCK', 'INSEM', 'ENDSEM'].includes(rawExamType)) {
      where.push(`subject_type IN ('theory', 'theory_practical')`);
    } else if (rawExamType === 'PRACTICAL') {
      where.push(`subject_type IN ('practical', 'theory_practical')`);
    }

    const whereClause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const subRes = await pool.query(
      `SELECT id, code, name, semester, subject_type FROM subjects ${whereClause} ORDER BY code ASC, name ASC`,
      params
    );
    res.json({
      year_group: rawYear || null,
      semester: targetSem,
      exam_type: rawExamType || null,
      subjects: subRes.rows,
    });
  } catch (err) {
    console.error('[ExamPlanner] GET /subjects error:', err.message);
    res.status(500).json({ error: 'Failed to retrieve subjects for selected semester and year' });
  }
});

// ─── GET /api/exam-planner/free-faculty ──────────────────────────────────────
router.get('/free-faculty', requireExamCoordinator, async (req, res) => {
  try {
    const {
      exam_date,
      start_time = '10:00',
      end_time = '11:30',
      academic_year = '2026-27',
      exclude_plan_id,
    } = req.query;

    if (!exam_date) {
      return res.status(400).json({ error: 'exam_date is required.' });
    }
    const startMins = parseTimeToMinutes(String(start_time));
    const endMins = parseTimeToMinutes(String(end_time));
    if (startMins === null || endMins === null || startMins >= endMins) {
      return res.status(400).json({ error: 'Valid start_time and end_time required (end_time must be after start_time).' });
    }

    const ctx = await fetchSchedulingContext(String(academic_year), String(exam_date).slice(0, 10));
    const { freeFaculty, busyFaculty } = getFreeAndBusyFaculty({
      facultyList: ctx.facultyList,
      timetableSlots: ctx.timetableSlots,
      historicalCounts: ctx.historicalCounts,
      existingExamDuties: ctx.existingExamDuties,
      examDate: String(exam_date).slice(0, 10),
      startTime: String(start_time),
      endTime: String(end_time),
      excludePlanId: exclude_plan_id ? Number(exclude_plan_id) : null,
    });

    res.json({
      free_faculty: freeFaculty,
      busy_faculty: busyFaculty,
    });
  } catch (err) {
    console.error('[ExamPlanner] GET /free-faculty error:', err.message);
    res.status(500).json({ error: 'Failed to compute free teachers' });
  }
});

// ─── GET /api/exam-planner/plans ─────────────────────────────────────────────
router.get('/plans', async (req, res) => {
  try {
    const isStudent = req.user.role === 'student';
    const coordinator = isExamCoordinator(req.user);

    if (!isStudent && !coordinator && req.user.role === 'faculty') {
      const facultyId = await resolveFacultyId(req.user);
      if (!facultyId) {
        return res.json({ plans: [], is_exam_coordinator: false });
      }
      const assignedRes = await pool.query(
        `SELECT ep.*, u.name AS created_by_name,
                eid.room_no AS duty_room_no,
                eid.duty_role AS duty_role,
                eid.status AS duty_status,
                dr.name AS room_name,
                dr.category AS room_category,
                dr.location AS room_location,
                (
                  SELECT COUNT(*)::int
                  FROM exam_seating_allocations esa
                  WHERE esa.plan_id = ep.id AND esa.room_no = eid.room_no
                ) AS room_student_count,
                (
                  SELECT COALESCE(ARRAY_AGG(DISTINCT esa.division ORDER BY esa.division), ARRAY[]::text[])
                  FROM exam_seating_allocations esa
                  WHERE esa.plan_id = ep.id AND esa.room_no = eid.room_no
                ) AS room_divisions
         FROM exam_invigilation_duties eid
         JOIN exam_plans ep ON ep.id = eid.plan_id
         LEFT JOIN users u ON u.id = ep.created_by
         LEFT JOIN department_resources dr ON dr.code = eid.room_no
         WHERE eid.faculty_id = $1
         ORDER BY ep.exam_date ASC, ep.start_time ASC, ep.created_at DESC`,
        [facultyId]
      );
      return res.json({
        is_exam_coordinator: false,
        plans: assignedRes.rows.map((row) => {
          const roomYears = Array.from(
            new Set((row.room_divisions || []).map((d) => getYearGroup(d, null)))
          );
          return {
            id: row.id,
            title: row.title,
            exam_type: row.exam_type,
            academic_year: row.academic_year,
            exam_date: row.exam_date,
            start_time: row.start_time,
            end_time: row.end_time,
            year_groups: Array.from(new Set((row.divisions || []).map((d) => getYearGroup(d, null)))),
            divisions: Array.from(new Set((row.divisions || []).map((d) => getYearGroup(d, null)))),
            rooms: row.rooms,
            status: row.status,
            created_by_name: row.created_by_name,
            created_at: row.created_at,
            my_duty: {
              plan_id: row.id,
              room_no: row.duty_room_no,
              room_name: row.room_name,
              room_category: row.room_category,
              room_location: row.room_location,
              duty_role: row.duty_role,
              status: row.duty_status,
              room_student_count: row.room_student_count || 0,
              room_divisions: roomYears,
              room_years: roomYears,
            },
          };
        }),
      });
    }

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
        `WITH numbered AS (
           SELECT a.plan_id, a.room_no, a.student_id, a.bench_row, a.bench_col, a.seat_position, a.seat_label, a.roll_no, a.division,
                  COALESCE(NULLIF(a.university_prn, ''), NULLIF(s.university_prn, ''), CASE WHEN s.enrollment_no ~ '^7[0-9A-Za-z]+$' THEN UPPER(TRIM(s.enrollment_no)) ELSE NULL END) AS university_prn,
                  ROW_NUMBER() OVER (PARTITION BY a.plan_id, a.room_no ORDER BY a.bench_row ASC, a.bench_col ASC, a.seat_position ASC)::int AS seat_number
           FROM exam_seating_allocations a
           JOIN students s ON s.id = a.student_id
           WHERE a.plan_id = ANY($2)
         )
         SELECT plan_id, room_no, bench_row, bench_col, seat_position, seat_label, seat_number, roll_no, university_prn, division
         FROM numbered
         WHERE student_id = $1`,
        [req.user.student_id, planIds]
      );
      const seatByPlan = new Map(seatsRes.rows.map((r) => [r.plan_id, r]));
      return res.json({
        is_exam_coordinator: false,
        plans: plans.map((p) => ({ ...p, my_seat: seatByPlan.get(p.id) || null })),
      });
    }

    const facultyId = await resolveFacultyId(req.user);
    if (facultyId && plans.length > 0) {
      const planIds = plans.map((p) => p.id);
      const dutiesRes = await pool.query(
        `SELECT plan_id, room_no, duty_role, status
         FROM exam_invigilation_duties
         WHERE faculty_id = $1 AND plan_id = ANY($2)`,
        [facultyId, planIds]
      );
      const dutyByPlan = new Map(dutiesRes.rows.map((r) => [r.plan_id, r]));
      return res.json({
        is_exam_coordinator: coordinator,
        plans: plans.map((p) => ({ ...p, my_duty: dutyByPlan.get(p.id) || null })),
      });
    }

    res.json({ is_exam_coordinator: coordinator, plans });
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

    const coordinator = isExamCoordinator(req.user);
    if (req.user.role === 'faculty' && !coordinator) {
      const facultyId = await resolveFacultyId(req.user);
      const myDutiesRes = await pool.query(
        `SELECT eid.*, f.employee_id, f.designation, u.name AS faculty_name, u.email AS faculty_email,
                dr.name AS room_name, dr.category AS room_category, dr.location AS room_location
         FROM exam_invigilation_duties eid
         JOIN faculty f ON f.id = eid.faculty_id
         JOIN users u ON u.id = f.user_id
         LEFT JOIN department_resources dr ON dr.code = eid.room_no
         WHERE eid.plan_id = $1 AND eid.faculty_id = $2
         ORDER BY eid.room_no ASC`,
        [planId, facultyId]
      );
      if (myDutiesRes.rows.length === 0) {
        return res.status(403).json({ error: 'You are not assigned as an invigilator for this exam plan.' });
      }
      const assignedRooms = myDutiesRes.rows.map((d) => d.room_no);
      const roomSeatingRes = await pool.query(
        `SELECT a.*,
                COALESCE(NULLIF(a.university_prn, ''), NULLIF(s.university_prn, ''), CASE WHEN s.enrollment_no ~ '^7[0-9A-Za-z]+$' THEN UPPER(TRIM(s.enrollment_no)) ELSE NULL END) AS university_prn
         FROM exam_seating_allocations a
         JOIN students s ON s.id = a.student_id
         WHERE a.plan_id = $1 AND a.room_no = ANY($2)
         ORDER BY a.room_no ASC, a.bench_row ASC, a.bench_col ASC, a.seat_position ASC`,
        [planId, assignedRooms]
      );
      return res.json({
        plan: {
          ...plan,
          rooms: (plan.rooms || []).filter((r) => assignedRooms.includes(r.room_no)),
        },
        my_duty: myDutiesRes.rows[0],
        my_duties: myDutiesRes.rows,
        seating: roomSeatingRes.rows,
        invigilation_duties: myDutiesRes.rows,
      });
    }

    const [seatingRes, dutiesRes] = await Promise.all([
      pool.query(
        `SELECT a.*,
                COALESCE(NULLIF(a.university_prn, ''), NULLIF(s.university_prn, ''), CASE WHEN s.enrollment_no ~ '^7[0-9A-Za-z]+$' THEN UPPER(TRIM(s.enrollment_no)) ELSE NULL END) AS university_prn
         FROM exam_seating_allocations a
         JOIN students s ON s.id = a.student_id
         WHERE a.plan_id = $1
         ORDER BY a.room_no ASC, a.bench_row ASC, a.bench_col ASC, a.seat_position ASC`,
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
router.post('/plans/generate', requireExamCoordinator, async (req, res) => {
  const client = await pool.connect();
  try {
    const {
      title,
      exam_type = 'UT1',
      academic_year = '2026-27',
      exam_date,
      start_time = '10:00',
      end_time = '11:30',
      year,
      divisions = [],
      rooms = [],
      invigilators_per_room = 1,
      manual_invigilators = [],
      publish = false,
    } = req.body || {};

    const cleanYear = typeof year === 'string' ? year.trim().toUpperCase() : '';
    const hasYear = ['SE', 'TE', 'BE'].includes(cleanYear);
    const hasDivisions = Array.isArray(divisions) && divisions.length > 0;

    if (!title || !exam_date || (!hasYear && !hasDivisions) || !Array.isArray(rooms) || rooms.length === 0) {
      return res.status(400).json({
        error: 'title, exam_date, year (SE, TE, or BE), and at least one room are required.',
      });
    }

    const validTypes = ['TW', 'UT', 'UT1', 'UT2', 'MOCK', 'INSEM', 'ENDSEM', 'PRACTICAL'];
    if (!validTypes.includes(exam_type)) {
      return res.status(400).json({ error: 'Invalid exam_type.' });
    }

    const startMins = parseTimeToMinutes(start_time);
    const endMins = parseTimeToMinutes(end_time);
    if (startMins === null || endMins === null || startMins >= endMins) {
      return res.status(400).json({ error: 'Valid start_time and end_time required (end_time must be after start_time).' });
    }

    const requestedCodes = rooms.map((r) => String(r.room_no || r.code || '').trim()).filter(Boolean);
    const requiredCategory = exam_type === 'PRACTICAL' ? 'LAB' : 'CLASSROOM';
    const roomCheckRes = await pool.query(
      `SELECT code, category FROM department_resources WHERE is_active = TRUE AND code = ANY($1)`,
      [requestedCodes]
    );
    const categoryByCode = new Map(roomCheckRes.rows.map((r) => [r.code, r.category]));
    const invalidRoom = requestedCodes.find((code) => categoryByCode.get(code) !== requiredCategory);
    if (invalidRoom) {
      return res.status(400).json({
        error: exam_type === 'PRACTICAL'
          ? `Room ${invalidRoom} is not a Computer Lab. Practical exams can only be scheduled in Labs.`
          : `Room ${invalidRoom} is not a Classroom. Theory examinations can only be scheduled in Classrooms.`,
      });
    }

    // Check Room & Lab Bookings + existing Exam Plans for overlapping room use at the same date & time
    const [bookingClashRes, examRoomClashRes] = await Promise.all([
      pool.query(
        `SELECT rb.title, rb.start_time, rb.end_time, dr.code AS room_code, u.name AS booked_by_name
         FROM resource_bookings rb
         JOIN department_resources dr ON dr.id = rb.resource_id
         JOIN users u ON u.id = rb.booked_by_user_id
         WHERE dr.code = ANY($1) AND rb.booking_date = $2 AND rb.status <> 'CANCELLED'`,
        [requestedCodes, exam_date]
      ),
      pool.query(
        `SELECT id, title, divisions, start_time, end_time, rooms
         FROM exam_plans
         WHERE exam_date = $1`,
        [exam_date]
      ),
    ]);

    const conflictingBooking = bookingClashRes.rows.find((b) =>
      timesOverlap(start_time, end_time, b.start_time, b.end_time)
    );
    if (conflictingBooking) {
      return res.status(409).json({
        error: `Room ${conflictingBooking.room_code} is already booked in Room & Lab Bookings for "${conflictingBooking.title}" (${conflictingBooking.start_time}–${conflictingBooking.end_time}) by ${conflictingBooking.booked_by_name}.`,
      });
    }

    const reqSet = new Set(requestedCodes.map((c) => c.toUpperCase()));
    for (const ep of examRoomClashRes.rows) {
      if (!timesOverlap(start_time, end_time, ep.start_time, ep.end_time)) continue;
      const overlapRoom = (ep.rooms || []).find((rm) =>
        reqSet.has(String(rm.room_no || rm.code || '').trim().toUpperCase())
      );
      if (overlapRoom) {
        const rmCode = overlapRoom.room_no || overlapRoom.code;
        return res.status(409).json({
          error: `Room ${rmCode} is already assigned to "${ep.title}" (${ep.start_time}–${ep.end_time}). TE, SE, and BE cannot share the same room at the same time.`,
        });
      }
    }

    const [studentsRes, schedCtx] = await Promise.all([
      hasYear
        ? pool.query(
            `SELECT s.id, s.roll_no, s.enrollment_no,
                    COALESCE(NULLIF(s.university_prn, ''), CASE WHEN s.enrollment_no ~ '^7[0-9A-Za-z]+$' THEN UPPER(TRIM(s.enrollment_no)) ELSE NULL END) AS university_prn,
                    s.division, s.current_semester AS semester, u.name
             FROM students s
             JOIN users u ON u.id = s.user_id
             WHERE u.is_active = TRUE
               AND s.division IS NOT NULL
               AND UPPER(TRIM(s.division)) ~ ('^' || $1 || '(\\s|[0-9]|$)')`,
            [cleanYear]
          )
        : pool.query(
            `SELECT s.id, s.roll_no, s.enrollment_no,
                    COALESCE(NULLIF(s.university_prn, ''), CASE WHEN s.enrollment_no ~ '^7[0-9A-Za-z]+$' THEN UPPER(TRIM(s.enrollment_no)) ELSE NULL END) AS university_prn,
                    s.division, s.current_semester AS semester, u.name
             FROM students s
             JOIN users u ON u.id = s.user_id
             WHERE u.is_active = TRUE AND s.division = ANY($1)`,
            [divisions]
          ),
      fetchSchedulingContext(academic_year, exam_date),
    ]);

    if (studentsRes.rows.length === 0) {
      return res.status(400).json({ error: 'No active students found for the selected year.' });
    }

    const distinctYears = new Set(studentsRes.rows.map((s) => getYearGroup(s.division, s.semester)));
    if (distinctYears.size > 1) {
      return res.status(400).json({
        error: 'Keep TE, SE, and BE separate — select one year at a time.',
      });
    }
    const singleYear = Array.from(distinctYears)[0];
    const yearOnlyStudents = studentsRes.rows.map((s) => ({
      ...s,
      division: singleYear,
    }));

    if (Array.isArray(manual_invigilators) && manual_invigilators.length > 0) {
      const { freeFaculty, busyFaculty } = getFreeAndBusyFaculty({
        facultyList: schedCtx.facultyList,
        timetableSlots: schedCtx.timetableSlots,
        historicalCounts: schedCtx.historicalCounts,
        existingExamDuties: schedCtx.existingExamDuties,
        examDate: exam_date,
        startTime: start_time,
        endTime: end_time,
      });
      const validationErr = validateManualInvigilators(manual_invigilators, freeFaculty, busyFaculty);
      if (validationErr) {
        return res.status(400).json({ error: validationErr });
      }
    }

    const normalizedRooms = rooms.map((r) => ({
      room_no: String(r.room_no || r.code || 'Room').trim(),
      rows: Math.max(1, Number(r.rows) || 6),
      cols: Math.max(1, Number(r.cols) || 5),
      seats_per_bench: Math.max(1, Math.min(3, Number(r.seats_per_bench) || 1)),
    }));

    const seatingResult = generateSeatingChart(yearOnlyStudents, normalizedRooms);
    const invigResult = assignInvigilators({
      rooms: normalizedRooms,
      facultyList: schedCtx.facultyList,
      timetableSlots: schedCtx.timetableSlots,
      historicalCounts: schedCtx.historicalCounts,
      existingExamDuties: schedCtx.existingExamDuties,
      examDate: exam_date,
      startTime: start_time,
      endTime: end_time,
      invigilatorsPerRoom: invigilators_per_room,
      manualInvigilators: Array.isArray(manual_invigilators) ? manual_invigilators : [],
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
        [singleYear],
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
        const b = idx * 13;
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
          a.university_prn,
          a.student_name,
          a.division,
          a.semester
        );
        return `($${b + 1},$${b + 2},$${b + 3},$${b + 4},$${b + 5},$${b + 6},$${b + 7},$${b + 8},$${b + 9},$${b + 10},$${b + 11},$${b + 12},$${b + 13})`;
      });
      await client.query(
        `INSERT INTO exam_seating_allocations
           (plan_id, room_no, bench_row, bench_col, seat_position, seat_label, student_id, roll_no, enrollment_no, university_prn, student_name, division, semester)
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

// ─── PATCH /api/exam-planner/plans/:id/invigilators ─────────────────────────
router.patch('/plans/:id/invigilators', requireExamCoordinator, async (req, res) => {
  const client = await pool.connect();
  try {
    const planId = Number(req.params.id);
    const { duties = [] } = req.body || {};

    if (!Array.isArray(duties) || duties.length === 0) {
      return res.status(400).json({ error: 'At least one invigilator duty assignment is required.' });
    }

    const planRes = await pool.query(`SELECT * FROM exam_plans WHERE id = $1`, [planId]);
    if (planRes.rows.length === 0) {
      return res.status(404).json({ error: 'Exam plan not found.' });
    }
    const plan = planRes.rows[0];
    const allowedRooms = new Set((plan.rooms || []).map((r) => String(r.room_no || '').trim()));

    for (const d of duties) {
      const rm = String(d.room_no || '').trim();
      if (!rm || !allowedRooms.has(rm)) {
        return res.status(400).json({ error: `Room ${rm || '(blank)'} is not part of this exam plan.` });
      }
      if (!Number(d.faculty_id)) {
        return res.status(400).json({ error: `Please select a free teacher for Room ${rm}.` });
      }
    }

    const examDateStr = String(
      plan.exam_date instanceof Date ? plan.exam_date.toISOString().slice(0, 10) : plan.exam_date
    ).slice(0, 10);
    const schedCtx = await fetchSchedulingContext(plan.academic_year || '2026-27', examDateStr);
    const { freeFaculty, busyFaculty } = getFreeAndBusyFaculty({
      facultyList: schedCtx.facultyList,
      timetableSlots: schedCtx.timetableSlots,
      historicalCounts: schedCtx.historicalCounts,
      existingExamDuties: schedCtx.existingExamDuties,
      examDate: examDateStr,
      startTime: plan.start_time,
      endTime: plan.end_time,
      excludePlanId: planId,
    });

    const validationErr = validateManualInvigilators(duties, freeFaculty, busyFaculty);
    if (validationErr) {
      return res.status(400).json({ error: validationErr });
    }

    const freeById = new Map(freeFaculty.map((f) => [Number(f.id), f]));
    const updatedSummary = {
      ...(plan.summary || {}),
      invigilators_assigned: duties.length,
      clashed_faculty_skipped: busyFaculty,
    };

    await client.query('BEGIN');
    await client.query(`DELETE FROM exam_invigilation_duties WHERE plan_id = $1`, [planId]);

    for (const d of duties) {
      const fid = Number(d.faculty_id);
      const fac = freeById.get(fid);
      const dutyRole = d.duty_role === 'CHIEF_INVIGILATOR' ? 'CHIEF_INVIGILATOR' : 'INVIGILATOR';
      await client.query(
        `INSERT INTO exam_invigilation_duties
           (plan_id, room_no, faculty_id, duty_role, clash_checked, historical_duty_count)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [planId, String(d.room_no).trim(), fid, dutyRole, true, fac?.historical_duty_count || 0]
      );
    }

    await client.query(
      `UPDATE exam_plans SET summary = $1::jsonb, updated_at = NOW() WHERE id = $2`,
      [JSON.stringify(updatedSummary), planId]
    );
    await client.query('COMMIT');

    const refreshed = await pool.query(
      `SELECT eid.*, f.employee_id, f.designation, u.name AS faculty_name, u.email AS faculty_email
       FROM exam_invigilation_duties eid
       JOIN faculty f ON f.id = eid.faculty_id
       JOIN users u ON u.id = f.user_id
       WHERE eid.plan_id = $1
       ORDER BY eid.room_no ASC, eid.duty_role ASC, f.employee_id ASC`,
      [planId]
    );

    res.json({
      invigilation_duties: refreshed.rows,
      summary: updatedSummary,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[ExamPlanner] PATCH /plans/:id/invigilators error:', err.message);
    res.status(500).json({ error: 'Failed to update invigilation assignments' });
  } finally {
    client.release();
  }
});

// ─── PATCH /api/exam-planner/plans/:id/publish ───────────────────────────────
router.patch('/plans/:id/publish', requireExamCoordinator, async (req, res) => {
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
router.delete('/plans/:id', requireExamCoordinator, async (req, res) => {
  try {
    const planId = Number(req.params.id);
    const existing = await pool.query(`SELECT created_by FROM exam_plans WHERE id = $1`, [planId]);
    if (existing.rows.length === 0) {
      return res.status(404).json({ error: 'Exam plan not found.' });
    }
    await pool.query(`DELETE FROM exam_plans WHERE id = $1`, [planId]);
    res.json({ success: true });
  } catch (err) {
    console.error('[ExamPlanner] DELETE /plans/:id error:', err.message);
    res.status(500).json({ error: 'Failed to delete exam plan' });
  }
});

// ─── UPCOMING EXAM SCHEDULES (Created by Exam Coordinator Only) ──────────────
router.get('/schedules', async (req, res) => {
  try {
    const isStudent = req.user.role === 'student';
    const coordinator = isExamCoordinator(req.user);
    const { year } = req.query;

    const params = [];
    const where = [];

    if (!coordinator) {
      where.push(`es.status = 'PUBLISHED'`);
    }

    let studentYear = null;
    if (isStudent) {
      const stRes = await pool.query(
        `SELECT division, current_semester FROM students WHERE id = $1 OR user_id = $2 LIMIT 1`,
        [req.user.student_id || null, req.user.id]
      );
      if (stRes.rows[0]) {
        studentYear = getYearGroup(stRes.rows[0].division, stRes.rows[0].current_semester);
        params.push(studentYear);
        where.push(`es.year_group = $${params.length}`);
      }
    } else if (year && ['SE', 'TE', 'BE'].includes(String(year).toUpperCase())) {
      params.push(String(year).toUpperCase());
      where.push(`es.year_group = $${params.length}`);
    }

    const whereClause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
    const result = await pool.query(
      `SELECT es.*, u.name AS created_by_name
       FROM exam_schedules es
       LEFT JOIN users u ON u.id = es.created_by
       ${whereClause}
       ORDER BY es.exam_date ASC, es.start_time ASC, es.year_group ASC, es.id ASC`,
      params
    );

    res.json({
      schedules: result.rows,
      student_year: studentYear,
      can_manage_schedule: coordinator,
    });
  } catch (err) {
    console.error('[ExamPlanner] GET /schedules error:', err.message);
    res.status(500).json({ error: 'Failed to load upcoming exam schedules' });
  }
});

router.post('/schedules', requireExamCoordinator, async (req, res) => {
  const client = await pool.connect();
  try {
    const body = req.body || {};
    const {
      title,
      exam_type = 'UT1',
      year_group,
      semester,
      academic_year = '2026-27',
      status = 'DRAFT',
      entries,
      subject_name,
      subject_code,
      exam_date,
      start_time,
      end_time,
      notes,
    } = body;

    const cleanYear = String(year_group || '').trim().toUpperCase();
    const validYears = ['SE', 'TE', 'BE'];
    const validTypes = ['TW', 'UT', 'UT1', 'UT2', 'MOCK', 'INSEM', 'ENDSEM', 'PRACTICAL'];
    const targetStatus = status === 'PUBLISHED' ? 'PUBLISHED' : 'DRAFT';
    const parsedSemester = semester !== undefined && semester !== null && semester !== '' ? Number(semester) : null;

    if (!title || !String(title).trim()) {
      return res.status(400).json({ error: 'Schedule title is required.' });
    }
    if (!validYears.includes(cleanYear)) {
      return res.status(400).json({ error: 'Valid year_group (SE, TE, or BE) is required.' });
    }
    if (parsedSemester !== null && !YEAR_SEMESTERS[cleanYear].includes(parsedSemester)) {
      return res.status(400).json({ error: `Semester ${parsedSemester} is not valid for ${cleanYear}.` });
    }
    if (!validTypes.includes(exam_type)) {
      return res.status(400).json({ error: 'Invalid exam_type.' });
    }

    const rawEntries = Array.isArray(entries) && entries.length > 0
      ? entries
      : [{ subject_name, subject_code, exam_date, start_time, end_time, notes }];

    for (let idx = 0; idx < rawEntries.length; idx += 1) {
      const e = rawEntries[idx] || {};
      if (!e.subject_name || !String(e.subject_name).trim() || !e.exam_date || !e.start_time || !e.end_time) {
        return res.status(400).json({
          error: `Paper row ${idx + 1}: subject_name, exam_date, start_time, and end_time are required.`,
        });
      }
      const sMins = parseTimeToMinutes(String(e.start_time));
      const eMins = parseTimeToMinutes(String(e.end_time));
      if (sMins === null || eMins === null || sMins >= eMins) {
        return res.status(400).json({
          error: `Paper row ${idx + 1}: end_time must be after start_time.`,
        });
      }
    }

    await client.query('BEGIN');
    const created = [];
    for (const e of rawEntries) {
      const ins = await client.query(
        `INSERT INTO exam_schedules
           (title, exam_type, year_group, semester, academic_year, subject_name, subject_code, exam_date, start_time, end_time, notes, status, created_by)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)
         RETURNING *`,
        [
          String(title).trim(),
          exam_type,
          cleanYear,
          parsedSemester,
          String(academic_year || '2026-27').trim(),
          String(e.subject_name).trim(),
          e.subject_code ? String(e.subject_code).trim() : null,
          String(e.exam_date).slice(0, 10),
          String(e.start_time).trim(),
          String(e.end_time).trim(),
          e.notes ? String(e.notes).trim() : null,
          targetStatus,
          req.user.id,
        ]
      );
      created.push(ins.rows[0]);
    }
    await client.query('COMMIT');

    res.status(201).json({ schedules: created });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[ExamPlanner] POST /schedules error:', err.message);
    res.status(500).json({ error: 'Failed to create upcoming exam schedule' });
  } finally {
    client.release();
  }
});

router.patch('/schedules/:id', requireExamCoordinator, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const existingRes = await pool.query(`SELECT * FROM exam_schedules WHERE id = $1`, [id]);
    if (existingRes.rows.length === 0) {
      return res.status(404).json({ error: 'Exam schedule entry not found.' });
    }
    const prev = existingRes.rows[0];
    const body = req.body || {};

    const nextStatus = body.status ? (body.status === 'PUBLISHED' ? 'PUBLISHED' : 'DRAFT') : prev.status;
    const nextStart = body.start_time !== undefined ? String(body.start_time).trim() : prev.start_time;
    const nextEnd = body.end_time !== undefined ? String(body.end_time).trim() : prev.end_time;
    const sMins = parseTimeToMinutes(nextStart);
    const eMins = parseTimeToMinutes(nextEnd);
    if (sMins === null || eMins === null || sMins >= eMins) {
      return res.status(400).json({ error: 'Valid start_time and end_time required (end_time must be after start_time).' });
    }

    const updated = await pool.query(
      `UPDATE exam_schedules
       SET title = $1,
           subject_name = $2,
           subject_code = $3,
           exam_date = $4,
           start_time = $5,
           end_time = $6,
           notes = $7,
           status = $8,
           updated_at = NOW()
       WHERE id = $9
       RETURNING *`,
      [
        body.title !== undefined ? String(body.title).trim() : prev.title,
        body.subject_name !== undefined ? String(body.subject_name).trim() : prev.subject_name,
        body.subject_code !== undefined ? (body.subject_code ? String(body.subject_code).trim() : null) : prev.subject_code,
        body.exam_date !== undefined ? String(body.exam_date).slice(0, 10) : prev.exam_date,
        nextStart,
        nextEnd,
        body.notes !== undefined ? (body.notes ? String(body.notes).trim() : null) : prev.notes,
        nextStatus,
        id,
      ]
    );
    res.json({ schedule: updated.rows[0] });
  } catch (err) {
    console.error('[ExamPlanner] PATCH /schedules/:id error:', err.message);
    res.status(500).json({ error: 'Failed to update exam schedule' });
  }
});

router.delete('/schedules/:id', requireExamCoordinator, async (req, res) => {
  try {
    const id = Number(req.params.id);
    const del = await pool.query(`DELETE FROM exam_schedules WHERE id = $1 RETURNING id`, [id]);
    if (del.rows.length === 0) {
      return res.status(404).json({ error: 'Exam schedule entry not found.' });
    }
    res.json({ success: true });
  } catch (err) {
    console.error('[ExamPlanner] DELETE /schedules/:id error:', err.message);
    res.status(500).json({ error: 'Failed to delete exam schedule' });
  }
});

module.exports = router;
