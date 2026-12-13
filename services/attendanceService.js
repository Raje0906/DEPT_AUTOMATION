const pool = require('../db/pool');
const XLSX = require('xlsx');
const ttlCache = require('./ttlCache');

const REFERENCE_TTL_MS = 10 * 60 * 1000; // 10 minutes for slow-changing reference lists
const ROSTER_TTL_MS = 5 * 60 * 1000;     // 5 minutes for student rosters

const DEFAULT_SETTINGS = {
  min_threshold: 75.0,
  critical_threshold: 50.0,
  high_threshold: 65.0,
  edit_window_hours: 48,
  include_od_in_percentage: true,
  auto_sync_term_work: false,
};

const UNIVERSITY_PRN_EXPR = "COALESCE(NULLIF(s.university_prn, ''), CASE WHEN s.enrollment_no ~ '^7[0-9A-Za-z]+$' THEN UPPER(TRIM(s.enrollment_no)) ELSE NULL END)";
const ROLL_NO_ORDER_SQL = `NULLIF(regexp_replace(${UNIVERSITY_PRN_EXPR}, '[^0-9]', '', 'g'), '')::bigint ASC NULLS LAST, COALESCE(${UNIVERSITY_PRN_EXPR}, UPPER(TRIM(s.enrollment_no))) ASC, s.roll_no ASC`;
const UNIVERSITY_PRN_ORDER_SQL = ROLL_NO_ORDER_SQL;

const DIVISION_ALIASES = {
  'BE-I': 'BE Comp 1',
  'BE-1': 'BE Comp 1',
  'BE 1': 'BE Comp 1',
  'BE COMP 1': 'BE Comp 1',
  'BE-II': 'BE Comp 2',
  'BE-2': 'BE Comp 2',
  'BE 2': 'BE Comp 2',
  'BE COMP 2': 'BE Comp 2',
  'BE-III': 'BE Comp 3',
  'BE-3': 'BE Comp 3',
  'BE 3': 'BE Comp 3',
  'BE COMP 3': 'BE Comp 3',
  'TE-I': 'TE Comp 1',
  'TE 1': 'TE Comp 1',
  'TE COMP 1': 'TE Comp 1',
  'TE-II': 'TE Comp 2',
  'TE 2': 'TE Comp 2',
  'TE COMP 2': 'TE Comp 2',
  'TE-III': 'TE Comp 3',
  'TE 3': 'TE Comp 3',
  'TE COMP 3': 'TE Comp 3',
  'SE-I': 'SE Comp 1',
  'SE 1': 'SE Comp 1',
  'SE COMP 1': 'SE Comp 1',
  'SE-II': 'SE Comp 2',
  'SE 2': 'SE Comp 2',
  'SE COMP 2': 'SE Comp 2',
  'SE-III': 'SE Comp 3',
  'SE 3': 'SE Comp 3',
  'SE COMP 3': 'SE Comp 3',
  'SE-IV': 'SE Comp 4',
  'SE 4': 'SE Comp 4',
  'SE COMP 4': 'SE Comp 4',
};

function normalizeDivisionName(division) {
  if (!division) return '';
  const clean = String(division).trim().replace(/\s+/g, ' ');
  const key = clean.toUpperCase();
  return DIVISION_ALIASES[key] || clean;
}

function getIsoDayOfWeek(dateStr) {
  const clean = String(dateStr || '').slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean)) {
    const now = new Date();
    const d = now.getDay();
    return d === 0 ? 7 : d;
  }
  const d = new Date(`${clean}T00:00:00Z`).getUTCDay();
  return d === 0 ? 7 : d;
}

function getTodayDateString() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function calculateAttendancePercentage(attended, total, odCount = 0, includeOd = true) {
  const t = Number(total) || 0;
  if (t <= 0) return { attendedEffective: 0, total: 0, percentage: 0 };
  const a = Number(attended) || 0;
  const od = includeOd ? (Number(odCount) || 0) : 0;
  const effective = Math.min(t, Math.max(0, a + od));
  const percentage = Math.round((effective / t) * 10000) / 100;
  return { attendedEffective: effective, total: t, percentage };
}

