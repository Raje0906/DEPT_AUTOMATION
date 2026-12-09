const pool = require('../db/pool');
const {
  ROLL_NO_ORDER_SQL,
  normalizeDivisionName,
  calculateAttendancePercentage,
  getAttendanceSettings,
} = require('./attendanceService');

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function getDueDateForBatch(task, labBatch) {
  const b = String(labBatch || '').toUpperCase().trim();
  if (b === 'B1' && task.b1_due_date) return String(task.b1_due_date).slice(0, 10);
  if (b === 'B2' && task.b2_due_date) return String(task.b2_due_date).slice(0, 10);
  if (b === 'B3' && task.b3_due_date) return String(task.b3_due_date).slice(0, 10);
  const first = task.b1_due_date || task.b2_due_date || task.b3_due_date;
  return first ? String(first).slice(0, 10) : null;
}

function defaultConfigForSubject(subject) {
  const isFifty = Number(subject?.max_tw) >= 50 || (subject?.code && subject.code.includes('SEM'));
  if (isFifty) {
    return { attendance_weight: 10, experiment_weight: 15, assignment_weight: 15, timely_weight: 10 };
  }
  return { attendance_weight: 5, experiment_weight: 7, assignment_weight: 7, timely_weight: 6 };
}

async function verifyFacultyLabAccess({ facultyId, isHod, subjectId, division }) {
  if (isHod) return true;
  if (!facultyId) return false;
  const normDiv = normalizeDivisionName(division);
  const res = await pool.query(
    `SELECT 1 FROM faculty_subject_map
     WHERE faculty_id = $1 AND subject_id = $2
       AND (LOWER(TRIM(division)) = LOWER(TRIM($3)) OR LOWER(TRIM(division)) = LOWER(TRIM($4)))
     UNION ALL
     SELECT 1 FROM timetable_slots
     WHERE (faculty_id = $1 OR $1 = ANY(co_faculty_ids))
       AND subject_id = $2 AND is_active = TRUE
       AND (LOWER(TRIM(division)) = LOWER(TRIM($3)) OR LOWER(TRIM(division)) = LOWER(TRIM($4)))
     UNION ALL
     SELECT 1 FROM class_teachers
     WHERE faculty_id = $1
       AND (LOWER(TRIM(class_name)) = LOWER(TRIM($3)) OR LOWER(TRIM(class_name)) = LOWER(TRIM($4)))
     LIMIT 1`,
    [facultyId, Number(subjectId), division, normDiv]
  );
  return res.rows.length > 0;
}

/**
 * Pure calculation of transparent Term Work breakdown for one student.
 */
