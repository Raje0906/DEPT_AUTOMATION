const express = require('express');
const multer = require('multer');
const pool = require('../db/pool');
const { verifyToken, requireRole } = require('../middleware/auth');
const { z, validateBody, validateIntParam, pdfFileFilter } = require('../middleware/validate');
const { normalizeDivisionName } = require('../services/attendanceService');
const {
  verifyFacultyLabAccess,
  getFacultyLabBoard,
  saveBulkSubmissions,
  syncCalculatedTermWork,
  getStudentLabOverview,
  submitStudentLabPdf,
  reviewStudentSubmission,
  getAuthorizedSubmissionFile,
  createStarterTasks,
} = require('../services/labTrackerService');

const MAX_PDF_BYTES = 10 * 1024 * 1024; // 10 MB
const uploadPdf = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_PDF_BYTES },
  fileFilter: pdfFileFilter,
});

function handlePdfUploadMiddleware(req, res, next) {
  uploadPdf.single('file')(req, res, (err) => {
    if (!err) return next();
    if (err.code === 'LIMIT_FILE_SIZE') {
      return res.status(400).json({ error: 'PDF exceeds the 10 MB maximum file size.' });
    }
    return res.status(400).json({ error: err.message || 'Only PDF (.pdf) files up to 10 MB are allowed.' });
  });
}

const router = express.Router();
router.use(verifyToken);

const reviewSchema = z.object({
  status: z.enum(['CHECKED', 'RETURNED']),
  marks_obtained: z.coerce.number().min(0).max(100).optional().nullable(),
  remarks: z.string().max(255).optional().default(''),
});

const starterSchema = z.object({
  subject_id: z.coerce.number().int().positive(),
  division: z.string().trim().min(1).max(30),
  semester: z.coerce.number().int().min(1).max(8).default(5),
  academic_year: z.string().trim().min(4).max(20).default('2026-27'),
});

const configSchema = z.object({
  subject_id: z.coerce.number().int().positive(),
  division: z.string().trim().min(1).max(30),
  semester: z.coerce.number().int().min(1).max(8).default(5),
  academic_year: z.string().trim().min(4).max(20).default('2026-27'),
  attendance_weight: z.coerce.number().min(0).max(25),
  experiment_weight: z.coerce.number().min(0).max(50),
  assignment_weight: z.coerce.number().min(0).max(50),
  timely_weight: z.coerce.number().min(0).max(25),
});

const taskCreateSchema = z.object({
  subject_id: z.coerce.number().int().positive(),
  division: z.string().trim().min(1).max(30),
  semester: z.coerce.number().int().min(1).max(8).default(5),
  academic_year: z.string().trim().min(4).max(20).default('2026-27'),
  task_type: z.enum(['EXPERIMENT', 'ASSIGNMENT']).default('EXPERIMENT'),
  task_no: z.coerce.number().int().min(1).max(50).optional(),
  title: z.string().trim().min(2).max(255),
  description: z.string().max(1000).default(''),
  max_marks: z.coerce.number().min(1).max(100).default(10),
  b1_due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  b2_due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  b3_due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
});

const taskUpdateSchema = z.object({
  title: z.string().trim().min(2).max(255).optional(),
  description: z.string().max(1000).optional(),
  max_marks: z.coerce.number().min(1).max(100).optional(),
  b1_due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  b2_due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  b3_due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
});

const bulkSubmissionsSchema = z.object({
  subject_id: z.coerce.number().int().positive(),
  division: z.string().trim().min(1).max(30),
  items: z.array(z.object({
    task_id: z.coerce.number().int().positive(),
    student_id: z.coerce.number().int().positive(),
    status: z.enum(['PENDING', 'SUBMITTED', 'CHECKED']),
    submitted_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
    is_on_time: z.boolean().optional().nullable(),
    marks_obtained: z.coerce.number().min(0).max(100).optional().nullable(),
    remarks: z.string().max(255).optional().default(''),
  })).min(1).max(500),
});

const syncSchema = z.object({
  subject_id: z.coerce.number().int().positive(),
  division: z.string().trim().min(1).max(30),
  semester: z.coerce.number().int().min(1).max(8).default(5),
  academic_year: z.string().trim().min(4).max(20).default('2026-27'),
  batch: z.enum(['ALL', 'B1', 'B2', 'B3']).default('ALL'),
});

