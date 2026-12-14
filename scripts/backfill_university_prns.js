const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });
const pool = require('../db/pool');
const wadiaStudents = require('../db/wadia_students.json');
const { generateSeatingChart } = require('../services/examPlannerService');

function tokenKey(name) {
  return String(name || '')
    .toUpperCase()
    .replace(/\([^)]*\)/g, ' ')
    .replace(/[^A-Z0-9\s]/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .sort()
    .join(' ');
}

const NAME_ALIAS_TO_PRN = {
  [tokenKey('RITIK YEWALE')]: '72313265J',
  [tokenKey('MANE YASHVANT DAYANAND')]: '72445424B',
  [tokenKey('PRADYUM MESHRAM')]: '72237153F',
  [tokenKey('ABHIJEET SINGH')]: '72313210M',
  [tokenKey('CHAITANYA DIPAK KADBANE')]: '72312858J',
  [tokenKey('YASHRAJ JIJORE (BRANCH CHANGE)')]: '72312977M',
  [tokenKey('VED ASAWA')]: '72445412J',
};

const ENROLLMENT_TO_PRN = {
  F23111012: '72312865M', // CHAVAN DARSHAN PRAKASH
};

async function run() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    await client.query(`ALTER TABLE students ADD COLUMN IF NOT EXISTS university_prn VARCHAR(40)`);
    await client.query(`ALTER TABLE exam_seating_allocations ADD COLUMN IF NOT EXISTS university_prn VARCHAR(40)`);

    // 1. Direct University PRNs already in enrollment_no (starting with 7)
    await client.query(`
      UPDATE students
      SET university_prn = UPPER(TRIM(enrollment_no))
      WHERE (university_prn IS NULL OR TRIM(university_prn) = '')
        AND enrollment_no ~ '^7[0-9A-Za-z]+$'
    `);

    // 2. Build master University PRN map from division='A' + wadia_students.json
    const mapByTokens = new Map();
    const divARes = await client.query(`
      SELECT s.enrollment_no, u.name
      FROM students s
      JOIN users u ON u.id = s.user_id
      WHERE s.enrollment_no ~ '^7[0-9A-Za-z]+$'
    `);
    for (const r of divARes.rows) {
      mapByTokens.set(tokenKey(r.name), String(r.enrollment_no).trim().toUpperCase());
    }
    for (const w of wadiaStudents) {
      if (w.prn_no && /^7[0-9A-Za-z]+$/i.test(String(w.prn_no).trim())) {
        const k = tokenKey(w.name);
        if (!mapByTokens.has(k)) {
          mapByTokens.set(k, String(w.prn_no).trim().toUpperCase());
        }
      }
    }
    for (const [k, prn] of Object.entries(NAME_ALIAS_TO_PRN)) {
      mapByTokens.set(k, prn);
    }

    // 3. Backfill students.university_prn where missing
    const missingRes = await client.query(`
      SELECT s.id, s.enrollment_no, u.name
      FROM students s
      JOIN users u ON u.id = s.user_id
      WHERE s.university_prn IS NULL OR TRIM(s.university_prn) = ''
    `);
    let updatedStudents = 0;
    for (const st of missingRes.rows) {
      const enr = String(st.enrollment_no || '').trim().toUpperCase();
      const matchedPrn = ENROLLMENT_TO_PRN[enr] || mapByTokens.get(tokenKey(st.name));
      if (matchedPrn) {
        await client.query(`UPDATE students SET university_prn = $1 WHERE id = $2`, [matchedPrn, st.id]);
        updatedStudents += 1;
      }
    }

    // 4. Re-map existing exam plans according to University PRN so pre-existing plans update cleanly
    const plansRes = await client.query(`SELECT id, rooms, divisions FROM exam_plans ORDER BY id ASC`);
    let remappedPlans = 0;
    for (const plan of plansRes.rows) {
      const existingAllocRes = await client.query(
        `SELECT a.student_id, a.division, a.semester,
                s.roll_no, s.enrollment_no, s.university_prn, u.name
         FROM exam_seating_allocations a
         JOIN students s ON s.id = a.student_id
         JOIN users u ON u.id = s.user_id
         WHERE a.plan_id = $1`,
        [plan.id]
      );
      if (existingAllocRes.rows.length === 0) continue;

      const rooms = Array.isArray(plan.rooms) && plan.rooms.length > 0 ? plan.rooms : [];
      if (rooms.length === 0) continue;

      const cohortStudents = existingAllocRes.rows.map((r) => ({
        id: r.student_id,
        roll_no: r.roll_no,
        enrollment_no: r.enrollment_no,
        university_prn: r.university_prn,
        division: r.division,
        semester: r.semester,
        name: r.name,
      }));

      const seatingResult = generateSeatingChart(cohortStudents, rooms);
      if (seatingResult.allocations.length === 0) continue;

      await client.query(`DELETE FROM exam_seating_allocations WHERE plan_id = $1`, [plan.id]);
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
      remappedPlans += 1;
    }

    await client.query('COMMIT');
    console.log(`[Backfill] Updated ${updatedStudents} student university_prn records and remapped ${remappedPlans} existing exam plan(s).`);
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[Backfill] Failed:', err);
    process.exitCode = 1;
  } finally {
    client.release();
    await pool.end();
  }
}

run();