function calculateStudentTermWork({ student, tasks, submissionsByTaskId, attendanceStat, config }) {
  const todayStr = new Date().toISOString().slice(0, 10);
  const experiments = tasks.filter(t => t.task_type === 'EXPERIMENT');
  const assignments = tasks.filter(t => t.task_type === 'ASSIGNMENT');

  let expChecked = 0;
  let expFracSum = 0;
  let assgChecked = 0;
  let assgFracSum = 0;
  let dueOrDoneCount = 0;
  let onTimeCount = 0;
  let overdueCount = 0;

  const taskStatuses = tasks.map(t => {
    const sub = submissionsByTaskId.get(t.id) || null;
    const dueDate = getDueDateForBatch(t, student.lab_batch);
    const isChecked = sub?.status === 'CHECKED';
    const isSubmitted = sub?.status === 'SUBMITTED';
    const isPastDue = Boolean(dueDate && dueDate < todayStr);
    const isDueTodayOrPast = Boolean(dueDate && dueDate <= todayStr);

    let frac = 0;
    if (isChecked) {
      if (sub.marks_obtained !== null && sub.marks_obtained !== undefined && Number(t.max_marks) > 0) {
        frac = Math.min(1, Math.max(0, Number(sub.marks_obtained) / Number(t.max_marks)));
      } else {
        frac = 1;
      }
    }

    if (t.task_type === 'EXPERIMENT') {
      if (isChecked) expChecked++;
      expFracSum += frac;
    } else {
      if (isChecked) assgChecked++;
      assgFracSum += frac;
    }

    if (isChecked || isDueTodayOrPast) {
      dueOrDoneCount++;
      if (isChecked && sub.is_on_time !== false) {
        onTimeCount++;
      }
    }
    if (!isChecked && isPastDue) {
      overdueCount++;
    }

    return {
      task_id: t.id,
      task_type: t.task_type,
      task_no: t.task_no,
      title: t.title,
      max_marks: Number(t.max_marks),
      due_date: dueDate,
      status: sub?.status || 'PENDING',
      submitted_date: sub?.submitted_date ? String(sub.submitted_date).slice(0, 10) : null,
      is_on_time: sub?.is_on_time ?? null,
      marks_obtained: sub?.marks_obtained !== null && sub?.marks_obtained !== undefined ? Number(sub.marks_obtained) : null,
      remarks: sub?.remarks || '',
      is_overdue: !isChecked && isPastDue,
    };
  });

  const attWeight = Number(config.attendance_weight) || 0;
  const expWeight = Number(config.experiment_weight) || 0;
  const assgWeight = Number(config.assignment_weight) || 0;
  const timelyWeight = Number(config.timely_weight) || 0;

  const attPct = attendanceStat?.percentage ?? 0;
  const attMarks = attendanceStat && attendanceStat.total > 0
    ? round2((attPct / 100) * attWeight)
    : 0;

  const expMarks = experiments.length > 0
    ? round2((expFracSum / experiments.length) * expWeight)
    : 0;

  const assgMarks = assignments.length > 0
    ? round2((assgFracSum / assignments.length) * assgWeight)
    : 0;

  const timelyMarks = dueOrDoneCount > 0
    ? round2((onTimeCount / dueOrDoneCount) * timelyWeight)
    : 0;

  const totalMaxTW = round2(attWeight + expWeight + assgWeight + timelyWeight);
  const projectedTotalTW = Math.min(totalMaxTW, round2(attMarks + expMarks + assgMarks + timelyMarks));

  return {
    attendance: {
      attended: attendanceStat?.attendedEffective || 0,
      total: attendanceStat?.total || 0,
      percentage: attendanceStat?.total > 0 ? round2(attPct) : null,
      marks: attMarks,
      max: attWeight,
    },
    experiments: {
      completed: expChecked,
      total: experiments.length,
      marks: expMarks,
      max: expWeight,
    },
    assignments: {
      completed: assgChecked,
      total: assignments.length,
      marks: assgMarks,
      max: assgWeight,
    },
    timely: {
      on_time: onTimeCount,
      evaluated: dueOrDoneCount,
      marks: timelyMarks,
      max: timelyWeight,
    },
    overdue_count: overdueCount,
    projected_total_tw: projectedTotalTW,
    max_total_tw: totalMaxTW,
    tasks: taskStatuses,
  };
}

/**
 * Fetch subject attendance stats per student for a specific subject (live sessions with monthly fallback).
 */
async function getSubjectAttendanceByStudent({ studentIds, subjectId, semester, academicYear }) {
  const map = new Map();
  if (!studentIds || studentIds.length === 0) return map;

  const settings = await getAttendanceSettings(academicYear, semester);

  // 1. Live attendance_records from conducted sessions for this subject
  const liveRes = await pool.query(
    `SELECT ar.student_id,
            COALESCE(SUM(sess.lecture_units), 0)::int AS total_lectures,
            COALESCE(SUM(CASE WHEN ar.status IN ('PRESENT','LATE') THEN sess.lecture_units ELSE 0 END), 0)::int AS attended_lectures,
            COALESCE(SUM(CASE WHEN ar.status IN ('ON_DUTY','MEDICAL') THEN sess.lecture_units ELSE 0 END), 0)::int AS od_lectures
     FROM attendance_records ar
     JOIN attendance_sessions sess ON sess.id = ar.session_id
     WHERE ar.student_id = ANY($1::int[])
       AND sess.subject_id = $2
       AND sess.academic_year = $3
       AND sess.semester = $4
       AND sess.status != 'CANCELLED'
     GROUP BY ar.student_id`,
    [studentIds, Number(subjectId), academicYear, Number(semester)]
  );

  for (const r of liveRes.rows) {
    const pct = calculateAttendancePercentage(
      r.attended_lectures,
      r.total_lectures,
      r.od_lectures,
      settings.include_od_in_percentage
    );
    map.set(r.student_id, pct);
  }

  // 2. Fallback to student_monthly_attendance for any student with 0 live sessions
  const missingIds = studentIds.filter(id => !map.has(id));
  if (missingIds.length > 0) {
    const monRes = await pool.query(
      `SELECT student_id,
              COALESCE(SUM(total_lectures), 0)::int AS total_lectures,
              COALESCE(SUM(attended_lectures), 0)::int AS attended_lectures,
              COALESCE(SUM(od_medical_lectures), 0)::int AS od_lectures
       FROM student_monthly_attendance
       WHERE student_id = ANY($1::int[])
         AND subject_id = $2
         AND academic_year = $3
         AND semester = $4
         AND session_type = 'ALL'
       GROUP BY student_id`,
      [missingIds, Number(subjectId), academicYear, Number(semester)]
    );
    for (const r of monRes.rows) {
      const pct = calculateAttendancePercentage(
        r.attended_lectures,
        r.total_lectures,
        r.od_lectures,
        settings.include_od_in_percentage
      );
      map.set(r.student_id, pct);
    }
  }

  return map;
}