// GET /api/lab-tracker/subjects
router.get('/subjects', requireRole('faculty', 'hod'), async (req, res) => {
  try {
    const academicYear = req.query.academic_year || '2026-27';
    const semester = Number(req.query.semester || 5);
    const isHod = req.user.role === 'hod';

    let rows = [];
    if (isHod) {
      const r = await pool.query(
        `SELECT DISTINCT s.id AS subject_id, s.code, s.name, s.semester, s.max_tw, s.max_total,
                d.division
         FROM subjects s
         CROSS JOIN (SELECT DISTINCT division FROM students WHERE current_semester = $1) d
         WHERE s.semester = $1
           AND (s.subject_type = 'practical' OR s.has_practical = TRUE OR s.code ILIKE '%SEM%')
         ORDER BY s.code, d.division`,
        [semester]
      );
      rows = r.rows;
    } else {
      const r = await pool.query(
        `SELECT DISTINCT s.id AS subject_id, s.code, s.name, s.semester, s.max_tw, s.max_total,
                fsm.division
         FROM faculty_subject_map fsm
         JOIN subjects s ON s.id = fsm.subject_id
         WHERE fsm.faculty_id = $1 AND fsm.academic_year = $2 AND fsm.semester = $3
           AND (s.subject_type = 'practical' OR s.has_practical = TRUE OR s.code ILIKE '%SEM%')
         UNION
         SELECT DISTINCT s.id AS subject_id, s.code, s.name, s.semester, s.max_tw, s.max_total,
                ts.division
         FROM timetable_slots ts
         JOIN subjects s ON s.id = ts.subject_id
         WHERE (ts.faculty_id = $1 OR $1 = ANY(ts.co_faculty_ids))
           AND ts.academic_year = $2 AND ts.semester = $3 AND ts.is_active = TRUE
           AND (s.subject_type = 'practical' OR s.has_practical = TRUE OR s.code ILIKE '%SEM%')
         ORDER BY code, division`,
        [req.user.faculty_id, academicYear, semester]
      );
      rows = r.rows.map(item => ({ ...item, division: normalizeDivisionName(item.division) }));
    }

    // Deduplicate subject_id + normalized division
    const seen = new Set();
    const assignments = [];
    for (const row of rows) {
      const div = normalizeDivisionName(row.division);
      const key = `${row.subject_id}::${div}`;
      if (!seen.has(key)) {
        seen.add(key);
        assignments.push({ ...row, division: div });
      }
    }

    res.json({ semester, academic_year: academicYear, assignments });
  } catch (err) {
    console.error('[LabTracker] Subjects error:', err.message);
    res.status(500).json({ error: 'Failed to load practical assignments' });
  }
});

// GET /api/lab-tracker/board
router.get('/board', requireRole('faculty', 'hod'), async (req, res) => {
  try {
    const subjectId = Number(req.query.subject_id);
    const division = req.query.division;
    const semester = Number(req.query.semester || 5);
    const academicYear = req.query.academic_year || '2026-27';
    const batch = (req.query.batch || 'ALL').toUpperCase();

    if (!subjectId || !division) {
      return res.status(400).json({ error: 'subject_id and division are required' });
    }
    const allowed = await verifyFacultyLabAccess({
      facultyId: req.user.faculty_id,
      isHod: req.user.role === 'hod',
      subjectId,
      division,
    });
    if (!allowed) {
      return res.status(403).json({ error: 'You are not assigned to this practical subject/division' });
    }

    const board = await getFacultyLabBoard({ subjectId, division, semester, academicYear, batch });
    res.json(board);
  } catch (err) {
    console.error('[LabTracker] Board error:', err.message);
    res.status(err.status || 500).json({ error: err.message || 'Failed to load lab tracker board' });
  }
});