function computeRecoveryAdvisor(attended, total, thresholdPct = 75) {
  const t = Number(total) || 0;
  const a = Math.min(t, Math.max(0, Number(attended) || 0));
  const ratio = Number(thresholdPct) / 100;
  if (ratio <= 0 || ratio >= 1) {
    return { classesNeeded: 0, safeToMiss: 0, currentPercentage: t > 0 ? Math.round((a / t) * 10000) / 100 : 100 };
  }
  if (t === 0) {
    return { classesNeeded: 0, safeToMiss: 0, currentPercentage: 100 };
  }
  const currentPercentage = Math.round((a / t) * 10000) / 100;
  const classesNeeded = a / t < ratio
    ? Math.max(0, Math.ceil((ratio * t - a) / (1 - ratio)))
    : 0;
  const safeToMiss = a / t >= ratio
    ? Math.max(0, Math.floor(a / ratio - t))
    : 0;
  return { classesNeeded, safeToMiss, currentPercentage };
}

function classifyDefaulterTier(percentage, settings = DEFAULT_SETTINGS) {
  const pct = Number(percentage) || 0;
  const minT = Number(settings.min_threshold ?? 75);
  const critT = Number(settings.critical_threshold ?? 50);
  const highT = Number(settings.high_threshold ?? 65);
  if (pct >= minT) return 'SAFE';
  if (pct < critT) return 'CRITICAL';
  if (pct < highT) return 'HIGH';
  return 'BORDERLINE';
}

function mapAttendancePctToTermWorkMarks(percentage, maxMarks = 5) {
  const pct = Number(percentage) || 0;
  const max = Number(maxMarks) || 5;
  let scoreOutOf5 = 1;
  if (pct >= 90) scoreOutOf5 = 5;
  else if (pct >= 85) scoreOutOf5 = 4;
  else if (pct >= 80) scoreOutOf5 = 3;
  else if (pct >= 75) scoreOutOf5 = 2;
  else if (pct >= 60) scoreOutOf5 = 1;
  else scoreOutOf5 = 0;
  return Math.round(((scoreOutOf5 / 5) * max) * 100) / 100;
}

async function getAttendanceSettings(academicYear = '2026-27', semester = 7) {
  const key = `settings:${academicYear}:${Number(semester)}`;
  return ttlCache.getOrSet(key, REFERENCE_TTL_MS, async () => {
    const res = await pool.query(
      `SELECT * FROM attendance_settings WHERE academic_year = $1 AND semester = $2`,
      [academicYear, Number(semester)]
    );
    if (res.rows.length > 0) {
      const r = res.rows[0];
      return {
        ...r,
        min_threshold: Number(r.min_threshold),
        critical_threshold: Number(r.critical_threshold),
        high_threshold: Number(r.high_threshold),
        edit_window_hours: Number(r.edit_window_hours),
      };
    }
    return { academic_year: academicYear, semester: Number(semester), ...DEFAULT_SETTINGS };
  });
}

async function getReferenceCatalog() {
  return ttlCache.getOrSet('catalog:attendance', REFERENCE_TTL_MS, async () => {
    const [subjectsRes, divisionsRes] = await Promise.all([
      pool.query(`SELECT id, code, name, semester, subject_type FROM subjects ORDER BY semester, code`),
      pool.query(`SELECT DISTINCT division FROM students ORDER BY division ASC`),
    ]);
    return {
      subjects: subjectsRes.rows,
      divisions: divisionsRes.rows.map(r => r.division),
    };
  });
}