/**
 * Load full Faculty Lab Tracker board for a subject + division + batch.
 */
async function getFacultyLabBoard({ subjectId, division, semester = 5, academicYear = '2026-27', batch = 'ALL' }) {
  const normDiv = normalizeDivisionName(division);

  const [subRes, cfgRes, tasksRes, studentsRes] = await Promise.all([
    pool.query(`SELECT * FROM subjects WHERE id = $1`, [Number(subjectId)]),
    pool.query(
      `SELECT * FROM lab_tw_configs
       WHERE subject_id = $1 AND LOWER(TRIM(division)) = LOWER(TRIM($2)) AND semester = $3 AND academic_year = $4`,
      [Number(subjectId), normDiv, Number(semester), academicYear]
    ),
    pool.query(
      `SELECT * FROM lab_tasks
       WHERE subject_id = $1 AND LOWER(TRIM(division)) = LOWER(TRIM($2)) AND semester = $3 AND academic_year = $4
       ORDER BY CASE WHEN task_type = 'EXPERIMENT' THEN 1 ELSE 2 END, task_no ASC, id ASC`,
      [Number(subjectId), normDiv, Number(semester), academicYear]
    ),
    pool.query(
      `SELECT s.id AS student_id, s.roll_no, s.enrollment_no, s.lab_batch, u.name,
              tw.total_tw_marks AS saved_tw_marks,
              sem.status AS exam_mark_status,
              sem.marks_obtained AS official_tw_marks
       FROM students s
       JOIN users u ON u.id = s.user_id
       LEFT JOIN student_term_work_details tw
         ON tw.student_id = s.id AND tw.subject_id = $2 AND tw.semester = $3 AND tw.academic_year = $4
       LEFT JOIN exam_types et ON et.code = 'term_work'
       LEFT JOIN student_exam_marks sem
         ON sem.student_id = s.id AND sem.subject_id = $2 AND sem.exam_type_id = et.id AND sem.semester = $3 AND sem.academic_year = $4
       WHERE LOWER(TRIM(s.division)) = LOWER(TRIM($1))
         AND ($5 = 'ALL' OR UPPER(TRIM(s.lab_batch)) = UPPER(TRIM($5)))
       ORDER BY ${ROLL_NO_ORDER_SQL}`,
      [normDiv, Number(subjectId), Number(semester), academicYear, batch]
    ),
  ]);

  if (subRes.rows.length === 0) {
    const err = new Error('Subject not found');
    err.status = 404;
    throw err;
  }
  const subject = subRes.rows[0];
  const config = cfgRes.rows[0] || { ...defaultConfigForSubject(subject), is_default: true };
  const tasks = tasksRes.rows;
  const students = studentsRes.rows;
  const taskIds = tasks.map(t => t.id);
  const studentIds = students.map(s => s.student_id);

  const [subsRes, attMap] = await Promise.all([
    taskIds.length > 0 && studentIds.length > 0
      ? pool.query(
          `SELECT * FROM lab_task_submissions WHERE task_id = ANY($1::int[]) AND student_id = ANY($2::int[])`,
          [taskIds, studentIds]
        )
      : Promise.resolve({ rows: [] }),
    getSubjectAttendanceByStudent({ studentIds, subjectId, semester, academicYear }),
  ]);

  const subsByStudent = new Map();
  for (const sub of subsRes.rows) {
    if (!subsByStudent.has(sub.student_id)) subsByStudent.set(sub.student_id, new Map());
    subsByStudent.get(sub.student_id).set(sub.task_id, sub);
  }

  const studentRows = students.map(st => {
    const studentSubs = subsByStudent.get(st.student_id) || new Map();
    const tw = calculateStudentTermWork({
      student: st,
      tasks,
      submissionsByTaskId: studentSubs,
      attendanceStat: attMap.get(st.student_id) || null,
      config,
    });
    return {
      student_id: st.student_id,
      roll_no: st.roll_no,
      enrollment_no: st.enrollment_no,
      lab_batch: st.lab_batch || 'B1',
      name: st.name,
      saved_tw_marks: st.saved_tw_marks !== null && st.saved_tw_marks !== undefined ? Number(st.saved_tw_marks) : null,
      official_tw_marks: st.official_tw_marks !== null && st.official_tw_marks !== undefined ? Number(st.official_tw_marks) : null,
      exam_mark_status: st.exam_mark_status || 'draft',
      breakdown: tw,
    };
  });

  return {
    subject,
    division: normDiv,
    semester: Number(semester),
    academic_year: academicYear,
    batch,
    config,
    tasks,
    students: studentRows,
  };
}