// PUT /api/lab-tracker/config
router.put('/config', requireRole('faculty', 'hod'), validateBody(configSchema), async (req, res) => {
  try {
    const { subject_id, division, semester, academic_year, attendance_weight, experiment_weight, assignment_weight, timely_weight } = req.body;
    const allowed = await verifyFacultyLabAccess({
      facultyId: req.user.faculty_id,
      isHod: req.user.role === 'hod',
      subjectId: subject_id,
      division,
    });
    if (!allowed) return res.status(403).json({ error: 'Access denied' });

    const subRes = await pool.query(`SELECT max_tw, code FROM subjects WHERE id = $1`, [subject_id]);
    if (subRes.rows.length === 0) return res.status(404).json({ error: 'Subject not found' });
    const maxLimit = Number(subRes.rows[0].max_tw) >= 50 || subRes.rows[0].code.includes('SEM') ? 50 : 25;
    const sum = attendance_weight + experiment_weight + assignment_weight + timely_weight;
    if (sum <= 0 || sum > maxLimit) {
      return res.status(400).json({ error: `Total TW weights (${sum}) must be between 1 and ${maxLimit}` });
    }

    const normDiv = normalizeDivisionName(division);
    const saved = await pool.query(
      `INSERT INTO lab_tw_configs
         (subject_id, division, semester, academic_year, attendance_weight, experiment_weight, assignment_weight, timely_weight, updated_by, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NOW())
       ON CONFLICT (subject_id, division, semester, academic_year)
       DO UPDATE SET
         attendance_weight = EXCLUDED.attendance_weight,
         experiment_weight = EXCLUDED.experiment_weight,
         assignment_weight = EXCLUDED.assignment_weight,
         timely_weight = EXCLUDED.timely_weight,
         updated_by = EXCLUDED.updated_by,
         updated_at = NOW()
       RETURNING *`,
      [subject_id, normDiv, semester, academic_year, attendance_weight, experiment_weight, assignment_weight, timely_weight, req.user.faculty_id]
    );
    res.json({ success: true, config: saved.rows[0] });
  } catch (err) {
    console.error('[LabTracker] Config save error:', err.message);
    res.status(500).json({ error: 'Failed to save TW weight configuration' });
  }
});

// POST /api/lab-tracker/tasks
router.post('/tasks', requireRole('faculty', 'hod'), validateBody(taskCreateSchema), async (req, res) => {
  try {
    const {
      subject_id, division, semester, academic_year,
      task_type, task_no, title, description, max_marks,
      b1_due_date, b2_due_date, b3_due_date,
    } = req.body;

    const allowed = await verifyFacultyLabAccess({
      facultyId: req.user.faculty_id,
      isHod: req.user.role === 'hod',
      subjectId: subject_id,
      division,
    });
    if (!allowed) return res.status(403).json({ error: 'Access denied' });

    const normDiv = normalizeDivisionName(division);
    let nextNo = task_no;
    if (!nextNo) {
      const maxRes = await pool.query(
        `SELECT COALESCE(MAX(task_no), 0)::int AS max_no
         FROM lab_tasks
         WHERE subject_id = $1 AND LOWER(TRIM(division)) = LOWER(TRIM($2))
           AND semester = $3 AND academic_year = $4 AND task_type = $5`,
        [subject_id, normDiv, semester, academic_year, task_type]
      );
      nextNo = maxRes.rows[0].max_no + 1;
    }

    const ins = await pool.query(
      `INSERT INTO lab_tasks
         (subject_id, division, semester, academic_year, task_type, task_no, title, description,
          max_marks, b1_due_date, b2_due_date, b3_due_date, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)
       ON CONFLICT (subject_id, division, semester, academic_year, task_type, task_no)
       DO UPDATE SET
         title = EXCLUDED.title,
         description = EXCLUDED.description,
         max_marks = EXCLUDED.max_marks,
         b1_due_date = EXCLUDED.b1_due_date,
         b2_due_date = EXCLUDED.b2_due_date,
         b3_due_date = EXCLUDED.b3_due_date
       RETURNING *`,
      [
        subject_id, normDiv, semester, academic_year, task_type, nextNo, title, description,
        max_marks, b1_due_date || null, b2_due_date || null, b3_due_date || null, req.user.faculty_id,
      ]
    );
    res.json({ success: true, task: ins.rows[0] });
  } catch (err) {
    console.error('[LabTracker] Create task error:', err.message);
    res.status(500).json({ error: 'Failed to save lab task' });
  }
});

