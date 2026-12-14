const pool = require('../db/pool');
const {
  calculateAttendancePercentage,
  classifyDefaulterTier,
  computeRecoveryAdvisor,
  getAttendanceSettings,
  normalizeDivisionName,
} = require('./attendanceService');

/**
 * Deterministic diagnostic pattern detector (zero hallucination risk)
 * Detects root-cause attendance patterns from subject shortfalls & daily slot logs.
 */
function analyzeStudentPattern(subjectShortfalls = [], slotStats = null) {
  const theorySubjects = subjectShortfalls.filter(s => s.category !== 'practical');
  const practicalSubjects = subjectShortfalls.filter(s => s.category === 'practical');

  const avg = (arr) => arr.length ? arr.reduce((sum, x) => sum + Number(x.percentage || 0), 0) / arr.length : 100;
  const theoryAvg = avg(theorySubjects);
  const labAvg = avg(practicalSubjects);

  const lowSubjects = subjectShortfalls.filter(s => Number(s.percentage) < 75);
  const morningPct = slotStats?.morning_pct;
  const afternoonPct = slotStats?.afternoon_pct;

  if (practicalSubjects.length > 0 && labAvg < 65 && theoryAvg >= 75) {
    return {
      patternCode: 'LAB_AVOIDANCE',
      diagnosis: `Selective laboratory absenteeism detected (Practical avg ${labAvg.toFixed(1)}% vs Theory avg ${theoryAvg.toFixed(1)}%). Immediate make-up practical sessions required to safeguard Term Work marks.`,
    };
  }

  if (theorySubjects.length > 0 && theoryAvg < 70 && labAvg >= 75) {
    return {
      patternCode: 'THEORY_SKIP',
      diagnosis: `Theory lecture shortfall detected (Theory avg ${theoryAvg.toFixed(1)}% while Practical avg is ${labAvg.toFixed(1)}%). Compensatory unit worksheets and lecture attendance recovery needed.`,
    };
  }

  if (morningPct !== null && morningPct !== undefined && afternoonPct !== null && afternoonPct !== undefined && (afternoonPct - morningPct) >= 15 && morningPct < 70) {
    return {
      patternCode: 'MORNING_SLOT_TRUANCY',
      diagnosis: `Morning-slot attendance drop detected (${morningPct.toFixed(1)}% in Slots 1–2 vs ${afternoonPct.toFixed(1)}% in afternoon sessions). Punctuality mentoring advised.`,
    };
  }

  if (lowSubjects.length > 0 && lowSubjects.length <= 2 && subjectShortfalls.length >= 4) {
    const names = lowSubjects.map(s => s.subject_code || s.subject_name).join(', ');
    return {
      patternCode: 'SUBJECT_SPECIFIC_SHORTFALL',
      diagnosis: `Localized shortfall concentrated in ${names}. Targeted subject teacher mentoring and topic catch-up recommended.`,
    };
  }

  return {
    patternCode: 'UNIFORM_ABSENTEEISM',
    diagnosis: `Broad attendance shortfall across ${lowSubjects.length} of ${subjectShortfalls.length} enrolled subjects. Mandatory Class Teacher & parent counseling required.`,
  };
}

/**
 * Generates NBA/NAAC-compliant remedial tasks + pre-filled undertaking text.
 */