/**
 * Bulk save lab submissions / experiment check-offs.
 */
async function saveBulkSubmissions({ items, facultyId }) {
  const taskIds = Array.from(new Set(items.map(i => Number(i.task_id))));
  const studentIds = Array.from(new Set(items.map(i => Number(i.student_id))));

  const [tasksRes, studentsRes] = await Promise.all([
    pool.query(`SELECT * FROM lab_tasks WHERE id = ANY($1::int[])`, [taskIds]),
    pool.query(`SELECT id, lab_batch FROM students WHERE id = ANY($1::int[])`, [studentIds]),
  ]);

  const taskById = new Map(tasksRes.rows.map(t => [t.id, t]));
  const batchByStudentId = new Map(studentsRes.rows.map(s => [s.id, s.lab_batch]));
  const todayStr = new Date().toISOString().slice(0, 10);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const saved = [];
    for (const item of items) {
      const task = taskById.get(Number(item.task_id));
      if (!task) continue;
      const studentId = Number(item.student_id);
      const status = item.status || 'CHECKED';
      const submittedDate = item.submitted_date || (status === 'PENDING' ? null : todayStr);
      const dueDate = getDueDateForBatch(task, batchByStudentId.get(studentId));

      let isOnTime = null;
      if (status !== 'PENDING') {
        if (item.is_on_time !== undefined && item.is_on_time !== null) {
          isOnTime = Boolean(item.is_on_time);
        } else if (dueDate && submittedDate) {
          isOnTime = submittedDate <= dueDate;
        } else {
          isOnTime = true;
        }
      }

      const res = await client.query(
        `INSERT INTO lab_task_submissions
           (task_id, student_id, status, submitted_date, is_on_time, marks_obtained, remarks,
            checked_by_faculty_id, checked_at, updated_at)
         VALUES ($1, $2, $3::varchar, $4, $5, $6, $7, $8, CASE WHEN $3::varchar = 'CHECKED' THEN NOW() ELSE NULL END, NOW())
         ON CONFLICT (task_id, student_id)
         DO UPDATE SET
           status = EXCLUDED.status,
           submitted_date = EXCLUDED.submitted_date,
           is_on_time = EXCLUDED.is_on_time,
           marks_obtained = EXCLUDED.marks_obtained,
           remarks = EXCLUDED.remarks,
           checked_by_faculty_id = EXCLUDED.checked_by_faculty_id,
           checked_at = CASE WHEN EXCLUDED.status = 'CHECKED' THEN NOW() ELSE lab_task_submissions.checked_at END,
           updated_at = NOW()
         RETURNING *`,
        [
          task.id,
          studentId,
          status,
          submittedDate,
          isOnTime,
          item.marks_obtained !== undefined && item.marks_obtained !== null ? Number(item.marks_obtained) : null,
          item.remarks || '',
          facultyId,
        ]
      );
      saved.push(res.rows[0]);
    }
    await client.query('COMMIT');
    return saved;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Sync computed Lab Tracker Term Work scores into student_term_work_details and draft student_exam_marks.
 */
async function syncCalculatedTermWork({ subjectId, division, semester = 5, academicYear = '2026-27', batch = 'ALL', facultyId }) {
  const board = await getFacultyLabBoard({ subjectId, division, semester, academicYear, batch });
  if (board.students.length === 0) return { synced: 0, skippedLocked: 0 };

  const etRes = await pool.query(`SELECT id FROM exam_types WHERE code = 'term_work' LIMIT 1`);
  const termWorkExamTypeId = etRes.rows[0]?.id;

  const client = await pool.connect();
  let synced = 0;
  let skippedLocked = 0;

  try {
    await client.query('BEGIN');
    for (const st of board.students) {
      const b = st.breakdown;
      const att = b.attendance.marks;
      const a1 = b.experiments.marks;
      const a2 = b.assignments.marks;
      const tim = b.timely.marks;
      const total = b.projected_total_tw;

      await client.query(
        `INSERT INTO student_term_work_details
           (student_id, subject_id, semester, academic_year, attendance_marks, assignment_1_marks,
            assignment_2_marks, timely_submission_marks, total_tw_marks, entered_by, last_modified_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, NOW())
         ON CONFLICT (student_id, subject_id, semester, academic_year)
         DO UPDATE SET
           attendance_marks = EXCLUDED.attendance_marks,
           assignment_1_marks = EXCLUDED.assignment_1_marks,
           assignment_2_marks = EXCLUDED.assignment_2_marks,
           timely_submission_marks = EXCLUDED.timely_submission_marks,
           total_tw_marks = EXCLUDED.total_tw_marks,
           entered_by = EXCLUDED.entered_by,
           last_modified_at = NOW()`,
        [st.student_id, Number(subjectId), Number(semester), academicYear, att, a1, a2, tim, total, facultyId]
      );

      if (termWorkExamTypeId) {
        if (st.exam_mark_status && st.exam_mark_status !== 'draft') {
          skippedLocked++;
        } else {
          await client.query(
            `INSERT INTO student_exam_marks
               (student_id, subject_id, exam_type_id, semester, academic_year, marks_obtained,
                is_absent, status, entered_by, last_modified_at)
             VALUES ($1, $2, $3, $4, $5, $6, FALSE, 'draft', $7, NOW())
             ON CONFLICT (student_id, subject_id, exam_type_id, semester, academic_year)
             DO UPDATE SET
               marks_obtained = EXCLUDED.marks_obtained,
               entered_by = EXCLUDED.entered_by,
               last_modified_at = NOW()
             WHERE student_exam_marks.status = 'draft'`,
            [st.student_id, Number(subjectId), termWorkExamTypeId, Number(semester), academicYear, total, facultyId]
          );
        }
      }
      synced++;
    }
    await client.query('COMMIT');
    return { synced, skippedLocked };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Student transparency overview: shows pending/checked experiments & projected TW breakdown per lab.
 */
async function getStudentLabOverview({ userId, semester = 5, academicYear = '2026-27' }) {
  const stRes = await pool.query(
    `SELECT s.id, s.roll_no, s.enrollment_no, s.division, s.current_semester, s.lab_batch, u.name
     FROM students s
     JOIN users u ON u.id = s.user_id
     WHERE s.user_id = $1`,
    [userId]
  );
  if (stRes.rows.length === 0) return null;
  const student = stRes.rows[0];
  const targetSem = Number(semester || student.current_semester || 5);
  const normDiv = normalizeDivisionName(student.division);

  const [subjectsRes, configsRes, tasksRes, subsRes, twDetailsRes] = await Promise.all([
    pool.query(
      `SELECT id, code, name, credits, subject_type, has_practical, max_tw, max_pr, max_oral, max_total
       FROM subjects
       WHERE semester = $1
         AND (subject_type = 'practical' OR has_practical = TRUE OR code ILIKE '%SEM%')
       ORDER BY code ASC`,
      [targetSem]
    ),
    pool.query(
      `SELECT * FROM lab_tw_configs
       WHERE LOWER(TRIM(division)) = LOWER(TRIM($1)) AND semester = $2 AND academic_year = $3`,
      [normDiv, targetSem, academicYear]
    ),
    pool.query(
      `SELECT * FROM lab_tasks
       WHERE LOWER(TRIM(division)) = LOWER(TRIM($1)) AND semester = $2 AND academic_year = $3
       ORDER BY subject_id, CASE WHEN task_type = 'EXPERIMENT' THEN 1 ELSE 2 END, task_no ASC`,
      [normDiv, targetSem, academicYear]
    ),
    pool.query(
      `SELECT lts.*
       FROM lab_task_submissions lts
       JOIN lab_tasks lt ON lt.id = lts.task_id
       WHERE lts.student_id = $1 AND lt.semester = $2 AND lt.academic_year = $3`,
      [student.id, targetSem, academicYear]
    ),
    pool.query(
      `SELECT tw.*, sem.marks_obtained AS official_tw_marks, sem.status AS exam_mark_status
       FROM student_term_work_details tw
       LEFT JOIN exam_types et ON et.code = 'term_work'
       LEFT JOIN student_exam_marks sem
         ON sem.student_id = tw.student_id AND sem.subject_id = tw.subject_id
        AND sem.exam_type_id = et.id AND sem.semester = tw.semester AND sem.academic_year = tw.academic_year
       WHERE tw.student_id = $1 AND tw.semester = $2 AND tw.academic_year = $3`,
      [student.id, targetSem, academicYear]
    ),
  ]);

  const configBySubject = new Map(configsRes.rows.map(c => [c.subject_id, c]));
  const tasksBySubject = new Map();
  for (const t of tasksRes.rows) {
    if (!tasksBySubject.has(t.subject_id)) tasksBySubject.set(t.subject_id, []);
    tasksBySubject.get(t.subject_id).push(t);
  }
  const subsByTask = new Map(subsRes.rows.map(s => [s.task_id, s]));
  const twBySubject = new Map(twDetailsRes.rows.map(r => [r.subject_id, r]));

  // Attendance map per practical subject
  const settings = await getAttendanceSettings(academicYear, targetSem);
  const attLiveRes = await pool.query(
    `SELECT sess.subject_id,
            COALESCE(SUM(sess.lecture_units), 0)::int AS total_lectures,
            COALESCE(SUM(CASE WHEN ar.status IN ('PRESENT','LATE') THEN sess.lecture_units ELSE 0 END), 0)::int AS attended_lectures,
            COALESCE(SUM(CASE WHEN ar.status IN ('ON_DUTY','MEDICAL') THEN sess.lecture_units ELSE 0 END), 0)::int AS od_lectures
     FROM attendance_records ar
     JOIN attendance_sessions sess ON sess.id = ar.session_id
     WHERE ar.student_id = $1 AND sess.semester = $2 AND sess.academic_year = $3 AND sess.status != 'CANCELLED'
     GROUP BY sess.subject_id`,
    [student.id, targetSem, academicYear]
  );
  const attBySubject = new Map();
  for (const r of attLiveRes.rows) {
    attBySubject.set(r.subject_id, calculateAttendancePercentage(
      r.attended_lectures, r.total_lectures, r.od_lectures, settings.include_od_in_percentage
    ));
  }

  // Monthly fallback for practical subjects with no live records
  const monRes = await pool.query(
    `SELECT subject_id,
            COALESCE(SUM(total_lectures), 0)::int AS total_lectures,
            COALESCE(SUM(attended_lectures), 0)::int AS attended_lectures,
            COALESCE(SUM(od_medical_lectures), 0)::int AS od_lectures
     FROM student_monthly_attendance
     WHERE student_id = $1 AND semester = $2 AND academic_year = $3 AND session_type = 'ALL'
     GROUP BY subject_id`,
    [student.id, targetSem, academicYear]
  );
  for (const r of monRes.rows) {
    if (!attBySubject.has(r.subject_id)) {
      attBySubject.set(r.subject_id, calculateAttendancePercentage(
        r.attended_lectures, r.total_lectures, r.od_lectures, settings.include_od_in_percentage
      ));
    }
  }

  const labs = subjectsRes.rows.map(sub => {
    const tasks = tasksBySubject.get(sub.id) || [];
    const cfg = configBySubject.get(sub.id) || defaultConfigForSubject(sub);
    const saved = twBySubject.get(sub.id) || null;
    const breakdown = calculateStudentTermWork({
      student,
      tasks,
      submissionsByTaskId: subsByTask,
      attendanceStat: attBySubject.get(sub.id) || null,
      config: cfg,
    });

    return {
      subject_id: sub.id,
      subject_code: sub.code,
      subject_name: sub.name,
      credits: sub.credits,
      max_tw: Number(sub.max_tw) || breakdown.max_total_tw,
      config: cfg,
      saved_tw_marks: saved?.total_tw_marks !== undefined && saved?.total_tw_marks !== null ? Number(saved.total_tw_marks) : null,
      official_tw_marks: saved?.official_tw_marks !== undefined && saved?.official_tw_marks !== null ? Number(saved.official_tw_marks) : null,
      exam_mark_status: saved?.exam_mark_status || 'draft',
      breakdown,
    };
  });

  return {
    student: {
      id: student.id,
      name: student.name,
      roll_no: student.roll_no,
      enrollment_no: student.enrollment_no,
      division: normDiv,
      lab_batch: student.lab_batch || 'B1',
      semester: targetSem,
    },
    labs,
  };
}

module.exports = {
  verifyFacultyLabAccess,
  getFacultyLabBoard,
  saveBulkSubmissions,
  syncCalculatedTermWork,
  getStudentLabOverview,
  defaultConfigForSubject,
};