async function getRosterForSlot({ division, labBatch = 'ALL', semester = null }) {
  const normDiv = normalizeDivisionName(division);
  const normBatch = String(labBatch || 'ALL').trim().toUpperCase();
  const cacheKey = `roster:${normDiv}:${normBatch}:${semester || 'any'}`;

  return ttlCache.getOrSet(cacheKey, ROSTER_TTL_MS, async () => {
    const params = [normDiv];
    let sql = `
      SELECT s.id AS student_id, s.roll_no, s.enrollment_no,
             COALESCE(NULLIF(s.university_prn, ''), CASE WHEN s.enrollment_no ~ '^7[0-9A-Za-z]+$' THEN UPPER(TRIM(s.enrollment_no)) ELSE NULL END) AS university_prn,
             s.division, s.batch,
             COALESCE(NULLIF(s.lab_batch, ''), 'ALL') AS lab_batch,
             s.current_semester, s.class_year, s.mobile, u.name, u.email
      FROM students s
      JOIN users u ON u.id = s.user_id
      WHERE (LOWER(TRIM(s.division)) = LOWER(TRIM($1))
             OR LOWER(REPLACE(s.division, ' Comp ', '-')) = LOWER(REPLACE($1, ' Comp ', '-')))
    `;
    if (normBatch && normBatch !== 'ALL') {
      params.push(normBatch);
      sql += ` AND UPPER(TRIM(COALESCE(s.lab_batch, ''))) = $${params.length}`;
    }
    if (semester) {
      params.push(Number(semester));
      sql += ` AND s.current_semester = $${params.length}`;
    }
    sql += ` ORDER BY ${ROLL_NO_ORDER_SQL}, u.name ASC`;
    let res = await pool.query(sql, params);

    // Fallback: if lab_batch hasn't been assigned to students yet, return the division roster so teachers aren't blocked
    if (res.rows.length === 0 && normBatch && normBatch !== 'ALL') {
      const fallbackSql = `
        SELECT s.id AS student_id, s.roll_no, s.enrollment_no,
               COALESCE(NULLIF(s.university_prn, ''), CASE WHEN s.enrollment_no ~ '^7[0-9A-Za-z]+$' THEN UPPER(TRIM(s.enrollment_no)) ELSE NULL END) AS university_prn,
               s.division, s.batch,
               COALESCE(NULLIF(s.lab_batch, ''), 'UNASSIGNED') AS lab_batch,
               s.current_semester, s.class_year, s.mobile, u.name, u.email
        FROM students s
        JOIN users u ON u.id = s.user_id
        WHERE (LOWER(TRIM(s.division)) = LOWER(TRIM($1))
               OR LOWER(REPLACE(s.division, ' Comp ', '-')) = LOWER(REPLACE($1, ' Comp ', '-')))
        ORDER BY ${ROLL_NO_ORDER_SQL}, u.name ASC
      `;
      res = await pool.query(fallbackSql, [normDiv]);
    }

    return res.rows;
  });
}

