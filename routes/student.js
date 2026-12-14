const express = require('express');
const pool = require('../db/pool');
const { verifyToken, requireRole } = require('../middleware/auth');
const { computeSGPA, computeCGPA, computeSubjectRollup } = require('../services/gradeCalculator');
const ttlCache = require('../services/ttlCache');

const STUDENT_PUBLISHED_TTL_MS = 10 * 60 * 1000;
const STUDENT_DRAFT_TTL_MS = 60 * 1000;

const router = express.Router();
router.use(verifyToken, requireRole('student'));

// Helper: get student record from user_id
async function getStudent(userId) {
  const res = await pool.query(
    `SELECT s.id, s.roll_no, s.enrollment_no,
            COALESCE(NULLIF(s.university_prn, ''), CASE WHEN s.enrollment_no ~ '^7[0-9A-Za-z]+$' THEN UPPER(TRIM(s.enrollment_no)) ELSE NULL END) AS university_prn,
            s.batch, s.current_semester, s.division, u.name, u.department
     FROM students s JOIN users u ON u.id = s.user_id WHERE s.user_id = $1`,
    [userId]
  );
  return res.rows[0] || null;
}

// ─── GET /api/student/profile ─────────────────────────────────────────────────
router.get('/profile', async (req, res) => {
  try {
    const student = await getStudent(req.user.id);
    if (!student) return res.status(404).json({ error: 'Student record not found' });
    res.json({ student });
  } catch (err) {
    console.error('[Student] Profile error:', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ─── GET /api/student/results/:semester ───────────────────────────────────────
router.get('/results/:semester', async (req, res) => {
  try {
    const student = await getStudent(req.user.id);
    if (!student) return res.status(404).json({ error: 'Student record not found' });

    const semester = parseInt(req.params.semester, 10);
    if (isNaN(semester) || semester < 1 || semester > 8) {
      return res.status(400).json({ error: 'Invalid semester' });
    }

    const cacheKey = `student:results:${req.user.id}:${semester}`;
    const payload = await ttlCache.getOrSet(cacheKey, STUDENT_DRAFT_TTL_MS, async () => {
      const examTypesRes = await pool.query(`SELECT * FROM exam_types ORDER BY display_order`);
      const examTypes = examTypesRes.rows;

      if (semester !== 5) {
        const subRes = await pool.query(
          `SELECT id, name, code, semester, credits, max_cie, max_practical, max_end_sem, max_tw, max_pr, max_oral, max_total, has_practical, subject_type 
           FROM subjects WHERE semester = $1 ORDER BY code`,
          [semester]
        );
        const subjectsWithZero = subRes.rows.map(s => ({
          subject_id: s.id,
          subjectId: s.id,
          subject_name: s.name,
          subjectName: s.name,
          subject_code: s.code,
          subjectCode: s.code,
          credits: s.credits,
          max_marks: s.max_total || 100,
          grade: '—',
          grade_points: 0,
          total: 0,
          percentage: 0,
          is_backlog: false,
          status: 'pending',
          result: 'PENDING'
        }));

        const totalCreds = subRes.rows.reduce((sum, s) => sum + Number(s.credits), 0) || 22;

        return {
          student,
          semester,
          academicYear: '2026-27',
          examTypes,
          subjects: subjectsWithZero,
          termWorkDetails: {},
          sgpa: 0,
          totalCredits: totalCreds,
          earnedCredits: 0,
          published: false,
          isOtherSemester: true,
          message: 'No marks data entered yet (all marks are 0 / pending).'
        };
      }

      const [pubCheck, marksResult, twRes] = await Promise.all([
        pool.query(
          `SELECT status FROM result_publish_status 
           WHERE semester = 5 AND academic_year = '2026-27' 
             AND (division = $1 OR division = REPLACE($1, ' Comp ', ' ') OR REPLACE(division, ' Comp ', ' ') = $1)`,
          [student.division]
        ),
        pool.query(
          `SELECT sem.id, sem.marks_obtained, sem.is_absent, sem.status,
                  et.id AS exam_type_id, et.code AS exam_code, et.name AS exam_name,
                  et.category AS exam_category, et.has_result_impact, et.default_max_marks,
                  s.id AS subject_id, s.name AS subject_name, s.code AS subject_code,
                  s.credits, s.subject_type, s.has_practical, s.max_cie, s.max_end_sem,
                  s.max_practical, s.max_tw, s.max_pr, s.max_oral, s.max_total
           FROM student_exam_marks sem
           JOIN subjects s ON s.id = sem.subject_id
           JOIN exam_types et ON et.id = sem.exam_type_id
           WHERE sem.student_id = $1 AND sem.semester = 5 AND sem.academic_year = '2026-27'
           ORDER BY s.code, et.display_order`,
          [student.id]
        ),
        pool.query(
          `SELECT tw.*, s.code AS subject_code, s.name AS subject_name
           FROM student_term_work_details tw
           JOIN subjects s ON s.id = tw.subject_id
           WHERE tw.student_id = $1 AND tw.semester = 5 AND tw.academic_year = '2026-27'`,
          [student.id]
        ),
      ]);

      const isPublished = pubCheck.rows.length > 0 && pubCheck.rows.some(r => r.status === 'published');
      const termWorkDetails = {};
      for (const tw of twRes.rows) {
        termWorkDetails[tw.subject_id] = tw;
      }

      const subjectMap = {};
      for (const row of marksResult.rows) {
        if (!subjectMap[row.subject_id]) {
          subjectMap[row.subject_id] = {
            subject: {
              id: row.subject_id,
              name: row.subject_name,
              code: row.subject_code,
              credits: row.credits,
              subject_type: row.subject_type,
              has_practical: row.has_practical,
              max_cie: row.max_cie,
              max_end_sem: row.max_end_sem,
              max_practical: row.max_practical,
              max_tw: row.max_tw,
              max_pr: row.max_pr,
              max_oral: row.max_oral,
              max_total: row.max_total
            },
            examRows: []
          };
        }
        subjectMap[row.subject_id].examRows.push(row);
      }

      const rolledUpSubjects = Object.values(subjectMap).map(({ subject, examRows }) => {
        const rollup = computeSubjectRollup(subject, examRows);
        rollup.termWorkDetail = termWorkDetails[subject.id] || null;
        return rollup;
      });

      const totalCredits = rolledUpSubjects.reduce((sum, s) => sum + (Number(s.credits) || 0), 0);
      const sgpa = isPublished ? computeSGPA(rolledUpSubjects) : null;
      const earnedCredits = rolledUpSubjects.reduce((sum, s) => sum + (Number(s.earned_credits) || 0), 0);

      return {
        student,
        semester,
        academicYear: '2026-27',
        examTypes,
        subjects: rolledUpSubjects,
        termWorkDetails,
        sgpa,
        totalCredits,
        earnedCredits: isPublished ? earnedCredits : 0,
        published: isPublished,
        isOtherSemester: false,
      };
    });

    res.json(payload);
  } catch (err) {
    console.error('[Student] Results error:', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ─── GET /api/student/results ─────────────────────────────────────────────────
// Consolidated all-semester results + CGPA
router.get('/results', async (req, res) => {
  try {
    const student = await getStudent(req.user.id);
    if (!student) return res.status(404).json({ error: 'Student record not found' });

    const payload = await ttlCache.getOrSet(`student:all-results:${req.user.id}`, STUDENT_PUBLISHED_TTL_MS, async () => {
      const [pubCheck, marksResult] = await Promise.all([
        pool.query(
          `SELECT status FROM result_publish_status 
           WHERE semester = 5 AND academic_year = '2026-27' 
             AND (division = $1 OR division = REPLACE($1, ' Comp ', ' ') OR REPLACE(division, ' Comp ', ' ') = $1)`,
          [student.division]
        ),
        pool.query(
          `SELECT sem.id, sem.marks_obtained, sem.is_absent, sem.status,
                  et.id AS exam_type_id, et.code AS exam_code, et.name AS exam_name,
                  s.id AS subject_id, s.name AS subject_name, s.code AS subject_code,
                  s.credits, s.subject_type, s.has_practical, s.max_cie, s.max_end_sem,
                  s.max_practical, s.max_tw, s.max_pr, s.max_oral, s.max_total
           FROM student_exam_marks sem
           JOIN subjects s ON s.id = sem.subject_id
           JOIN exam_types et ON et.id = sem.exam_type_id
           WHERE sem.student_id = $1 AND sem.semester = 5 AND sem.academic_year = '2026-27'
           ORDER BY s.code, et.display_order`,
          [student.id]
        ),
      ]);
      const isPublished = pubCheck.rows.length > 0 && pubCheck.rows.some(r => r.status === 'published');

      const subjectMap = {};
      for (const row of marksResult.rows) {
        if (!subjectMap[row.subject_id]) {
          subjectMap[row.subject_id] = {
            subject: {
              id: row.subject_id,
              name: row.subject_name,
              code: row.subject_code,
              credits: row.credits,
              subject_type: row.subject_type,
              has_practical: row.has_practical,
              max_cie: row.max_cie,
              max_end_sem: row.max_end_sem,
              max_practical: row.max_practical,
              max_tw: row.max_tw,
              max_pr: row.max_pr,
              max_oral: row.max_oral,
              max_total: row.max_total
            },
            examRows: []
          };
        }
        subjectMap[row.subject_id].examRows.push(row);
      }

      const sem5Subjects = Object.values(subjectMap).map(({ subject, examRows }) => computeSubjectRollup(subject, examRows));
      const sem5Credits = sem5Subjects.reduce((sum, s) => sum + (Number(s.credits) || 0), 0);
      const sem5SGPA = isPublished ? computeSGPA(sem5Subjects) : 0;

      const semesters = [];
      for (let s = 1; s <= 8; s++) {
        if (s === 5) {
          semesters.push({
            semester: 5,
            academic_year: '2026-27',
            subjects: sem5Subjects,
            sgpa: sem5SGPA,
            totalCredits: sem5Credits,
            published: isPublished
          });
        } else {
          semesters.push({
            semester: s,
            academic_year: '2026-27',
            subjects: [],
            sgpa: 0,
            totalCredits: 21,
            earnedCredits: 0,
            published: false,
            message: 'No data entered yet'
          });
        }
      }

      const cgpa = isPublished ? sem5SGPA : 0;
      const backlogs = sem5Subjects.filter(s => s.isBacklog);

      return { student, semesters, cgpa, backlogs };
    });

    res.json(payload);
  } catch (err) {
    console.error('[Student] Consolidated results error:', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ─── GET /api/student/notifications ───────────────────────────────────────────
router.get('/notifications', async (req, res) => {
  try {
    const student = await getStudent(req.user.id);
    if (!student) return res.status(404).json({ error: 'Student record not found' });

    const notifications = await ttlCache.getOrSet(
      `student:notif:${req.user.id}`,
      2 * 60 * 1000,
      async () => {
        const list = [];
        const pubResult = await pool.query(
          `SELECT rps.semester, rps.academic_year, rps.published_at
           FROM result_publish_status rps
           WHERE rps.department = $1 
             AND (rps.division = $2 OR rps.division = REPLACE($2, ' Comp ', ' ') OR REPLACE(rps.division, ' Comp ', ' ') = $2)
             AND rps.status = 'published'
           ORDER BY rps.published_at DESC LIMIT 3`,
          [student.department, student.division]
        );
        for (const pub of pubResult.rows) {
          list.push({
            type: 'result_published',
            message: `Semester ${pub.semester} results (${pub.academic_year}) have been published.`,
            date: pub.published_at,
          });
        }
        return list;
      }
    );

    res.json({ notifications });
  } catch (err) {
    console.error('[Student] Notifications error:', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

module.exports = router;
