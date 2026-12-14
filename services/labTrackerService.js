const { PDFParse } = require('pdf-parse');
const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const pool = require('../db/pool');
const {
  ROLL_NO_ORDER_SQL,
  normalizeDivisionName,
  calculateAttendancePercentage,
  getAttendanceSettings,
} = require('./attendanceService');

const LAB_UPLOAD_DIR = path.resolve(
  process.env.LAB_UPLOAD_DIR || path.join(__dirname, '..', 'uploads', 'lab_pdfs')
);

function getPdfStorageMode() {
  const mode = String(process.env.PDF_STORAGE_MODE || 'db').toLowerCase().trim();
  if (mode === 'disk' || mode === 'drive_link' || mode === 'db') return mode;
  return 'db';
}

const SUBMISSION_META_COLS = `
  id, task_id, student_id, status, submitted_date, is_on_time,
  marks_obtained, remarks, file_name, file_mime, file_size,
  file_storage_path, submission_url, student_note, handwriting_status,
  handwriting_note, checked_by_faculty_id, checked_at, updated_at
`;

function round2(n) {
  return Math.round((Number(n) || 0) * 100) / 100;
}

function getDueDateForBatch(task, labBatch) {
  const b = String(labBatch || '').toUpperCase().trim();
  if ((b === 'P' || b === 'B1') && task.b1_due_date) return String(task.b1_due_date).slice(0, 10);
  if ((b === 'Q' || b === 'B2') && task.b2_due_date) return String(task.b2_due_date).slice(0, 10);
  if ((b === 'R' || b === 'B3') && task.b3_due_date) return String(task.b3_due_date).slice(0, 10);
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
      submission_id: sub?.id || null,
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
      file_name: sub?.file_name || null,
      file_size: sub?.file_size || null,
      submission_url: sub?.submission_url || '',
      student_note: sub?.student_note || '',
      handwriting_status: sub?.handwriting_status || null,
      handwriting_note: sub?.handwriting_note || null,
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
      `SELECT s.id AS student_id, s.roll_no, s.enrollment_no,
              COALESCE(NULLIF(s.university_prn, ''), CASE WHEN s.enrollment_no ~ '^7[0-9A-Za-z]+$' THEN UPPER(TRIM(s.enrollment_no)) ELSE NULL END) AS university_prn,
              s.lab_batch, u.name,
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
          `SELECT ${SUBMISSION_META_COLS} FROM lab_task_submissions WHERE task_id = ANY($1::int[]) AND student_id = ANY($2::int[])`,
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
      university_prn: st.university_prn || null,
      lab_batch: st.lab_batch || 'P',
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
    `SELECT s.id, s.roll_no, s.enrollment_no,
            COALESCE(NULLIF(s.university_prn, ''), CASE WHEN s.enrollment_no ~ '^7[0-9A-Za-z]+$' THEN UPPER(TRIM(s.enrollment_no)) ELSE NULL END) AS university_prn,
            s.division, s.current_semester, s.lab_batch, u.name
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
      `SELECT lts.id, lts.task_id, lts.student_id, lts.status, lts.submitted_date, lts.is_on_time,
              lts.marks_obtained, lts.remarks, lts.file_name, lts.file_mime, lts.file_size,
              lts.submission_url, lts.student_note, lts.handwriting_status, lts.handwriting_note,
              lts.checked_by_faculty_id, lts.checked_at, lts.updated_at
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
    storageMode: getPdfStorageMode(),
    student: {
      id: student.id,
      name: student.name,
      roll_no: student.roll_no,
      enrollment_no: student.enrollment_no,
      university_prn: student.university_prn || null,
      division: normDiv,
      lab_batch: student.lab_batch || 'P',
      semester: targetSem,
    },
    labs,
  };
}

/**
 * Verify uploaded PDF is genuine scanned handwritten work rather than a typed digital PDF.
 * Stage 1: Deterministic PDF structure & text density gate via pdf-parse.
 * Stage 2 (Optional): If GEMINI_API_KEY is configured, visually inspect PDF pages for handwriting.
 */
async function analyzeHandwrittenPdf(buffer) {
  if (!buffer || buffer.length < 5 || buffer.subarray(0, 5).toString('latin1') !== '%PDF-') {
    const err = new Error('Invalid PDF file — uploaded file is not a valid PDF document');
    err.status = 400;
    throw err;
  }

  const rawLatin1 = buffer.toString('latin1');
  const imageCount = (rawLatin1.match(/\/Subtype\s*\/Image\b/g) || []).length;
  const scannerProducer = /CamScanner|Adobe\s*Scan|Microsoft\s*Lens|TapScanner|ClearScanner|Office\s*Lens|Genius\s*Scan|Notebloc|vFlat|Android|iOS|Quartz/i.test(rawLatin1);

  let nonWsChars = 0;
  let totalPages = 1;
  let parser = null;
  try {
    parser = new PDFParse({ data: buffer });
    const textRes = await parser.getText();
    const extracted = String(textRes?.text || '').replace(/--\s*\d+\s*of\s*\d+\s*--/gi, '');
    nonWsChars = extracted.replace(/\s+/g, '').length;
    totalPages = Math.max(1, textRes?.total || 1);
  } catch (err) {
    console.warn('[LabTracker] PDFParse inspect warning:', err.message);
  } finally {
    if (parser && typeof parser.destroy === 'function') {
      await parser.destroy().catch(() => {});
    }
  }

  // Stage 1 deterministic block: pure typed Word / Docs / LaTeX / ChatGPT PDFs have text layer with zero camera scans
  if (imageCount === 0 && nonWsChars >= 40) {
    const err = new Error(
      `Typed/digital PDF rejected (${nonWsChars} embedded text characters and 0 scanned page images). Please upload scanned photos of your handwritten work.`
    );
    err.status = 400;
    throw err;
  }
  if (imageCount === 0 && nonWsChars < 40) {
    const err = new Error('Uploaded PDF appears blank (no scanned page images detected).');
    err.status = 400;
    throw err;
  }

  // Stage 2: Optional Gemini Vision handwriting verification (for printed-photo bypasses)
  const apiKey = process.env.GEMINI_API_KEY;
  if (apiKey && buffer.length <= 8 * 1024 * 1024) {
    try {
      const prompt = [
        'You are verifying a college student lab assignment PDF submission.',
        'Inspect the PDF pages and determine whether the main content is HANDWRITTEN on paper (pen/pencil/tablet handwriting) or TYPED/PRINTED computer text.',
        'Reply ONLY with JSON: {"is_handwritten": true|false, "confidence": 0-100, "reason": "short 1-line note"}',
      ].join('\n');
      const resp = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${apiKey}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            contents: [{
              parts: [
                { inlineData: { mimeType: 'application/pdf', data: buffer.toString('base64') } },
                { text: prompt },
              ],
            }],
          }),
        }
      );
      if (resp.ok) {
        const json = await resp.json();
        const rawText = json?.candidates?.[0]?.content?.parts?.[0]?.text || '';
        const match = rawText.match(/\{[\s\S]*\}/);
        if (match) {
          const parsed = JSON.parse(match[0]);
          if (parsed.is_handwritten === false && (parsed.confidence ?? 80) >= 65) {
            const err = new Error(`Typed/printed document detected by AI check: ${parsed.reason || 'Must be handwritten'}`);
            err.status = 400;
            throw err;
          }
          return {
            handwriting_status: 'VERIFIED_AI_HANDWRITTEN',
            handwriting_note: `AI Vision verified handwritten (${parsed.confidence || 90}%): ${parsed.reason || 'Handwritten scan'}`,
          };
        }
      }
    } catch (aiErr) {
      if (aiErr.status === 400) throw aiErr;
      console.warn('[LabTracker] AI handwriting check skipped:', aiErr.message);
    }
  }

  const charsPerPage = Math.round(nonWsChars / totalPages);
  if (charsPerPage > 180 && !scannerProducer) {
    return {
      handwriting_status: 'OCR_SCANNED_WARNING',
      handwriting_note: `High selectable text (${charsPerPage} chars/page) with ${imageCount} image(s) — verify handwriting in preview`,
    };
  }
  return {
    handwriting_status: 'VERIFIED_SCANNED',
    handwriting_note: `Scanned PDF verified (${totalPages} page(s), ${imageCount} image scan(s), ${charsPerPage} text chars/page)`,
  };
}

/**
 * Student submits handwritten PDF for a lab experiment/assignment.
 */
async function submitStudentLabPdf({ userId, taskId, file, submissionUrl = '', studentNote = '' }) {
  const storageMode = getPdfStorageMode();
  const stRes = await pool.query(
    `SELECT id, division, current_semester, lab_batch FROM students WHERE user_id = $1`,
    [userId]
  );
  if (stRes.rows.length === 0) {
    const err = new Error('Student profile not found');
    err.status = 404;
    throw err;
  }
  const student = stRes.rows[0];

  const taskRes = await pool.query(`SELECT * FROM lab_tasks WHERE id = $1`, [Number(taskId)]);
  if (taskRes.rows.length === 0) {
    const err = new Error('Lab task not found');
    err.status = 404;
    throw err;
  }
  const task = taskRes.rows[0];

  if (normalizeDivisionName(student.division).toLowerCase() !== normalizeDivisionName(task.division).toLowerCase()) {
    const err = new Error('You can only submit tasks assigned to your division');
    err.status = 403;
    throw err;
  }

  const existingRes = await pool.query(
    `SELECT id, status, file_storage_path FROM lab_task_submissions WHERE task_id = $1 AND student_id = $2`,
    [task.id, student.id]
  );
  if (existingRes.rows[0]?.status === 'CHECKED') {
    const err = new Error('This task is already checked and locked by your instructor');
    err.status = 409;
    throw err;
  }

  const cleanUrl = String(submissionUrl || '').trim();
  if (!file && storageMode !== 'drive_link') {
    const err = new Error('Please select a handwritten PDF file (.pdf, max 10 MB).');
    err.status = 400;
    throw err;
  }
  if (!file && storageMode === 'drive_link') {
    if (!/^https?:\/\/\S+$/i.test(cleanUrl)) {
      const err = new Error('Please paste a valid Google Drive / OneDrive PDF share link (https://...).');
      err.status = 400;
      throw err;
    }
  }

  let hwCheck = {
    handwriting_status: 'EXTERNAL_LINK',
    handwriting_note: 'Cloud PDF link submitted for instructor verification.',
  };
  let fileName = 'External PDF Link';
  let fileMime = 'text/url';
  let fileSize = 0;
  let fileData = null;
  let fileStoragePath = null;

  if (file) {
    hwCheck = await analyzeHandwrittenPdf(file.buffer);
    fileName = file.originalname || 'handwritten_submission.pdf';
    fileMime = 'application/pdf';
    fileSize = file.size || file.buffer.length;

    if (storageMode === 'disk') {
      await fs.promises.mkdir(LAB_UPLOAD_DIR, { recursive: true });
      const diskFileName = `${crypto.randomUUID()}.pdf`;
      const absTarget = path.join(LAB_UPLOAD_DIR, diskFileName);
      await fs.promises.writeFile(absTarget, file.buffer);
      fileStoragePath = diskFileName;

      // Remove stale disk PDF on replacement
      const prevDisk = existingRes.rows[0]?.file_storage_path;
      if (prevDisk) {
        const prevAbs = path.resolve(LAB_UPLOAD_DIR, path.basename(prevDisk));
        if (prevAbs.startsWith(LAB_UPLOAD_DIR)) {
          fs.promises.unlink(prevAbs).catch(() => {});
        }
      }
    } else {
      fileData = file.buffer;
    }
  }

  const todayStr = new Date().toISOString().slice(0, 10);
  const dueDate = getDueDateForBatch(task, student.lab_batch);
  const isOnTime = dueDate ? todayStr <= dueDate : true;

  const saved = await pool.query(
    `INSERT INTO lab_task_submissions
       (task_id, student_id, status, submitted_date, is_on_time, file_name, file_mime, file_size, file_data,
        file_storage_path, submission_url, student_note, handwriting_status, handwriting_note, remarks, updated_at)
     VALUES ($1, $2, 'SUBMITTED', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, '', NOW())
     ON CONFLICT (task_id, student_id)
     DO UPDATE SET
       status = 'SUBMITTED',
       submitted_date = EXCLUDED.submitted_date,
       is_on_time = EXCLUDED.is_on_time,
       file_name = EXCLUDED.file_name,
       file_mime = EXCLUDED.file_mime,
       file_size = EXCLUDED.file_size,
       file_data = EXCLUDED.file_data,
       file_storage_path = EXCLUDED.file_storage_path,
       submission_url = EXCLUDED.submission_url,
       student_note = EXCLUDED.student_note,
       handwriting_status = EXCLUDED.handwriting_status,
       handwriting_note = EXCLUDED.handwriting_note,
       updated_at = NOW()
     RETURNING ${SUBMISSION_META_COLS}`,
    [
      task.id,
      student.id,
      todayStr,
      isOnTime,
      fileName,
      fileMime,
      fileSize,
      fileData,
      fileStoragePath,
      cleanUrl,
      studentNote || '',
      hwCheck.handwriting_status,
      hwCheck.handwriting_note,
    ]
  );

  return saved.rows[0];
}

/**
 * Faculty reviews a student submission: Approve (CHECKED) or Return (RETURNED).
 */
async function reviewStudentSubmission({ submissionId, facultyId, isHod, status, marksObtained = null, remarks = '' }) {
  const subRes = await pool.query(
    `SELECT lts.${SUBMISSION_META_COLS.trim().split(',').map(c => c.trim()).join(', lts.')},
            lt.subject_id, lt.division, lt.max_marks
     FROM lab_task_submissions lts
     JOIN lab_tasks lt ON lt.id = lts.task_id
     WHERE lts.id = $1`,
    [Number(submissionId)]
  );
  if (subRes.rows.length === 0) {
    const err = new Error('Submission not found');
    err.status = 404;
    throw err;
  }
  const existing = subRes.rows[0];

  const allowed = await verifyFacultyLabAccess({
    facultyId,
    isHod,
    subjectId: existing.subject_id,
    division: existing.division,
  });
  if (!allowed) {
    const err = new Error('Access denied: not assigned to this subject/division');
    err.status = 403;
    throw err;
  }

  if (marksObtained !== null && (Number(marksObtained) < 0 || Number(marksObtained) > Number(existing.max_marks))) {
    const err = new Error(`Marks must be between 0 and ${existing.max_marks}`);
    err.status = 400;
    throw err;
  }

  const upd = await pool.query(
    `UPDATE lab_task_submissions
     SET status = $2::varchar,
         marks_obtained = $3,
         remarks = $4,
         checked_by_faculty_id = $5,
         checked_at = CASE WHEN $2::varchar = 'CHECKED' THEN NOW() ELSE checked_at END,
         updated_at = NOW()
     WHERE id = $1
     RETURNING ${SUBMISSION_META_COLS}`,
    [
      existing.id,
      status,
      marksObtained !== null ? Number(marksObtained) : existing.marks_obtained,
      remarks || '',
      facultyId,
    ]
  );
  return upd.rows[0];
}

/**
 * Fetch uploaded PDF bytes only if requester is owning student OR assigned faculty/HOD.
 */
async function getAuthorizedSubmissionFile({ submissionId, user }) {
  const res = await pool.query(
    `SELECT lts.id, lts.student_id, lts.file_name, lts.file_mime, lts.file_data,
            lts.file_storage_path, lts.submission_url,
            lt.subject_id, lt.division, st.user_id AS student_user_id
     FROM lab_task_submissions lts
     JOIN lab_tasks lt ON lt.id = lts.task_id
     JOIN students st ON st.id = lts.student_id
     WHERE lts.id = $1`,
    [Number(submissionId)]
  );
  if (res.rows.length === 0) {
    const err = new Error('Submission not found');
    err.status = 404;
    throw err;
  }
  const row = res.rows[0];

  if (user.role === 'student') {
    if (Number(row.student_user_id) !== Number(user.id)) {
      const err = new Error('Access denied');
      err.status = 403;
      throw err;
    }
  } else if (user.role === 'faculty' || user.role === 'hod') {
    const allowed = await verifyFacultyLabAccess({
      facultyId: user.faculty_id,
      isHod: user.role === 'hod',
      subjectId: row.subject_id,
      division: row.division,
    });
    if (!allowed) {
      const err = new Error('Access denied');
      err.status = 403;
      throw err;
    }
  } else {
    const err = new Error('Access denied');
    err.status = 403;
    throw err;
  }

  let fileData = row.file_data;
  if (!fileData && row.file_storage_path) {
    const safeDiskName = path.basename(row.file_storage_path);
    const absDiskPath = path.resolve(LAB_UPLOAD_DIR, safeDiskName);
    if (absDiskPath.startsWith(LAB_UPLOAD_DIR) && fs.existsSync(absDiskPath)) {
      fileData = await fs.promises.readFile(absDiskPath);
    }
  }

  if (!fileData && row.submission_url) {
    return { redirectUrl: row.submission_url };
  }

  if (!fileData) {
    const err = new Error('Uploaded file not found');
    err.status = 404;
    throw err;
  }

  return {
    fileName: row.file_name || `submission_${row.id}.pdf`,
    fileMime: row.file_mime || 'application/pdf',
    fileData,
  };
}

/**
 * Quick starter tasks generator for a lab subject + division (Exp 1-4 + Assg 1-2).
 */
async function createStarterTasks({ subjectId, division, semester = 5, academicYear = '2026-27', facultyId }) {
  const normDiv = normalizeDivisionName(division);
  const subRes = await pool.query(`SELECT code, name FROM subjects WHERE id = $1`, [Number(subjectId)]);
  if (subRes.rows.length === 0) {
    const err = new Error('Subject not found');
    err.status = 404;
    throw err;
  }
  const baseDate = new Date();
  const addDays = (days) => {
    const d = new Date(baseDate.getTime() + days * 86400000);
    return d.toISOString().slice(0, 10);
  };

  const starter = [
    { type: 'EXPERIMENT', no: 1, title: `${subRes.rows[0].code} Experiment 1 — Lab Setup & Core Implementation`, b1: addDays(5), b2: addDays(6), b3: addDays(7) },
    { type: 'EXPERIMENT', no: 2, title: `${subRes.rows[0].code} Experiment 2 — Practical Problem Solving`, b1: addDays(12), b2: addDays(13), b3: addDays(14) },
    { type: 'EXPERIMENT', no: 3, title: `${subRes.rows[0].code} Experiment 3 — Design & Analysis Exercise`, b1: addDays(19), b2: addDays(20), b3: addDays(21) },
    { type: 'EXPERIMENT', no: 4, title: `${subRes.rows[0].code} Experiment 4 — Mini Case Study`, b1: addDays(26), b2: addDays(27), b3: addDays(28) },
    { type: 'ASSIGNMENT', no: 1, title: `${subRes.rows[0].code} Assignment 1 (Handwritten)`, b1: addDays(10), b2: addDays(11), b3: addDays(12) },
    { type: 'ASSIGNMENT', no: 2, title: `${subRes.rows[0].code} Assignment 2 (Handwritten)`, b1: addDays(24), b2: addDays(25), b3: addDays(26) },
  ];

  let created = 0;
  for (const item of starter) {
    await pool.query(
      `INSERT INTO lab_tasks
         (subject_id, division, semester, academic_year, task_type, task_no, title, max_marks,
          b1_due_date, b2_due_date, b3_due_date, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, 10, $8, $9, $10, $11)
       ON CONFLICT (subject_id, division, semester, academic_year, task_type, task_no) DO NOTHING`,
      [Number(subjectId), normDiv, Number(semester), academicYear, item.type, item.no, item.title, item.b1, item.b2, item.b3, facultyId]
    );
    created++;
  }
  return { count: created };
}

module.exports = {
  verifyFacultyLabAccess,
  getFacultyLabBoard,
  saveBulkSubmissions,
  syncCalculatedTermWork,
  getStudentLabOverview,
  defaultConfigForSubject,
  analyzeHandwrittenPdf,
  submitStudentLabPdf,
  reviewStudentSubmission,
  getAuthorizedSubmissionFile,
  createStarterTasks,
};
