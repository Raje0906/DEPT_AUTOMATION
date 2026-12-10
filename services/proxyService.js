const pool = require('../db/pool');

function timeToMinutes(timeStr) {
  if (!timeStr) return null;
  const parts = String(timeStr).trim().split(':');
  if (parts.length < 2) return null;
  const h = Number(parts[0]);
  const m = Number(parts[1]);
  if (Number.isNaN(h) || Number.isNaN(m)) return null;
  return h * 60 + m;
}

function slotsOverlap(aStart, aEnd, aSlotNo, bStart, bEnd, bSlotNo) {
  const s1 = timeToMinutes(aStart);
  const e1 = timeToMinutes(aEnd);
  const s2 = timeToMinutes(bStart);
  const e2 = timeToMinutes(bEnd);
  if (s1 !== null && e1 !== null && s2 !== null && e2 !== null) {
    return s1 < e2 && s2 < e1;
  }
  return aSlotNo && bSlotNo ? Number(aSlotNo) === Number(bSlotNo) : false;
}

function getIsoDay(dateStr) {
  const [y, m, d] = dateStr.split('-').map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d));
  const iso = dt.getUTCDay();
  return iso === 0 ? 7 : iso;
}

/**
 * Find free faculty members at the exact hour/day of a given timetable slot & date.
 */
async function findFreeFacultyForSlot({ slotId, targetDate, academicYear = '2026-27', requesterFacultyId }) {
  const slotRes = await pool.query(
    `SELECT ts.*, sub.name AS subject_name, sub.code AS subject_code
     FROM timetable_slots ts
     LEFT JOIN subjects sub ON sub.id = ts.subject_id
     WHERE ts.id = $1 AND ts.is_active = TRUE`,
    [Number(slotId)]
  );
  if (slotRes.rows.length === 0) {
    const err = new Error('Timetable slot not found');
    err.status = 404;
    throw err;
  }
  const slot = slotRes.rows[0];
  const dayOfWeek = getIsoDay(targetDate);
  if (dayOfWeek === 7) {
    return { slot, target_date: targetDate, is_sunday: true, candidates: [] };
  }

  const [holidayRes, daySlotsRes, acceptedProxiesRes, allFacultyRes, subjectMapRes] = await Promise.all([
    pool.query(
      `SELECT title FROM academic_holidays WHERE holiday_date = $1 AND academic_year = $2 LIMIT 1`,
      [targetDate, academicYear]
    ),
    pool.query(
      `SELECT ts.id, ts.faculty_id, ts.co_faculty_ids, ts.slot_number, ts.start_time, ts.end_time,
              ts.division, ts.subject_label, ts.lab_batch
       FROM timetable_slots ts
       WHERE ts.academic_year = $1
         AND ts.day_of_week = $2
         AND ts.is_active = TRUE
         AND (ts.effective_from IS NULL OR ts.effective_from <= $3::date)
         AND (ts.effective_to IS NULL OR ts.effective_to >= $3::date)`,
      [academicYear, dayOfWeek, targetDate]
    ),
    pool.query(
      `SELECT lpr.accepted_by_faculty_id, lpr.requested_by_faculty_id, lpr.request_mode,
              ts.start_time, ts.end_time, ts.slot_number,
              ss.start_time AS swap_start, ss.end_time AS swap_end, ss.slot_number AS swap_slot_number,
              lpr.swap_date
       FROM lecture_proxy_requests lpr
       JOIN timetable_slots ts ON ts.id = lpr.timetable_slot_id
       LEFT JOIN timetable_slots ss ON ss.id = lpr.swap_slot_id
       WHERE lpr.target_date = $1 AND lpr.status = 'ACCEPTED'`,
      [targetDate]
    ),
    pool.query(
      `SELECT f.id AS faculty_id, f.employee_id, f.designation, u.name
       FROM faculty f
       JOIN users u ON u.id = f.user_id
       WHERE u.is_active = TRUE
       ORDER BY u.name ASC`
    ),
    pool.query(
      `SELECT faculty_id, subject_id, division
       FROM faculty_subject_map
       WHERE academic_year = $1`,
      [academicYear]
    ),
  ]);

  if (holidayRes.rows.length > 0) {
    return {
      slot,
      target_date: targetDate,
      holiday: holidayRes.rows[0].title,
      candidates: [],
    };
  }

  const busyFacultyIds = new Set();
  const dailyLoadByFaculty = new Map();
  const slotsByFacultyToday = new Map();

  const recordSlotForFaculty = (fid, s) => {
    if (!fid) return;
    dailyLoadByFaculty.set(fid, (dailyLoadByFaculty.get(fid) || 0) + 1);
    if (!slotsByFacultyToday.has(fid)) slotsByFacultyToday.set(fid, []);
    slotsByFacultyToday.get(fid).push(s);
    if (slotsOverlap(slot.start_time, slot.end_time, slot.slot_number, s.start_time, s.end_time, s.slot_number)) {
      busyFacultyIds.add(fid);
    }
  };

  for (const s of daySlotsRes.rows) {
    recordSlotForFaculty(s.faculty_id, s);
    if (Array.isArray(s.co_faculty_ids)) {
      for (const cfid of s.co_faculty_ids) {
        if (cfid && cfid !== s.faculty_id) recordSlotForFaculty(cfid, s);
      }
    }
  }

  // Faculty who already committed to taking another proxy at this exact time on targetDate are also busy
  for (const px of acceptedProxiesRes.rows) {
    if (px.accepted_by_faculty_id && slotsOverlap(slot.start_time, slot.end_time, slot.slot_number, px.start_time, px.end_time, px.slot_number)) {
      busyFacultyIds.add(px.accepted_by_faculty_id);
    }
    if (px.request_mode === 'SWAP' && px.swap_date && String(px.swap_date).slice(0, 10) === targetDate && px.requested_by_faculty_id) {
      if (slotsOverlap(slot.start_time, slot.end_time, slot.slot_number, px.swap_start, px.swap_end, px.swap_slot_number)) {
        busyFacultyIds.add(px.requested_by_faculty_id);
      }
    }
  }

  // Familiarity maps from faculty_subject_map
  const subjectTeachers = new Set();
  const divisionTeachers = new Set();
  for (const row of subjectMapRes.rows) {
    if (slot.subject_id && Number(row.subject_id) === Number(slot.subject_id)) {
      subjectTeachers.add(row.faculty_id);
    }
    if (row.division && slot.division && row.division.trim().toLowerCase() === slot.division.trim().toLowerCase()) {
      divisionTeachers.add(row.faculty_id);
    }
  }

  const effectiveRequesterId = requesterFacultyId || slot.faculty_id;
  const candidates = [];

  for (const fac of allFacultyRes.rows) {
    if (Number(fac.faculty_id) === Number(effectiveRequesterId)) continue;
    if (busyFacultyIds.has(fac.faculty_id)) continue;

    const teachesSubject = subjectTeachers.has(fac.faculty_id);
    const teachesDivision = divisionTeachers.has(fac.faculty_id);
    const dayLoad = dailyLoadByFaculty.get(fac.faculty_id) || 0;
    const score = (teachesSubject ? 100 : 0) + (teachesDivision ? 40 : 0) - dayLoad * 5;

    // Include partner faculty's own slots on the same day as quick mutual-swap options
    const swapSlots = (slotsByFacultyToday.get(fac.faculty_id) || []).map(s => ({
      id: s.id,
      subject_label: s.subject_label,
      division: s.division,
      lab_batch: s.lab_batch,
      start_time: s.start_time,
      end_time: s.end_time,
    }));

    candidates.push({
      faculty_id: fac.faculty_id,
      employee_id: fac.employee_id,
      name: fac.name,
      designation: fac.designation,
      teaches_subject: teachesSubject,
      teaches_division: teachesDivision,
      day_load: dayLoad,
      rank_score: score,
      same_day_slots: swapSlots,
    });
  }

  candidates.sort((a, b) => b.rank_score - a.rank_score || a.name.localeCompare(b.name));

  return {
    slot,
    target_date: targetDate,
    day_of_week: dayOfWeek,
    candidates,
  };
}

