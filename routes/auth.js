const express = require('express');
const bcrypt = require('../services/passwordHash');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const rateLimit = require('express-rate-limit');
const pool = require('../db/pool');

const router = express.Router();

// ─── Rate Limiters & Lockout Protection ──────────────────────────────────────
const loginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 15,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many login attempts. Please try again after 15 minutes.' },
});

const sensitiveAuthLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'Too many requests. Please try again later.' },
});

const failedAttempts = new Map();
const MAX_FAILED_ATTEMPTS = 5;
const LOCKOUT_MS = 15 * 60 * 1000;
const MAX_FAILED_MAP = 5000;

function pruneFailedAttempts(now = Date.now()) {
  for (const [k, v] of failedAttempts.entries()) {
    if (v?.lockedUntil && now >= v.lockedUntil) {
      failedAttempts.delete(k);
    }
  }
  while (failedAttempts.size >= MAX_FAILED_MAP) {
    const oldest = failedAttempts.keys().next().value;
    if (oldest === undefined) break;
    failedAttempts.delete(oldest);
  }
}

function checkAccountLockout(key) {
  const entry = failedAttempts.get(key);
  if (!entry) return false;
  if (entry.lockedUntil && Date.now() < entry.lockedUntil) return true;
  if (entry.lockedUntil && Date.now() >= entry.lockedUntil) {
    failedAttempts.delete(key);
  }
  return false;
}

function recordFailedAttempt(key) {
  if (failedAttempts.size >= MAX_FAILED_MAP) {
    pruneFailedAttempts();
  }
  const entry = failedAttempts.get(key) || { count: 0, lockedUntil: null };
  entry.count += 1;
  if (entry.count >= MAX_FAILED_ATTEMPTS) {
    entry.lockedUntil = Date.now() + LOCKOUT_MS;
  }
  failedAttempts.set(key, entry);
}

