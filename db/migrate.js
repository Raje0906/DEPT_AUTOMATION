const pool = require('../db/pool');

async function runMigrations() {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');

    // Enable extensions
    await client.query(`CREATE EXTENSION IF NOT EXISTS "pgcrypto"`);

    // ─── USERS ────────────────────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS users (
        id          SERIAL PRIMARY KEY,
        name        VARCHAR(150) NOT NULL,
        role        VARCHAR(20)  NOT NULL CHECK (role IN ('student','faculty','hod')),
        email       VARCHAR(200) UNIQUE NOT NULL,
        password_hash TEXT       NOT NULL,
        department  VARCHAR(100) NOT NULL,
        is_active   BOOLEAN DEFAULT TRUE,
        created_at  TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    // ─── STUDENTS ─────────────────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS students (
        id                SERIAL PRIMARY KEY,
        user_id           INTEGER UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        roll_no           VARCHAR(20)  NOT NULL,
        enrollment_no     VARCHAR(30)  UNIQUE NOT NULL,
        batch             VARCHAR(20)  NOT NULL,
        current_semester  INTEGER      NOT NULL CHECK (current_semester BETWEEN 1 AND 8),
        division          VARCHAR(30)  NOT NULL
      )
    `);

    // ─── FACULTY ──────────────────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS faculty (
        id            SERIAL PRIMARY KEY,
        user_id       INTEGER UNIQUE NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        department    VARCHAR(100) NOT NULL,
        designation   VARCHAR(100) NOT NULL,
        employee_id   VARCHAR(30)  UNIQUE NOT NULL
      )
    `);

    // ─── SUBJECTS ─────────────────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS subjects (
        id              SERIAL PRIMARY KEY,
        name            VARCHAR(200) NOT NULL,
        code            VARCHAR(20)  UNIQUE NOT NULL,
        semester        INTEGER      NOT NULL CHECK (semester BETWEEN 1 AND 8),
        credits         INTEGER      NOT NULL,
        department      VARCHAR(100) NOT NULL,
        max_cie         INTEGER      NOT NULL DEFAULT 30,
        max_practical   INTEGER      NOT NULL DEFAULT 25,
        max_end_sem     INTEGER      NOT NULL DEFAULT 70,
        has_practical   BOOLEAN      DEFAULT TRUE,
        subject_type    VARCHAR(20)  NOT NULL DEFAULT 'theory' CHECK (subject_type IN ('theory','practical','theory_practical'))
      )
    `);

    // ─── FACULTY SUBJECT MAP ───────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS faculty_subject_map (
        id              SERIAL PRIMARY KEY,
        faculty_id      INTEGER NOT NULL REFERENCES faculty(id) ON DELETE CASCADE,
        subject_id      INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
        semester        INTEGER NOT NULL,
        academic_year   VARCHAR(20) NOT NULL,
        division        VARCHAR(30) NOT NULL,
        UNIQUE(faculty_id, subject_id, semester, academic_year, division)
      )
    `);

    // ─── CLASS TEACHERS ───────────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS class_teachers (
        id            SERIAL PRIMARY KEY,
        faculty_id    INTEGER NOT NULL REFERENCES faculty(id) ON DELETE CASCADE,
        class_name    VARCHAR(30) NOT NULL,
        academic_year VARCHAR(20) NOT NULL,
        assigned_at   TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(class_name, academic_year)
      )
    `);

    // ─── MARKS ────────────────────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS marks (
        id                SERIAL PRIMARY KEY,
        student_id        INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
        subject_id        INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
        semester          INTEGER NOT NULL,
        academic_year     VARCHAR(20) NOT NULL,
        cie_marks         NUMERIC(5,2),
        practical_marks   NUMERIC(5,2),
        end_sem_marks     NUMERIC(5,2),
        total             NUMERIC(6,2),
        grade             VARCHAR(5),
        grade_points      NUMERIC(4,2),
        is_backlog        BOOLEAN DEFAULT FALSE,
        attempt_number    INTEGER DEFAULT 1,
        entered_by        INTEGER REFERENCES faculty(id),
        status            VARCHAR(20) NOT NULL DEFAULT 'draft'
                          CHECK (status IN ('draft','submitted','approved','published')),
        last_modified_at  TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(student_id, subject_id, semester, academic_year, attempt_number)
      )
    `);

    // ─── AUDIT LOG (DROPPED) ──────────────────────────────────────────────────
    await client.query(`DROP TABLE IF EXISTS audit_log CASCADE;`);

    // ─── REVALUATION REQUESTS (DROPPED) ───────────────────────────────────────
    await client.query(`DROP TABLE IF EXISTS revaluation_requests CASCADE;`);

    // ─── RESULT PUBLISH STATUS ────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS result_publish_status (
        id            SERIAL PRIMARY KEY,
        semester      INTEGER NOT NULL,
        academic_year VARCHAR(20) NOT NULL,
        department    VARCHAR(100) NOT NULL,
        division      VARCHAR(30) NOT NULL,
        status        VARCHAR(20) NOT NULL DEFAULT 'open'
                      CHECK (status IN ('open','locked','published')),
        published_by  INTEGER REFERENCES users(id),
        published_at  TIMESTAMPTZ,
        UNIQUE(semester, academic_year, department, division)
      )
    `);

    // ─── PASSWORD RESET TOKENS ────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS password_reset_tokens (
        id          SERIAL PRIMARY KEY,
        user_id     INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_hash  TEXT    NOT NULL,
        expires_at  TIMESTAMPTZ NOT NULL,
        used        BOOLEAN DEFAULT FALSE,
        created_at  TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    // ─── PROJECT GROUPS ───────────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS project_groups (
        id            SERIAL PRIMARY KEY,
        group_code    VARCHAR(50) UNIQUE NOT NULL,
        academic_year VARCHAR(20) NOT NULL,
        batch         VARCHAR(20) NOT NULL,
        title         TEXT NOT NULL,
        title_2       TEXT,
        title_3       TEXT,
        domain        VARCHAR(150) NOT NULL,
        abstract      TEXT,
        status        VARCHAR(30) NOT NULL DEFAULT 'DRAFT'
                      CHECK (status IN ('DRAFT','PENDING_GUIDE_APPROVAL','ACTIVE','COMPLETED','WITHDRAWN')),
        guide_id      INTEGER REFERENCES faculty(id) ON DELETE SET NULL,
        created_by    INTEGER NOT NULL REFERENCES users(id),
        created_at    TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    // ─── PROJECT GROUP MEMBERS ────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS project_group_members (
        id           SERIAL PRIMARY KEY,
        group_id     INTEGER NOT NULL REFERENCES project_groups(id) ON DELETE CASCADE,
        student_id   INTEGER REFERENCES students(id) ON DELETE CASCADE,
        roll_no      VARCHAR(50) NOT NULL,
        student_name VARCHAR(150),
        email        VARCHAR(200),
        mobile_no    VARCHAR(30),
        division     VARCHAR(30),
        is_leader    BOOLEAN DEFAULT FALSE
      )
    `);

    // Alter queries for existing database tables upgrade
    await client.query(`ALTER TABLE project_groups ADD COLUMN IF NOT EXISTS title_2 TEXT`);
    await client.query(`ALTER TABLE project_groups ADD COLUMN IF NOT EXISTS title_3 TEXT`);
    await client.query(`ALTER TABLE project_group_members ALTER COLUMN student_id DROP NOT NULL`);
    await client.query(`ALTER TABLE project_group_members ADD COLUMN IF NOT EXISTS student_name VARCHAR(150)`);
    await client.query(`ALTER TABLE project_group_members ADD COLUMN IF NOT EXISTS email VARCHAR(200)`);
    await client.query(`ALTER TABLE project_group_members ADD COLUMN IF NOT EXISTS mobile_no VARCHAR(30)`);
    await client.query(`ALTER TABLE project_group_members ADD COLUMN IF NOT EXISTS division VARCHAR(30)`);
    await client.query(`ALTER TABLE students ADD COLUMN IF NOT EXISTS class_year VARCHAR(10) DEFAULT 'TE'`);

    // BE Project Coordinator Governance & HOD Confirmation fields
    await client.query(`ALTER TABLE faculty ADD COLUMN IF NOT EXISTS is_project_coordinator BOOLEAN DEFAULT FALSE`);
    await client.query(`ALTER TABLE faculty ADD COLUMN IF NOT EXISTS is_club_coordinator BOOLEAN DEFAULT FALSE`);
    await client.query(`ALTER TABLE project_groups ADD COLUMN IF NOT EXISTS proposed_guide_id INTEGER REFERENCES faculty(id) ON DELETE SET NULL`);
    await client.query(`ALTER TABLE project_groups ADD COLUMN IF NOT EXISTS guide_approval_status VARCHAR(30) DEFAULT 'NONE'`);
    await client.query(`ALTER TABLE project_groups ADD COLUMN IF NOT EXISTS guide_requested_by INTEGER REFERENCES users(id)`);
    await client.query(`ALTER TABLE project_groups ADD COLUMN IF NOT EXISTS guide_decided_at TIMESTAMPTZ`);
    await client.query(`ALTER TABLE project_score_releases ADD COLUMN IF NOT EXISTS status VARCHAR(30) DEFAULT 'APPROVED'`);
    await client.query(`ALTER TABLE project_score_releases ADD COLUMN IF NOT EXISTS requested_by INTEGER REFERENCES users(id)`);
    await client.query(`ALTER TABLE project_score_releases ADD COLUMN IF NOT EXISTS approved_by INTEGER REFERENCES users(id)`);
    await client.query(`ALTER TABLE project_score_releases ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ`);

    // Clean up any pending HOD approvals to ensure immediate activation for BE coordinator
    await client.query(`
      UPDATE project_groups
      SET guide_id = COALESCE(guide_id, proposed_guide_id),
          guide_approval_status = 'APPROVED',
          status = 'ACTIVE',
          guide_decided_at = COALESCE(guide_decided_at, NOW())
      WHERE guide_approval_status = 'PENDING_HOD_APPROVAL' AND proposed_guide_id IS NOT NULL
    `);
    await client.query(`
      UPDATE project_score_releases
      SET status = 'APPROVED',
          approved_at = COALESCE(approved_at, NOW())
      WHERE status = 'PENDING_HOD_APPROVAL'
    `);

    // ─── PROJECT GUIDE REQUESTS ───────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS project_guide_requests (
        id                 SERIAL PRIMARY KEY,
        group_id           INTEGER NOT NULL REFERENCES project_groups(id) ON DELETE CASCADE,
        requested_guide_id INTEGER NOT NULL REFERENCES faculty(id) ON DELETE CASCADE,
        status             VARCHAR(20) NOT NULL DEFAULT 'PENDING'
                           CHECK (status IN ('PENDING','APPROVED','REJECTED')),
        requested_at       TIMESTAMPTZ DEFAULT NOW(),
        decided_at         TIMESTAMPTZ,
        decided_by         INTEGER REFERENCES users(id),
        remarks            TEXT
      )
    `);

    // ─── PROJECT EVALUATION STAGES ────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS project_evaluation_stages (
        id                  SERIAL PRIMARY KEY,
        name                VARCHAR(100) NOT NULL,
        academic_year       VARCHAR(20) NOT NULL,
        sequence_order      INTEGER NOT NULL,
        scheduled_date_from DATE,
        scheduled_date_to   DATE,
        max_marks_total     NUMERIC(5,2) NOT NULL DEFAULT 100,
        aggregation_rule   VARCHAR(20) NOT NULL DEFAULT 'AVERAGE'
                           CHECK (aggregation_rule IN ('AVERAGE','SUM','MAX')),
        is_active           BOOLEAN DEFAULT TRUE
      )
    `);

    // ─── PROJECT STAGE CRITERIA ───────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS project_stage_criteria (
        id            SERIAL PRIMARY KEY,
        stage_id      INTEGER NOT NULL REFERENCES project_evaluation_stages(id) ON DELETE CASCADE,
        name          VARCHAR(150) NOT NULL,
        max_marks     NUMERIC(5,2) NOT NULL,
        weight        NUMERIC(5,2) DEFAULT 1.0,
        display_order INTEGER NOT NULL DEFAULT 1
      )
    `);

    // ─── PROJECT PANEL ASSIGNMENTS ────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS project_panel_assignments (
        id              SERIAL PRIMARY KEY,
        stage_id        INTEGER NOT NULL REFERENCES project_evaluation_stages(id) ON DELETE CASCADE,
        group_id        INTEGER NOT NULL REFERENCES project_groups(id) ON DELETE CASCADE,
        panel_member_id INTEGER NOT NULL REFERENCES faculty(id) ON DELETE CASCADE,
        assigned_by     INTEGER REFERENCES users(id),
        assigned_at     TIMESTAMPTZ DEFAULT NOW(),
        status          VARCHAR(20) NOT NULL DEFAULT 'ASSIGNED'
                        CHECK (status IN ('ASSIGNED','COMPLETED','REASSIGNED'))
      )
    `);

    // ─── PROJECT EVALUATIONS ──────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS project_evaluations (
        id                  SERIAL PRIMARY KEY,
        panel_assignment_id INTEGER UNIQUE NOT NULL REFERENCES project_panel_assignments(id) ON DELETE CASCADE,
        status              VARCHAR(20) NOT NULL DEFAULT 'DRAFT'
                            CHECK (status IN ('DRAFT','SUBMITTED','LOCKED')),
        submitted_at        TIMESTAMPTZ,
        overall_remarks     TEXT,
        is_unlocked         BOOLEAN DEFAULT FALSE,
        unlocked_by         INTEGER REFERENCES users(id),
        unlocked_at         TIMESTAMPTZ,
        unlock_reason       TEXT
      )
    `);

    // ─── PROJECT EVALUATION SCORES ────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS project_evaluation_scores (
        id            SERIAL PRIMARY KEY,
        evaluation_id INTEGER NOT NULL REFERENCES project_evaluations(id) ON DELETE CASCADE,
        criterion_id  INTEGER NOT NULL REFERENCES project_stage_criteria(id) ON DELETE CASCADE,
        marks_awarded NUMERIC(5,2) NOT NULL,
        remark        TEXT,
        UNIQUE(evaluation_id, criterion_id)
      )
    `);

    // ─── PROJECT REGISTRATION SETTINGS ───────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS project_registration_settings (
        academic_year        VARCHAR(20) PRIMARY KEY,
        is_registration_open BOOLEAN DEFAULT TRUE,
        due_date             TIMESTAMPTZ,
        updated_by           INTEGER REFERENCES users(id),
        updated_at           TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    // ─── PROJECT SCORE RELEASES ───────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS project_score_releases (
        id          SERIAL PRIMARY KEY,
        stage_id    INTEGER NOT NULL REFERENCES project_evaluation_stages(id) ON DELETE CASCADE,
        group_id    INTEGER REFERENCES project_groups(id) ON DELETE CASCADE,
        released_by INTEGER NOT NULL REFERENCES users(id),
        released_at TIMESTAMPTZ DEFAULT NOW()
      )
    `);

    // ─── INDEXES ──────────────────────────────────────────────────────────────
    await client.query(`CREATE INDEX IF NOT EXISTS idx_marks_student ON marks(student_id)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_marks_subject ON marks(subject_id)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_marks_status  ON marks(status)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_proj_group_code ON project_groups(group_code)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_proj_group_guide ON project_groups(guide_id)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_proj_panel_group ON project_panel_assignments(group_id, stage_id)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_proj_panel_member ON project_panel_assignments(panel_member_id)`);

    // ─── SEMINAR TOOL — Faculty coordinator flag ───────────────────────────────
    await client.query(`ALTER TABLE faculty ADD COLUMN IF NOT EXISTS is_seminar_coordinator BOOLEAN DEFAULT FALSE`);

    // ─── SEMINAR SESSIONS ─────────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS seminar_sessions (
        id            SERIAL PRIMARY KEY,
        name          VARCHAR(150) NOT NULL,
        academic_year VARCHAR(20)  NOT NULL,
        batch         VARCHAR(20)  NOT NULL,
        status        VARCHAR(20)  NOT NULL DEFAULT 'SETUP'
                      CHECK (status IN ('SETUP','UPLOAD','VALIDATION','ASSIGNMENT','PUBLISHED')),
        created_by    INTEGER NOT NULL REFERENCES users(id),
        created_at    TIMESTAMPTZ DEFAULT NOW(),
        published_at  TIMESTAMPTZ,
        published_by  INTEGER REFERENCES users(id)
      )
    `);

    // ─── SEMINAR UPLOADS ──────────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS seminar_uploads (
        id                SERIAL PRIMARY KEY,
        session_id        INTEGER NOT NULL REFERENCES seminar_sessions(id) ON DELETE CASCADE,
        original_filename VARCHAR(255) NOT NULL,
        file_data         BYTEA NOT NULL,
        uploaded_by       INTEGER NOT NULL REFERENCES users(id),
        uploaded_at       TIMESTAMPTZ DEFAULT NOW(),
        parse_status      VARCHAR(20) NOT NULL DEFAULT 'PENDING'
                          CHECK (parse_status IN ('PENDING','PARSED','ERROR')),
        parse_result      JSONB,
        parse_error       TEXT
      )
    `);

    // ─── SEMINAR GROUPS ───────────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS seminar_groups (
        id               SERIAL PRIMARY KEY,
        session_id       INTEGER NOT NULL REFERENCES seminar_sessions(id) ON DELETE CASCADE,
        group_no         INTEGER NOT NULL,
        domain           VARCHAR(300) NOT NULL,
        guide_id         INTEGER REFERENCES faculty(id) ON DELETE SET NULL,
        source_row_index INTEGER,
        created_at       TIMESTAMPTZ DEFAULT NOW(),
        updated_at       TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(session_id, group_no)
      )
    `);

    // ─── SEMINAR GROUP MEMBERS ────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS seminar_group_members (
        id           SERIAL PRIMARY KEY,
        group_id     INTEGER NOT NULL REFERENCES seminar_groups(id) ON DELETE CASCADE,
        member_index INTEGER NOT NULL CHECK (member_index BETWEEN 1 AND 4),
        student_name VARCHAR(200) NOT NULL,
        prn          VARCHAR(60)  NOT NULL,
        division     VARCHAR(20),
        mobile       VARCHAR(30),
        email        VARCHAR(200),
        topic1       TEXT,
        topic2       TEXT,
        topic3       TEXT,
        is_leader    BOOLEAN DEFAULT FALSE
      )
    `);

    // ─── SEMINAR GUIDES ───────────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS seminar_guides (
        id            SERIAL PRIMARY KEY,
        session_id    INTEGER NOT NULL REFERENCES seminar_sessions(id) ON DELETE CASCADE,
        faculty_id    INTEGER NOT NULL REFERENCES faculty(id) ON DELETE CASCADE,
        quota         INTEGER NOT NULL DEFAULT 4,
        display_order INTEGER NOT NULL DEFAULT 1,
        UNIQUE(session_id, faculty_id)
      )
    `);

    // ─── SEMINAR VALIDATION OVERRIDES ─────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS seminar_issue_overrides (
        id           SERIAL PRIMARY KEY,
        session_id   INTEGER NOT NULL REFERENCES seminar_sessions(id) ON DELETE CASCADE,
        issue_key    VARCHAR(200) NOT NULL,
        acknowledged_by INTEGER NOT NULL REFERENCES users(id),
        note         TEXT,
        created_at   TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(session_id, issue_key)
      )
    `);

    // ─── SEMINAR INDEXES ──────────────────────────────────────────────────────
    await client.query(`CREATE INDEX IF NOT EXISTS idx_sem_session_status ON seminar_sessions(status)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_sem_group_session  ON seminar_groups(session_id)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_sem_group_guide    ON seminar_groups(guide_id)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_sem_member_group   ON seminar_group_members(group_id)`);
    await client.query(`CREATE INDEX IF NOT EXISTS idx_sem_member_prn     ON seminar_group_members(prn)`);
    // ─── SEMINAR GUIDES & GROUPS ENHANCEMENTS (Direct guide names) ───────────
    await client.query(`
      ALTER TABLE seminar_guides ALTER COLUMN faculty_id DROP NOT NULL;
      ALTER TABLE seminar_guides ADD COLUMN IF NOT EXISTS guide_name VARCHAR(200);
      ALTER TABLE seminar_guides ADD COLUMN IF NOT EXISTS designation VARCHAR(100);
      ALTER TABLE seminar_guides DROP CONSTRAINT IF EXISTS seminar_guides_session_id_faculty_id_key;

      ALTER TABLE seminar_groups ADD COLUMN IF NOT EXISTS guide_name VARCHAR(200);
      ALTER TABLE seminar_groups ADD COLUMN IF NOT EXISTS seminar_guide_id INTEGER REFERENCES seminar_guides(id) ON DELETE SET NULL;
      ALTER TABLE seminar_guides ADD COLUMN IF NOT EXISTS expertise_tags TEXT[] DEFAULT '{}';
      ALTER TABLE seminar_guides ADD COLUMN IF NOT EXISTS is_active BOOLEAN DEFAULT TRUE;
      CREATE INDEX IF NOT EXISTS idx_sem_group_sem_guide ON seminar_groups(seminar_guide_id);

      ALTER TABLE seminar_group_members DROP CONSTRAINT IF EXISTS seminar_group_members_member_index_check;
      ALTER TABLE seminar_group_members ADD CONSTRAINT seminar_group_members_member_index_check CHECK (member_index >= 1 AND member_index <= 6);

      CREATE TABLE IF NOT EXISTS seminar_mapping_templates (
        id SERIAL PRIMARY KEY,
        name VARCHAR(200) NOT NULL,
        template_key VARCHAR(255) UNIQUE,
        mapping JSONB NOT NULL,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_sem_map_tmpl_key ON seminar_mapping_templates(template_key);
    `);

    // ─── SEMINAR V2 ENHANCEMENTS (Student Direct Registration & Locking) ─────
    await client.query(`
      ALTER TABLE seminar_sessions ADD COLUMN IF NOT EXISTS is_locked BOOLEAN DEFAULT FALSE;
      ALTER TABLE seminar_sessions ADD COLUMN IF NOT EXISTS locked_at TIMESTAMPTZ;
      ALTER TABLE seminar_sessions ADD COLUMN IF NOT EXISTS locked_by INTEGER REFERENCES users(id);
      ALTER TABLE seminar_sessions DROP CONSTRAINT IF EXISTS seminar_sessions_status_check;
      ALTER TABLE seminar_sessions ADD CONSTRAINT seminar_sessions_status_check
        CHECK (status IN ('SETUP','UPLOAD','VALIDATION','ASSIGNMENT','PUBLISHED','REGISTRATION_OPEN','LOCKED','DRAFT'));

      ALTER TABLE seminar_groups ADD COLUMN IF NOT EXISTS leader_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
      ALTER TABLE seminar_groups ADD COLUMN IF NOT EXISTS leader_prn VARCHAR(60);
      ALTER TABLE seminar_groups ADD COLUMN IF NOT EXISTS domain_raw TEXT;
      ALTER TABLE seminar_groups ADD COLUMN IF NOT EXISTS allow_edit BOOLEAN DEFAULT FALSE;
      ALTER TABLE seminar_groups ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ DEFAULT NOW();

      ALTER TABLE seminar_guides ADD COLUMN IF NOT EXISTS initials VARCHAR(20);

      ALTER TABLE seminar_group_members ADD COLUMN IF NOT EXISTS topic1_domain TEXT;
      ALTER TABLE seminar_group_members ADD COLUMN IF NOT EXISTS topic2_domain TEXT;
      ALTER TABLE seminar_group_members ADD COLUMN IF NOT EXISTS topic3_domain TEXT;

      CREATE INDEX IF NOT EXISTS idx_sem_groups_leader ON seminar_groups(leader_user_id);
      CREATE INDEX IF NOT EXISTS idx_sem_groups_session_leader ON seminar_groups(session_id, leader_user_id);
      CREATE INDEX IF NOT EXISTS idx_sem_member_email ON seminar_group_members(email);
    `);

    // ─── SEMINAR V3 ENHANCEMENTS (HOD Approval & State Machine) ──────────────
    await client.query(`
      ALTER TABLE seminar_groups ADD COLUMN IF NOT EXISTS status VARCHAR(30) NOT NULL DEFAULT 'PENDING_GUIDE_ASSIGNMENT'
        CHECK (status IN ('PENDING_GUIDE_ASSIGNMENT','AWAITING_HOD_APPROVAL','APPROVED'));
      ALTER TABLE seminar_groups ADD COLUMN IF NOT EXISTS assigned_by INTEGER REFERENCES users(id);
      ALTER TABLE seminar_groups ADD COLUMN IF NOT EXISTS assigned_at TIMESTAMPTZ;
      ALTER TABLE seminar_groups ADD COLUMN IF NOT EXISTS approved_by INTEGER REFERENCES users(id);
      ALTER TABLE seminar_groups ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;
      ALTER TABLE seminar_groups ADD COLUMN IF NOT EXISTS hod_remarks TEXT;
    `);

    // ─── SEMINAR GROUP REGISTRATIONS ──────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS registrations (
        id            SERIAL PRIMARY KEY,
        group_id      INTEGER NOT NULL REFERENCES seminar_groups(id) ON DELETE CASCADE,
        seminar_id    INTEGER NOT NULL REFERENCES seminar_sessions(id) ON DELETE CASCADE,
        registered_by INTEGER NOT NULL REFERENCES users(id),
        registered_at TIMESTAMPTZ DEFAULT NOW(),
        status        VARCHAR(30) NOT NULL DEFAULT 'REGISTERED' CHECK (status IN ('REGISTERED', 'CANCELLED', 'PENDING')),
        CONSTRAINT uq_group_seminar_registration UNIQUE (group_id, seminar_id)
      );

      CREATE INDEX IF NOT EXISTS idx_registrations_group_id ON registrations(group_id);
      CREATE INDEX IF NOT EXISTS idx_registrations_seminar_id ON registrations(seminar_id);
      CREATE INDEX IF NOT EXISTS idx_registrations_registered_by ON registrations(registered_by);
      CREATE UNIQUE INDEX IF NOT EXISTS uq_registrations_group_id ON registrations(group_id);

      -- Backfill existing seminar_groups into registrations if not already present
      INSERT INTO registrations (group_id, seminar_id, registered_by, registered_at, status)
      SELECT sg.id, sg.session_id, COALESCE(sg.leader_user_id, ss.created_by), COALESCE(sg.submitted_at, sg.created_at, NOW()), 'REGISTERED'
      FROM seminar_groups sg
      JOIN seminar_sessions ss ON sg.session_id = ss.id
      WHERE sg.leader_user_id IS NOT NULL OR ss.created_by IS NOT NULL
      ON CONFLICT (group_id, seminar_id) DO NOTHING;

      -- Enable Row Level Security (RLS) on registrations
      ALTER TABLE registrations ENABLE ROW LEVEL SECURITY;

      DROP POLICY IF EXISTS "Allow group members and faculty to view registrations" ON registrations;
      CREATE POLICY "Allow group members and faculty to view registrations"
      ON registrations
      FOR SELECT
      USING (
        registered_by = (NULLIF(current_setting('app.current_user_id', true), ''))::int
        OR EXISTS (
          SELECT 1 FROM seminar_group_members sgm
          JOIN students s ON (
            UPPER(REPLACE(s.enrollment_no, ' ', '')) = UPPER(REPLACE(sgm.prn, ' ', ''))
            OR UPPER(REPLACE(s.roll_no, ' ', '')) = UPPER(REPLACE(sgm.prn, ' ', ''))
          )
          WHERE sgm.group_id = registrations.group_id
            AND s.user_id = (NULLIF(current_setting('app.current_user_id', true), ''))::int
        )
        OR EXISTS (
          SELECT 1 FROM users u
          WHERE u.id = (NULLIF(current_setting('app.current_user_id', true), ''))::int
            AND u.role IN ('faculty', 'hod')
        )
      );

      DROP POLICY IF EXISTS "Allow only group members to register for their group" ON registrations;
      CREATE POLICY "Allow only group members to register for their group"
      ON registrations
      FOR INSERT
      WITH CHECK (
        registered_by = (NULLIF(current_setting('app.current_user_id', true), ''))::int
        AND (
          EXISTS (
            SELECT 1 FROM seminar_groups sg
            WHERE sg.id = registrations.group_id
              AND sg.leader_user_id = (NULLIF(current_setting('app.current_user_id', true), ''))::int
          )
          OR EXISTS (
            SELECT 1 FROM seminar_group_members sgm
            JOIN students s ON (
              UPPER(REPLACE(s.enrollment_no, ' ', '')) = UPPER(REPLACE(sgm.prn, ' ', ''))
              OR UPPER(REPLACE(s.roll_no, ' ', '')) = UPPER(REPLACE(sgm.prn, ' ', ''))
            )
            WHERE sgm.group_id = registrations.group_id
              AND s.user_id = (NULLIF(current_setting('app.current_user_id', true), ''))::int
          )
        )
      );

      DROP POLICY IF EXISTS "Allow group members to update their registration" ON registrations;
      CREATE POLICY "Allow group members to update their registration"
      ON registrations
      FOR UPDATE
      USING (
        registered_by = (NULLIF(current_setting('app.current_user_id', true), ''))::int
        OR EXISTS (
          SELECT 1 FROM seminar_groups sg
          WHERE sg.id = registrations.group_id
            AND sg.leader_user_id = (NULLIF(current_setting('app.current_user_id', true), ''))::int
        )
      );
    `);

    // ─── SEMINAR MARKS ────────────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS seminar_marks (
        id SERIAL PRIMARY KEY,
        session_id INTEGER NOT NULL REFERENCES seminar_sessions(id) ON DELETE CASCADE,
        group_id INTEGER NOT NULL REFERENCES seminar_groups(id) ON DELETE CASCADE,
        student_id INTEGER REFERENCES students(id) ON DELETE SET NULL,
        prn VARCHAR(60) NOT NULL,
        attendance_marks NUMERIC(5,2),
        presentation_marks NUMERIC(5,2),
        subject_understanding_marks NUMERIC(5,2),
        publication_marks NUMERIC(5,2),
        viva_marks NUMERIC(5,2),
        report_marks NUMERIC(5,2),
        qa_marks NUMERIC(5,2),
        total_marks NUMERIC(5,2),
        max_marks NUMERIC(5,2) DEFAULT 50,
        entered_by INTEGER REFERENCES users(id),
        entered_at TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(group_id, prn)
      );

      CREATE TABLE IF NOT EXISTS seminar_coordinator_history (
        id           SERIAL PRIMARY KEY,
        faculty_id   INTEGER REFERENCES faculty(id) ON DELETE SET NULL,
        faculty_name VARCHAR(200),
        action       VARCHAR(20) NOT NULL CHECK (action IN ('APPOINTED', 'REVOKED')),
        performed_by INTEGER NOT NULL REFERENCES users(id),
        notes        TEXT,
        created_at   TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_sem_coord_hist_fac ON seminar_coordinator_history(faculty_id);
      CREATE INDEX IF NOT EXISTS idx_sem_coord_hist_created ON seminar_coordinator_history(created_at DESC);

      -- ─── COORDINATOR ASSIGNMENTS ─────────────────────────────────────────────
      CREATE TABLE IF NOT EXISTS coordinator_assignments (
        id            SERIAL PRIMARY KEY,
        faculty_id    INT NOT NULL REFERENCES faculty(id) ON DELETE CASCADE,
        role_type     VARCHAR(50) NOT NULL,
        academic_year VARCHAR(20) NOT NULL DEFAULT '2026-27',
        is_active     BOOLEAN NOT NULL DEFAULT TRUE,
        appointed_by  INT REFERENCES users(id),
        appointed_at  TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        revoked_at    TIMESTAMPTZ,
        notes         TEXT,
        created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
      );
      ALTER TABLE faculty ADD COLUMN IF NOT EXISTS is_club_coordinator BOOLEAN DEFAULT FALSE;
      ALTER TABLE faculty ADD COLUMN IF NOT EXISTS is_exam_coordinator BOOLEAN DEFAULT FALSE;
      ALTER TABLE coordinator_assignments DROP CONSTRAINT IF EXISTS coordinator_assignments_role_type_check;
      ALTER TABLE coordinator_assignments ADD CONSTRAINT coordinator_assignments_role_type_check
        CHECK (role_type IN ('BE_PROJECT_COORDINATOR', 'TE_SEMINAR_COORDINATOR', 'CLUB_HEAD_COORDINATOR', 'EXAM_COORDINATOR'));
      CREATE INDEX IF NOT EXISTS idx_coord_assign ON coordinator_assignments (role_type, academic_year, is_active);

      DO $$
      DECLARE
        v_fac_id INT;
      BEGIN
        IF NOT EXISTS (SELECT 1 FROM coordinator_assignments WHERE role_type = 'EXAM_COORDINATOR') THEN
          SELECT id INTO v_fac_id FROM faculty WHERE UPPER(TRIM(employee_id)) = 'CYV' LIMIT 1;
          IF v_fac_id IS NOT NULL THEN
            INSERT INTO coordinator_assignments (faculty_id, role_type, academic_year, is_active, notes)
            VALUES (v_fac_id, 'EXAM_COORDINATOR', '2026-27', TRUE, 'Initial Examination Coordinator');
            UPDATE faculty SET is_exam_coordinator = TRUE WHERE id = v_fac_id;
          END IF;
        END IF;
      END $$;

      ALTER TABLE seminar_marks ADD COLUMN IF NOT EXISTS attendance_marks NUMERIC(5,2);
      ALTER TABLE seminar_marks ADD COLUMN IF NOT EXISTS presentation_marks NUMERIC(5,2);
      ALTER TABLE seminar_marks ADD COLUMN IF NOT EXISTS subject_understanding_marks NUMERIC(5,2);
      ALTER TABLE seminar_marks ADD COLUMN IF NOT EXISTS publication_marks NUMERIC(5,2);
      ALTER TABLE seminar_marks ADD COLUMN IF NOT EXISTS viva_marks NUMERIC(5,2);
      ALTER TABLE seminar_marks ADD COLUMN IF NOT EXISTS report_marks NUMERIC(5,2);
      ALTER TABLE seminar_marks ADD COLUMN IF NOT EXISTS qa_marks NUMERIC(5,2);
      ALTER TABLE seminar_marks ADD COLUMN IF NOT EXISTS status VARCHAR(20) NOT NULL DEFAULT 'DRAFT'
        CHECK (status IN ('DRAFT', 'SUBMITTED', 'FINALIZED'));
      ALTER TABLE seminar_marks ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ;
      ALTER TABLE seminar_marks ADD COLUMN IF NOT EXISTS submitted_by INTEGER REFERENCES users(id);
      ALTER TABLE seminar_marks ADD COLUMN IF NOT EXISTS unlocked_at TIMESTAMPTZ;
      ALTER TABLE seminar_marks ADD COLUMN IF NOT EXISTS unlocked_by INTEGER REFERENCES users(id);
      ALTER TABLE seminar_marks ADD COLUMN IF NOT EXISTS remarks TEXT;
      ALTER TABLE seminar_marks ADD COLUMN IF NOT EXISTS evaluation_date DATE DEFAULT CURRENT_DATE;
      CREATE INDEX IF NOT EXISTS idx_sem_marks_group ON seminar_marks(group_id);
      CREATE INDEX IF NOT EXISTS idx_sem_marks_session ON seminar_marks(session_id);
      CREATE INDEX IF NOT EXISTS idx_sem_marks_prn ON seminar_marks(prn);
    `);

    // ─── EXAM TYPES & RESULT GENERATION SYSTEM ───────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS exam_types (
        id                SERIAL PRIMARY KEY,
        code              VARCHAR(50) UNIQUE NOT NULL,
        name              VARCHAR(100) NOT NULL,
        category          VARCHAR(30) NOT NULL DEFAULT 'both' CHECK (category IN ('theory','practical','both')),
        has_result_impact BOOLEAN DEFAULT TRUE,
        default_max_marks NUMERIC(5,2) NOT NULL DEFAULT 100,
        display_order     INTEGER NOT NULL DEFAULT 1
      );

      CREATE TABLE IF NOT EXISTS student_exam_marks (
        id                SERIAL PRIMARY KEY,
        student_id        INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
        subject_id        INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
        exam_type_id      INTEGER NOT NULL REFERENCES exam_types(id) ON DELETE CASCADE,
        semester          INTEGER NOT NULL,
        academic_year     VARCHAR(20) NOT NULL,
        marks_obtained    NUMERIC(5,2),
        is_absent         BOOLEAN DEFAULT FALSE,
        status            VARCHAR(20) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','submitted','approved','published')),
        entered_by        INTEGER REFERENCES faculty(id),
        last_modified_at  TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(student_id, subject_id, exam_type_id, semester, academic_year)
      );

      CREATE INDEX IF NOT EXISTS idx_student_exam_marks_lookup 
        ON student_exam_marks(student_id, subject_id, semester, academic_year);
      CREATE INDEX IF NOT EXISTS idx_student_exam_marks_subject_exam 
        ON student_exam_marks(subject_id, exam_type_id, semester, academic_year);

      CREATE TABLE IF NOT EXISTS student_term_work_details (
        id                      SERIAL PRIMARY KEY,
        student_id              INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
        subject_id              INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
        semester                INTEGER NOT NULL,
        academic_year           VARCHAR(20) NOT NULL,
        attendance_marks        NUMERIC(5,2) DEFAULT 0,
        assignment_1_marks      NUMERIC(5,2) DEFAULT 0,
        assignment_2_marks      NUMERIC(5,2) DEFAULT 0,
        timely_submission_marks NUMERIC(5,2) DEFAULT 0,
        total_tw_marks          NUMERIC(5,2) DEFAULT 0,
        entered_by              INTEGER REFERENCES faculty(id),
        last_modified_at        TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(student_id, subject_id, semester, academic_year)
      );

      INSERT INTO exam_types (code, name, category, has_result_impact, default_max_marks, display_order)
      VALUES 
        ('unit_test_1', 'Unit Test 1', 'theory', FALSE, 30, 1),
        ('unit_test_2', 'Unit Test 2', 'theory', FALSE, 30, 2),
        ('insem', 'Insem Exam', 'theory', TRUE, 30, 3),
        ('mock_theory', 'Mock Theory Exam', 'theory', FALSE, 70, 4),
        ('mock_practical', 'Mock Practical Exam', 'practical', FALSE, 25, 5),
        ('term_work', 'Term Work', 'practical', TRUE, 25, 6),
        ('final_practical', 'Final Practical/Oral Exam', 'practical', TRUE, 25, 7),
        ('endsem', 'Endsem Exam', 'theory', TRUE, 70, 8)
      ON CONFLICT (code) DO UPDATE SET 
        name = EXCLUDED.name,
        category = EXCLUDED.category,
        has_result_impact = EXCLUDED.has_result_impact,
        default_max_marks = EXCLUDED.default_max_marks,
        display_order = EXCLUDED.display_order;


      -- BE Project Individual Student Scoring Migration
      ALTER TABLE project_evaluation_scores ADD COLUMN IF NOT EXISTS member_id INTEGER REFERENCES project_group_members(id) ON DELETE CASCADE;
      ALTER TABLE project_evaluation_scores ADD COLUMN IF NOT EXISTS student_id INTEGER REFERENCES students(id) ON DELETE CASCADE;
      ALTER TABLE project_evaluation_scores DROP CONSTRAINT IF EXISTS project_evaluation_scores_evaluation_id_criterion_id_key;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_proj_eval_score_member ON project_evaluation_scores(evaluation_id, criterion_id, member_id);

      -- BE Project Designated Guides
      CREATE TABLE IF NOT EXISTS project_designated_guides (
        id              SERIAL PRIMARY KEY,
        academic_year   VARCHAR(20) NOT NULL DEFAULT '2026-27',
        faculty_id      INTEGER NOT NULL REFERENCES faculty(id) ON DELETE CASCADE,
        designated_by   INTEGER REFERENCES users(id),
        created_at      TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(academic_year, faculty_id)
      );

      -- Performance indexes for BE Project Governance
      CREATE INDEX IF NOT EXISTS idx_project_groups_acad_year ON project_groups(academic_year);
      CREATE INDEX IF NOT EXISTS idx_project_group_members_group_id ON project_group_members(group_id);
      CREATE INDEX IF NOT EXISTS idx_project_eval_stages_acad_year ON project_evaluation_stages(academic_year);
      CREATE INDEX IF NOT EXISTS idx_project_stage_criteria_stage_id ON project_stage_criteria(stage_id);
      CREATE INDEX IF NOT EXISTS idx_project_panel_assignments_stage_id ON project_panel_assignments(stage_id);

      -- ─── CLUB ACTIVITIES & OFFICE BEARERS MIGRATION ────────────────────────────
      CREATE TABLE IF NOT EXISTS clubs (
        id                      SERIAL PRIMARY KEY,
        name                    VARCHAR(255) NOT NULL,
        code                    VARCHAR(50) NOT NULL,
        category                VARCHAR(100) NOT NULL,
        department              VARCHAR(100) DEFAULT 'Computer Engineering',
        description             TEXT,
        faculty_coordinator_id  INTEGER REFERENCES faculty(id) ON DELETE SET NULL,
        student_lead_name       VARCHAR(150),
        student_lead_email      VARCHAR(200),
        student_lead_phone      VARCHAR(50),
        student_lead_division   VARCHAR(50),
        academic_year           VARCHAR(20) DEFAULT '2026-27',
        status                  VARCHAR(50) DEFAULT 'Active',
        founded_year            VARCHAR(20) DEFAULT '2020',
        website_or_link         VARCHAR(255),
        created_at              TIMESTAMPTZ DEFAULT NOW(),
        updated_at              TIMESTAMPTZ DEFAULT NOW(),
        mentor_faculty_id       INTEGER REFERENCES faculty(id) ON DELETE SET NULL,
        mentor_name             VARCHAR(150),
        mentor_email            VARCHAR(200),
        mentor_designation      VARCHAR(100),
        mentor_type             VARCHAR(100) DEFAULT 'Faculty Mentor',
        mentor_phone            VARCHAR(50),
        student_lead_prn        VARCHAR(50),
        vice_president_name     VARCHAR(150),
        vice_president_prn      VARCHAR(50),
        vice_president_phone    VARCHAR(50),
        vice_president_division VARCHAR(50),
        motto                   TEXT,
        logo_url                TEXT
      );

      CREATE TABLE IF NOT EXISTS club_events (
        id                      SERIAL PRIMARY KEY,
        club_id                 INTEGER NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
        title                   VARCHAR(255) NOT NULL,
        event_type              VARCHAR(100) NOT NULL,
        academic_year           VARCHAR(20) NOT NULL DEFAULT '2026-27',
        start_date              DATE NOT NULL,
        end_date                DATE,
        time                    VARCHAR(100),
        venue                   VARCHAR(255) NOT NULL,
        mode                    VARCHAR(50) DEFAULT 'Offline',
        proposed_budget         NUMERIC DEFAULT 0,
        approved_budget         NUMERIC DEFAULT 0,
        expected_participants   INTEGER DEFAULT 0,
        actual_participants     INTEGER DEFAULT 0,
        speaker_or_trainer      VARCHAR(255),
        description             TEXT,
        status                  VARCHAR(50) DEFAULT 'Approved',
        coordinator_remarks     TEXT,
        created_by_faculty_id   INTEGER REFERENCES faculty(id) ON DELETE SET NULL,
        created_at              TIMESTAMPTZ DEFAULT NOW(),
        updated_at              TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS club_members (
        id            SERIAL PRIMARY KEY,
        club_id       INTEGER NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
        student_id    INTEGER REFERENCES students(id) ON DELETE SET NULL,
        student_name  VARCHAR(150) NOT NULL,
        roll_no       VARCHAR(50),
        division      VARCHAR(50),
        class_year    VARCHAR(20) DEFAULT 'TE',
        role          VARCHAR(100) DEFAULT 'Member',
        academic_year VARCHAR(20) DEFAULT '2026-27',
        is_core       BOOLEAN DEFAULT FALSE,
        joined_at     TIMESTAMPTZ DEFAULT NOW(),
        prn           VARCHAR(50)
      );

      CREATE TABLE IF NOT EXISTS club_event_registrations (
        id            SERIAL PRIMARY KEY,
        event_id      INTEGER NOT NULL REFERENCES club_events(id) ON DELETE CASCADE,
        user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        student_id    INTEGER REFERENCES students(id) ON DELETE SET NULL,
        student_name  VARCHAR(150) NOT NULL,
        prn           VARCHAR(50),
        roll_no       VARCHAR(50),
        division      VARCHAR(50),
        class_year    VARCHAR(20) DEFAULT 'TE',
        email         VARCHAR(200),
        contact_no    VARCHAR(50),
        status        VARCHAR(50) DEFAULT 'Registered',
        registered_at TIMESTAMPTZ DEFAULT NOW(),
        notes         TEXT,
        UNIQUE(event_id, user_id)
      );

      -- Dedicated Club Office Bearers table
      CREATE TABLE IF NOT EXISTS club_office_bearers (
        id            SERIAL PRIMARY KEY,
        club_id       INTEGER NOT NULL REFERENCES clubs(id) ON DELETE CASCADE,
        student_id    INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
        user_id       INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role          VARCHAR(50) NOT NULL CHECK (role IN ('President', 'Vice President')),
        academic_year VARCHAR(20) NOT NULL DEFAULT '2026-27',
        assigned_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
        assigned_at   TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
        UNIQUE (club_id, role, academic_year),
        UNIQUE (club_id, student_id, academic_year)
      );

      -- Alter club_events to track student submissions and approval workflow
      ALTER TABLE club_events ADD COLUMN IF NOT EXISTS submitted_by_student_id INTEGER REFERENCES students(id) ON DELETE SET NULL;
      ALTER TABLE club_events ADD COLUMN IF NOT EXISTS submitted_by_user_id INTEGER REFERENCES users(id) ON DELETE SET NULL;
      ALTER TABLE club_events ADD COLUMN IF NOT EXISTS submitted_at TIMESTAMPTZ;
      ALTER TABLE club_events ADD COLUMN IF NOT EXISTS approved_by INTEGER REFERENCES users(id) ON DELETE SET NULL;
      ALTER TABLE club_events ADD COLUMN IF NOT EXISTS approved_at TIMESTAMPTZ;
      ALTER TABLE club_events ADD COLUMN IF NOT EXISTS rejection_remark TEXT;

      -- Update club_events status check constraint to include PENDING, APPROVED, REJECTED
      ALTER TABLE club_events DROP CONSTRAINT IF EXISTS club_events_status_check;
      ALTER TABLE club_events ADD CONSTRAINT club_events_status_check 
        CHECK (status IN ('Draft', 'Submitted', 'Approved', 'Completed', 'Cancelled', 'PENDING', 'APPROVED', 'REJECTED', 'Pending', 'Rejected'));

      -- Indexes for fast office bearer and event lookups
      CREATE INDEX IF NOT EXISTS idx_club_office_bearers_student ON club_office_bearers(student_id);
      CREATE INDEX IF NOT EXISTS idx_club_office_bearers_user ON club_office_bearers(user_id);
      CREATE INDEX IF NOT EXISTS idx_club_office_bearers_club ON club_office_bearers(club_id, academic_year);
      CREATE INDEX IF NOT EXISTS idx_club_events_club_status ON club_events(club_id, status);

      -- Seed sample departmental clubs if none exist
      INSERT INTO clubs (name, code, category, department, description, faculty_coordinator_id, student_lead_name, student_lead_email, student_lead_phone, student_lead_division, academic_year, status, founded_year)
      VALUES 
        ('Computer Society of India (CSI)', 'CSI', 'Professional Chapter', 'Computer Engineering', 'Promotes professional computing competence, national competitions, technical publications, and industry seminars.', 7, NULL, NULL, NULL, NULL, '2026-27', 'Active', '2018'),
        ('ACM Student Chapter', 'ACM', 'Professional Chapter', 'Computer Engineering', 'Advancing computing as a science and profession through algorithm decathlons, ICPC bootcamps, and research talks.', 3, NULL, NULL, NULL, NULL, '2026-27', 'Active', '2019'),
        ('Google Developer Groups (GDG / GDSC)', 'GDG_ON_CAMPUS', 'Technical & Coding', 'Computer Engineering', 'Developer ecosystem focusing on Cloud, Flutter, Android, Firebase, and Open Source contributions.', 4, NULL, NULL, NULL, NULL, '2026-27', 'Active', '2021'),
        ('Competitive Programming & Algo Club', 'CP_ALGO', 'Technical & Coding', 'Computer Engineering', 'Peer-driven platform for LeetCode, Codeforces contests, data structures, and tech interview masterclasses.', 2, NULL, NULL, NULL, NULL, '2026-27', 'Active', '2022'),
        ('Cyber Security & Forensics Guild', 'CYBER_SEC', 'Technical & Security', 'Computer Engineering', 'Hands-on network security, Capture The Flag (CTF) events, ethical hacking drills, and digital forensics.', 6, NULL, NULL, NULL, NULL, '2026-27', 'Active', '2023'),
        ('AI & Machine Learning Innovators Club', 'AI_ML_CLUB', 'Innovation & AI', 'Computer Engineering', 'Research papers implementation, Kaggle hackathons, LLM development, and computer vision workshops.', 5, NULL, NULL, NULL, NULL, '2026-27', 'Active', '2023'),
        ('Smart India Hackathon (SIH) Cell', 'SIH', 'National Hackathon & Innovation', 'Computer Engineering', 'Directs departmental team registrations, internal hackathons, problem statement shortlisting, mentoring, and university/national nodal submissions for Smart India Hackathon.', 8, NULL, NULL, NULL, NULL, '2026-27', 'Active', '2019')
      ON CONFLICT (code) DO NOTHING;

      -- ─── REMEDIAL ACTION PLANS & REMEDIAL CLASSES ────────────────────────────
      CREATE TABLE IF NOT EXISTS remedial_action_plans (
        id                      SERIAL PRIMARY KEY,
        subject_id              INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
        faculty_id              INTEGER REFERENCES faculty(id) ON DELETE SET NULL,
        semester                INTEGER NOT NULL,
        academic_year           VARCHAR(20) NOT NULL,
        division                VARCHAR(30) NOT NULL,
        exam_code               VARCHAR(50) NOT NULL DEFAULT 'insem',
        title                   VARCHAR(250) NOT NULL,
        benchmark_marks         NUMERIC(5,2) DEFAULT 12.0,
        weak_topics             TEXT,
        action_plan             TEXT,
        schedule_details        JSONB DEFAULT '[]'::jsonb,
        status                  VARCHAR(20) DEFAULT 'ACTIVE' CHECK (status IN ('DRAFT', 'ACTIVE', 'COMPLETED')),
        created_at              TIMESTAMPTZ DEFAULT NOW(),
        updated_at              TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE TABLE IF NOT EXISTS remedial_student_records (
        id                      SERIAL PRIMARY KEY,
        plan_id                 INTEGER NOT NULL REFERENCES remedial_action_plans(id) ON DELETE CASCADE,
        student_id              INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
        initial_marks           NUMERIC(5,2),
        attendance_status       VARCHAR(20) DEFAULT 'SCHEDULED' CHECK (attendance_status IN ('SCHEDULED', 'ATTENDED', 'ABSENT')),
        retest_marks            NUMERIC(5,2),
        improvement_remarks     TEXT,
        outcome_status          VARCHAR(30) DEFAULT 'PENDING' CHECK (outcome_status IN ('PENDING', 'IMPROVED', 'REMEDIAL_CLEARED', 'NEEDS_FURTHER_ATTENTION')),
        updated_at              TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(plan_id, student_id)
      );

      CREATE INDEX IF NOT EXISTS idx_remedial_plan_lookup 
        ON remedial_action_plans(subject_id, semester, academic_year, division);
      CREATE INDEX IF NOT EXISTS idx_remedial_student_rec 
        ON remedial_student_records(plan_id, student_id);

      -- Update insem exam type name to clearly reflect CCE / Mid Term Test
      UPDATE exam_types 
      SET name = 'Univ In-Sem / CCE (Mid Term)'
      WHERE code = 'insem';
    `);

    // ─── MAGAZINES ────────────────────────────────────────────────────────────
    await client.query(`
      CREATE TABLE IF NOT EXISTS magazines (
        id            VARCHAR(100) PRIMARY KEY,
        title         VARCHAR(255) NOT NULL,
        issue_number  INTEGER NOT NULL,
        academic_year VARCHAR(50) NOT NULL,
        semester      VARCHAR(50) DEFAULT 'Annual',
        department    VARCHAR(200) DEFAULT 'Department of Computer Engineering',
        period        VARCHAR(150),
        description   TEXT,
        status        VARCHAR(50) NOT NULL DEFAULT 'Draft',
        template      VARCHAR(100) DEFAULT 'modern-academic',
        published_date DATE,
        cover_color   VARCHAR(50) DEFAULT '#1E2D5A',
        cover_image   TEXT,
        total_pages   INTEGER DEFAULT 0,
        tagline       TEXT,
        sections      JSONB DEFAULT '{}'::jsonb,
        section_data  JSONB DEFAULT '{}'::jsonb,
        review_comment TEXT,
        created_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at    TIMESTAMPTZ DEFAULT NOW(),
        updated_at    TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_magazines_status ON magazines(status);
      CREATE INDEX IF NOT EXISTS idx_magazines_academic_year ON magazines(academic_year);

      -- ─── PRESENTATION SCHEDULES ──────────────────────────────────────────────
      CREATE TABLE IF NOT EXISTS presentation_schedules (
        id              SERIAL PRIMARY KEY,
        session_id      INTEGER NOT NULL REFERENCES seminar_sessions(id) ON DELETE CASCADE,
        presentation_no INTEGER NOT NULL,
        title           VARCHAR(255) NOT NULL DEFAULT 'Seminar Presentation Schedule',
        updated_by      INTEGER REFERENCES users(id) ON DELETE SET NULL,
        updated_at      TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE (session_id, presentation_no)
      );

      CREATE TABLE IF NOT EXISTS presentation_schedule_rows (
        id          SERIAL PRIMARY KEY,
        schedule_id INTEGER NOT NULL REFERENCES presentation_schedules(id) ON DELETE CASCADE,
        guide_id    INTEGER NOT NULL,
        room_no     VARCHAR(100),
        date        DATE,
        time_text   VARCHAR(100),
        UNIQUE (schedule_id, guide_id)
      );

      CREATE INDEX IF NOT EXISTS idx_psched_sess ON presentation_schedules(session_id);
      CREATE INDEX IF NOT EXISTS idx_psched_rows_sched ON presentation_schedule_rows(schedule_id);
      CREATE INDEX IF NOT EXISTS idx_psched_rows_guide ON presentation_schedule_rows(guide_id);

      -- ─── SEMINAR ENHANCEMENTS: FINAL TOPIC, UNIVERSITY PRN, COLLEGE PRN, EXAMINER, METRICS ───
      ALTER TABLE seminar_groups ADD COLUMN IF NOT EXISTS final_topic TEXT;
      ALTER TABLE seminar_groups ADD COLUMN IF NOT EXISTS university_prn VARCHAR(60);
      ALTER TABLE seminar_groups ADD COLUMN IF NOT EXISTS college_prn VARCHAR(60);
      ALTER TABLE seminar_groups ADD COLUMN IF NOT EXISTS examiner_name VARCHAR(200);
      ALTER TABLE seminar_groups ADD COLUMN IF NOT EXISTS examiner_faculty_id INTEGER REFERENCES faculty(id) ON DELETE SET NULL;

      ALTER TABLE seminar_group_members ADD COLUMN IF NOT EXISTS university_prn VARCHAR(60);
      ALTER TABLE seminar_group_members ADD COLUMN IF NOT EXISTS college_prn VARCHAR(60);
      ALTER TABLE seminar_group_members ADD COLUMN IF NOT EXISTS final_topic TEXT;

      ALTER TABLE seminar_guides ADD COLUMN IF NOT EXISTS examiner_name VARCHAR(200);
      ALTER TABLE seminar_guides ADD COLUMN IF NOT EXISTS examiner_faculty_id INTEGER REFERENCES faculty(id) ON DELETE SET NULL;

      ALTER TABLE presentation_schedule_rows ADD COLUMN IF NOT EXISTS examiner_name VARCHAR(200);
      ALTER TABLE presentation_schedule_rows ADD COLUMN IF NOT EXISTS examiner_faculty_id INTEGER REFERENCES faculty(id) ON DELETE SET NULL;

      ALTER TABLE seminar_marks ADD COLUMN IF NOT EXISTS metric_scores JSONB DEFAULT '{}'::jsonb;

      CREATE TABLE IF NOT EXISTS seminar_evaluation_metrics (
        id SERIAL PRIMARY KEY,
        session_id INTEGER NOT NULL REFERENCES seminar_sessions(id) ON DELETE CASCADE,
        guide_id INTEGER REFERENCES faculty(id) ON DELETE CASCADE,
        name VARCHAR(200) NOT NULL,
        max_marks NUMERIC(5,2) NOT NULL DEFAULT 5.00,
        display_order INTEGER NOT NULL DEFAULT 0,
        created_at TIMESTAMPTZ DEFAULT NOW(),
        updated_at TIMESTAMPTZ DEFAULT NOW()
      );
      CREATE INDEX IF NOT EXISTS idx_sem_eval_metrics_sess ON seminar_evaluation_metrics(session_id);
      CREATE INDEX IF NOT EXISTS idx_sem_eval_metrics_guide ON seminar_evaluation_metrics(guide_id);

      -- 2024 Pattern Subjects Columns Support
      ALTER TABLE subjects ALTER COLUMN code TYPE VARCHAR(50);
      ALTER TABLE subjects
        ADD COLUMN IF NOT EXISTS course_type VARCHAR(100),
        ADD COLUMN IF NOT EXISTS th_hours NUMERIC(3,1) DEFAULT 0,
        ADD COLUMN IF NOT EXISTS tut_hours NUMERIC(3,1) DEFAULT 0,
        ADD COLUMN IF NOT EXISTS pr_hours NUMERIC(3,1) DEFAULT 0,
        ADD COLUMN IF NOT EXISTS max_tw INTEGER DEFAULT 0,
        ADD COLUMN IF NOT EXISTS max_pr INTEGER DEFAULT 0,
        ADD COLUMN IF NOT EXISTS max_oral INTEGER DEFAULT 0,
        ADD COLUMN IF NOT EXISTS max_total INTEGER DEFAULT 100,
        ADD COLUMN IF NOT EXISTS pattern VARCHAR(20) DEFAULT '2024';

      -- Allow same roll numbers across different classes/divisions, but enforce uniqueness within the same class
      ALTER TABLE students DROP CONSTRAINT IF EXISTS students_roll_no_key;
      CREATE UNIQUE INDEX IF NOT EXISTS idx_students_roll_division ON students (LOWER(TRIM(roll_no)), LOWER(TRIM(division)));

      -- ─── TE MID-SEM FEEDBACK SYSTEM ──────────────────────────────────────
      CREATE TABLE IF NOT EXISTS feedback_forms (
        id            VARCHAR(60) PRIMARY KEY,
        title         VARCHAR(250) NOT NULL,
        academic_year VARCHAR(20) NOT NULL,
        semester      INTEGER NOT NULL,
        class_year    VARCHAR(20) NOT NULL DEFAULT 'TE',
        division      VARCHAR(30) NOT NULL DEFAULT 'All',
        feedback_type VARCHAR(20) NOT NULL DEFAULT 'MID_SEM' CHECK (feedback_type IN ('MID_SEM', 'END_SEM')),
        status        VARCHAR(20) NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'published', 'unpublished', 'archived')),
        created_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
        published_at  TIMESTAMPTZ,
        start_date    TIMESTAMPTZ,
        end_date      TIMESTAMPTZ,
        form_config   JSONB DEFAULT '{}'::jsonb,
        created_at    TIMESTAMPTZ DEFAULT NOW(),
        updated_at    TIMESTAMPTZ DEFAULT NOW()
      );

      ALTER TABLE feedback_forms ADD COLUMN IF NOT EXISTS feedback_type VARCHAR(20) NOT NULL DEFAULT 'MID_SEM';
      ALTER TABLE feedback_forms ADD COLUMN IF NOT EXISTS start_date TIMESTAMPTZ;
      ALTER TABLE feedback_forms ADD COLUMN IF NOT EXISTS end_date TIMESTAMPTZ;
      UPDATE feedback_forms SET feedback_type = 'END_SEM' WHERE title ILIKE '%end%' AND feedback_type = 'MID_SEM';

      CREATE INDEX IF NOT EXISTS idx_feedback_forms_status ON feedback_forms(status);
      CREATE INDEX IF NOT EXISTS idx_feedback_forms_ay_sem ON feedback_forms(academic_year, semester, division);
      CREATE INDEX IF NOT EXISTS idx_feedback_forms_type ON feedback_forms(feedback_type);

      CREATE TABLE IF NOT EXISTS feedback_submissions (
        id                    SERIAL PRIMARY KEY,
        form_id               VARCHAR(60) NOT NULL REFERENCES feedback_forms(id) ON DELETE CASCADE,
        student_id            INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
        academic_year         VARCHAR(20) NOT NULL,
        semester              INTEGER NOT NULL,
        division              VARCHAR(30) NOT NULL,
        batch                 VARCHAR(20),
        selected_elective     VARCHAR(200),
        selected_open_elective VARCHAR(200),
        submitted_at          TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(form_id, student_id)
      );

      CREATE INDEX IF NOT EXISTS idx_feedback_sub_form ON feedback_submissions(form_id);
      CREATE INDEX IF NOT EXISTS idx_feedback_sub_student ON feedback_submissions(student_id);

      CREATE TABLE IF NOT EXISTS feedback_responses (
        id              SERIAL PRIMARY KEY,
        submission_id   INTEGER NOT NULL REFERENCES feedback_submissions(id) ON DELETE CASCADE,
        section_type    VARCHAR(50) NOT NULL,
        subject_id      INTEGER REFERENCES subjects(id) ON DELETE SET NULL,
        subject_name    VARCHAR(250) NOT NULL,
        faculty_id      INTEGER REFERENCES faculty(id) ON DELETE SET NULL,
        faculty_name    VARCHAR(250) NOT NULL,
        question_number INTEGER NOT NULL,
        question_text   TEXT NOT NULL,
        rating          INTEGER NOT NULL CHECK (rating BETWEEN 1 AND 10),
        created_at      TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_feedback_resp_sub ON feedback_responses(submission_id);
      CREATE INDEX IF NOT EXISTS idx_feedback_resp_fac ON feedback_responses(faculty_id);
      CREATE INDEX IF NOT EXISTS idx_feedback_resp_subj ON feedback_responses(subject_id);

      -- ─── TIMETABLE & ATTENDANCE MONITORING SYSTEM ───────────────────────────
      ALTER TABLE students ADD COLUMN IF NOT EXISTS lab_batch VARCHAR(20);
      ALTER TABLE students ADD COLUMN IF NOT EXISTS mobile VARCHAR(30);

      CREATE TABLE IF NOT EXISTS timetable_slots (
        id              SERIAL PRIMARY KEY,
        academic_year   VARCHAR(20) NOT NULL DEFAULT '2026-27',
        semester        INTEGER NOT NULL CHECK (semester BETWEEN 1 AND 8),
        division        VARCHAR(30) NOT NULL,
        day_of_week     INTEGER NOT NULL CHECK (day_of_week BETWEEN 1 AND 6),
        slot_number     INTEGER NOT NULL CHECK (slot_number BETWEEN 1 AND 10),
        start_time      VARCHAR(10) NOT NULL,
        end_time        VARCHAR(10) NOT NULL,
        subject_id      INTEGER REFERENCES subjects(id) ON DELETE SET NULL,
        subject_label   VARCHAR(100) NOT NULL,
        faculty_id      INTEGER REFERENCES faculty(id) ON DELETE SET NULL,
        faculty_abbr    VARCHAR(50),
        co_faculty_ids  INTEGER[] DEFAULT '{}',
        session_type    VARCHAR(30) NOT NULL DEFAULT 'THEORY'
                        CHECK (session_type IN ('THEORY','PRACTICAL','TUTORIAL','PROJECT','COUNSELLING')),
        lab_batch       VARCHAR(20) NOT NULL DEFAULT 'ALL',
        room_no         VARCHAR(40),
        effective_from  DATE DEFAULT '2026-10-05',
        effective_to    DATE,
        is_active       BOOLEAN DEFAULT TRUE,
        created_at      TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(academic_year, semester, division, day_of_week, slot_number, lab_batch, subject_label)
      );

      CREATE INDEX IF NOT EXISTS idx_tt_faculty_day ON timetable_slots(faculty_id, day_of_week, is_active);
      CREATE INDEX IF NOT EXISTS idx_tt_div_day ON timetable_slots(academic_year, semester, division, day_of_week);

      CREATE TABLE IF NOT EXISTS academic_holidays (
        id                  SERIAL PRIMARY KEY,
        holiday_date        DATE NOT NULL,
        academic_year       VARCHAR(20) NOT NULL DEFAULT '2026-27',
        title               VARCHAR(200) NOT NULL,
        applies_to_division VARCHAR(30) NOT NULL DEFAULT 'ALL',
        created_by          INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at          TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(holiday_date, academic_year, applies_to_division)
      );

      CREATE TABLE IF NOT EXISTS attendance_sessions (
        id                   SERIAL PRIMARY KEY,
        client_uid           VARCHAR(100) UNIQUE,
        timetable_slot_id    INTEGER REFERENCES timetable_slots(id) ON DELETE SET NULL,
        subject_id           INTEGER REFERENCES subjects(id) ON DELETE SET NULL,
        subject_label        VARCHAR(100) NOT NULL,
        scheduled_faculty_id INTEGER REFERENCES faculty(id) ON DELETE SET NULL,
        marked_by_faculty_id INTEGER REFERENCES faculty(id) ON DELETE SET NULL,
        marked_by_user_id    INTEGER REFERENCES users(id) ON DELETE SET NULL,
        semester             INTEGER NOT NULL,
        academic_year        VARCHAR(20) NOT NULL DEFAULT '2026-27',
        division             VARCHAR(30) NOT NULL,
        lab_batch            VARCHAR(20) NOT NULL DEFAULT 'ALL',
        session_type         VARCHAR(30) NOT NULL DEFAULT 'THEORY',
        session_date         DATE NOT NULL,
        start_time           VARCHAR(10),
        end_time             VARCHAR(10),
        room_no              VARCHAR(40),
        lecture_units        INTEGER NOT NULL DEFAULT 1,
        topic_covered        TEXT,
        is_extra_class       BOOLEAN DEFAULT FALSE,
        status               VARCHAR(20) NOT NULL DEFAULT 'CONDUCTED'
                             CHECK (status IN ('CONDUCTED','CANCELLED','LOCKED')),
        created_at           TIMESTAMPTZ DEFAULT NOW(),
        updated_at           TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_att_sess_slot_date
        ON attendance_sessions(timetable_slot_id, session_date)
        WHERE timetable_slot_id IS NOT NULL;
      CREATE INDEX IF NOT EXISTS idx_att_sess_div_date
        ON attendance_sessions(academic_year, semester, division, session_date);
      CREATE INDEX IF NOT EXISTS idx_att_sess_faculty
        ON attendance_sessions(marked_by_faculty_id, session_date);

      CREATE TABLE IF NOT EXISTS attendance_records (
        id          SERIAL PRIMARY KEY,
        session_id  INTEGER NOT NULL REFERENCES attendance_sessions(id) ON DELETE CASCADE,
        student_id  INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
        status      VARCHAR(20) NOT NULL DEFAULT 'PRESENT'
                    CHECK (status IN ('PRESENT','ABSENT','LATE','ON_DUTY','MEDICAL')),
        remarks     TEXT,
        updated_at  TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(session_id, student_id)
      );

      CREATE INDEX IF NOT EXISTS idx_att_rec_student ON attendance_records(student_id, status);

      CREATE TABLE IF NOT EXISTS attendance_leave_requests (
        id               SERIAL PRIMARY KEY,
        student_id       INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
        division         VARCHAR(30) NOT NULL,
        academic_year    VARCHAR(20) NOT NULL DEFAULT '2026-27',
        semester         INTEGER NOT NULL,
        leave_type       VARCHAR(20) NOT NULL CHECK (leave_type IN ('MEDICAL','ON_DUTY','EVENT')),
        from_date        DATE NOT NULL,
        to_date          DATE NOT NULL,
        reason           TEXT NOT NULL,
        proof_url        TEXT,
        status           VARCHAR(20) NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING','APPROVED','REJECTED')),
        reviewer_remarks TEXT,
        reviewed_by      INTEGER REFERENCES users(id) ON DELETE SET NULL,
        reviewed_at      TIMESTAMPTZ,
        created_at       TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_att_leave_div_status ON attendance_leave_requests(division, status);

      CREATE TABLE IF NOT EXISTS student_monthly_attendance (
        id                  SERIAL PRIMARY KEY,
        student_id          INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
        subject_id          INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
        month               VARCHAR(10) NOT NULL,
        academic_year       VARCHAR(20) NOT NULL,
        semester            INTEGER NOT NULL,
        session_type        VARCHAR(20) NOT NULL DEFAULT 'ALL' CHECK (session_type IN ('ALL','THEORY','PRACTICAL')),
        total_lectures      INTEGER NOT NULL DEFAULT 0,
        attended_lectures   INTEGER NOT NULL DEFAULT 0,
        od_medical_lectures INTEGER NOT NULL DEFAULT 0,
        source              VARCHAR(20) NOT NULL DEFAULT 'DAILY_ROLLUP'
                            CHECK (source IN ('DAILY_ROLLUP','EXCEL_IMPORT','MANUAL')),
        uploaded_by         INTEGER REFERENCES users(id) ON DELETE SET NULL,
        updated_at          TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(student_id, subject_id, month, academic_year, session_type)
      );

      CREATE INDEX IF NOT EXISTS idx_monthly_att_lookup
        ON student_monthly_attendance(academic_year, semester, month);

      CREATE TABLE IF NOT EXISTS attendance_defaulter_audits (
        id                         SERIAL PRIMARY KEY,
        division                   VARCHAR(30) NOT NULL,
        month                      VARCHAR(10) NOT NULL,
        academic_year              VARCHAR(20) NOT NULL,
        semester                   INTEGER NOT NULL DEFAULT 7,
        student_id                 INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
        overall_percentage         NUMERIC(5,2) NOT NULL,
        defaulter_tier             VARCHAR(20) NOT NULL CHECK (defaulter_tier IN ('CRITICAL','HIGH','BORDERLINE')),
        subject_shortfalls         JSONB NOT NULL DEFAULT '[]'::jsonb,
        ai_pattern_analysis        TEXT,
        action_plan                JSONB NOT NULL DEFAULT '{}'::jsonb,
        undertaking_status         VARCHAR(20) NOT NULL DEFAULT 'PENDING'
                                   CHECK (undertaking_status IN ('PENDING','SIGNED','RECOVERED')),
        undertaking_signed_at      TIMESTAMPTZ,
        recovery_target_percentage NUMERIC(5,2) DEFAULT 75.0,
        audit_status               VARCHAR(20) NOT NULL DEFAULT 'DRAFT'
                                   CHECK (audit_status IN ('DRAFT','APPROVED','PUBLISHED')),
        approved_by                INTEGER REFERENCES users(id) ON DELETE SET NULL,
        published_at               TIMESTAMPTZ,
        created_at                 TIMESTAMPTZ DEFAULT NOW(),
        updated_at                 TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(division, month, academic_year, student_id)
      );

      CREATE INDEX IF NOT EXISTS idx_defaulter_audit_div_month
        ON attendance_defaulter_audits(division, month, academic_year);

      CREATE TABLE IF NOT EXISTS attendance_settings (
        id                       SERIAL PRIMARY KEY,
        academic_year            VARCHAR(20) NOT NULL,
        semester                 INTEGER NOT NULL,
        min_threshold            NUMERIC(5,2) NOT NULL DEFAULT 75.0,
        critical_threshold       NUMERIC(5,2) NOT NULL DEFAULT 50.0,
        high_threshold           NUMERIC(5,2) NOT NULL DEFAULT 65.0,
        edit_window_hours        INTEGER NOT NULL DEFAULT 48,
        include_od_in_percentage BOOLEAN DEFAULT TRUE,
        auto_sync_term_work      BOOLEAN DEFAULT FALSE,
        updated_by               INTEGER REFERENCES users(id) ON DELETE SET NULL,
        updated_at               TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE(academic_year, semester)
      );

      INSERT INTO attendance_settings (academic_year, semester, min_threshold, critical_threshold, high_threshold, edit_window_hours, include_od_in_percentage, auto_sync_term_work)
      VALUES ('2026-27', 7, 75.0, 50.0, 65.0, 48, TRUE, FALSE),
             ('2026-27', 5, 75.0, 50.0, 65.0, 48, TRUE, FALSE),
             ('2026-27', 3, 75.0, 50.0, 65.0, 48, TRUE, FALSE)
      ON CONFLICT (academic_year, semester) DO NOTHING;

      -- ─── BE PROJECT PRESENTATION SCHEDULES ──────────────────────────────────
      CREATE TABLE IF NOT EXISTS project_presentation_schedules (
        id            SERIAL PRIMARY KEY,
        academic_year VARCHAR(20) NOT NULL,
        stage_id      INTEGER REFERENCES project_evaluation_stages(id) ON DELETE CASCADE,
        schedule_key  VARCHAR(64) NOT NULL,
        title         VARCHAR(255) NOT NULL DEFAULT 'BE Project Presentation Schedule',
        updated_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
        updated_at    TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE (academic_year, schedule_key)
      );

      CREATE TABLE IF NOT EXISTS project_presentation_schedule_rows (
        id                  SERIAL PRIMARY KEY,
        schedule_id         INTEGER NOT NULL REFERENCES project_presentation_schedules(id) ON DELETE CASCADE,
        guide_id            INTEGER NOT NULL REFERENCES faculty(id) ON DELETE CASCADE,
        room_no             VARCHAR(100),
        date                DATE,
        time_text           VARCHAR(100),
        examiner_name       VARCHAR(255),
        examiner_faculty_id INTEGER REFERENCES faculty(id) ON DELETE SET NULL,
        UNIQUE (schedule_id, guide_id)
      );

      CREATE INDEX IF NOT EXISTS idx_proj_psched_ay ON project_presentation_schedules(academic_year);
      CREATE INDEX IF NOT EXISTS idx_proj_psched_rows_sched ON project_presentation_schedule_rows(schedule_id);
      CREATE INDEX IF NOT EXISTS idx_proj_psched_rows_guide ON project_presentation_schedule_rows(guide_id);

      -- ─── SMART LECTURE SWAP & PROXY REQUESTS ────────────────────────────────
      CREATE TABLE IF NOT EXISTS lecture_proxy_requests (
        id                      SERIAL PRIMARY KEY,
        timetable_slot_id       INTEGER NOT NULL REFERENCES timetable_slots(id) ON DELETE CASCADE,
        target_date             DATE NOT NULL,
        requested_by_faculty_id INTEGER NOT NULL REFERENCES faculty(id) ON DELETE CASCADE,
        target_faculty_id       INTEGER REFERENCES faculty(id) ON DELETE SET NULL,
        candidate_faculty_ids   INTEGER[] DEFAULT '{}',
        accepted_by_faculty_id  INTEGER REFERENCES faculty(id) ON DELETE SET NULL,
        request_mode            VARCHAR(20) NOT NULL DEFAULT 'PROXY'
                                CHECK (request_mode IN ('PROXY', 'SWAP')),
        swap_slot_id            INTEGER REFERENCES timetable_slots(id) ON DELETE SET NULL,
        swap_date               DATE,
        reason                  VARCHAR(200) DEFAULT 'Absent / On Duty',
        status                  VARCHAR(20) NOT NULL DEFAULT 'PENDING'
                                CHECK (status IN ('PENDING', 'ACCEPTED', 'DECLINED', 'CANCELLED', 'EXPIRED')),
        responded_by_faculty_id INTEGER REFERENCES faculty(id) ON DELETE SET NULL,
        responded_at            TIMESTAMPTZ,
        created_at              TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE UNIQUE INDEX IF NOT EXISTS idx_proxy_active_slot_date
        ON lecture_proxy_requests(timetable_slot_id, target_date)
        WHERE status IN ('PENDING', 'ACCEPTED');
      CREATE INDEX IF NOT EXISTS idx_proxy_target_date
        ON lecture_proxy_requests(target_date, status);
      CREATE INDEX IF NOT EXISTS idx_proxy_requester
        ON lecture_proxy_requests(requested_by_faculty_id, target_date);

      -- ─── LAB EXPERIMENT & TERM-WORK TRACKER ─────────────────────────────────
      CREATE TABLE IF NOT EXISTS lab_tw_configs (
        id                SERIAL PRIMARY KEY,
        subject_id        INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
        division          VARCHAR(30) NOT NULL,
        semester          INTEGER NOT NULL CHECK (semester BETWEEN 1 AND 8),
        academic_year     VARCHAR(20) NOT NULL DEFAULT '2026-27',
        attendance_weight NUMERIC(5,2) NOT NULL DEFAULT 5,
        experiment_weight NUMERIC(5,2) NOT NULL DEFAULT 7,
        assignment_weight NUMERIC(5,2) NOT NULL DEFAULT 7,
        timely_weight     NUMERIC(5,2) NOT NULL DEFAULT 6,
        updated_by        INTEGER REFERENCES faculty(id) ON DELETE SET NULL,
        updated_at        TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE (subject_id, division, semester, academic_year)
      );

      CREATE TABLE IF NOT EXISTS lab_tasks (
        id            SERIAL PRIMARY KEY,
        subject_id    INTEGER NOT NULL REFERENCES subjects(id) ON DELETE CASCADE,
        division      VARCHAR(30) NOT NULL,
        semester      INTEGER NOT NULL CHECK (semester BETWEEN 1 AND 8),
        academic_year VARCHAR(20) NOT NULL DEFAULT '2026-27',
        task_type     VARCHAR(20) NOT NULL DEFAULT 'EXPERIMENT'
                      CHECK (task_type IN ('EXPERIMENT', 'ASSIGNMENT')),
        task_no       INTEGER NOT NULL DEFAULT 1,
        title         VARCHAR(255) NOT NULL,
        description   TEXT DEFAULT '',
        max_marks     NUMERIC(5,2) NOT NULL DEFAULT 10,
        b1_due_date   DATE,
        b2_due_date   DATE,
        b3_due_date   DATE,
        created_by    INTEGER REFERENCES faculty(id) ON DELETE SET NULL,
        created_at    TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE (subject_id, division, semester, academic_year, task_type, task_no)
      );

      CREATE INDEX IF NOT EXISTS idx_lab_tasks_scope
        ON lab_tasks(subject_id, division, semester, academic_year);

      CREATE TABLE IF NOT EXISTS lab_task_submissions (
        id                    SERIAL PRIMARY KEY,
        task_id               INTEGER NOT NULL REFERENCES lab_tasks(id) ON DELETE CASCADE,
        student_id            INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
        status                VARCHAR(20) NOT NULL DEFAULT 'PENDING'
                              CHECK (status IN ('PENDING', 'SUBMITTED', 'CHECKED', 'RETURNED')),
        submitted_date        DATE,
        is_on_time            BOOLEAN,
        marks_obtained        NUMERIC(5,2),
        remarks               VARCHAR(255) DEFAULT '',
        file_name             VARCHAR(255),
        file_mime             VARCHAR(100),
        file_size             INTEGER,
        file_data             BYTEA,
        submission_url        VARCHAR(500) DEFAULT '',
        student_note          TEXT DEFAULT '',
        handwriting_status    VARCHAR(40),
        handwriting_note      VARCHAR(255),
        checked_by_faculty_id INTEGER REFERENCES faculty(id) ON DELETE SET NULL,
        checked_at            TIMESTAMPTZ,
        updated_at            TIMESTAMPTZ DEFAULT NOW(),
        UNIQUE (task_id, student_id)
      );

      ALTER TABLE lab_task_submissions ADD COLUMN IF NOT EXISTS file_name VARCHAR(255);
      ALTER TABLE lab_task_submissions ADD COLUMN IF NOT EXISTS file_mime VARCHAR(100);
      ALTER TABLE lab_task_submissions ADD COLUMN IF NOT EXISTS file_size INTEGER;
      ALTER TABLE lab_task_submissions ADD COLUMN IF NOT EXISTS file_data BYTEA;
      ALTER TABLE lab_task_submissions ADD COLUMN IF NOT EXISTS submission_url VARCHAR(500) DEFAULT '';
      ALTER TABLE lab_task_submissions ADD COLUMN IF NOT EXISTS student_note TEXT DEFAULT '';
      ALTER TABLE lab_task_submissions ADD COLUMN IF NOT EXISTS handwriting_status VARCHAR(40);
      ALTER TABLE lab_task_submissions ADD COLUMN IF NOT EXISTS handwriting_note VARCHAR(255);
      ALTER TABLE lab_task_submissions DROP CONSTRAINT IF EXISTS lab_task_submissions_status_check;
      ALTER TABLE lab_task_submissions ADD CONSTRAINT lab_task_submissions_status_check
        CHECK (status IN ('PENDING', 'SUBMITTED', 'CHECKED', 'RETURNED'));

      CREATE INDEX IF NOT EXISTS idx_lab_sub_student ON lab_task_submissions(student_id);
      CREATE INDEX IF NOT EXISTS idx_lab_sub_task ON lab_task_submissions(task_id);

      -- ─── CLASSROOM, LAB, SEMINAR HALL & HARDWARE KIT BOOKINGS ────────────────
      CREATE TABLE IF NOT EXISTS department_resources (
        id         SERIAL PRIMARY KEY,
        name       VARCHAR(150) NOT NULL,
        code       VARCHAR(50)  UNIQUE NOT NULL,
        category   VARCHAR(30)  NOT NULL CHECK (category IN ('CLASSROOM','LAB','SEMINAR_HALL','HARDWARE_KIT')),
        location   VARCHAR(120),
        capacity   INTEGER      NOT NULL DEFAULT 60,
        specs      TEXT,
        is_active  BOOLEAN      DEFAULT TRUE,
        created_at TIMESTAMPTZ  DEFAULT NOW()
      );

      INSERT INTO department_resources (name, code, category, location, capacity, specs)
      VALUES
        ('Classroom 303', '303', 'CLASSROOM', '3rd Floor, Computer Dept', 75, 'Projector, Whiteboard, 40 Benches'),
        ('Classroom 305', '305', 'CLASSROOM', '3rd Floor, Computer Dept', 75, 'Projector, Whiteboard, 40 Benches'),
        ('Classroom 403', '403', 'CLASSROOM', '4th Floor, Computer Dept', 75, 'Projector, Whiteboard, 40 Benches'),
        ('Classroom 407', '407', 'CLASSROOM', '4th Floor, Computer Dept', 75, 'Projector, Whiteboard, 40 Benches'),
        ('Classroom 503', '503', 'CLASSROOM', '5th Floor, Computer Dept', 75, 'Projector, Whiteboard, 40 Benches'),
        ('Classroom 504', '504', 'CLASSROOM', '5th Floor, Computer Dept', 75, 'Projector, Whiteboard, 40 Benches'),
        ('Computer Lab 302', '302', 'LAB', '3rd Floor, Computer Dept', 30, 'Workstations, LAN, Dual-Boot'),
        ('Computer Lab 304', '304', 'LAB', '3rd Floor, Computer Dept', 30, 'Workstations, LAN, Dual-Boot'),
        ('Computer Lab 408', '408', 'LAB', '4th Floor, Computer Dept', 30, 'Workstations, LAN, Projector'),
        ('Computer Lab 410', '410', 'LAB', '4th Floor, Computer Dept', 30, 'Workstations, LAN, Dual-Boot'),
        ('Computer Lab 411', '411', 'LAB', '4th Floor, Computer Dept', 30, 'Workstations, LAN, Dual-Boot'),
        ('Computer Lab 412', '412', 'LAB', '4th Floor, Computer Dept', 30, 'Workstations, LAN, Dual-Boot'),
        ('Computer Lab 414', '414', 'LAB', '4th Floor, Computer Dept', 30, 'Workstations, LAN, Dual-Boot'),
        ('Computer Lab 502', '502', 'LAB', '5th Floor, Computer Dept', 30, 'Workstations, LAN, Projector'),
        ('Computer Dept Seminar Hall', 'SEM-HALL-1', 'SEMINAR_HALL', '4th Floor, Main Wing', 150, '150 Seats, Dual Projectors, PA Mics, Recording')
      ON CONFLICT (code) DO UPDATE SET
        name      = EXCLUDED.name,
        category  = EXCLUDED.category,
        location  = EXCLUDED.location,
        capacity  = EXCLUDED.capacity,
        specs     = EXCLUDED.specs,
        is_active = TRUE;

      DELETE FROM department_resources
      WHERE code IN ('SEM-HALL-2', '401', '517', '518', 'Project Lab');

      -- Standardize lab batches from B1/B2/B3 -> P/Q/R
      UPDATE students SET lab_batch = CASE UPPER(TRIM(lab_batch))
        WHEN 'B1' THEN 'P'
        WHEN 'B2' THEN 'Q'
        WHEN 'B3' THEN 'R'
        ELSE lab_batch
      END
      WHERE UPPER(TRIM(COALESCE(lab_batch, ''))) IN ('B1', 'B2', 'B3');

      UPDATE timetable_slots SET lab_batch = CASE UPPER(TRIM(lab_batch))
        WHEN 'B1' THEN 'P'
        WHEN 'B2' THEN 'Q'
        WHEN 'B3' THEN 'R'
        ELSE lab_batch
      END
      WHERE UPPER(TRIM(COALESCE(lab_batch, ''))) IN ('B1', 'B2', 'B3');

      UPDATE attendance_sessions SET lab_batch = CASE UPPER(TRIM(lab_batch))
        WHEN 'B1' THEN 'P'
        WHEN 'B2' THEN 'Q'
        WHEN 'B3' THEN 'R'
        ELSE lab_batch
      END
      WHERE UPPER(TRIM(COALESCE(lab_batch, ''))) IN ('B1', 'B2', 'B3');

      CREATE TABLE IF NOT EXISTS resource_bookings (
        id                SERIAL PRIMARY KEY,
        resource_id       INTEGER NOT NULL REFERENCES department_resources(id) ON DELETE CASCADE,
        booked_by_user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        title             VARCHAR(200) NOT NULL,
        purpose_type      VARCHAR(30) NOT NULL CHECK (purpose_type IN ('EXTRA_LECTURE','CLUB_EVENT','WORKSHOP','PROJECT_LAB','EXAM','MEETING')),
        booking_date      DATE NOT NULL,
        start_time        VARCHAR(10) NOT NULL,
        end_time          VARCHAR(10) NOT NULL,
        division          VARCHAR(40),
        club_id           INTEGER REFERENCES clubs(id) ON DELETE SET NULL,
        notes             TEXT,
        status            VARCHAR(20) NOT NULL DEFAULT 'CONFIRMED' CHECK (status IN ('PENDING','CONFIRMED','CANCELLED')),
        approved_by       INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at        TIMESTAMPTZ DEFAULT NOW()
      );

      CREATE INDEX IF NOT EXISTS idx_res_bookings_lookup
        ON resource_bookings(resource_id, booking_date, status);
      CREATE INDEX IF NOT EXISTS idx_res_bookings_date
        ON resource_bookings(booking_date, status);

      -- ─── AUTOMATED INVIGILATION & EXAM SEATING PLANNER ───────────────────────
      CREATE TABLE IF NOT EXISTS exam_plans (
        id            SERIAL PRIMARY KEY,
        title         VARCHAR(200) NOT NULL,
        exam_type     VARCHAR(30)  NOT NULL CHECK (exam_type IN ('TW','UT','UT1','UT2','MOCK','INSEM','ENDSEM','PRACTICAL')),
        academic_year VARCHAR(20)  NOT NULL DEFAULT '2026-27',
        exam_date     DATE         NOT NULL,
        start_time    VARCHAR(10)  NOT NULL,
        end_time      VARCHAR(10)  NOT NULL,
        divisions     TEXT[]       NOT NULL DEFAULT '{}',
        rooms         JSONB        NOT NULL DEFAULT '[]'::jsonb,
        status        VARCHAR(20)  NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','PUBLISHED')),
        summary       JSONB        NOT NULL DEFAULT '{}'::jsonb,
        created_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at    TIMESTAMPTZ  DEFAULT NOW(),
        updated_at    TIMESTAMPTZ  DEFAULT NOW()
      );

      ALTER TABLE exam_plans DROP CONSTRAINT IF EXISTS exam_plans_exam_type_check;
      ALTER TABLE exam_plans ADD CONSTRAINT exam_plans_exam_type_check
        CHECK (exam_type IN ('TW','UT','UT1','UT2','MOCK','INSEM','ENDSEM','PRACTICAL'));

      CREATE TABLE IF NOT EXISTS exam_seating_allocations (
        id            SERIAL PRIMARY KEY,
        plan_id       INTEGER NOT NULL REFERENCES exam_plans(id) ON DELETE CASCADE,
        room_no       VARCHAR(40) NOT NULL,
        bench_row     INTEGER NOT NULL,
        bench_col     INTEGER NOT NULL,
        seat_position INTEGER NOT NULL DEFAULT 1,
        seat_label    VARCHAR(24) NOT NULL,
        student_id    INTEGER NOT NULL REFERENCES students(id) ON DELETE CASCADE,
        roll_no       VARCHAR(30) NOT NULL,
        enrollment_no VARCHAR(30),
        student_name  VARCHAR(150) NOT NULL,
        division      VARCHAR(30) NOT NULL,
        semester      INTEGER NOT NULL,
        UNIQUE(plan_id, room_no, bench_row, bench_col, seat_position),
        UNIQUE(plan_id, student_id)
      );

      CREATE INDEX IF NOT EXISTS idx_exam_seating_plan_room
        ON exam_seating_allocations(plan_id, room_no, bench_row, bench_col);
      ALTER TABLE students ADD COLUMN IF NOT EXISTS university_prn VARCHAR(40);
      ALTER TABLE exam_seating_allocations ADD COLUMN IF NOT EXISTS university_prn VARCHAR(40);
      CREATE INDEX IF NOT EXISTS idx_students_university_prn_upper
        ON students (UPPER(TRIM(university_prn)));

      CREATE TABLE IF NOT EXISTS exam_invigilation_duties (
        id                    SERIAL PRIMARY KEY,
        plan_id               INTEGER NOT NULL REFERENCES exam_plans(id) ON DELETE CASCADE,
        room_no               VARCHAR(40) NOT NULL,
        faculty_id            INTEGER NOT NULL REFERENCES faculty(id) ON DELETE CASCADE,
        duty_role             VARCHAR(30) NOT NULL DEFAULT 'INVIGILATOR' CHECK (duty_role IN ('CHIEF_INVIGILATOR','INVIGILATOR','RELIEVER')),
        clash_checked         BOOLEAN DEFAULT TRUE,
        historical_duty_count INTEGER NOT NULL DEFAULT 0,
        status                VARCHAR(20) NOT NULL DEFAULT 'ASSIGNED' CHECK (status IN ('ASSIGNED','CONFIRMED','SWAPPED')),
        UNIQUE(plan_id, faculty_id)
      );

      CREATE INDEX IF NOT EXISTS idx_exam_invig_plan ON exam_invigilation_duties(plan_id, room_no);

      CREATE TABLE IF NOT EXISTS exam_schedules (
        id            SERIAL PRIMARY KEY,
        title         VARCHAR(200) NOT NULL,
        exam_type     VARCHAR(30)  NOT NULL CHECK (exam_type IN ('TW','UT','UT1','UT2','MOCK','INSEM','ENDSEM','PRACTICAL')),
        year_group    VARCHAR(10)  NOT NULL CHECK (year_group IN ('SE','TE','BE')),
        academic_year VARCHAR(20)  NOT NULL DEFAULT '2026-27',
        subject_name  VARCHAR(200) NOT NULL,
        subject_code  VARCHAR(40),
        exam_date     DATE         NOT NULL,
        start_time    VARCHAR(10)  NOT NULL,
        end_time      VARCHAR(10)  NOT NULL,
        notes         TEXT,
        status        VARCHAR(20)  NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','PUBLISHED')),
        created_by    INTEGER REFERENCES users(id) ON DELETE SET NULL,
        created_at    TIMESTAMPTZ  DEFAULT NOW(),
        updated_at    TIMESTAMPTZ  DEFAULT NOW()
      );

      ALTER TABLE exam_schedules DROP CONSTRAINT IF EXISTS exam_schedules_exam_type_check;
      ALTER TABLE exam_schedules ADD CONSTRAINT exam_schedules_exam_type_check
        CHECK (exam_type IN ('TW','UT','UT1','UT2','MOCK','INSEM','ENDSEM','PRACTICAL'));

      CREATE INDEX IF NOT EXISTS idx_exam_schedules_lookup
        ON exam_schedules(year_group, exam_date, status);
      ALTER TABLE exam_schedules ADD COLUMN IF NOT EXISTS semester INTEGER;

      -- High-concurrency scaling & login expression indexes + disk PDF path column
      ALTER TABLE lab_task_submissions ADD COLUMN IF NOT EXISTS file_storage_path VARCHAR(500);
      CREATE INDEX IF NOT EXISTS idx_users_email_lower ON users (LOWER(TRIM(email)));
      CREATE INDEX IF NOT EXISTS idx_students_enrollment_lower ON students (LOWER(TRIM(enrollment_no)));
      CREATE INDEX IF NOT EXISTS idx_students_roll_lower ON students (LOWER(TRIM(roll_no)));
      CREATE INDEX IF NOT EXISTS idx_students_div_sem ON students (LOWER(TRIM(division)), current_semester);
      CREATE INDEX IF NOT EXISTS idx_faculty_empid_lower ON faculty (LOWER(TRIM(employee_id)));
      CREATE INDEX IF NOT EXISTS idx_att_records_student_sess ON attendance_records (student_id, session_id);
      CREATE INDEX IF NOT EXISTS idx_att_sessions_div_ay_date ON attendance_sessions (LOWER(TRIM(division)), academic_year, session_date);
      CREATE INDEX IF NOT EXISTS idx_att_monthly_lookup ON student_monthly_attendance (student_id, academic_year, session_type, semester);

      -- Ensure BE (Semester 7 & 8) SPPU Computer Engineering subjects exist in DB
      INSERT INTO subjects (name, code, semester, credits, department, max_cie, max_practical, max_end_sem, has_practical, subject_type)
      VALUES
        ('Design and Analysis of Algorithms', '410241', 7, 3, 'Computer Engineering', 30, 0, 70, FALSE, 'theory'),
        ('Machine Learning', '410242', 7, 3, 'Computer Engineering', 30, 0, 70, FALSE, 'theory'),
        ('Blockchain Technology', '410243', 7, 3, 'Computer Engineering', 30, 0, 70, FALSE, 'theory'),
        ('Elective III - Pervasive Computing / Cyber Security', '410244', 7, 3, 'Computer Engineering', 30, 0, 70, FALSE, 'theory'),
        ('Elective IV - Information Retrieval / Software Testing', '410245', 7, 3, 'Computer Engineering', 30, 0, 70, FALSE, 'theory'),
        ('Laboratory Practice III', '410246', 7, 2, 'Computer Engineering', 0, 25, 0, TRUE, 'practical'),
        ('Laboratory Practice IV', '410247', 7, 2, 'Computer Engineering', 0, 25, 0, TRUE, 'practical'),
        ('Project Stage - I', '410248', 7, 2, 'Computer Engineering', 0, 50, 0, TRUE, 'practical'),
        ('High Performance Computing', '410250', 8, 3, 'Computer Engineering', 30, 0, 70, FALSE, 'theory'),
        ('Deep Learning', '410251', 8, 3, 'Computer Engineering', 30, 0, 70, FALSE, 'theory'),
        ('Elective V - Natural Language Processing', '410252', 8, 3, 'Computer Engineering', 30, 0, 70, FALSE, 'theory'),
        ('Elective VI - Pattern Recognition', '410253', 8, 3, 'Computer Engineering', 30, 0, 70, FALSE, 'theory'),
        ('Laboratory Practice V', '410254', 8, 2, 'Computer Engineering', 0, 25, 0, TRUE, 'practical'),
        ('Laboratory Practice VI', '410255', 8, 2, 'Computer Engineering', 0, 25, 0, TRUE, 'practical'),
        ('Project Stage - II', '410256', 8, 6, 'Computer Engineering', 0, 50, 0, TRUE, 'practical')
      ON CONFLICT (code) DO NOTHING;

      UPDATE students
      SET university_prn = UPPER(TRIM(enrollment_no))
      WHERE (university_prn IS NULL OR TRIM(university_prn) = '')
        AND enrollment_no ~ '^7[0-9A-Za-z]+$';

      -- Persistent Baileys WhatsApp session store (survives ephemeral container redeploys)
      CREATE TABLE IF NOT EXISTS whatsapp_auth_state (
        session_id VARCHAR(64)  NOT NULL DEFAULT 'default',
        key_id     VARCHAR(255) NOT NULL,
        data_json  TEXT         NOT NULL,
        updated_at TIMESTAMPTZ  DEFAULT NOW(),
        PRIMARY KEY (session_id, key_id)
      );
    `);

    await client.query('COMMIT');

    // ─── ROW LEVEL SECURITY & SUPABASE PUBLIC API LOCKDOWN (outside main DDL tx) ─
    const rlsTables = await client.query(
      `SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND rowsecurity = FALSE ORDER BY tablename ASC`
    );
    for (const row of rlsTables.rows) {
      const safeName = row.tablename.replace(/[^a-zA-Z0-9_]/g, '');
      await client.query(`ALTER TABLE public."${safeName}" ENABLE ROW LEVEL SECURITY`);
    }
    await client.query(`
      DO $$
      BEGIN
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
          REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon;
          REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon;
        END IF;
        IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'authenticated') THEN
          REVOKE ALL ON ALL TABLES IN SCHEMA public FROM authenticated;
          REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM authenticated;
        END IF;
      END $$;
    `);
    console.log('[Migration] All tables created successfully');
  } catch (err) {
    await client.query('ROLLBACK');
    console.error('[Migration] Failed:', err.message);
    throw err;
  } finally {
    client.release();
  }
}

module.exports = { runMigrations };

if (require.main === module) {
  runMigrations()
    .then(() => {
      console.log('[Migration] Done.');
      process.exit(0);
    })
    .catch((err) => {
      console.error('[Migration] Failed:', err);
      process.exit(1);
    });
}