/**
 * Create a 1-tap Proxy or Mutual Swap request.
 */
async function createProxyRequest({
  timetableSlotId,
  targetDate,
  requestedByFacultyId,
  targetFacultyId = null,
  candidateFacultyIds = [],
  requestMode = 'PROXY',
  swapSlotId = null,
  swapDate = null,
  reason = 'Absent / On Duty',
  isHod = false,
}) {
  const slotRes = await pool.query(
    `SELECT * FROM timetable_slots WHERE id = $1 AND is_active = TRUE`,
    [Number(timetableSlotId)]
  );
  if (slotRes.rows.length === 0) {
    const err = new Error('Timetable slot not found');
    err.status = 404;
    throw err;
  }
  const slot = slotRes.rows[0];

  const isOwner = Number(slot.faculty_id) === Number(requestedByFacultyId) ||
    (Array.isArray(slot.co_faculty_ids) && slot.co_faculty_ids.includes(Number(requestedByFacultyId)));
  if (!isOwner && !isHod) {
    const err = new Error('You can only request a proxy for your own scheduled slot');
    err.status = 403;
    throw err;
  }

  // Verify attendance hasn't already been conducted/locked for this slot+date
  const sessCheck = await pool.query(
    `SELECT status FROM attendance_sessions WHERE timetable_slot_id = $1 AND session_date = $2`,
    [slot.id, targetDate]
  );
  if (sessCheck.rows.length > 0 && sessCheck.rows[0].status !== 'CANCELLED') {
    const err = new Error('Attendance has already been marked for this slot');
    err.status = 409;
    throw err;
  }

  // Ensure valid targets
  const cleanCandidates = Array.from(new Set(
    (targetFacultyId ? [Number(targetFacultyId)] : candidateFacultyIds.map(Number)).filter(
      id => id && id !== Number(requestedByFacultyId)
    )
  ));
  if (cleanCandidates.length === 0) {
    const err = new Error('Select at least one available faculty member');
    err.status = 400;
    throw err;
  }

  if (requestMode === 'SWAP' && (!swapSlotId || !targetFacultyId)) {
    const err = new Error('Mutual Swap requires selecting a specific partner faculty and their slot');
    err.status = 400;
    throw err;
  }

  try {
    const ins = await pool.query(
      `INSERT INTO lecture_proxy_requests
         (timetable_slot_id, target_date, requested_by_faculty_id, target_faculty_id,
          candidate_faculty_ids, request_mode, swap_slot_id, swap_date, reason, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, 'PENDING')
       RETURNING *`,
      [
        slot.id,
        targetDate,
        Number(requestedByFacultyId),
        targetFacultyId ? Number(targetFacultyId) : null,
        cleanCandidates,
        requestMode,
        swapSlotId ? Number(swapSlotId) : null,
        swapDate || (swapSlotId ? targetDate : null),
        reason,
      ]
    );
    return ins.rows[0];
  } catch (err) {
    if (err.code === '23505') {
      const conflict = new Error('An active proxy request or accepted cover already exists for this slot and date');
      conflict.status = 409;
      throw conflict;
    }
    throw err;
  }
}