function synthesizeActionPlan({ student, overallPercentage, tier, subjectShortfalls, patternInfo, thresholdPct = 75 }) {
  const lowSubjects = subjectShortfalls.filter(s => Number(s.percentage) < thresholdPct);
  const remedialTasks = [];

  for (const subj of lowSubjects) {
    const advisor = computeRecoveryAdvisor(subj.attended, subj.total, thresholdPct);
    if (subj.category === 'practical') {
      remedialTasks.push({
        subject_code: subj.subject_code,
        subject_name: subj.subject_name,
        task_type: 'MAKEUP_LAB',
        description: `Complete pending practical experiments and viva verification with faculty (${subj.attended}/${subj.total}, ${subj.percentage}%).`,
        classes_needed: advisor.classesNeeded,
        due_days: tier === 'CRITICAL' ? 7 : 14,
        completed: false,
      });
    } else {
      remedialTasks.push({
        subject_code: subj.subject_code,
        subject_name: subj.subject_name,
        task_type: 'COMPENSATORY_WORKSHEET',
        description: `Submit compensatory technical worksheet covering missed lectures and attend next ${Math.max(1, advisor.classesNeeded)} classes consecutively.`,
        classes_needed: advisor.classesNeeded,
        due_days: tier === 'CRITICAL' ? 7 : 14,
        completed: false,
      });
    }
  }

  if (remedialTasks.length === 0) {
    remedialTasks.push({
      subject_code: 'GENERAL',
      subject_name: 'Overall Attendance Recovery',
      task_type: 'MENTOR_COUNSELING',
      description: 'Attend mandatory mentor counseling session and maintain 100% attendance for the next 15 working days.',
      classes_needed: 0,
      due_days: 7,
      completed: false,
    });
  }

  const undertakingText =
    `I, ${student.name} (Roll No: ${student.roll_no}, PRN: ${student.university_prn || student.enrollment_no}, Division: ${student.division}), ` +
    `acknowledge that my attendance is currently ${Number(overallPercentage).toFixed(2)}%, which is below the mandatory ${thresholdPct}% SPPU/institutional requirement. ` +
    `I undertake to complete all ${remedialTasks.length} assigned remedial deliverables and maintain regular attendance in the upcoming month, failing which I accept detention/term-work penalty as per university norms.`;

  return {
    pattern_code: patternInfo.patternCode,
    counseling_mandatory: true,
    parent_intimation_required: tier === 'CRITICAL' || tier === 'HIGH',
    mentor_meeting_within_days: tier === 'CRITICAL' ? 3 : 7,
    remedial_tasks: remedialTasks,
    undertaking_text: undertakingText,
  };
}

/**
 * Optional LLM enrichment if GEMINI_API_KEY is configured; gracefully falls back to deterministic output.
 */
async function maybeEnrichWithLLM(student, overallPercentage, tier, subjectShortfalls, deterministicPlan, deterministicDiagnosis) {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return { aiPatternAnalysis: deterministicDiagnosis, actionPlan: deterministicPlan, usedLLM: false };
  }

  try {
    const prompt = [
      'You are an academic advisor at an SPPU Computer Engineering department.',
      `Student: ${student.name} (${student.division}), Overall Attendance: ${overallPercentage}%, Tier: ${tier}.`,
      `Shortfalls: ${JSON.stringify(subjectShortfalls)}.`,
      `Base diagnosis: ${deterministicDiagnosis}`,
      'Return ONLY compact JSON with keys "diagnosis" (string, max 2 sentences) and "mentor_note" (string, max 1 sentence).',
    ].join('\n');

    const resp = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(apiKey)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          contents: [{ parts: [{ text: prompt }] }],
          generationConfig: { temperature: 0.2, maxOutputTokens: 250 },
        }),
        signal: AbortSignal.timeout(4000),
      }
    );
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const data = await resp.json();
    const rawText = data?.candidates?.[0]?.content?.parts?.[0]?.text || '';
    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    if (!jsonMatch) throw new Error('No JSON in LLM response');
    const parsed = JSON.parse(jsonMatch[0]);
    return {
      aiPatternAnalysis: parsed.diagnosis || deterministicDiagnosis,
      actionPlan: {
        ...deterministicPlan,
        mentor_note: parsed.mentor_note || undefined,
      },
      usedLLM: true,
    };
  } catch {
    return { aiPatternAnalysis: deterministicDiagnosis, actionPlan: deterministicPlan, usedLLM: false };
  }
}

/**
 * Executes SQL aggregation + Defaulter Audit generation for a division & month.
 */