async function getFacultyTodaySchedule({ facultyId, dateStr, academicYear = '2026-27' }) {
  const targetDate = dateStr || getTodayDateString();
  const dayOfWeek = getIsoDayOfWeek(targetDate);

  const [holidayRes, slotsRes, incomingProxyRes] = await Promise.all([
    ttlCache.getOrSet(`holidays:${academicYear}:${targetDate}`, REFERENCE_TTL_MS, async () => {
      const r = await pool.query(
        `SELECT id, title, applies_to_division
         FROM academic_holidays
         WHERE holiday_date = $1 AND academic_year = $2`,
        [targetDate, academicYear]
      );
      return r.rows;
    }),
    pool.query(
      `SELECT DISTINCT ON (ts.id)
              ts.*,
              sub.code AS subject_code,
              sub.name AS subject_name,
              f.employee_id AS primary_faculty_abbr,
              u.name AS primary_faculty_name,
              sess.id AS session_id,
              sess.status AS session_status,
              sess.topic_covered,
              sess.marked_by_faculty_id,
              sess.created_at AS session_created_at,
              sess.updated_at AS session_updated_at,
              lpr.id AS proxy_request_id,
              lpr.status AS proxy_status,
              lpr.request_mode AS proxy_mode,
              lpr.reason AS proxy_reason,
              lpr.requested_by_faculty_id,
              lpr.accepted_by_faculty_id,
              af.employee_id AS proxy_covered_by_abbr,
              au.name AS proxy_covered_by_name,
              CASE
                WHEN lpr.status = 'ACCEPTED' AND lpr.accepted_by_faculty_id = $1 THEN TRUE
                WHEN sw.status = 'ACCEPTED' AND sw.swap_slot_id = ts.id AND sw.requested_by_faculty_id = $1 THEN TRUE
                ELSE FALSE
              END AS is_proxy_for,
              COALESCE(rf.employee_id, srf.employee_id) AS proxy_from_abbr,
              COALESCE(ru.name, sru.name) AS proxy_from_name
       FROM timetable_slots ts
       LEFT JOIN subjects sub ON sub.id = ts.subject_id
       LEFT JOIN faculty f ON f.id = ts.faculty_id
       LEFT JOIN users u ON u.id = f.user_id
       LEFT JOIN attendance_sessions sess
         ON sess.timetable_slot_id = ts.id AND sess.session_date = $2
       LEFT JOIN lecture_proxy_requests lpr
         ON lpr.timetable_slot_id = ts.id
        AND lpr.target_date = $2
        AND lpr.status IN ('PENDING', 'ACCEPTED')
       LEFT JOIN faculty af ON af.id = lpr.accepted_by_faculty_id
       LEFT JOIN users au ON au.id = af.user_id
       LEFT JOIN faculty rf ON rf.id = lpr.requested_by_faculty_id
       LEFT JOIN users ru ON ru.id = rf.user_id
       LEFT JOIN lecture_proxy_requests sw
         ON sw.swap_slot_id = ts.id
        AND sw.swap_date = $2
        AND sw.request_mode = 'SWAP'
        AND sw.status = 'ACCEPTED'
       LEFT JOIN faculty srf ON srf.id = sw.accepted_by_faculty_id
       LEFT JOIN users sru ON sru.id = srf.user_id
       WHERE ts.academic_year = $3
         AND ts.is_active = TRUE
         AND (
           (ts.day_of_week = $4 AND (ts.faculty_id = $1 OR $1 = ANY(ts.co_faculty_ids)))
           OR (lpr.status = 'ACCEPTED' AND lpr.accepted_by_faculty_id = $1)
           OR (sw.status = 'ACCEPTED' AND sw.requested_by_faculty_id = $1)
         )
       ORDER BY ts.id, ts.slot_number ASC, ts.lab_batch ASC`,
      [facultyId, targetDate, academicYear, dayOfWeek]
    ),
    pool.query(
      `SELECT lpr.id, lpr.timetable_slot_id, lpr.target_date, lpr.request_mode, lpr.reason, lpr.status,
              lpr.swap_slot_id, lpr.swap_date,
              ts.subject_label, ts.division, ts.lab_batch, ts.start_time, ts.end_time, ts.room_no, ts.session_type,
              sub.name AS subject_name,
              rf.employee_id AS requester_abbr, ru.name AS requester_name,
              ss.subject_label AS swap_subject_label, ss.division AS swap_division,
              ss.start_time AS swap_start_time, ss.end_time AS swap_end_time
       FROM lecture_proxy_requests lpr
       JOIN timetable_slots ts ON ts.id = lpr.timetable_slot_id
       LEFT JOIN subjects sub ON sub.id = ts.subject_id
       JOIN faculty rf ON rf.id = lpr.requested_by_faculty_id
       JOIN users ru ON ru.id = rf.user_id
       LEFT JOIN timetable_slots ss ON ss.id = lpr.swap_slot_id
       WHERE lpr.status = 'PENDING'
         AND lpr.target_date >= CURRENT_DATE - INTERVAL '1 day'
         AND (lpr.target_faculty_id = $1 OR $1 = ANY(lpr.candidate_faculty_ids))
       ORDER BY lpr.target_date ASC, ts.start_time ASC`,
      [facultyId]
    ),
  ]);

  slotsRes.rows.sort((a, b) => (a.slot_number - b.slot_number) || String(a.lab_batch).localeCompare(String(b.lab_batch)));

  // Fetch all needed rosters & existing session records in parallel
  const uniqueRosterKeys = new Map();
  const sessionIds = [];
  for (const row of slotsRes.rows) {
    const cacheKey = `${row.division}::${row.lab_batch || 'ALL'}`;
    if (!uniqueRosterKeys.has(cacheKey)) {
      uniqueRosterKeys.set(cacheKey, { division: row.division, labBatch: row.lab_batch });
    }
    if (row.session_id) sessionIds.push(row.session_id);
  }

  const [rosterEntries, recordsRes] = await Promise.all([
    Promise.all(
      Array.from(uniqueRosterKeys.entries()).map(async ([k, opts]) => [k, await getRosterForSlot(opts)])
    ),
    sessionIds.length > 0
      ? pool.query(
          `SELECT session_id, student_id, status, remarks
           FROM attendance_records
           WHERE session_id = ANY($1::int[])`,
          [sessionIds]
        )
      : Promise.resolve({ rows: [] }),
  ]);

  const rosterCache = new Map(rosterEntries);
  const recordsBySession = new Map();
  for (const rec of recordsRes.rows) {
    if (!recordsBySession.has(rec.session_id)) recordsBySession.set(rec.session_id, []);
    recordsBySession.get(rec.session_id).push({
      student_id: rec.student_id,
      status: rec.status,
      remarks: rec.remarks,
    });
  }

  const slots = slotsRes.rows.map((row) => {
    const cacheKey = `${row.division}::${row.lab_batch || 'ALL'}`;
    const roster = rosterCache.get(cacheKey) || [];
    const holiday = holidayRes.find(
      h => h.applies_to_division === 'ALL' || normalizeDivisionName(h.applies_to_division) === normalizeDivisionName(row.division)
    );
    return {
      ...row,
      holiday: holiday ? holiday.title : null,
      student_count: roster.length,
      roster_key: cacheKey,
      existing_records: row.session_id ? (recordsBySession.get(row.session_id) || []) : [],
    };
  });

  return {
    date: targetDate,
    day_of_week: dayOfWeek,
    holidays: holidayRes,
    slots,
    rosters: Object.fromEntries(rosterCache.entries()),
    incoming_proxy_requests: incomingProxyRes.rows,
  };
}