/**
 * Accept, Decline, or Cancel a proxy/swap request atomically.
 */
async function respondToProxyRequest({ requestId, facultyId, action, isHod = false }) {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    const reqRes = await client.query(
      `SELECT lpr.*, ts.start_time, ts.end_time, ts.slot_number, ts.day_of_week, ts.academic_year
       FROM lecture_proxy_requests lpr
       JOIN timetable_slots ts ON ts.id = lpr.timetable_slot_id
       WHERE lpr.id = $1
       FOR UPDATE OF lpr`,
      [Number(requestId)]
    );
    if (reqRes.rows.length === 0) {
      const err = new Error('Proxy request not found');
      err.status = 404;
      throw err;
    }
    const row = reqRes.rows[0];
    const targetDateStr = row.target_date instanceof Date
      ? row.target_date.toISOString().slice(0, 10)
      : String(row.target_date).slice(0, 10);

    if (action === 'CANCELLED') {
      if (Number(row.requested_by_faculty_id) !== Number(facultyId) && !isHod) {
        const err = new Error('Only the requesting faculty can cancel this request');
        err.status = 403;
        throw err;
      }
      if (!['PENDING', 'ACCEPTED'].includes(row.status)) {
        const err = new Error(`Cannot cancel a request with status ${row.status}`);
        err.status = 400;
        throw err;
      }
      // Prevent cancel if substitute already marked attendance
      const sess = await client.query(
        `SELECT id FROM attendance_sessions WHERE timetable_slot_id = $1 AND session_date = $2`,
        [row.timetable_slot_id, targetDateStr]
      );
      if (sess.rows.length > 0) {
        const err = new Error('Cannot cancel after attendance has already been marked');
        err.status = 409;
        throw err;
      }
      const upd = await client.query(
        `UPDATE lecture_proxy_requests
         SET status = 'CANCELLED', responded_by_faculty_id = $2, responded_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [row.id, facultyId]
      );
      await client.query('COMMIT');
      return upd.rows[0];
    }

    if (row.status !== 'PENDING') {
      const err = new Error(`Request is already ${row.status.toLowerCase()}`);
      err.status = 409;
      throw err;
    }

    const isEligible = Number(row.target_faculty_id) === Number(facultyId) ||
      (Array.isArray(row.candidate_faculty_ids) && row.candidate_faculty_ids.includes(Number(facultyId)));
    if (!isEligible) {
      const err = new Error('This proxy request is not assigned to you');
      err.status = 403;
      throw err;
    }

    if (action === 'DECLINED') {
      const remaining = (row.candidate_faculty_ids || []).filter(id => Number(id) !== Number(facultyId));
      // Keep broadcast open for remaining free faculty; close if directed or no candidates left
      if (!row.target_faculty_id && remaining.length > 0) {
        const upd = await client.query(
          `UPDATE lecture_proxy_requests SET candidate_faculty_ids = $2 WHERE id = $1 RETURNING *`,
          [row.id, remaining]
        );
        await client.query('COMMIT');
        return upd.rows[0];
      }
      const upd = await client.query(
        `UPDATE lecture_proxy_requests
         SET status = 'DECLINED', responded_by_faculty_id = $2, responded_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [row.id, facultyId]
      );
      await client.query('COMMIT');
      return upd.rows[0];
    }

    if (action === 'ACCEPTED') {
      // Re-verify no timetable or proxy clash occurred for accepting faculty
      const dayOfWeek = getIsoDay(targetDateStr);
      const clashSlots = await client.query(
        `SELECT start_time, end_time, slot_number
         FROM timetable_slots
         WHERE academic_year = $1 AND day_of_week = $2 AND is_active = TRUE
           AND (faculty_id = $3 OR $3 = ANY(co_faculty_ids))`,
        [row.academic_year, dayOfWeek, Number(facultyId)]
      );
      for (const cs of clashSlots.rows) {
        if (slotsOverlap(row.start_time, row.end_time, row.slot_number, cs.start_time, cs.end_time, cs.slot_number)) {
          const err = new Error('You have a conflicting scheduled lecture at this hour');
          err.status = 409;
          throw err;
        }
      }

      const clashProxies = await client.query(
        `SELECT ts.start_time, ts.end_time, ts.slot_number
         FROM lecture_proxy_requests lpr
         JOIN timetable_slots ts ON ts.id = lpr.timetable_slot_id
         WHERE lpr.id != $1 AND lpr.target_date = $2 AND lpr.status = 'ACCEPTED'
           AND lpr.accepted_by_faculty_id = $3`,
        [row.id, targetDateStr, Number(facultyId)]
      );
      for (const cp of clashProxies.rows) {
        if (slotsOverlap(row.start_time, row.end_time, row.slot_number, cp.start_time, cp.end_time, cp.slot_number)) {
          const err = new Error('You already accepted another proxy during this hour');
          err.status = 409;
          throw err;
        }
      }

      const upd = await client.query(
        `UPDATE lecture_proxy_requests
         SET status = 'ACCEPTED',
             accepted_by_faculty_id = $2,
             responded_by_faculty_id = $2,
             responded_at = NOW()
         WHERE id = $1
         RETURNING *`,
        [row.id, Number(facultyId)]
      );
      await client.query('COMMIT');
      return upd.rows[0];
    }

    const err = new Error('Invalid action');
    err.status = 400;
    throw err;
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

/**
 * List incoming & outgoing proxy/swap requests for a faculty member.
 */
async function getProxyRequestsForFaculty({ facultyId, dateStr = null }) {
  const params = [Number(facultyId)];
  let dateFilter = '';
  if (dateStr) {
    params.push(dateStr);
    dateFilter = `AND (lpr.target_date = $2 OR lpr.swap_date = $2)`;
  }

  const res = await pool.query(
    `SELECT lpr.*,
            ts.subject_label, ts.division, ts.lab_batch, ts.start_time, ts.end_time, ts.room_no, ts.session_type,
            sub.name AS subject_name, sub.code AS subject_code,
            rf.employee_id AS requester_abbr, ru.name AS requester_name,
            af.employee_id AS accepter_abbr, au.name AS accepter_name,
            ss.subject_label AS swap_subject_label, ss.division AS swap_division,
            ss.start_time AS swap_start_time, ss.end_time AS swap_end_time
     FROM lecture_proxy_requests lpr
     JOIN timetable_slots ts ON ts.id = lpr.timetable_slot_id
     LEFT JOIN subjects sub ON sub.id = ts.subject_id
     JOIN faculty rf ON rf.id = lpr.requested_by_faculty_id
     JOIN users ru ON ru.id = rf.user_id
     LEFT JOIN faculty af ON af.id = lpr.accepted_by_faculty_id
     LEFT JOIN users au ON au.id = af.user_id
     LEFT JOIN timetable_slots ss ON ss.id = lpr.swap_slot_id
     WHERE (
       lpr.requested_by_faculty_id = $1
       OR lpr.accepted_by_faculty_id = $1
       OR (lpr.status = 'PENDING' AND (lpr.target_faculty_id = $1 OR $1 = ANY(lpr.candidate_faculty_ids)))
     )
     ${dateFilter}
     ORDER BY lpr.target_date DESC, lpr.created_at DESC
     LIMIT 50`,
    params
  );

  const incoming = [];
  const outgoing = [];
  for (const r of res.rows) {
    if (Number(r.requested_by_faculty_id) === Number(facultyId)) {
      outgoing.push(r);
    } else {
      incoming.push(r);
    }
  }
  return { incoming, outgoing };
}

module.exports = {
  findFreeFacultyForSlot,
  createProxyRequest,
  respondToProxyRequest,
  getProxyRequestsForFaculty,
};