async function runDefaulterAudit({ division, month, academicYear = '2026-27', semester = 7 }) {
  const normDiv = normalizeDivisionName(division);
  const settings = await getAttendanceSettings(academicYear, semester);

  // Pull monthly ledger for this division + month
  const ledgerRes = await pool.query(
    `SELECT s.id AS student_id, s.roll_no, s.enrollment_no,
            COALESCE(NULLIF(s.university_prn, ''), CASE WHEN s.enrollment_no ~ '^7[0-9A-Za-z]+$' THEN UPPER(TRIM(s.enrollment_no)) ELSE NULL END) AS university_prn,
            s.division, s.mobile, u.name, u.email,
            sma.subject_id, sub.code AS subject_code, sub.name AS subject_name, sub.subject_type,
            sma.total_lectures, sma.attended_lectures, sma.od_medical_lectures
     FROM students s
     JOIN users u ON u.id = s.user_id
     JOIN student_monthly_attendance sma ON sma.student_id = s.id
     JOIN subjects sub ON sub.id = sma.subject_id
     WHERE LOWER(TRIM(s.division)) = LOWER(TRIM($1))
       AND sma.month = $2
       AND sma.academic_year = $3
       AND sma.session_type = 'ALL'
     ORDER BY NULLIF(regexp_replace(COALESCE(NULLIF(s.university_prn, ''), CASE WHEN s.enrollment_no ~ '^7[0-9A-Za-z]+$' THEN UPPER(TRIM(s.enrollment_no)) ELSE NULL END), '[^0-9]', '', 'g'), '')::bigint ASC NULLS LAST, COALESCE(NULLIF(s.university_prn, ''), UPPER(TRIM(s.enrollment_no))) ASC, sub.code ASC`,
    [normDiv, month, academicYear]
  );

  // Group by student
  const byStudent = new Map();
  for (const row of ledgerRes.rows) {
    if (!byStudent.has(row.student_id)) {
      byStudent.set(row.student_id, {
        student: {
          id: row.student_id,
          roll_no: row.roll_no,
          enrollment_no: row.enrollment_no,
          university_prn: row.university_prn || null,
          division: row.division,
          mobile: row.mobile,
          name: row.name,
          email: row.email,
        },
        subjects: [],
        total: 0,
        attended: 0,
        od: 0,
      });
    }
    const entry = byStudent.get(row.student_id);
    const subjCalc = calculateAttendancePercentage(
      row.attended_lectures,
      row.total_lectures,
      row.od_medical_lectures,
      settings.include_od_in_percentage
    );
    entry.subjects.push({
      subject_id: row.subject_id,
      subject_code: row.subject_code,
      subject_name: row.subject_name,
      category: row.subject_type === 'practical' ? 'practical' : 'theory',
      attended: subjCalc.attendedEffective,
      total: subjCalc.total,
      percentage: subjCalc.percentage,
    });
    entry.total += row.total_lectures;
    entry.attended += row.attended_lectures;
    entry.od += row.od_medical_lectures;
  }

  // Morning vs afternoon slot stats from daily sessions (best-effort)
  const slotStatsRes = await pool.query(
    `SELECT ar.student_id,
            ROUND(100.0 * SUM(CASE WHEN sess.start_time IN ('08:00','09:00','10:15') AND ar.status IN ('PRESENT','LATE','ON_DUTY','MEDICAL') THEN 1 ELSE 0 END)
              / NULLIF(SUM(CASE WHEN sess.start_time IN ('08:00','09:00','10:15') THEN 1 ELSE 0 END), 0), 2) AS morning_pct,
            ROUND(100.0 * SUM(CASE WHEN sess.start_time NOT IN ('08:00','09:00','10:15') AND ar.status IN ('PRESENT','LATE','ON_DUTY','MEDICAL') THEN 1 ELSE 0 END)
              / NULLIF(SUM(CASE WHEN sess.start_time NOT IN ('08:00','09:00','10:15') THEN 1 ELSE 0 END), 0), 2) AS afternoon_pct
     FROM attendance_records ar
     JOIN attendance_sessions sess ON sess.id = ar.session_id
     WHERE sess.academic_year = $1
       AND TO_CHAR(sess.session_date, 'YYYY-MM') = $2
       AND LOWER(TRIM(sess.division)) = LOWER(TRIM($3))
       AND sess.status IN ('CONDUCTED', 'LOCKED')
     GROUP BY ar.student_id`,
    [academicYear, month, normDiv]
  );
  const slotStatsByStudent = new Map(slotStatsRes.rows.map(r => [r.student_id, r]));

  const client = await pool.connect();
  const defaulters = [];
  let safeCount = 0;

  try {
    await client.query('BEGIN');

    for (const [studentId, data] of byStudent.entries()) {
      const overall = calculateAttendancePercentage(
        data.attended,
        data.total,
        data.od,
        settings.include_od_in_percentage
      );
      const tier = classifyDefaulterTier(overall.percentage, settings);
      if (tier === 'SAFE') {
        safeCount++;
        // If previously flagged in DRAFT for this month and now recovered via OD/edits, remove DRAFT
        await client.query(
          `DELETE FROM attendance_defaulter_audits
           WHERE division = $1 AND month = $2 AND academic_year = $3 AND student_id = $4 AND audit_status = 'DRAFT'`,
          [normDiv, month, academicYear, studentId]
        );
        continue;
      }

      const patternInfo = analyzeStudentPattern(data.subjects, slotStatsByStudent.get(studentId));
      const basePlan = synthesizeActionPlan({
        student: data.student,
        overallPercentage: overall.percentage,
        tier,
        subjectShortfalls: data.subjects,
        patternInfo,
        thresholdPct: settings.min_threshold,
      });

      const enriched = await maybeEnrichWithLLM(
        data.student,
        overall.percentage,
        tier,
        data.subjects,
        basePlan,
        patternInfo.diagnosis
      );

      const saved = await client.query(
        `INSERT INTO attendance_defaulter_audits
           (division, month, academic_year, semester, student_id, overall_percentage, defaulter_tier,
            subject_shortfalls, ai_pattern_analysis, action_plan, recovery_target_percentage, audit_status, updated_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9,$10::jsonb,$11,'DRAFT',NOW())
         ON CONFLICT (division, month, academic_year, student_id)
         DO UPDATE SET
           overall_percentage = EXCLUDED.overall_percentage,
           defaulter_tier = EXCLUDED.defaulter_tier,
           subject_shortfalls = EXCLUDED.subject_shortfalls,
           ai_pattern_analysis = CASE
             WHEN attendance_defaulter_audits.audit_status = 'DRAFT' THEN EXCLUDED.ai_pattern_analysis
             ELSE attendance_defaulter_audits.ai_pattern_analysis END,
           action_plan = CASE
             WHEN attendance_defaulter_audits.audit_status = 'DRAFT' THEN EXCLUDED.action_plan
             ELSE attendance_defaulter_audits.action_plan END,
           updated_at = NOW()
         RETURNING *`,
        [
          normDiv,
          month,
          academicYear,
          Number(semester),
          studentId,
          overall.percentage,
          tier,
          JSON.stringify(data.subjects),
          enriched.aiPatternAnalysis,
          JSON.stringify(enriched.actionPlan),
          settings.min_threshold,
        ]
      );

      defaulters.push({ ...saved.rows[0], student: data.student });
    }

    await client.query('COMMIT');
    return {
      division: normDiv,
      month,
      academic_year: academicYear,
      total_evaluated: byStudent.size,
      safe_count: safeCount,
      defaulter_count: defaulters.length,
      defaulters,
    };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

module.exports = {
  analyzeStudentPattern,
  synthesizeActionPlan,
  runDefaulterAudit,
};