// PUT /api/lab-tracker/tasks/:taskId
router.put('/tasks/:taskId', requireRole('faculty', 'hod'), validateIntParam('taskId'), validateBody(taskUpdateSchema), async (req, res) => {
  try {
    const taskRes = await pool.query(`SELECT * FROM lab_tasks WHERE id = $1`, [req.params.taskId]);
    if (taskRes.rows.length === 0) return res.status(404).json({ error: 'Task not found' });
    const existing = taskRes.rows[0];

    const allowed = await verifyFacultyLabAccess({
      facultyId: req.user.faculty_id,
      isHod: req.user.role === 'hod',
      subjectId: existing.subject_id,
      division: existing.division,
    });
    if (!allowed) return res.status(403).json({ error: 'Access denied' });

    const upd = await pool.query(
      `UPDATE lab_tasks
       SET title = COALESCE($2, title),
           description = COALESCE($3, description),
           max_marks = COALESCE($4, max_marks),
           b1_due_date = $5,
           b2_due_date = $6,
           b3_due_date = $7
       WHERE id = $1
       RETURNING *`,
      [
        existing.id,
        req.body.title ?? null,
        req.body.description ?? null,
        req.body.max_marks ?? null,
        req.body.b1_due_date !== undefined ? req.body.b1_due_date : existing.b1_due_date,
        req.body.b2_due_date !== undefined ? req.body.b2_due_date : existing.b2_due_date,
        req.body.b3_due_date !== undefined ? req.body.b3_due_date : existing.b3_due_date,
      ]
    );
    res.json({ success: true, task: upd.rows[0] });
  } catch (err) {
    console.error('[LabTracker] Update task error:', err.message);
    res.status(500).json({ error: 'Failed to update task' });
  }
});

// DELETE /api/lab-tracker/tasks/:taskId
router.delete('/tasks/:taskId', requireRole('faculty', 'hod'), validateIntParam('taskId'), async (req, res) => {
  try {
    const taskRes = await pool.query(`SELECT * FROM lab_tasks WHERE id = $1`, [req.params.taskId]);
    if (taskRes.rows.length === 0) return res.status(404).json({ error: 'Task not found' });
    const existing = taskRes.rows[0];

    const allowed = await verifyFacultyLabAccess({
      facultyId: req.user.faculty_id,
      isHod: req.user.role === 'hod',
      subjectId: existing.subject_id,
      division: existing.division,
    });
    if (!allowed) return res.status(403).json({ error: 'Access denied' });

    await pool.query(`DELETE FROM lab_tasks WHERE id = $1`, [existing.id]);
    res.json({ success: true });
  } catch (err) {
    console.error('[LabTracker] Delete task error:', err.message);
    res.status(500).json({ error: 'Failed to delete task' });
  }
});

// POST /api/lab-tracker/submissions/bulk
router.post('/submissions/bulk', requireRole('faculty', 'hod'), validateBody(bulkSubmissionsSchema), async (req, res) => {
  try {
    const { subject_id, division, items } = req.body;
    const allowed = await verifyFacultyLabAccess({
      facultyId: req.user.faculty_id,
      isHod: req.user.role === 'hod',
      subjectId: subject_id,
      division,
    });
    if (!allowed) return res.status(403).json({ error: 'Access denied' });

    const saved = await saveBulkSubmissions({ items, facultyId: req.user.faculty_id });
    res.json({ success: true, count: saved.length, submissions: saved });
  } catch (err) {
    console.error('[LabTracker] Bulk submissions error:', err.message);
    res.status(500).json({ error: 'Failed to save lab submissions' });
  }
});

// POST /api/lab-tracker/sync-term-work
router.post('/sync-term-work', requireRole('faculty', 'hod'), validateBody(syncSchema), async (req, res) => {
  try {
    const { subject_id, division, semester, academic_year, batch } = req.body;
    const allowed = await verifyFacultyLabAccess({
      facultyId: req.user.faculty_id,
      isHod: req.user.role === 'hod',
      subjectId: subject_id,
      division,
    });
    if (!allowed) return res.status(403).json({ error: 'Access denied' });

    const result = await syncCalculatedTermWork({
      subjectId: subject_id,
      division,
      semester,
      academicYear: academic_year,
      batch,
      facultyId: req.user.faculty_id,
    });
    res.json({ success: true, ...result });
  } catch (err) {
    console.error('[LabTracker] Sync TW error:', err.message);
    res.status(500).json({ error: 'Failed to sync Term Work marks' });
  }
});