async function rollupMonthlyAttendanceForScope(client, { academicYear, semester, division, month, subjectId = null, userId = null }) {
  const normDiv = normalizeDivisionName(division);
  const startDate = `${month}-01`;
  const [yr, mo] = month.split('-').map(Number);
  const endDateObj = new Date(Date.UTC(yr, mo, 0));
  const endDate = endDateObj.toISOString().slice(0, 10);

  const params = [academicYear, Number(semester), normDiv, startDate, endDate];
  let subjFilter = '';
  if (subjectId) {
    params.push(Number(subjectId));
    subjFilter = ` AND sess.subject_id = $${params.length}`;
  }

  // Aggregate conducted sessions per (student_id, subject_id, session_type)
  const aggRes = await client.query(
    `WITH conducted_sessions AS (
       SELECT sess.id, sess.subject_id, sess.session_type, sess.session_date, sess.lecture_units, sess.lab_batch
       FROM attendance_sessions sess
       WHERE sess.academic_year = $1
         AND sess.semester = $2
         AND LOWER(TRIM(sess.division)) = LOWER(TRIM($3))
         AND sess.session_date BETWEEN $4 AND $5
         AND sess.status IN ('CONDUCTED', 'LOCKED')
         AND sess.subject_id IS NOT NULL
         ${subjFilter}
     ),
     approved_leaves AS (
       SELECT student_id, from_date, to_date
       FROM attendance_leave_requests
       WHERE academic_year = $1 AND semester = $2
         AND LOWER(TRIM(division)) = LOWER(TRIM($3))
         AND status = 'APPROVED'
     )
     SELECT ar.student_id,
            cs.subject_id,
            CASE WHEN cs.session_type IN ('PRACTICAL','TUTORIAL') THEN 'PRACTICAL' ELSE 'THEORY' END AS bucket_type,
            SUM(cs.lecture_units)::int AS total_lectures,
            SUM(CASE WHEN ar.status IN ('PRESENT','LATE') THEN cs.lecture_units ELSE 0 END)::int AS attended_lectures,
            SUM(CASE WHEN ar.status IN ('ON_DUTY','MEDICAL')
                      OR (ar.status = 'ABSENT' AND EXISTS (
                        SELECT 1 FROM approved_leaves al
                        WHERE al.student_id = ar.student_id
                          AND cs.session_date BETWEEN al.from_date AND al.to_date
                      ))
                     THEN cs.lecture_units ELSE 0 END)::int AS od_medical_lectures
     FROM conducted_sessions cs
     JOIN attendance_records ar ON ar.session_id = cs.id
     GROUP BY ar.student_id, cs.subject_id, bucket_type`,
    params
  );

  // Bulk upsert per session_type ('THEORY'/'PRACTICAL') and combined ('ALL') using UNNEST
  const combinedMap = new Map();
  if (aggRes.rows.length > 0) {
    const sIds = [];
    const subIds = [];
    const types = [];
    const totals = [];
    const attendeds = [];
    const ods = [];

    for (const row of aggRes.rows) {
      sIds.push(row.student_id);
      subIds.push(row.subject_id);
      types.push(row.bucket_type);
      totals.push(row.total_lectures);
      attendeds.push(row.attended_lectures);
      ods.push(row.od_medical_lectures);

      const key = `${row.student_id}::${row.subject_id}`;
      if (!combinedMap.has(key)) {
        combinedMap.set(key, { student_id: row.student_id, subject_id: row.subject_id, total: 0, attended: 0, od: 0 });
      }
      const c = combinedMap.get(key);
      c.total += row.total_lectures;
      c.attended += row.attended_lectures;
      c.od += row.od_medical_lectures;
    }

    await client.query(
      `INSERT INTO student_monthly_attendance
         (student_id, subject_id, month, academic_year, semester, session_type,
          total_lectures, attended_lectures, od_medical_lectures, source, uploaded_by, updated_at)
       SELECT t.student_id, t.subject_id, $3, $4, $5, t.session_type,
              t.total_lectures, t.attended_lectures, t.od_lectures, 'DAILY_ROLLUP', $9, NOW()
       FROM UNNEST($1::int[], $2::int[], $6::text[], $7::int[], $8::int[], $10::int[])
         AS t(student_id, subject_id, session_type, total_lectures, attended_lectures, od_lectures)
       ON CONFLICT (student_id, subject_id, month, academic_year, session_type)
       DO UPDATE SET
         total_lectures = EXCLUDED.total_lectures,
         attended_lectures = EXCLUDED.attended_lectures,
         od_medical_lectures = EXCLUDED.od_medical_lectures,
         source = 'DAILY_ROLLUP',
         uploaded_by = COALESCE(EXCLUDED.uploaded_by, student_monthly_attendance.uploaded_by),
         updated_at = NOW()`,
      [sIds, subIds, month, academicYear, Number(semester), types, totals, attendeds, userId, ods]
    );

    const allRows = Array.from(combinedMap.values());
    await client.query(
      `INSERT INTO student_monthly_attendance
         (student_id, subject_id, month, academic_year, semester, session_type,
          total_lectures, attended_lectures, od_medical_lectures, source, uploaded_by, updated_at)
       SELECT t.student_id, t.subject_id, $3, $4, $5, 'ALL',
              t.total_lectures, t.attended_lectures, t.od_lectures, 'DAILY_ROLLUP', $9, NOW()
       FROM UNNEST($1::int[], $2::int[], $6::int[], $7::int[], $8::int[])
         AS t(student_id, subject_id, total_lectures, attended_lectures, od_lectures)
       ON CONFLICT (student_id, subject_id, month, academic_year, session_type)
       DO UPDATE SET
         total_lectures = EXCLUDED.total_lectures,
         attended_lectures = EXCLUDED.attended_lectures,
         od_medical_lectures = EXCLUDED.od_medical_lectures,
         source = 'DAILY_ROLLUP',
         uploaded_by = COALESCE(EXCLUDED.uploaded_by, student_monthly_attendance.uploaded_by),
         updated_at = NOW()`,
      [
        allRows.map(c => c.student_id),
        allRows.map(c => c.subject_id),
        month,
        academicYear,
        Number(semester),
        allRows.map(c => c.total),
        allRows.map(c => c.attended),
        allRows.map(c => c.od),
        userId,
      ]
    );
  }

  return { rowsUpserted: combinedMap.size };
}

