require('dotenv').config();
const bcrypt = require('bcryptjs');
const pool = require('../db/pool');

/**
 * Seeds the TE Comp 1, TE Comp 2, TE Comp 3 timetable (Semester 5, AY 2026-27)
 * directly from C:\Users\Rajea\Downloads\BE-w.e. f-05-09-2026.pdf (w.e.f. 05/10/2026)
 * using exact classrooms, faculty abbreviations, and parallel lab batches.
 */
async function seedTETimetable() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // 1. Ensure missing faculty from PDF legend (ANS = Ms. A. N. Sonar) exists
    const ansUser = await client.query(
      `INSERT INTO users (name, role, email, password_hash, department)
       VALUES ($1, 'faculty', $2, $3, 'Computer Engineering')
       ON CONFLICT (email) DO UPDATE SET name = EXCLUDED.name
       RETURNING id`,
      ['Ms. A. N. Sonar', 'ans@meswadiacoe.edu', bcrypt.hashSync('faculty@123', 10)]
    );
    await client.query(
      `INSERT INTO faculty (user_id, department, designation, employee_id)
       VALUES ($1, 'Computer Engineering', 'Assistant Professor', 'ANS')
       ON CONFLICT (employee_id) DO NOTHING`,
      [ansUser.rows[0].id]
    );

    // 2. Build faculty abbreviation -> faculty.id lookup
    const facRes = await client.query(`SELECT id, employee_id FROM faculty`);
    const facultyByAbbr = new Map(
      facRes.rows.map(f => [String(f.employee_id).trim().toUpperCase(), f.id])
    );

    // 3. Ensure timetable subjects exist at Semester 5 (TE)
    const timetableSubjects = [
      { code: 'TE-DAA', name: 'Design and Analysis of Algorithms (DAA)', credits: 3, type: 'theory', hasPractical: false },
      { code: 'TE-BCT', name: 'Blockchain Technology (BCT)', credits: 3, type: 'theory', hasPractical: false },
      { code: 'TE-ML', name: 'Machine Learning (ML)', credits: 3, type: 'theory', hasPractical: false },
      { code: 'TE-EL3-CSDF', name: 'Elective III - Cyber Security & Digital Forensics (CSDF)', credits: 3, type: 'theory', hasPractical: false },
      { code: 'TE-EL4-IR', name: 'Elective IV - Information Retrieval (IR)', credits: 3, type: 'theory', hasPractical: false },
      { code: 'TE-LP3-DAA', name: 'Laboratory Practice III (DAA)', credits: 2, type: 'practical', hasPractical: true },
      { code: 'TE-LP3-ML', name: 'Laboratory Practice III (ML)', credits: 2, type: 'practical', hasPractical: true },
      { code: 'TE-LP3-BCT', name: 'Laboratory Practice III (BCT)', credits: 2, type: 'practical', hasPractical: true },
      { code: 'TE-LP4-EL', name: 'Laboratory Practice IV (CSDF / IR)', credits: 2, type: 'practical', hasPractical: true },
      { code: 'TE-PROJ-1', name: 'Project Stage - I', credits: 2, type: 'practical', hasPractical: true },
      { code: 'TE-PTC', name: 'Parent Teacher Counselling', credits: 0, type: 'practical', hasPractical: false },
    ];

    const subjectByCode = new Map();
    for (const s of timetableSubjects) {
      const res = await client.query(
        `INSERT INTO subjects (name, code, semester, credits, department, max_cie, max_practical, max_end_sem, has_practical, subject_type)
         VALUES ($1,$2,5,$3,'Computer Engineering',30,$4,70,$5,$6)
         ON CONFLICT (code) DO UPDATE SET name = EXCLUDED.name, semester = 5
         RETURNING id, code`,
        [s.name, s.code, s.credits, s.hasPractical ? 25 : 0, s.hasPractical, s.type]
      );
      subjectByCode.set(s.code, res.rows[0].id);
    }

    // 4. Assign lab_batch ('B1', 'B2', 'B3') evenly in numeric roll_no order
    const forceBatches = process.argv.includes('--force-batches');
    for (const div of ['TE Comp 1', 'TE Comp 2', 'TE Comp 3']) {
      const stRes = await client.query(
        `SELECT id, lab_batch FROM students
         WHERE division = $1
         ORDER BY NULLIF(regexp_replace(roll_no, '[^0-9]', '', 'g'), '')::bigint ASC NULLS LAST, roll_no ASC, id ASC`,
        [div]
      );
      const total = stRes.rows.length;
      if (total > 0) {
        const b1End = Math.ceil(total / 3);
        const b2End = Math.ceil((2 * total) / 3);
        for (let idx = 0; idx < total; idx++) {
          if (forceBatches || !stRes.rows[idx].lab_batch) {
            const batch = idx < b1End ? 'B1' : idx < b2End ? 'B2' : 'B3';
            await client.query(`UPDATE students SET lab_batch = $1 WHERE id = $2`, [batch, stRes.rows[idx].id]);
          }
        }
      }
    }

    // 5. Slot timing definitions matching PDF
    const TIMES = {
      2: ['09:00', '10:00'],
      3: ['10:15', '11:15'],
      4: ['11:15', '12:15'],
      5: ['13:15', '14:15'],
      6: ['14:15', '15:15'],
      7: ['15:15', '16:15'],
    };

    // Helper to build slot entry
    const slots = [];
    const addTheory = (div, day, slotNo, label, subjCode, abbr, room) => {
      slots.push({
        division: div,
        day,
        slotNo,
        start: TIMES[slotNo][0],
        end: TIMES[slotNo][1],
        label,
        subjCode,
        abbrs: [abbr],
        abbrText: abbr,
        type: 'THEORY',
        batch: 'ALL',
        room,
      });
    };
    const addLab = (div, day, label, subjCode, abbrs, abbrText, batch, room) => {
      // Labs span Slot 5 & 6 (01:15-03:15)
      slots.push({
        division: div,
        day,
        slotNo: 5,
        start: '13:15',
        end: '15:15',
        label,
        subjCode,
        abbrs,
        abbrText,
        type: 'PRACTICAL',
        batch,
        room,
      });
    };
    const addSpecial = (div, day, slotNo, label, subjCode, abbr, type, room) => {
      slots.push({
        division: div,
        day,
        slotNo,
        start: TIMES[slotNo][0],
        end: TIMES[slotNo][1],
        label,
        subjCode,
        abbrs: [abbr],
        abbrText: abbr,
        type,
        batch: 'ALL',
        room,
      });
    };

    // ─── MONDAY (day = 1) ────────────────────────────────────────────────────
    // TE Comp 1 (PDF BE-I)
    addTheory('TE Comp 1', 1, 3, 'DAA', 'TE-DAA', 'MPS', '504');
    addTheory('TE Comp 1', 1, 4, 'BCT', 'TE-BCT', 'SGG', '504');
    addLab('TE Comp 1', 1, 'LP-III(DAA)', 'TE-LP3-DAA', ['SPK'], 'SPK', 'B1', '412');
    addLab('TE Comp 1', 1, 'LP-III(ML)', 'TE-LP3-ML', ['NPN'], 'NPN', 'B2', '410');
    addLab('TE Comp 1', 1, 'LP-III(DAA)', 'TE-LP3-DAA', ['MPS'], 'MPS', 'B3', '408');
    addTheory('TE Comp 1', 1, 7, 'DAA', 'TE-DAA', 'BKB', '504');

    // TE Comp 2 (PDF BE-II)
    addTheory('TE Comp 2', 1, 2, 'ML', 'TE-ML', 'SBB', '503');
    addTheory('TE Comp 2', 1, 3, 'BCT', 'TE-BCT', 'SDB', '517');
    addTheory('TE Comp 2', 1, 4, 'EL-III(CSDF)', 'TE-EL3-CSDF', 'PPC', '517');
    addLab('TE Comp 2', 1, 'LP-IV(CSDF/IR)', 'TE-LP4-EL', ['PPC', 'RHS'], 'PPC/RHS', 'B1', '302');
    addLab('TE Comp 2', 1, 'LP-III(DAA)', 'TE-LP3-DAA', ['BCM'], 'BCM', 'B2', '304');
    addLab('TE Comp 2', 1, 'LP-IV(IR/CSDF)', 'TE-LP4-EL', ['RHS', 'PPC'], 'RHS/PPC', 'B3', '502');

    // TE Comp 3 (PDF BE-III)
    addTheory('TE Comp 3', 1, 3, 'BCT', 'TE-BCT', 'SSC', '518');
    addTheory('TE Comp 3', 1, 4, 'DAA', 'TE-DAA', 'ANS', '518');
    addTheory('TE Comp 3', 1, 5, 'EL-III(CSDF)', 'TE-EL3-CSDF', 'SAS', '503');
    addTheory('TE Comp 3', 1, 6, 'ML', 'TE-ML', 'GBA', '503');
    addTheory('TE Comp 3', 1, 7, 'EL-IV(IR)', 'TE-EL4-IR', 'GSP', '503');

    // ─── TUESDAY (day = 2) ───────────────────────────────────────────────────
    // TE Comp 1 (PDF BE-I)
    addSpecial('TE Comp 1', 2, 2, 'Parent Teacher Counselling', 'TE-PTC', 'NFS', 'COUNSELLING', '518');
    addTheory('TE Comp 1', 2, 3, 'EL-IV(IR)', 'TE-EL4-IR', 'VGS', '518');
    addTheory('TE Comp 1', 2, 4, 'BCT', 'TE-BCT', 'SGG', '518');
    addTheory('TE Comp 1', 2, 5, 'DAA', 'TE-DAA', 'MPS', '503');
    addTheory('TE Comp 1', 2, 6, 'EL-III(CSDF)', 'TE-EL3-CSDF', 'JAK', '503');
    addTheory('TE Comp 1', 2, 7, 'ML', 'TE-ML', 'NPN', '503');

    // TE Comp 2 (PDF BE-II)
    addTheory('TE Comp 2', 2, 2, 'DAA', 'TE-DAA', 'BCM', '517');
    addTheory('TE Comp 2', 2, 3, 'BCT', 'TE-BCT', 'SDB', '517');
    addTheory('TE Comp 2', 2, 4, 'EL-IV(IR)', 'TE-EL4-IR', 'RHS', '517');
    addLab('TE Comp 2', 2, 'LP-III(DAA)', 'TE-LP3-DAA', ['BKB'], 'BKB', 'B1', '304');
    addLab('TE Comp 2', 2, 'LP-III(BCT)', 'TE-LP3-BCT', ['SDB'], 'SDB', 'B2', '502');
    addLab('TE Comp 2', 2, 'LP-III(ML)', 'TE-LP3-ML', ['SPD'], 'SPD', 'B3', '401');

    // TE Comp 3 (PDF BE-III)
    addTheory('TE Comp 3', 2, 2, 'BCT', 'TE-BCT', 'SSC', '504');
    addTheory('TE Comp 3', 2, 3, 'DAA', 'TE-DAA', 'ANS', '504');
    addTheory('TE Comp 3', 2, 4, 'EL-III(CSDF)', 'TE-EL3-CSDF', 'JAK', '504');
    addLab('TE Comp 3', 2, 'LP-III(BCT)', 'TE-LP3-BCT', ['SSC'], 'SSC', 'B1', '302');
    addLab('TE Comp 3', 2, 'LP-III(DAA)', 'TE-LP3-DAA', ['ANS'], 'ANS', 'B2', '413');
    addLab('TE Comp 3', 2, 'LP-III(BCT)', 'TE-LP3-BCT', ['SGG'], 'SGG', 'B3', '518A');
    addTheory('TE Comp 3', 2, 7, 'ML', 'TE-ML', 'GBA', '504');

    // ─── WEDNESDAY (day = 3) ─────────────────────────────────────────────────
    // TE Comp 1 (PDF BE-I)
    addTheory('TE Comp 1', 3, 2, 'EL-III(CSDF)', 'TE-EL3-CSDF', 'JAK', '504');
    addTheory('TE Comp 1', 3, 3, 'EL-IV(IR)', 'TE-EL4-IR', 'VGS', '504');
    addTheory('TE Comp 1', 3, 4, 'BCT', 'TE-BCT', 'SGG', '504');
    addLab('TE Comp 1', 3, 'LP-III(ML)', 'TE-LP3-ML', ['STC'], 'STC', 'B1', '413');
    addLab('TE Comp 1', 3, 'LP-IV(IR/CSDF)', 'TE-LP4-EL', ['VGS', 'JAK'], 'VGS/JAK', 'B2', '518A');
    addLab('TE Comp 1', 3, 'LP-III(BCT)', 'TE-LP3-BCT', ['SRK'], 'SRK', 'B3', '412');
    addTheory('TE Comp 1', 3, 7, 'ML', 'TE-ML', 'NPN', '504');

    // TE Comp 2 (PDF BE-II)
    addTheory('TE Comp 2', 3, 2, 'DAA', 'TE-DAA', 'BCM', '503');
    addTheory('TE Comp 2', 3, 3, 'EL-IV(IR)', 'TE-EL4-IR', 'RHS', '518');
    addTheory('TE Comp 2', 3, 4, 'EL-III(CSDF)', 'TE-EL3-CSDF', 'PPC', '518');
    addLab('TE Comp 2', 3, 'LP-III(ML)', 'TE-LP3-ML', ['SBB'], 'SBB', 'B1', '401');
    addLab('TE Comp 2', 3, 'LP-IV(CSDF/IR)', 'TE-LP4-EL', ['PPC', 'VDG'], 'PPC/VDG', 'B2', '502');
    addLab('TE Comp 2', 3, 'LP-III(BCT)', 'TE-LP3-BCT', ['SDB'], 'SDB', 'B3', '304');
    addTheory('TE Comp 2', 3, 7, 'BCT', 'TE-BCT', 'SDB', '503');

    // TE Comp 3 (PDF BE-III)
    addTheory('TE Comp 3', 3, 2, 'EL-III(CSDF)', 'TE-EL3-CSDF', 'SAS', '517');
    addTheory('TE Comp 3', 3, 3, 'EL-IV(IR)', 'TE-EL4-IR', 'VDG', '517');
    addTheory('TE Comp 3', 3, 4, 'BCT', 'TE-BCT', 'SSC', '517');
    addLab('TE Comp 3', 3, 'LP-III(DAA)', 'TE-LP3-DAA', ['ANS'], 'ANS', 'B1', '302');
    addLab('TE Comp 3', 3, 'LP-IV(IR/CSDF)', 'TE-LP4-EL', ['VDG', 'PPC'], 'VDG/PPC', 'B2', '408');
    addLab('TE Comp 3', 3, 'LP-III(ML)', 'TE-LP3-ML', ['NPN'], 'NPN', 'B3', '410');

    // ─── THURSDAY (day = 4) ──────────────────────────────────────────────────
    // TE Comp 1 (PDF BE-I)
    addTheory('TE Comp 1', 4, 2, 'EL-IV(IR)', 'TE-EL4-IR', 'VGS', '407');
    addTheory('TE Comp 1', 4, 3, 'ML', 'TE-ML', 'NPN', '407');
    addTheory('TE Comp 1', 4, 4, 'EL-III(CSDF)', 'TE-EL3-CSDF', 'JAK', '407');
    addLab('TE Comp 1', 4, 'LP-IV(CSDF/IR)', 'TE-LP4-EL', ['JAK', 'VGS'], 'JAK/VGS', 'B1', '401');
    addLab('TE Comp 1', 4, 'LP-III(BCT)', 'TE-LP3-BCT', ['SGG'], 'SGG', 'B2', '502');
    addLab('TE Comp 1', 4, 'LP-IV(IR/CSDF)', 'TE-LP4-EL', ['VGS', 'JAK'], 'VGS/JAK', 'B3', '412');

    // TE Comp 2 (PDF BE-II)
    addSpecial('TE Comp 2', 4, 2, 'Parent Teacher Counselling', 'TE-PTC', 'CYV', 'COUNSELLING', '503');
    addTheory('TE Comp 2', 4, 3, 'ML', 'TE-ML', 'SBB', '503');
    addTheory('TE Comp 2', 4, 4, 'EL-IV(IR)', 'TE-EL4-IR', 'RHS', '503');
    addTheory('TE Comp 2', 4, 5, 'ML', 'TE-ML', 'AKS', '503');
    addTheory('TE Comp 2', 4, 6, 'EL-III(CSDF)', 'TE-EL3-CSDF', 'PPC', '503');
    addTheory('TE Comp 2', 4, 7, 'DAA', 'TE-DAA', 'BCM', '503');

    // TE Comp 3 (PDF BE-III)
    addTheory('TE Comp 3', 4, 3, 'ML', 'TE-ML', 'GBA', '518');
    addTheory('TE Comp 3', 4, 4, 'EL-IV(IR)', 'TE-EL4-IR', 'VDG', '518');
    addLab('TE Comp 3', 4, 'LP-IV(CSDF/IR)', 'TE-LP4-EL', ['SAS', 'VDG'], 'SAS/VDG', 'B1', '414');
    addLab('TE Comp 3', 4, 'LP-III(ML)', 'TE-LP3-ML', ['CYV'], 'CYV', 'B2', '408');
    addLab('TE Comp 3', 4, 'LP-IV(IR/CSDF)', 'TE-LP4-EL', ['GSP', 'SAS'], 'GSP/SAS', 'B3', '304');
    addTheory('TE Comp 3', 4, 7, 'DAA', 'TE-DAA', 'BKB', '305');

    // ─── FRIDAY (day = 5): Project Stage -I ──────────────────────────────────
    const ctAbbr = { 'TE Comp 1': 'NFS', 'TE Comp 2': 'CYV', 'TE Comp 3': 'AMC' };
    for (const div of ['TE Comp 1', 'TE Comp 2', 'TE Comp 3']) {
      for (const slotNo of [2, 3, 4, 5, 6]) {
        addSpecial(div, 5, slotNo, 'Project Stage -I', 'TE-PROJ-1', ctAbbr[div], 'PROJECT', 'Project Lab');
      }
    }

    // Clear and re-insert TE Sem 5 AY 2026-27 timetable slots cleanly
    await client.query(
      `DELETE FROM timetable_slots
       WHERE academic_year = '2026-27' AND semester = 5 AND division IN ('TE Comp 1', 'TE Comp 2', 'TE Comp 3')`
    );

    let inserted = 0;
    for (const s of slots) {
      const facIds = s.abbrs.map(a => facultyByAbbr.get(a)).filter(Boolean);
      const primaryFacId = facIds[0] || null;
      const subjectId = subjectByCode.get(s.subjCode) || null;

      await client.query(
        `INSERT INTO timetable_slots
           (academic_year, semester, division, day_of_week, slot_number, start_time, end_time,
            subject_id, subject_label, faculty_id, faculty_abbr, co_faculty_ids,
            session_type, lab_batch, room_no, effective_from, is_active)
         VALUES ('2026-27', 5, $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, '2026-10-05', TRUE)`,
        [
          s.division,
          s.day,
          s.slotNo,
          s.start,
          s.end,
          subjectId,
          s.label,
          primaryFacId,
          s.abbrText,
          facIds,
          s.type,
          s.batch,
          s.room,
        ]
      );
      inserted++;
    }

    await client.query('COMMIT');
    console.log(`[Seed TE Timetable] Inserted ${inserted} timetable slots for TE Comp 1/2/3 (Sem 5, AY 2026-27).`);
    return { inserted };
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[Seed TE Timetable] Failed:', err.message);
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { seedTETimetable };

if (require.main === module) {
  seedTETimetable()
    .then(() => process.exit(0))
    .catch(() => process.exit(1));
}