// GET /api/lab-tracker/student/overview
router.get('/student/overview', requireRole('student'), async (req, res) => {
  try {
    const semester = req.query.semester ? Number(req.query.semester) : 5;
    const academicYear = req.query.academic_year || '2026-27';
    const data = await getStudentLabOverview({
      userId: req.user.id,
      semester,
      academicYear,
    });
    if (!data) return res.status(404).json({ error: 'Student profile not found' });
    res.json(data);
  } catch (err) {
    console.error('[LabTracker] Student overview error:', err.message);
    res.status(500).json({ error: 'Failed to load lab & term-work overview' });
  }
});

// POST /api/lab-tracker/student/tasks/:taskId/submit (PDF <= 10MB + Handwritten check)
router.post('/student/tasks/:taskId/submit', requireRole('student'), validateIntParam('taskId'), handlePdfUploadMiddleware, async (req, res) => {
  try {
    if (!req.file) {
      return res.status(400).json({ error: 'Please select a handwritten PDF file (.pdf, max 10 MB).' });
    }
    const submissionUrl = String(req.body?.submission_url || '').trim().slice(0, 500);
    const studentNote = String(req.body?.student_note || '').trim().slice(0, 1000);
    const saved = await submitStudentLabPdf({
      userId: req.user.id,
      taskId: req.params.taskId,
      file: req.file,
      submissionUrl,
      studentNote,
    });
    res.json({ success: true, submission: saved });
  } catch (err) {
    console.error('[LabTracker] Student upload error:', err.message);
    res.status(err.status || 500).json({ error: err.message || 'Failed to upload PDF submission' });
  }
});

// GET /api/lab-tracker/submissions/:submissionId/file
router.get('/submissions/:submissionId/file', validateIntParam('submissionId'), async (req, res) => {
  try {
    const fileObj = await getAuthorizedSubmissionFile({
      submissionId: req.params.submissionId,
      user: req.user,
    });
    const safeName = String(fileObj.fileName || 'submission.pdf').replace(/["\\\r\n]/g, '_');
    res.setHeader('Content-Type', fileObj.fileMime || 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="${safeName}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    res.send(fileObj.fileData);
  } catch (err) {
    console.error('[LabTracker] File fetch error:', err.message);
    res.status(err.status || 500).json({ error: err.message || 'Could not load uploaded file' });
  }
});

// POST /api/lab-tracker/submissions/:submissionId/review
router.post('/submissions/:submissionId/review', requireRole('faculty', 'hod'), validateIntParam('submissionId'), validateBody(reviewSchema), async (req, res) => {
  try {
    const updated = await reviewStudentSubmission({
      submissionId: req.params.submissionId,
      facultyId: req.user.faculty_id,
      isHod: req.user.role === 'hod',
      status: req.body.status,
      marksObtained: req.body.marks_obtained ?? null,
      remarks: req.body.remarks || '',
    });
    res.json({ success: true, submission: updated });
  } catch (err) {
    console.error('[LabTracker] Review error:', err.message);
    res.status(err.status || 500).json({ error: err.message || 'Failed to review submission' });
  }
});

// POST /api/lab-tracker/starter-tasks
router.post('/starter-tasks', requireRole('faculty', 'hod'), validateBody(starterSchema), async (req, res) => {
  try {
    const { subject_id, division, semester, academic_year } = req.body;
    const allowed = await verifyFacultyLabAccess({
      facultyId: req.user.faculty_id,
      isHod: req.user.role === 'hod',
      subjectId: subject_id,
      division,
    });
    if (!allowed) return res.status(403).json({ error: 'Access denied' });

    const out = await createStarterTasks({
      subjectId: subject_id,
      division,
      semester,
      academicYear: academic_year,
      facultyId: req.user.faculty_id,
    });
    res.json({ success: true, ...out });
  } catch (err) {
    console.error('[LabTracker] Starter tasks error:', err.message);
    res.status(err.status || 500).json({ error: err.message || 'Failed to create starter tasks' });
  }
});

module.exports = router;