async function upsertAttendanceSession(payload) {
  const {
    clientUid,
    timetableSlotId = null,
    subjectId = null,
    subjectLabel,
    scheduledFacultyId = null,
    markedByFacultyId = null,
    markedByUserId = null,
    semester,
    academicYear = '2026-27',
    division,
    labBatch = 'ALL',
    sessionType = 'THEORY',
    sessionDate,
    startTime = null,
    endTime = null,
    roomNo = null,
    lectureUnits = 1,
    topicCovered = '',
    isExtraClass = false,
    status = 'CONDUCTED',
    records = [],
  } = payload;

  const normDiv = normalizeDivisionName(division);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Idempotency check for PWA offline retry
    if (clientUid) {
      const existingByUid = await client.query(
        `SELECT * FROM attendance_sessions WHERE client_uid = $1`,
        [clientUid]
      );
      if (existingByUid.rows.length > 0) {
        await client.query('COMMIT');
        return { session: existingByUid.rows[0], deduplicated: true };
      }
    }

    let sessionRow;
    if (timetableSlotId) {
      const existingSlot = await client.query(
        `SELECT * FROM attendance_sessions WHERE timetable_slot_id = $1 AND session_date = $2`,
        [timetableSlotId, sessionDate]
      );
      if (existingSlot.rows.length > 0) {
        const existing = existingSlot.rows[0];
        if (existing.status === 'LOCKED') {
          throw Object.assign(new Error('This attendance session is locked and cannot be modified.'), { statusCode: 403 });
        }
        const updated = await client.query(
          `UPDATE attendance_sessions
           SET marked_by_faculty_id = COALESCE($1, marked_by_faculty_id),
               marked_by_user_id = COALESCE($2, marked_by_user_id),
               topic_covered = $3,
               lecture_units = $4,
               status = $5,
               updated_at = NOW()
           WHERE id = $6
           RETURNING *`,
          [markedByFacultyId, markedByUserId, topicCovered, lectureUnits, status, existing.id]
        );
        sessionRow = updated.rows[0];
      }
    }

    if (!sessionRow) {
      const inserted = await client.query(
        `INSERT INTO attendance_sessions
           (client_uid, timetable_slot_id, subject_id, subject_label, scheduled_faculty_id,
            marked_by_faculty_id, marked_by_user_id, semester, academic_year, division,
            lab_batch, session_type, session_date, start_time, end_time, room_no,
            lecture_units, topic_covered, is_extra_class, status)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)
         RETURNING *`,
        [
          clientUid || null,
          timetableSlotId,
          subjectId,
          subjectLabel,
          scheduledFacultyId,
          markedByFacultyId,
          markedByUserId,
          Number(semester),
          academicYear,
          normDiv,
          labBatch || 'ALL',
          sessionType,
          sessionDate,
          startTime,
          endTime,
          roomNo,
          Number(lectureUnits) || 1,
          topicCovered || '',
          Boolean(isExtraClass),
          status,
        ]
      );
      sessionRow = inserted.rows[0];
    }

    if (status !== 'CANCELLED' && Array.isArray(records) && records.length > 0) {
      const studentIds = records.map(r => Number(r.student_id));
      const statuses = records.map(r => r.status || 'PRESENT');
      const remarks = records.map(r => r.remarks || null);
      await client.query(
        `INSERT INTO attendance_records (session_id, student_id, status, remarks, updated_at)
         SELECT $1, t.student_id, t.status, t.remarks, NOW()
         FROM UNNEST($2::int[], $3::text[], $4::text[]) AS t(student_id, status, remarks)
         ON CONFLICT (session_id, student_id)
         DO UPDATE SET status = EXCLUDED.status, remarks = EXCLUDED.remarks, updated_at = NOW()`,
        [sessionRow.id, studentIds, statuses, remarks]
      );
    }

    const month = String(sessionDate).slice(0, 7);
    if (subjectId && /^\d{4}-\d{2}$/.test(month)) {
      await rollupMonthlyAttendanceForScope(client, {
        academicYear,
        semester,
        division: normDiv,
        month,
        subjectId,
        userId: markedByUserId,
      });
    }

    await client.query('COMMIT');
    return { session: sessionRow, deduplicated: false };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function importMonthlyAttendanceExcel({ buffer, academicYear = '2026-27', semester, division, month, subjectId, sessionType = 'ALL', uploadedBy }) {
  const workbook = XLSX.read(buffer, { type: 'buffer' });
  const sheet = workbook.Sheets[workbook.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(sheet, { defval: '' });
  if (!rows.length) {
    throw Object.assign(new Error('Uploaded sheet is empty.'), { statusCode: 400 });
  }

  const normDiv = normalizeDivisionName(division);
  const students = await getRosterForSlot({ division: normDiv, labBatch: 'ALL' });
  const byEnrollment = new Map();
  const byRoll = new Map();
  for (const s of students) {
    if (s.enrollment_no) byEnrollment.set(String(s.enrollment_no).trim().toUpperCase(), s);
    if (s.university_prn) byEnrollment.set(String(s.university_prn).trim().toUpperCase(), s);
    if (s.roll_no) byRoll.set(String(s.roll_no).trim().toUpperCase(), s);
  }

  const pickField = (row, candidates) => {
    for (const key of Object.keys(row)) {
      const k = key.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
      if (candidates.includes(k)) return row[key];
    }
    return '';
  };

  const client = await pool.connect();
  const validRowsByStudent = new Map();
  const unmatched = [];

  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const enr = String(pickField(r, ['enrollmentno', 'prn', 'enrollment', 'prnno'])).trim().toUpperCase();
    const roll = String(pickField(r, ['rollno', 'roll', 'rollnumber'])).trim().toUpperCase();
    const total = parseInt(pickField(r, ['totallectures', 'total', 'conducted', 'totalclasses']), 10);
    const attended = parseInt(pickField(r, ['attendedlectures', 'attended', 'present', 'attendedclasses']), 10);
    const od = parseInt(pickField(r, ['od', 'odmedical', 'medical']), 10) || 0;

    const student = (enr && byEnrollment.get(enr)) || (roll && byRoll.get(roll));
    if (!student) {
      unmatched.push({ row: i + 2, enrollment_no: enr, roll_no: roll });
      continue;
    }
    if (Number.isNaN(total) || Number.isNaN(attended) || total < 0 || attended < 0 || attended > total) {
      unmatched.push({ row: i + 2, enrollment_no: enr, roll_no: roll, reason: 'Invalid counts' });
      continue;
    }
    validRowsByStudent.set(student.student_id, { student_id: student.student_id, total, attended, od });
  }

  const validRows = Array.from(validRowsByStudent.values());
  try {
    await client.query('BEGIN');
    if (validRows.length > 0) {
      await client.query(
        `INSERT INTO student_monthly_attendance
           (student_id, subject_id, month, academic_year, semester, session_type,
            total_lectures, attended_lectures, od_medical_lectures, source, uploaded_by, updated_at)
         SELECT t.student_id, $2, $3, $4, $5, $6, t.total_lectures, t.attended_lectures, t.od_lectures, 'EXCEL_IMPORT', $10, NOW()
         FROM UNNEST($1::int[], $7::int[], $8::int[], $9::int[])
           AS t(student_id, total_lectures, attended_lectures, od_lectures)
         ON CONFLICT (student_id, subject_id, month, academic_year, session_type)
         DO UPDATE SET
           total_lectures = EXCLUDED.total_lectures,
           attended_lectures = EXCLUDED.attended_lectures,
           od_medical_lectures = EXCLUDED.od_medical_lectures,
           source = 'EXCEL_IMPORT',
           uploaded_by = EXCLUDED.uploaded_by,
           updated_at = NOW()`,
        [
          validRows.map(v => v.student_id),
          Number(subjectId),
          month,
          academicYear,
          Number(semester),
          sessionType,
          validRows.map(v => v.total),
          validRows.map(v => v.attended),
          validRows.map(v => v.od),
          uploadedBy,
        ]
      );
    }
    await client.query('COMMIT');
    return { imported: validRows.length, unmatched };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

async function syncTermWorkAttendanceMarks({ academicYear = '2026-27', semester, division, facultyId = null }) {
  const normDiv = normalizeDivisionName(division);
  const settings = await getAttendanceSettings(academicYear, semester);

  const res = await pool.query(
    `SELECT sma.student_id, sma.subject_id,
            SUM(sma.total_lectures)::int AS total_lectures,
            SUM(sma.attended_lectures)::int AS attended_lectures,
            SUM(sma.od_medical_lectures)::int AS od_lectures
     FROM student_monthly_attendance sma
     JOIN students s ON s.id = sma.student_id
     WHERE sma.academic_year = $1
       AND sma.semester = $2
       AND sma.session_type = 'ALL'
       AND LOWER(TRIM(s.division)) = LOWER(TRIM($3))
     GROUP BY sma.student_id, sma.subject_id`,
    [academicYear, Number(semester), normDiv]
  );

  if (res.rows.length === 0) return { updatedCount: 0 };

  const studentIds = [];
  const subjectIds = [];
  const marksList = [];
  for (const row of res.rows) {
    const { percentage } = calculateAttendancePercentage(
      row.attended_lectures,
      row.total_lectures,
      row.od_lectures,
      settings.include_od_in_percentage
    );
    studentIds.push(row.student_id);
    subjectIds.push(row.subject_id);
    marksList.push(mapAttendancePctToTermWorkMarks(percentage, 5));
  }

  await pool.query(
    `INSERT INTO student_term_work_details (student_id, subject_id, semester, academic_year, attendance_marks, entered_by, last_modified_at)
     SELECT t.student_id, t.subject_id, $3, $4, t.attendance_marks, $6, NOW()
     FROM UNNEST($1::int[], $2::int[], $5::numeric[]) AS t(student_id, subject_id, attendance_marks)
     ON CONFLICT (student_id, subject_id, semester, academic_year)
     DO UPDATE SET
       attendance_marks = EXCLUDED.attendance_marks,
       total_tw_marks = COALESCE(student_term_work_details.assignment_1_marks, 0)
                      + COALESCE(student_term_work_details.assignment_2_marks, 0)
                      + COALESCE(student_term_work_details.timely_submission_marks, 0)
                      + EXCLUDED.attendance_marks,
       last_modified_at = NOW()`,
    [studentIds, subjectIds, Number(semester), academicYear, marksList, facultyId]
  );

  return { updatedCount: res.rows.length };
}

module.exports = {
  DEFAULT_SETTINGS,
  ROLL_NO_ORDER_SQL,
  UNIVERSITY_PRN_ORDER_SQL,
  normalizeDivisionName,
  getIsoDayOfWeek,
  getTodayDateString,
  calculateAttendancePercentage,
  computeRecoveryAdvisor,
  classifyDefaulterTier,
  mapAttendancePctToTermWorkMarks,
  getAttendanceSettings,
  getReferenceCatalog,
  getRosterForSlot,
  getFacultyTodaySchedule,
  rollupMonthlyAttendanceForScope,
  upsertAttendanceSession,
  importMonthlyAttendanceExcel,
  syncTermWorkAttendanceMarks,
};