function escapeHtml(str) {
  return String(str || '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

// ─── POST /api/auth/login ─────────────────────────────────────────────────────
router.post('/login', loginLimiter, async (req, res) => {
  try {
    const { identifier, password } = req.body || {};
    if (typeof identifier !== 'string' || typeof password !== 'string' || !identifier.trim() || !password) {
      return res.status(400).json({ error: 'Email/ID and password are required' });
    }
    if (identifier.length > 200 || password.length > 200) {
      return res.status(400).json({ error: 'Input exceeds maximum length' });
    }

    const trimmed = identifier.trim();
    const lower = trimmed.toLowerCase();
    const cleanId = lower.replace(/\s+/g, '');
    const lockKey = `${req.ip}:${cleanId}`;
    if (checkAccountLockout(lockKey)) {
      return res.status(429).json({ error: 'Account temporarily locked due to repeated failed attempts. Try again in 15 minutes.' });
    }
    const userPrefix = cleanId.includes('@') ? cleanId.split('@')[0] : cleanId;

    // 1. Try to find by email first (case-insensitive), prefix, or HOD/Coordinator aliases
    let userResult = await pool.query(
      `SELECT u.id, u.name, u.role, u.email, u.password_hash, u.department, u.is_active
       FROM users u 
       WHERE LOWER(TRIM(u.email)) = $1
          OR LOWER(TRIM(u.email)) = $2 || '@meswadiacoe.edu'
          OR LOWER(TRIM(u.email)) = $2 || '@mescoepune.org'
          OR ($1 = 'hod@meswadiacoe.edu' AND u.role = 'hod')
          OR ($1 = 'faculty@meswadiacoe.edu' AND u.email = 'skw@meswadiacoe.edu')
          OR ($1 = 'student@meswadiacoe.edu' AND u.id = (SELECT user_id FROM students WHERE enrollment_no = 'F23112050' LIMIT 1))
          OR ($1 = 'shobha.raskar@meswadiacoe.edu' AND u.email = 'ssr@meswadiacoe.edu')`,
      [lower, userPrefix]
    );

    // 2. If not found by email, try student roll_no / enrollment_no (PRN) / roll aliases
    if (userResult.rows.length === 0) {
      const rollMatch = cleanId.match(/^(?:ce6a)?0*(\d+)$/i) || userPrefix.match(/^(?:ce6a)?0*(\d+)$/i);
      const parsedRoll = rollMatch ? String(parseInt(rollMatch[1], 10)) : null;

      userResult = await pool.query(
        `SELECT u.id, u.name, u.role, u.email, u.password_hash, u.department, u.is_active
         FROM users u
         JOIN students s ON s.user_id = u.id
         WHERE LOWER(TRIM(s.roll_no)) = $1 
            OR LOWER(TRIM(s.enrollment_no)) = $1
            OR LOWER(TRIM(COALESCE(s.university_prn, ''))) = $1
            OR LOWER(TRIM(s.enrollment_no)) = $2
            OR LOWER(TRIM(COALESCE(s.university_prn, ''))) = $2
            OR LOWER(TRIM(s.roll_no)) = $2
            OR ($1 IN ('student', 'studentdemo') AND s.enrollment_no = 'F23112050')
            OR ($3::text IS NOT NULL AND (
                s.roll_no = $3 
                OR s.roll_no = LPAD($3, 3, '0') 
                OR LOWER(TRIM(s.roll_no)) = 'ce6a' || LPAD($3, 3, '0')
                OR LOWER(TRIM(s.roll_no)) = 'ce6a' || $3
            ))
         ORDER BY
           CASE WHEN s.division ~* 'Comp' THEN 0 ELSE 1 END,
           CASE WHEN s.enrollment_no ~* '^F' THEN 0 ELSE 1 END,
           u.id DESC`,
        [cleanId, userPrefix, parsedRoll]
      );
    }

    // 3. Try faculty employee_id (case-insensitive) or role aliases (hod, coordinator, faculty)
    if (userResult.rows.length === 0) {
      userResult = await pool.query(
        `SELECT u.id, u.name, u.role, u.email, u.password_hash, u.department, u.is_active
         FROM users u
         JOIN faculty f ON f.user_id = u.id
         WHERE LOWER(TRIM(f.employee_id)) = $1 
            OR LOWER(TRIM(f.employee_id)) = $2
            OR ($1 = 'hod' AND u.role = 'hod')
            OR ($1 IN ('faculty', 'guide', 'teacher', 'facultydemo') AND u.email = 'skw@meswadiacoe.edu')
            OR ($1 = 'coordinator' AND f.is_seminar_coordinator = TRUE)
            OR ($1 IN ('project_coordinator', 'be_coordinator') AND f.is_project_coordinator = TRUE)`,
        [cleanId, userPrefix]
      );
    }

    // 4. Try matching faculty by name substring (e.g. "wagh", "pole", "raskar")
    if (userResult.rows.length === 0 && cleanId.length >= 3) {
      userResult = await pool.query(
        `SELECT u.id, u.name, u.role, u.email, u.password_hash, u.department, u.is_active
         FROM users u
         JOIN faculty f ON f.user_id = u.id
         WHERE LOWER(REPLACE(u.name, ' ', '')) LIKE '%' || $1 || '%'
         ORDER BY u.id
         LIMIT 1`,
        [cleanId]
      );
    }

    if (userResult.rows.length === 0) {
      recordFailedAttempt(`${req.ip}:${cleanId}`);
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    let user = null;
    for (const candidate of userResult.rows) {
      if (!candidate.is_active) continue;
      const passwordMatch = await bcrypt.compare(password, candidate.password_hash);
      if (passwordMatch) {
        user = candidate;
        break;
      }
    }

    if (!user) {
      recordFailedAttempt(`${req.ip}:${cleanId}`);
      return res.status(401).json({ error: 'Invalid credentials' });
    }
    failedAttempts.delete(`${req.ip}:${cleanId}`);

    // Fetch role-specific data for the token
    let roleData = {};
    if (user.role === 'student') {
      const s = await pool.query(
        `SELECT id AS student_id, roll_no, enrollment_no,
                COALESCE(NULLIF(university_prn, ''), CASE WHEN enrollment_no ~ '^7[0-9A-Za-z]+$' THEN UPPER(TRIM(enrollment_no)) ELSE NULL END) AS university_prn,
                batch, current_semester, division
         FROM students WHERE user_id = $1`,
        [user.id]
      );
      roleData = s.rows[0] || {};
      if (!roleData.enrollment_no) {
        const prnMatch = user.email ? user.email.match(/^([a-z]\d{8})/i) : null;
        if (prnMatch) {
          roleData.enrollment_no = prnMatch[1].toUpperCase();
        }
      }
    } else if (user.role === 'faculty' || user.role === 'hod') {
      const f = await pool.query(
        `SELECT f.id AS faculty_id, f.employee_id, f.designation, f.is_seminar_coordinator, f.is_project_coordinator, f.is_club_coordinator, f.is_exam_coordinator,
                (SELECT COUNT(*) > 0 FROM coordinator_assignments ca WHERE ca.faculty_id = f.id AND ca.role_type = 'BE_PROJECT_COORDINATOR' AND ca.is_active = TRUE) as is_be_proj_coord,
                (SELECT COUNT(*) > 0 FROM coordinator_assignments ca WHERE ca.faculty_id = f.id AND ca.role_type = 'CLUB_HEAD_COORDINATOR' AND ca.is_active = TRUE) as is_club_coord,
                (SELECT COUNT(*) > 0 FROM coordinator_assignments ca WHERE ca.faculty_id = f.id AND ca.role_type = 'EXAM_COORDINATOR' AND ca.is_active = TRUE) as is_exam_coord,
                (SELECT COUNT(*) FROM clubs c WHERE c.faculty_coordinator_id = f.id) as assigned_clubs_count,
                (SELECT json_agg(json_build_object('id', c.id, 'name', c.name, 'code', c.code, 'category', c.category)) FROM clubs c WHERE c.faculty_coordinator_id = f.id) as assigned_clubs
         FROM faculty f WHERE f.user_id = $1`,
        [user.id]
      );
      roleData = f.rows[0] || {};
      if (roleData.is_be_proj_coord) {
        roleData.is_project_coordinator = true;
      }
      if (roleData.is_club_coord) {
        roleData.is_club_coordinator = true;
      }
      if (roleData.is_exam_coord) {
        roleData.is_exam_coordinator = true;
      }
      roleData.assigned_clubs_count = parseInt(roleData.assigned_clubs_count, 10) || 0;
      roleData.assigned_clubs = roleData.assigned_clubs || [];
      roleData.is_assigned_club_faculty = roleData.assigned_clubs_count > 0;

      if (roleData.faculty_id) {
        const ct = await pool.query(
          `SELECT DISTINCT class_name, academic_year FROM class_teachers WHERE faculty_id = $1`,
          [roleData.faculty_id]
        );
        roleData.class_teacher_classes = ct.rows.map(r => r.class_name);
        roleData.is_class_teacher = (user.role === 'hod') || (ct.rows.length > 0);
      } else if (user.role === 'hod') {
        roleData.is_class_teacher = true;
        roleData.class_teacher_classes = ['TE Comp 1', 'TE Comp 2', 'TE Comp 3'];
      }
    }

    const payload = {
      id: user.id,
      name: user.name,
      role: user.role,
      dept: user.department,
      email: user.email,
      ...roleData,
    };

    const token = jwt.sign(payload, process.env.JWT_SECRET, {
      expiresIn: '15m',
    });


    res.json({
      token,
      user: {
        id: user.id,
        name: user.name,
        role: user.role,
        department: user.department,
        email: user.email,
        ...roleData,
      },
    });
  } catch (err) {
    console.error('[Auth] Login error:', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ─── POST /api/auth/forgot-password ───────────────────────────────────────────
router.post('/forgot-password', sensitiveAuthLimiter, async (req, res) => {
  try {
    const { email } = req.body || {};
    if (typeof email !== 'string' || !email.trim() || email.length > 200) {
      return res.status(400).json({ error: 'Valid email is required' });
    }

    const userResult = await pool.query(
      `SELECT id, name, email FROM users WHERE email = $1 AND is_active = TRUE`,
      [email.toLowerCase().trim()]
    );

    // Always respond with success to prevent email enumeration
    res.json({ message: 'If that email exists, a reset link has been sent.' });

    if (userResult.rows.length === 0) return;

    const user = userResult.rows[0];
    const resetToken = crypto.randomBytes(32).toString('hex');
    const tokenHash = crypto.createHash('sha256').update(resetToken).digest('hex');
    const expiresAt = new Date(Date.now() + 60 * 60 * 1000); // 1 hour

    await pool.query(
      `INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES ($1, $2, $3)`,
      [user.id, tokenHash, expiresAt]
    );


    // Email sending (only if SMTP is configured)
    if (process.env.SMTP_USER) {
      const nodemailer = require('nodemailer');
      const transporter = nodemailer.createTransport({
        host: process.env.SMTP_HOST,
        port: parseInt(process.env.SMTP_PORT, 10),
        auth: { user: process.env.SMTP_USER, pass: process.env.SMTP_PASS },
      });
      const resetUrl = `${process.env.CLIENT_URL}/reset-password?token=${resetToken}&id=${user.id}`;
      await transporter.sendMail({
        from: `"GP College Result System" <${process.env.SMTP_USER}>`,
        to: user.email,
        subject: 'Password Reset — GP College Result System',
        html: `<p>Hi ${escapeHtml(user.name)},</p>
               <p>Click the link below to reset your password. This link expires in 1 hour.</p>
               <p><a href="${resetUrl}">${resetUrl}</a></p>
               <p>If you did not request this, ignore this email.</p>`,
      });
    } else if (process.env.NODE_ENV !== 'production') {
      console.log(`[Auth] Password reset token generated for ${user.email}`);
    }
  } catch (err) {
    console.error('[Auth] Forgot password error:', err.message);
  }
});

// ─── POST /api/auth/reset-password ────────────────────────────────────────────
router.post('/reset-password', sensitiveAuthLimiter, async (req, res) => {
  try {
    const { userId, token, newPassword } = req.body || {};
    const parsedUserId = parseInt(userId, 10);
    if (!parsedUserId || parsedUserId <= 0 || typeof token !== 'string' || typeof newPassword !== 'string') {
      return res.status(400).json({ error: 'Missing or invalid required fields' });
    }
    if (newPassword.length < 8 || newPassword.length > 200) {
      return res.status(400).json({ error: 'Password must be between 8 and 200 characters' });
    }

    const tokenHash = crypto.createHash('sha256').update(token).digest('hex');
    const tokenResult = await pool.query(
      `SELECT id FROM password_reset_tokens
       WHERE user_id = $1 AND token_hash = $2 AND used = FALSE AND expires_at > NOW()`,
      [parsedUserId, tokenHash]
    );

    if (tokenResult.rows.length === 0) {
      return res.status(400).json({ error: 'Invalid or expired reset link' });
    }

    const passwordHash = await bcrypt.hash(newPassword, 10);
    await pool.query(`UPDATE users SET password_hash = $1 WHERE id = $2`, [passwordHash, parsedUserId]);
    await pool.query(
      `UPDATE password_reset_tokens SET used = TRUE WHERE id = $1`,
      [tokenResult.rows[0].id]
    );


    res.json({ message: 'Password reset successful. You can now log in.' });
  } catch (err) {
    console.error('[Auth] Reset password error:', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ─── GET /api/auth/me ─────────────────────────────────────────────────────────
const { verifyToken } = require('../middleware/auth');
router.get('/me', verifyToken, async (req, res) => {
  try {
    const userResult = await pool.query(
      `SELECT id, name, role, email, department FROM users WHERE id = $1`,
      [req.user.id]
    );
    if (userResult.rows.length === 0) return res.status(404).json({ error: 'User not found' });
    const user = userResult.rows[0];
    let extra = {};
    if (user.role === 'faculty' || user.role === 'hod') {
      const f = await pool.query(
        `SELECT f.id AS faculty_id, f.employee_id, f.designation, f.is_seminar_coordinator, f.is_project_coordinator, f.is_club_coordinator, f.is_exam_coordinator,
                (SELECT COUNT(*) > 0 FROM coordinator_assignments ca WHERE ca.faculty_id = f.id AND ca.role_type = 'BE_PROJECT_COORDINATOR' AND ca.is_active = TRUE) as is_be_proj_coord,
                (SELECT COUNT(*) > 0 FROM coordinator_assignments ca WHERE ca.faculty_id = f.id AND ca.role_type = 'CLUB_HEAD_COORDINATOR' AND ca.is_active = TRUE) as is_club_coord,
                (SELECT COUNT(*) > 0 FROM coordinator_assignments ca WHERE ca.faculty_id = f.id AND ca.role_type = 'EXAM_COORDINATOR' AND ca.is_active = TRUE) as is_exam_coord,
                (SELECT COUNT(*) FROM clubs c WHERE c.faculty_coordinator_id = f.id) as assigned_clubs_count,
                (SELECT json_agg(json_build_object('id', c.id, 'name', c.name, 'code', c.code, 'category', c.category)) FROM clubs c WHERE c.faculty_coordinator_id = f.id) as assigned_clubs
         FROM faculty f WHERE f.user_id = $1`,
        [user.id]
      );
      extra = f.rows[0] || {};
      if (extra.is_be_proj_coord) {
        extra.is_project_coordinator = true;
      }
      if (extra.is_club_coord) {
        extra.is_club_coordinator = true;
      }
      if (extra.is_exam_coord) {
        extra.is_exam_coordinator = true;
      }
      extra.assigned_clubs_count = parseInt(extra.assigned_clubs_count, 10) || 0;
      extra.assigned_clubs = extra.assigned_clubs || [];
      extra.is_assigned_club_faculty = extra.assigned_clubs_count > 0;

      if (extra.faculty_id) {
        const ct = await pool.query(
          `SELECT DISTINCT class_name, academic_year FROM class_teachers WHERE faculty_id = $1`,
          [extra.faculty_id]
        );
        extra.class_teacher_classes = ct.rows.map(r => r.class_name);
        extra.is_class_teacher = (user.role === 'hod') || (ct.rows.length > 0);
      } else if (user.role === 'hod') {
        extra.is_class_teacher = true;
        extra.class_teacher_classes = ['TE Comp 1', 'TE Comp 2', 'TE Comp 3'];
      }
    } else if (user.role === 'student') {
      const s = await pool.query(
        `SELECT id AS student_id, roll_no, enrollment_no,
                COALESCE(NULLIF(university_prn, ''), CASE WHEN enrollment_no ~ '^7[0-9A-Za-z]+$' THEN UPPER(TRIM(enrollment_no)) ELSE NULL END) AS university_prn,
                batch, current_semester, division
         FROM students WHERE user_id = $1`,
        [user.id]
      );
      extra = s.rows[0] || {};
    }
    res.json({ user: { ...user, ...extra } });
  } catch (err) {
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ─── POST /api/auth/refresh ──────────────────────────────────────────────────
// Extends sliding session while user is actively working in the portal
router.post('/refresh', verifyToken, async (req, res) => {
  try {
    const userRes = await pool.query(
      `SELECT id, is_active FROM users WHERE id = $1`,
      [req.user.id]
    );
    if (userRes.rows.length === 0 || !userRes.rows[0].is_active) {
      return res.status(401).json({ error: 'Account is inactive or no longer exists' });
    }
    const { iat, exp, nbf, jti, ...claims } = req.user;
    const token = jwt.sign(claims, process.env.JWT_SECRET, {
      expiresIn: '15m',
    });
    res.json({ token });
  } catch (err) {
    console.error('[Auth] Token refresh error:', err.message);
    res.status(500).json({ error: 'Internal server error' });
  }
});

// ─── POST /api/auth/register-student ─────────────────────────────────────────
router.post('/register-student', sensitiveAuthLimiter, async (req, res) => {
  const client = await pool.connect();
  try {
    const {
      name,
      email,
      password,
      roll_no,
      enrollment_no,
      current_semester,
      batch,
      division,
      class_year,
    } = req.body;

    // Validation
    if (!name || !email || !password || !roll_no || !enrollment_no || !current_semester || !batch || !division) {
      return res.status(400).json({ error: 'All fields are required.' });
    }

    if (password.length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters long.' });
    }

    const cleanEmail = email.trim().toLowerCase();
    const cleanRoll = roll_no.trim().toUpperCase();
    const cleanEnroll = enrollment_no.trim().toUpperCase();
    const cleanClassYear = (class_year || 'TE').trim().toUpperCase();
    const semesterInt = parseInt(current_semester, 10);

    if (isNaN(semesterInt) || semesterInt < 1 || semesterInt > 8) {
      return res.status(400).json({ error: 'Semester must be a number between 1 and 8.' });
    }

    // Check duplicate email
    const emailCheck = await client.query('SELECT id FROM users WHERE LOWER(email) = $1', [cleanEmail]);
    if (emailCheck.rows.length > 0) {
      return res.status(400).json({ error: 'An account with this email already exists.' });
    }

    // 1. Check duplicate PRN / Enrollment Number globally across the institution
    const prnCheck = await client.query(
      'SELECT id FROM students WHERE LOWER(TRIM(enrollment_no)) = $1',
      [cleanEnroll.toLowerCase()]
    );
    if (prnCheck.rows.length > 0) {
      return res.status(400).json({ error: 'A student with this PRN / Enrollment Number is already registered.' });
    }

    // 2. Normalize class division (e.g. 'SE' + 'Comp 2' -> 'SE Comp 2')
    const cleanDivision = division.trim();
    const normalizedDivision = cleanDivision.toUpperCase().startsWith(cleanClassYear)
      ? cleanDivision
      : `${cleanClassYear} ${cleanDivision}`;

    // 3. Check duplicate roll_no ONLY within the SAME class / division
    // (A student can have the same roll number in a different class, but not within the same class)
    const rollCheck = await client.query(
      `SELECT id, roll_no, division, class_year, current_semester 
       FROM students 
       WHERE LOWER(TRIM(roll_no)) = $1
         AND (
           LOWER(TRIM(division)) = $2
           OR LOWER(TRIM(division)) = $3
           OR (
             (LOWER(TRIM(class_year)) = $4 OR current_semester = $5)
             AND (
               LOWER(TRIM(division)) LIKE '%' || $6 || '%'
               OR $2 LIKE '%' || LOWER(TRIM(division)) || '%'
             )
           )
         )`,
      [
        cleanRoll.toLowerCase(),
        normalizedDivision.toLowerCase(),
        cleanDivision.toLowerCase(),
        cleanClassYear.toLowerCase(),
        semesterInt,
        cleanDivision.replace(/^(SE|TE|BE)\s*/i, '').trim().toLowerCase()
      ]
    );

    if (rollCheck.rows.length > 0) {
      return res.status(400).json({
        error: `A student with Roll Number ${cleanRoll} is already registered in class ${normalizedDivision}.`
      });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const department = 'Computer Engineering';

    await client.query('BEGIN');

    const userRes = await client.query(
      `INSERT INTO users (name, role, email, password_hash, department)
       VALUES ($1, 'student', $2, $3, $4)
       RETURNING id`,
      [name.trim(), cleanEmail, passwordHash, department]
    );

    const userId = userRes.rows[0].id;

    await client.query(
      `INSERT INTO students (user_id, roll_no, enrollment_no, batch, current_semester, division, class_year)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [userId, cleanRoll, cleanEnroll, batch.trim(), semesterInt, normalizedDivision, cleanClassYear]
    );

    await client.query('COMMIT');


    res.status(201).json({
      message: 'Student registered successfully. You can now log in.',
      email: cleanEmail,
      roll_no: cleanRoll,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[Auth] Student registration error:', err);
    res.status(500).json({ error: 'Internal server error during registration.' });
  } finally {
    client.release();
  }
});

// ─── POST /api/auth/register-faculty ─────────────────────────────────────────
router.post('/register-faculty', sensitiveAuthLimiter, async (req, res) => {
  const client = await pool.connect();
  try {
    const {
      name,
      email,
      employee_id,
      designation,
      password,
      passcode,
    } = req.body || {};

    if (!name || !email || !employee_id || !designation || !password || !passcode) {
      return res.status(400).json({ error: 'All fields are required.' });
    }

    const validPasscode = process.env.FACULTY_SECRET_KEY;
    if (!validPasscode) {
      return res.status(503).json({ error: 'Faculty self-registration is disabled until FACULTY_SECRET_KEY is configured.' });
    }
    if (typeof passcode !== 'string' || passcode.trim() !== validPasscode.trim()) {
      return res.status(403).json({ error: 'Invalid Department Staff Passcode. Access denied.' });
    }

    if (password.length < 8) {
      return res.status(400).json({ error: 'Password must be at least 8 characters long.' });
    }

    const cleanEmail = email.trim().toLowerCase();
    const cleanEmpId = employee_id.trim().toUpperCase();

    // Check duplicate email
    const emailCheck = await client.query('SELECT id FROM users WHERE LOWER(email) = $1', [cleanEmail]);
    if (emailCheck.rows.length > 0) {
      return res.status(400).json({ error: 'An account with this email already exists.' });
    }

    // Check duplicate employee_id
    const empCheck = await client.query('SELECT id FROM faculty WHERE LOWER(employee_id) = $1', [cleanEmpId.toLowerCase()]);
    if (empCheck.rows.length > 0) {
      return res.status(400).json({ error: 'A faculty member with this Employee ID is already registered.' });
    }

    const passwordHash = await bcrypt.hash(password, 10);
    const department = 'Computer Engineering';

    await client.query('BEGIN');

    const userRes = await client.query(
      `INSERT INTO users (name, role, email, password_hash, department)
       VALUES ($1, 'faculty', $2, $3, $4)
       RETURNING id`,
      [name.trim(), cleanEmail, passwordHash, department]
    );

    const userId = userRes.rows[0].id;

    await client.query(
      `INSERT INTO faculty (user_id, department, designation, employee_id)
       VALUES ($1, $2, $3, $4)`,
      [userId, department, designation.trim(), cleanEmpId]
    );

    await client.query('COMMIT');


    res.status(201).json({
      message: 'Faculty registered successfully. You can now log in.',
      email: cleanEmail,
      employee_id: cleanEmpId,
    });
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[Auth] Faculty registration error:', err);
    res.status(500).json({ error: 'Internal server error during registration.' });
  } finally {
    client.release();
  }
});

module.exports = router;

