'use strict';

const { test, describe, before, after } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const express = require('express');
const jwt = require('jsonwebtoken');
require('dotenv').config();
const pool = require('../db/pool');
const projectRoutes = require('../routes/projects');

describe('BE Project Presentation Schedules Tests', () => {
  let coordinatorUserId;
  let hodUserId;
  let guideFacultyId1;
  let guideFacultyId2;
  let stageId1;
  let stageId2;
  let groupId1;
  let groupId2;
  let server;
  let baseUrl;
  let hodToken;
  let studentToken;
  const testAcadYear = '2099-00';

  before(async () => {
    const uRes = await pool.query('SELECT id, name, role FROM users ORDER BY id ASC LIMIT 5');
    coordinatorUserId = uRes.rows[0].id;
    const hodRow = uRes.rows.find((u) => u.role === 'hod') || uRes.rows[0];
    hodUserId = hodRow.id;

    const secret = process.env.JWT_SECRET || 'test-secret';
    process.env.JWT_SECRET = secret;
    hodToken = jwt.sign({ id: hodUserId, role: 'hod', name: hodRow.name || 'HOD Test' }, secret);
    studentToken = jwt.sign({ id: coordinatorUserId, role: 'student', name: 'Student Test' }, secret);

    const app = express();
    app.use(express.json());
    app.use('/api/projects', projectRoutes);
    await new Promise((resolve) => {
      server = http.createServer(app);
      server.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        baseUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });

    const facRes = await pool.query(`
      SELECT f.id, u.name
      FROM faculty f
      JOIN users u ON f.user_id = u.id
      LIMIT 2
    `);
    assert.ok(facRes.rows.length >= 1, 'At least one faculty record required for test');
    guideFacultyId1 = facRes.rows[0].id;
    guideFacultyId2 = facRes.rows.length > 1 ? facRes.rows[1].id : facRes.rows[0].id;

    const s1 = await pool.query(
      `INSERT INTO project_evaluation_stages (name, academic_year, sequence_order, max_marks_total, aggregation_rule, is_active)
       VALUES ('Test Stage 1', $1, 1, 50, 'AVERAGE', true) RETURNING id`,
      [testAcadYear]
    );
    stageId1 = s1.rows[0].id;

    const s2 = await pool.query(
      `INSERT INTO project_evaluation_stages (name, academic_year, sequence_order, max_marks_total, aggregation_rule, is_active)
       VALUES ('Test Stage 2', $1, 2, 50, 'AVERAGE', true) RETURNING id`,
      [testAcadYear]
    );
    stageId2 = s2.rows[0].id;

    const g1 = await pool.query(
      `INSERT INTO project_groups (group_code, academic_year, batch, title, domain, status, guide_id, created_by)
       VALUES ('TEST-2099-01', $1, 'BE-1', 'Test Project 1', 'AI', 'ACTIVE', $2, $3) RETURNING id`,
      [testAcadYear, guideFacultyId1, coordinatorUserId]
    );
    groupId1 = g1.rows[0].id;

    const g2 = await pool.query(
      `INSERT INTO project_groups (group_code, academic_year, batch, title, domain, status, guide_id, created_by)
       VALUES ('TEST-2099-02', $1, 'BE-1', 'Test Project 2', 'ML', 'ACTIVE', $2, $3) RETURNING id`,
      [testAcadYear, guideFacultyId1, coordinatorUserId]
    );
    groupId2 = g2.rows[0].id;
  });

  after(async () => {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    await pool.query('DELETE FROM project_presentation_schedules WHERE academic_year = $1', [testAcadYear]);
    await pool.query('DELETE FROM project_groups WHERE academic_year = $1', [testAcadYear]);
    await pool.query('DELETE FROM project_evaluation_stages WHERE academic_year = $1', [testAcadYear]);
    await pool.end();
  });

  test('project_presentation_schedules and project_presentation_schedule_rows exist with unique constraints', async () => {
    const tableRes = await pool.query(`
      SELECT table_name FROM information_schema.tables
      WHERE table_name IN ('project_presentation_schedules', 'project_presentation_schedule_rows')
    `);
    assert.equal(tableRes.rows.length, 2);

    const uqSched = await pool.query(`
      SELECT conname FROM pg_constraint
      WHERE conrelid = 'project_presentation_schedules'::regclass AND contype = 'u'
    `);
    assert.ok(uqSched.rows.length > 0);

    const uqRows = await pool.query(`
      SELECT conname FROM pg_constraint
      WHERE conrelid = 'project_presentation_schedule_rows'::regclass AND contype = 'u'
    `);
    assert.ok(uqRows.rows.length > 0);
  });

  test('Batch UNNEST upsert persists independent stage schedules keyed by guide', async () => {
    const key1 = `stage_${stageId1}`;
    const key2 = `stage_${stageId2}`;

    const sched1 = await pool.query(
      `INSERT INTO project_presentation_schedules (academic_year, stage_id, schedule_key, title, updated_by)
       VALUES ($1, $2, $3, 'Stage 1 Schedule', $4)
       ON CONFLICT (academic_year, schedule_key)
       DO UPDATE SET title = EXCLUDED.title, updated_at = NOW()
       RETURNING id`,
      [testAcadYear, stageId1, key1, coordinatorUserId]
    );
    const sched2 = await pool.query(
      `INSERT INTO project_presentation_schedules (academic_year, stage_id, schedule_key, title, updated_by)
       VALUES ($1, $2, $3, 'Stage 2 Schedule', $4)
       ON CONFLICT (academic_year, schedule_key)
       DO UPDATE SET title = EXCLUDED.title, updated_at = NOW()
       RETURNING id`,
      [testAcadYear, stageId2, key2, coordinatorUserId]
    );

    const s1Id = sched1.rows[0].id;
    const s2Id = sched2.rows[0].id;
    assert.notEqual(s1Id, s2Id);

    const guideIds = [guideFacultyId1];
    const rooms1 = ['Lab 301'];
    const dates1 = ['2026-10-17'];
    const times1 = ['9:00 AM onwards'];
    const examiners1 = ['Dr. Alpha'];
    const exIds1 = [null];

    await pool.query(
      `INSERT INTO project_presentation_schedule_rows
         (schedule_id, guide_id, room_no, date, time_text, examiner_name, examiner_faculty_id)
       SELECT $1, u.guide_id, u.room_no, u.date, u.time_text, u.examiner_name, u.examiner_faculty_id
       FROM UNNEST($2::int[], $3::text[], $4::date[], $5::text[], $6::text[], $7::int[])
         AS u(guide_id, room_no, date, time_text, examiner_name, examiner_faculty_id)
       ON CONFLICT (schedule_id, guide_id)
       DO UPDATE SET
         room_no = EXCLUDED.room_no,
         date = EXCLUDED.date,
         time_text = EXCLUDED.time_text,
         examiner_name = EXCLUDED.examiner_name,
         examiner_faculty_id = EXCLUDED.examiner_faculty_id`,
      [s1Id, guideIds, rooms1, dates1, times1, examiners1, exIds1]
    );

    await pool.query(
      `INSERT INTO project_presentation_schedule_rows
         (schedule_id, guide_id, room_no, date, time_text, examiner_name, examiner_faculty_id)
       SELECT $1, u.guide_id, u.room_no, u.date, u.time_text, u.examiner_name, u.examiner_faculty_id
       FROM UNNEST($2::int[], $3::text[], $4::date[], $5::text[], $6::text[], $7::int[])
         AS u(guide_id, room_no, date, time_text, examiner_name, examiner_faculty_id)
       ON CONFLICT (schedule_id, guide_id)
       DO UPDATE SET
         room_no = EXCLUDED.room_no,
         date = EXCLUDED.date,
         time_text = EXCLUDED.time_text,
         examiner_name = EXCLUDED.examiner_name,
         examiner_faculty_id = EXCLUDED.examiner_faculty_id`,
      [s2Id, guideIds, ['Seminar Hall'], ['2026-11-20'], ['10:30 AM onwards'], ['Dr. Beta'], [null]]
    );

    const r1 = await pool.query('SELECT room_no, examiner_name FROM project_presentation_schedule_rows WHERE schedule_id = $1 AND guide_id = $2', [s1Id, guideFacultyId1]);
    const r2 = await pool.query('SELECT room_no, examiner_name FROM project_presentation_schedule_rows WHERE schedule_id = $1 AND guide_id = $2', [s2Id, guideFacultyId1]);

    assert.equal(r1.rows[0].room_no, 'Lab 301');
    assert.equal(r1.rows[0].examiner_name, 'Dr. Alpha');
    assert.equal(r2.rows[0].room_no, 'Seminar Hall');
    assert.equal(r2.rows[0].examiner_name, 'Dr. Beta');
  });

  test('Live query reflects group reassignment to another guide', async () => {
    if (guideFacultyId1 === guideFacultyId2) return;

    await pool.query('UPDATE project_groups SET guide_id = $1 WHERE id = $2', [guideFacultyId2, groupId2]);

    const res = await pool.query(
      `SELECT guide_id, array_agg(group_code ORDER BY group_code) AS codes
       FROM project_groups
       WHERE academic_year = $1 AND status != 'WITHDRAWN'
       GROUP BY guide_id`,
      [testAcadYear]
    );
    const byGuide = new Map(res.rows.map((r) => [r.guide_id, r.codes]));
    assert.deepEqual(byGuide.get(guideFacultyId1), ['TEST-2099-01']);
    assert.deepEqual(byGuide.get(guideFacultyId2), ['TEST-2099-02']);
  });

  test('HTTP GET and PUT /api/projects/presentation-schedules enforce auth, return grouped data, and save with clash warnings', async () => {
    // 1. Student denied (403)
    const deniedRes = await fetch(`${baseUrl}/api/projects/presentation-schedules?academic_year=${testAcadYear}`, {
      headers: { Authorization: `Bearer ${studentToken}` },
    });
    assert.equal(deniedRes.status, 403);

    // 2. HOD GET succeeds
    const getRes = await fetch(`${baseUrl}/api/projects/presentation-schedules?academic_year=${testAcadYear}`, {
      headers: { Authorization: `Bearer ${hodToken}` },
    });
    assert.equal(getRes.status, 200);
    const getData = await getRes.json();
    assert.equal(getData.academic_year, testAcadYear);
    assert.equal(getData.tabs.length, 2);
    assert.ok(getData.guides.length >= 1);

    // 3. PUT batch save with intentional room & examiner clash across two guides (if 2 guides)
    const scheduleKey = `stage_${stageId1}`;
    const putRows = [
      {
        guide_id: guideFacultyId1,
        room_no: 'CR-401',
        date: '2026-10-20',
        time_text: '10:00 AM onwards',
        examiner_name: 'Prof. Clash',
        examiner_faculty_id: null,
      },
    ];
    if (guideFacultyId2 !== guideFacultyId1) {
      putRows.push({
        guide_id: guideFacultyId2,
        room_no: 'CR-401',
        date: '2026-10-20',
        time_text: '10:00 AM onwards',
        examiner_name: 'Prof. Clash',
        examiner_faculty_id: null,
      });
    }

    const putRes = await fetch(`${baseUrl}/api/projects/presentation-schedules/${scheduleKey}`, {
      method: 'PUT',
      headers: {
        Authorization: `Bearer ${hodToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        academic_year: testAcadYear,
        stage_id: stageId1,
        title: 'BE Project Stage 1 Notice',
        rows: putRows,
      }),
    });
    assert.equal(putRes.status, 200);
    const putData = await putRes.json();
    assert.equal(putData.success, true);
    if (guideFacultyId2 !== guideFacultyId1) {
      assert.ok(putData.warnings.some((w) => w.type === 'room'));
      assert.ok(putData.warnings.some((w) => w.type === 'examiner'));
    }

    // 4. Verify persistence via GET
    const verifyRes = await fetch(`${baseUrl}/api/projects/presentation-schedules?academic_year=${testAcadYear}`, {
      headers: { Authorization: `Bearer ${hodToken}` },
    });
    const verifyData = await verifyRes.json();
    const saved = verifyData.schedules[scheduleKey];
    assert.equal(saved.title, 'BE Project Stage 1 Notice');
    assert.equal(saved.rows[guideFacultyId1].room_no, 'CR-401');
    assert.equal(saved.rows[guideFacultyId1].date, '2026-10-20');
  });

  test('HTTP POST /api/projects/hod/governance/batch-apply commits guide designations, group guides, and panel assignments atomically', async () => {
    const batchRes = await fetch(`${baseUrl}/api/projects/hod/governance/batch-apply`, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${hodToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        academic_year: testAcadYear,
        guide_designations: [{ faculty_id: guideFacultyId1, is_guide: true }],
        group_guides: [
          { group_id: groupId1, guide_id: guideFacultyId1 },
          { group_id: groupId2, guide_id: null },
        ],
        panel_assignments: guideFacultyId2 !== guideFacultyId1
          ? [{ stage_id: stageId1, group_id: groupId1, panel_member_ids: [guideFacultyId2] }]
          : [],
      }),
    });

    assert.equal(batchRes.status, 200);
    const batchData = await batchRes.json();
    assert.equal(batchData.success, true);

    const g1Check = await pool.query('SELECT guide_id, status FROM project_groups WHERE id = $1', [groupId1]);
    const g2Check = await pool.query('SELECT guide_id, status FROM project_groups WHERE id = $1', [groupId2]);
    assert.equal(g1Check.rows[0].guide_id, guideFacultyId1);
    assert.equal(g1Check.rows[0].status, 'ACTIVE');
    assert.equal(g2Check.rows[0].guide_id, null);
    assert.equal(g2Check.rows[0].status, 'DRAFT');

    // Verify unassigning a panel mentor works even if they have a SUBMITTED evaluation
    if (guideFacultyId2 !== guideFacultyId1) {
      const paRes = await pool.query(
        'SELECT id FROM project_panel_assignments WHERE stage_id = $1 AND group_id = $2 AND panel_member_id = $3',
        [stageId1, groupId1, guideFacultyId2]
      );
      assert.equal(paRes.rows.length, 1);
      await pool.query(
        `INSERT INTO project_evaluations (panel_assignment_id, status, submitted_at)
         VALUES ($1, 'SUBMITTED', NOW())`,
        [paRes.rows[0].id]
      );

      const unassignRes = await fetch(`${baseUrl}/api/projects/hod/governance/batch-apply`, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${hodToken}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          academic_year: testAcadYear,
          panel_assignments: [{ stage_id: stageId1, group_id: groupId1, panel_member_ids: [] }],
        }),
      });
      assert.equal(unassignRes.status, 200);

      const paAfter = await pool.query(
        'SELECT id FROM project_panel_assignments WHERE stage_id = $1 AND group_id = $2 AND panel_member_id = $3',
        [stageId1, groupId1, guideFacultyId2]
      );
      assert.equal(paAfter.rows.length, 0);
    }

    await pool.query('DELETE FROM project_designated_guides WHERE academic_year = $1', [testAcadYear]);
  });
});
