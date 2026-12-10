import React, { useEffect, useState } from 'react';
import api from '../../api/axios';
import toast from 'react-hot-toast';

const COHORT_RULES = {
  SE: {
    label: 'SE (Second Year)',
    defaultDivisions: ['SE Comp 1', 'SE Comp 2', 'SE Comp 3', 'SE Comp 4'],
    allowedFromSems: [3, 4],
    semLabels: {
      3: 'Semester 3 (SE Sem 1 - Odd Term)',
      4: 'Semester 4 (SE Sem 2 - Even Term)',
      5: 'Semester 5 (Promotes SE → TE)',
    },
  },
  TE: {
    label: 'TE (Third Year)',
    defaultDivisions: ['TE Comp 1', 'TE Comp 2', 'TE Comp 3'],
    allowedFromSems: [5, 6],
    semLabels: {
      5: 'Semester 5 (TE Sem 1 - Odd Term)',
      6: 'Semester 6 (TE Sem 2 - Even Term)',
      7: 'Semester 7 (Promotes TE → BE)',
    },
  },
};

function matchesCohortDivision(div, cohort) {
  return new RegExp(`^${cohort}(\\s|$)`, 'i').test(String(div || '').trim());
}

function mapDivYearPrefix(div, targetYear) {
  const clean = String(div || '').trim();
  if (/^(FE|SE|TE|BE)\s+Comp\s+\d+$/i.test(clean)) {
    return clean.replace(/^(FE|SE|TE|BE)/i, targetYear);
  }
  if (/^(FE|SE|TE|BE)\s+\d+$/i.test(clean)) {
    return clean.replace(/^(FE|SE|TE|BE)\s+(\d+)$/i, `${targetYear} Comp $2`);
  }
  return clean;
}

export default function TermRollover() {
  const [statusData, setStatusData] = useState(null);
  const [loading, setLoading] = useState(true);
  const [previewData, setPreviewData] = useState(null);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [executing, setExecuting] = useState(false);
  const [switching, setSwitching] = useState(false);

  // Form State (Cohort-locked: SE -> 3->4, 4->5(TE); TE -> 5->6, 6->7(BE))
  const [cohort, setCohort] = useState('TE');
  const [fromSem, setFromSem] = useState(5);
  const [toSem, setToSem] = useState(6);
  const [academicYear, setAcademicYear] = useState('2026-27');
  const [selectedDivisions, setSelectedDivisions] = useState(['TE Comp 1', 'TE Comp 2', 'TE Comp 3']);
  const [advanceStudents, setAdvanceStudents] = useState(true);
  const [autoAssignFaculty, setAutoAssignFaculty] = useState(true);
  const [initPublishStatus, setInitPublishStatus] = useState(true);

  // Test Rollback State
  const [rollbackFromSem, setRollbackFromSem] = useState(6);
  const [rollbackToSem, setRollbackToSem] = useState(5);
  const [cleanupTestMappings, setCleanupTestMappings] = useState(true);
  const [cleanupDraftStatus, setCleanupDraftStatus] = useState(true);
  const [rollingBack, setRollingBack] = useState(false);

  // Quick switcher target
  const [quickSwitchSem, setQuickSwitchSem] = useState(6);

  const getCohortDivisionsFromStatus = (data, targetCohort) => {
    const dbDivs = Array.from(
      new Set(
        (data?.studentBreakdown || [])
          .map(b => b.division)
          .filter(d => matchesCohortDivision(d, targetCohort))
      )
    );
    return dbDivs.length > 0 ? dbDivs : COHORT_RULES[targetCohort].defaultDivisions;
  };

  const fetchStatus = (activeCohort = cohort) => {
    setLoading(true);
    api.get(`/hod/term-rollover/status?academic_year=${encodeURIComponent(academicYear)}`)
      .then(res => {
        setStatusData(res.data);
        const cohortDivs = getCohortDivisionsFromStatus(res.data, activeCohort);
        setSelectedDivisions(prev => {
          const filtered = prev.filter(d => matchesCohortDivision(d, activeCohort) && cohortDivs.includes(d));
          return filtered.length > 0 ? filtered : cohortDivs;
        });
      })
      .catch(err => {
        console.error(err);
        toast.error('Failed to load rollover status');
      })
      .finally(() => setLoading(false));
  };

  useEffect(() => {
    fetchStatus(cohort);
  }, [academicYear]);

  const handleCohortChange = (nextCohort) => {
    if (nextCohort === cohort) return;
    const rule = COHORT_RULES[nextCohort];
    const defaultFrom = rule.allowedFromSems[0];
    setCohort(nextCohort);
    setFromSem(defaultFrom);
    setToSem(defaultFrom + 1);
    setSelectedDivisions(getCohortDivisionsFromStatus(statusData, nextCohort));
    setRollbackFromSem(defaultFrom + 1);
    setRollbackToSem(defaultFrom);
    setQuickSwitchSem(defaultFrom + 1);
  };

  const handleFromSemChange = (nextFrom) => {
    const allowed = COHORT_RULES[cohort].allowedFromSems;
    const validFrom = allowed.includes(nextFrom) ? nextFrom : allowed[0];
    setFromSem(validFrom);
    setToSem(validFrom + 1);
  };

  // Load preview whenever key parameters change
  useEffect(() => {
    if (fromSem && toSem && fromSem !== toSem && selectedDivisions.length > 0) {
      setLoadingPreview(true);
      api.post('/hod/term-rollover/preview', {
        cohort,
        fromSemester: fromSem,
        toSemester: toSem,
        academicYear,
        divisions: selectedDivisions
      })
        .then(res => setPreviewData(res.data))
        .catch(console.error)
        .finally(() => setLoadingPreview(false));
    } else {
      setPreviewData(null);
    }
  }, [cohort, fromSem, toSem, academicYear, selectedDivisions]);

  const toggleDivision = (div) => {
    if (selectedDivisions.includes(div)) {
      if (selectedDivisions.length > 1) {
        setSelectedDivisions(selectedDivisions.filter(d => d !== div));
      }
    } else {
      setSelectedDivisions([...selectedDivisions, div]);
    }
  };

  const handleExecute = async () => {
    if (fromSem === toSem) {
      toast.error('Source and Target semesters cannot be the same!');
      return;
    }

    const promoLine = previewData?.promotesYear
      ? `\n• Auto-promotes Class Year: ${previewData.fromYear} → ${previewData.toYear} (${previewData.targetDivisions?.join(', ')})`
      : '';
    const confirmMsg = `Are you sure you want to transition ${previewData?.eligibleStudentsCount || 0} ${cohort} student(s) from Semester ${fromSem} to Semester ${toSem} (${academicYear})?${promoLine}\n\nThis will update semester status, allocate Semester ${toSem} subjects, and initialize clean evaluation sheets.`;
    if (!window.confirm(confirmMsg)) return;

    setExecuting(true);
    try {
      const res = await api.post('/hod/term-rollover/execute', {
        cohort,
        fromSemester: fromSem,
        toSemester: toSem,
        academicYear,
        divisions: selectedDivisions,
        advanceStudents,
        autoAssignFaculty,
        initPublishStatus
      });

      toast.success(res.data.message || 'Term Rollover completed successfully!');
      fetchStatus(cohort);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Rollover execution failed');
    } finally {
      setExecuting(false);
    }
  };

  const getRollbackMatchDivisions = (fromS) => {
    if (fromS === 5 && cohort === 'SE') return selectedDivisions.map(d => mapDivYearPrefix(d, 'TE'));
    if (fromS === 7 && cohort === 'TE') return selectedDivisions.map(d => mapDivYearPrefix(d, 'BE'));
    return selectedDivisions;
  };

  const handleRollback = async () => {
    if (rollbackFromSem === rollbackToSem) {
      toast.error('Current and Previous semesters cannot be the same!');
      return;
    }
    const targetRollbackDivs = getRollbackMatchDivisions(rollbackFromSem);
    const studentsInFromSem = (statusData?.studentBreakdown || [])
      .filter(b => Number(b.current_semester) === Number(rollbackFromSem) && targetRollbackDivs.includes(b.division))
      .reduce((sum, b) => sum + parseInt(b.student_count, 10), 0);

    const yearRestoreNote = (rollbackFromSem === 5 && rollbackToSem === 4)
      ? ' (also restores TE → SE)'
      : (rollbackFromSem === 7 && rollbackToSem === 6)
        ? ' (also restores BE → TE)'
        : '';

    const confirmMsg = `TEST ROLLBACK: Move ${studentsInFromSem} student(s) back from Semester ${rollbackFromSem} to Semester ${rollbackToSem}${yearRestoreNote} (${targetRollbackDivs.join(', ')})?`
      + (cleanupTestMappings || cleanupDraftStatus
        ? `\n\nThis will also clean up test Semester ${rollbackFromSem} faculty mappings & draft result sheets (blocked automatically if any marks or published results exist).`
        : '');
    if (!window.confirm(confirmMsg)) return;

    setRollingBack(true);
    try {
      const res = await api.post('/hod/term-rollover/rollback', {
        fromSemester: rollbackFromSem,
        toSemester: rollbackToSem,
        academicYear,
        divisions: targetRollbackDivs,
        revertStudents: true,
        cleanupTestMappings,
        cleanupDraftStatus,
      });
      toast.success(res.data.message || 'Rolled back to previous semester cleanly!');
      fetchStatus(cohort);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Rollback failed');
    } finally {
      setRollingBack(false);
    }
  };

  const handleQuickSwitch = async () => {
    const confirmMsg = `Switch active working semester to Semester ${quickSwitchSem} for ${selectedDivisions.join(', ')}?`;
    if (!window.confirm(confirmMsg)) return;

    setSwitching(true);
    try {
      const res = await api.post('/hod/term-rollover/switch-active-semester', {
        targetSemester: quickSwitchSem,
        divisions: selectedDivisions
      });
      toast.success(res.data.message);
      fetchStatus(cohort);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Switch failed');
    } finally {
      setSwitching(false);
    }
  };

  const availableDivisions = getCohortDivisionsFromStatus(statusData, cohort);
  const rollbackMatchDivisions = getRollbackMatchDivisions(rollbackFromSem);
  const rollbackEligibleCount = (statusData?.studentBreakdown || [])
    .filter(b => Number(b.current_semester) === Number(rollbackFromSem) && rollbackMatchDivisions.includes(b.division))
    .reduce((sum, b) => sum + parseInt(b.student_count, 10), 0);

  const activeCohortRule = COHORT_RULES[cohort];
  const isYearPromotion = (cohort === 'SE' && fromSem === 4 && toSem === 5) || (cohort === 'TE' && fromSem === 6 && toSem === 7);

  return (
    <div className="p-4 sm:p-6 lg:p-8 w-full max-w-6xl mx-auto space-y-6">
      {/* Page Header */}
      <div className="pb-4 border-b border-rule flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold text-ink">Academic Term Rollover</h1>
          <p className="text-xs text-draft font-medium mt-1">
            Manage semester progression, allocate new semester course mappings to faculty, and start fresh evaluation cycles.
          </p>
        </div>

        {/* Academic Year Selector */}
        <div className="flex items-center gap-2.5">
          <label htmlFor="ay-select" className="text-xs font-semibold text-draft uppercase tracking-wider">
            Academic Year:
          </label>
          <select
            id="ay-select"
            value={academicYear}
            onChange={(e) => setAcademicYear(e.target.value)}
            className="input-field w-auto py-1.5 text-xs font-bold font-mono"
          >
            {(statusData?.availableYears || ['2026-27', '2025-26', '2024-25']).map(yr => (
              <option key={yr} value={yr}>{yr}</option>
            ))}
          </select>
        </div>
      </div>

      {loading ? (
        <div className="text-center py-16 text-sm text-draft font-medium">Loading department semester state…</div>
      ) : (
        <>
          {/* ─── STATUS SUMMARY METRICS ─── */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
            {/* Metric 1 */}
            <div className="panel p-5">
              <span className="text-xs font-semibold text-draft uppercase tracking-wider">Active Cohort Students</span>
              <p className="text-3xl font-bold font-mono text-ink mt-2 tabular-num">
                {statusData?.studentBreakdown?.reduce((sum, r) => sum + parseInt(r.student_count, 10), 0) || 0}
              </p>
              <div className="mt-2.5 flex flex-wrap gap-1.5">
                {statusData?.studentBreakdown?.map((b, idx) => (
                  <span key={idx} className="text-[11px] font-medium bg-paper text-ink px-2 py-0.5 rounded border border-rule">
                    Sem {b.current_semester} ({b.division}): <strong className="font-mono">{b.student_count}</strong>
                  </span>
                ))}
              </div>
            </div>

            {/* Metric 2 */}
            <div className="panel p-5">
              <span className="text-xs font-semibold text-draft uppercase tracking-wider">Department Faculty</span>
              <p className="text-3xl font-bold font-mono text-navy mt-2 tabular-num">
                {statusData?.totalFaculty || 0}
              </p>
              <p className="text-xs text-draft mt-2">Available academic teaching staff</p>
            </div>

            {/* Metric 3 */}
            <div className="panel p-5">
              <span className="text-xs font-semibold text-draft uppercase tracking-wider">Sem 5 vs Sem 6 Subjects</span>
              <p className="text-3xl font-bold font-mono text-pass mt-2 tabular-num">
                {statusData?.subjects?.filter(s => s.semester === 5).length || 0} / {statusData?.subjects?.filter(s => s.semester === 6).length || 0}
              </p>
              <p className="text-xs text-draft mt-2">Core Theory, Elective I &amp; Practicals</p>
            </div>

            {/* Metric 4 */}
            <div className="panel p-5">
              <span className="text-xs font-semibold text-draft uppercase tracking-wider">Sem 5 Result Status</span>
              <div className="mt-2 space-y-1">
                {statusData?.publishStatuses?.filter(p => p.semester === 5).map((p, i) => (
                  <div key={i} className="flex items-center justify-between text-xs py-0.5">
                    <span className="font-medium text-ink">{p.division}:</span>
                    <span className="badge-published text-[10px] uppercase font-bold">
                      {p.status}
                    </span>
                  </div>
                ))}
                {(!statusData?.publishStatuses || statusData?.publishStatuses?.length === 0) && (
                  <span className="text-xs text-draft italic">No published records</span>
                )}
              </div>
            </div>
          </div>

          {/* ─── MAIN ROLLOVER CONFIGURATION WIZARD ─── */}
          <div className="panel overflow-hidden">
            <div className="px-6 py-4 bg-navy text-white flex items-center justify-between border-b border-navy">
              <div>
                <h2 className="text-lg font-bold text-white tracking-tight">Semester Transition Wizard</h2>
                <p className="text-xs text-blue-200 mt-0.5 font-normal">
                  Transition from your completed semester (e.g. Sem 5) to the upcoming semester (e.g. Sem 6).
                </p>
              </div>
              <span className="px-3 py-1 bg-white/10 rounded text-xs font-mono font-medium text-white border border-white/20">
                Academic Year {academicYear}
              </span>
            </div>

            <div className="p-4 sm:p-6 space-y-6">
              {/* Step 0: Cohort Selector (SE vs TE) */}
              <div className="space-y-2 pb-5 border-b border-rule">
                <label className="input-label">
                  Class Cohort (Allowed Paths Only)
                </label>
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  {(['SE', 'TE']).map((key) => {
                    const active = cohort === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        onClick={() => handleCohortChange(key)}
                        className={`p-3.5 rounded border text-left transition-colors ${
                          active
                            ? 'bg-navy text-white border-navy shadow-sm'
                            : 'bg-white text-ink border-rule hover:bg-paper'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-bold">{COHORT_RULES[key].label}</span>
                          <span className={`text-[10px] font-mono px-2 py-0.5 rounded uppercase font-semibold ${
                            active ? 'bg-white/15 text-white' : 'bg-paper text-draft border border-rule'
                          }`}>
                            {key === 'SE' ? 'Sem 3→4, 4→5 (TE)' : 'Sem 5→6, 6→7 (BE)'}
                          </span>
                        </div>
                        <p className={`text-xs mt-1 ${active ? 'text-blue-100' : 'text-draft'}`}>
                          {key === 'SE'
                            ? 'Only Sem 3 → 4 or Sem 4 → 5 allowed. After Sem 4 → 5, SE students automatically promote to TE.'
                            : 'Only Sem 5 → 6 or Sem 6 → 7 allowed. After Sem 6 → 7, TE students automatically promote to BE.'}
                        </p>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Step 1: Semester Selectors (Locked to valid transitions) */}
              <div className="grid grid-cols-1 md:grid-cols-2 gap-5 pb-6 border-b border-rule">
                {/* Source Semester */}
                <div className="space-y-1.5">
                  <label className="input-label">
                    Step 1: Current Completed Semester (Source)
                  </label>
                  <select
                    value={fromSem}
                    onChange={(e) => handleFromSemChange(parseInt(e.target.value, 10))}
                    className="input-field font-semibold"
                  >
                    {activeCohortRule.allowedFromSems.map(s => (
                      <option key={s} value={s}>
                        {activeCohortRule.semLabels[s] || `Semester ${s}`}
                      </option>
                    ))}
                  </select>
                  <p className="text-xs text-draft">
                    Existing marks and records for this semester will be safely preserved in history.
                  </p>
                </div>

                {/* Target Semester */}
                <div className="space-y-1.5">
                  <label className="input-label">
                    Step 2: Upcoming New Semester (Target)
                  </label>
                  <select
                    value={toSem}
                    onChange={(e) => setToSem(parseInt(e.target.value, 10))}
                    className="input-field font-semibold border-navy"
                  >
                    <option value={fromSem + 1}>
                      {activeCohortRule.semLabels[fromSem + 1] || `Semester ${fromSem + 1}`}
                    </option>
                  </select>
                  {isYearPromotion ? (
                    <p className="text-xs text-maroon font-semibold">
                      Auto-Promotion: All selected {cohort} students will automatically move to{' '}
                      <strong>{cohort === 'SE' ? 'TE (Third Year)' : 'BE (Final Year)'}</strong> in Semester {toSem}.
                    </p>
                  ) : (
                    <p className="text-xs text-navy font-medium">
                      Fresh evaluations, marks sheets, and assignment trackers will open for Semester {toSem}.
                    </p>
                  )}
                </div>
              </div>

              {/* Step 2: Target Divisions */}
              <div className="space-y-2 pb-6 border-b border-rule">
                <label className="input-label">
                  Target Class Divisions
                </label>
                <div className="flex flex-wrap gap-2.5">
                  {availableDivisions.map(div => {
                    const isSelected = selectedDivisions.includes(div);
                    return (
                      <button
                        key={div}
                        type="button"
                        onClick={() => toggleDivision(div)}
                        className={`px-4 py-2 text-xs font-semibold rounded border transition-colors ${
                          isSelected
                            ? 'bg-navy text-white border-navy'
                            : 'bg-white text-ink border-rule hover:bg-paper'
                        }`}
                      >
                        {isSelected ? '✓ ' : '+ '}{div}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* Step 3: Automated Actions Checklist */}
              <div className="space-y-3 pb-6 border-b border-rule">
                <label className="input-label">
                  Automated Rollover Actions
                </label>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3.5">
                  {/* Action 1 */}
                  <label className="p-3.5 bg-paper/60 hover:bg-paper border border-rule rounded cursor-pointer flex items-start gap-3 transition-colors">
                    <input
                      type="checkbox"
                      checked={advanceStudents}
                      onChange={(e) => setAdvanceStudents(e.target.checked)}
                      className="mt-0.5 rounded text-navy focus:ring-navy"
                    />
                    <div>
                      <span className="text-xs font-bold text-ink block">Promote Students</span>
                      <p className="text-xs text-draft mt-1 leading-normal">
                        Advances all {previewData?.eligibleStudentsCount || 0} students from Sem {fromSem} to Sem {toSem}.
                      </p>
                    </div>
                  </label>

                  {/* Action 2 */}
                  <label className="p-3.5 bg-paper/60 hover:bg-paper border border-rule rounded cursor-pointer flex items-start gap-3 transition-colors">
                    <input
                      type="checkbox"
                      checked={autoAssignFaculty}
                      onChange={(e) => setAutoAssignFaculty(e.target.checked)}
                      className="mt-0.5 rounded text-navy focus:ring-navy"
                    />
                    <div>
                      <span className="text-xs font-bold text-ink block">Allocate Faculty</span>
                      <p className="text-xs text-draft mt-1 leading-normal">
                        Maps department teachers to Sem {toSem} subjects across {selectedDivisions.join(', ')}.
                      </p>
                    </div>
                  </label>

                  {/* Action 3 */}
                  <label className="p-3.5 bg-paper/60 hover:bg-paper border border-rule rounded cursor-pointer flex items-start gap-3 transition-colors">
                    <input
                      type="checkbox"
                      checked={initPublishStatus}
                      onChange={(e) => setInitPublishStatus(e.target.checked)}
                      className="mt-0.5 rounded text-navy focus:ring-navy"
                    />
                    <div>
                      <span className="text-xs font-bold text-ink block">Initialize Clean Sheets</span>
                      <p className="text-xs text-draft mt-1 leading-normal">
                        Prepares fresh marks sheets in 'draft' mode ready for evaluation.
                      </p>
                    </div>
                  </label>
                </div>
              </div>

              {/* Step 4: Preview Diff Box */}
              {loadingPreview ? (
                <div className="text-center py-4 text-xs text-draft">Calculating transition impact…</div>
              ) : previewData ? (
                <div className="bg-blue-50/70 border border-blue-200 rounded p-4">
                  <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
                    <h3 className="text-xs font-bold text-navy uppercase tracking-wider">
                      Simulation Preview: Transition to Semester {toSem}
                    </h3>
                    {previewData.promotesYear && (
                      <span className="px-2 py-0.5 text-[10px] font-mono font-bold uppercase bg-amber-100 text-maroon border border-amber-300 rounded">
                        Auto Year Promotion: {previewData.fromYear} → {previewData.toYear} ({previewData.targetDivisions?.join(', ')})
                      </span>
                    )}
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3 text-xs text-ink">
                    <div>
                      <span className="font-semibold text-draft">Students to Promote:</span>{' '}
                      <span className="text-ink font-bold font-mono text-sm ml-1">{previewData.eligibleStudentsCount}</span>
                      <p className="text-draft text-[11px] mt-0.5">from {selectedDivisions.join(', ')}</p>
                    </div>

                    <div>
                      <span className="font-semibold text-draft">New Semester Subjects:</span>{' '}
                      <span className="text-ink font-bold font-mono text-sm ml-1">{previewData.targetSubjectsCount} Courses</span>
                      <p className="text-draft text-[11px] mt-0.5 truncate">
                        {previewData.targetSubjects?.map(s => s.code).join(', ') || 'None registered'}
                      </p>
                    </div>

                    <div>
                      <span className="font-semibold text-draft">Target Evaluation Sheets:</span>{' '}
                      <span className={`font-bold font-mono text-sm ml-1 ${previewData.existingTargetMarksCount > 0 ? 'text-amber-800' : 'text-pass'}`}>
                        {previewData.existingTargetMarksCount > 0 ? `${previewData.existingTargetMarksCount} records` : '100% Fresh (0 marks)'}
                      </span>
                    </div>
                  </div>
                </div>
              ) : null}

              {/* Execute Rollover Button */}
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 pt-2">
                <p className="text-xs text-draft">
                  All Sem {fromSem} mark sheets and result transcripts remain intact and viewable anytime.
                </p>

                <button
                  type="button"
                  onClick={handleExecute}
                  disabled={executing || fromSem === toSem}
                  className="btn-primary text-xs flex items-center justify-center gap-2"
                >
                  {executing ? 'Executing Rollover…' : `Execute Rollover to Semester ${toSem}`}
                </button>
              </div>
            </div>
          </div>

          {/* ─── TEST ROLLBACK TO PREVIOUS SEMESTER UTILITY ─── */}
          <div className="panel border-l-4 border-l-maroon p-5 space-y-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="text-sm font-bold text-ink">Test Rollback to Previous Semester</h3>
                  <span className="px-2 py-0.5 text-[10px] font-mono font-bold uppercase bg-amber-50 text-pending border border-pending rounded">
                    Safe Test Reset
                  </span>
                </div>
                <p className="text-xs text-draft mt-1 max-w-2xl">
                  Tested a forward rollover (e.g. Sem 5 → Sem 6)? Revert selected divisions back to the previous semester and clean up test Sem {rollbackFromSem} faculty mappings &amp; draft status sheets. Automatically blocked if marks or published results exist in Sem {rollbackFromSem}.
                </p>
              </div>
              <div className="text-xs font-mono text-ink bg-paper px-3 py-1.5 border border-rule rounded">
                In Sem {rollbackFromSem} ({rollbackMatchDivisions.join(', ')}): <strong>{rollbackEligibleCount}</strong> student(s)
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
              <div>
                <label className="input-label">Roll Back From (Current)</label>
                <select
                  value={rollbackFromSem}
                  onChange={(e) => setRollbackFromSem(parseInt(e.target.value, 10))}
                  className="input-field py-1.5 text-xs font-semibold"
                >
                  {[2, 3, 4, 5, 6, 7, 8].map(s => (
                    <option key={s} value={s}>Semester {s}</option>
                  ))}
                </select>
              </div>

              <div>
                <label className="input-label">Restore Previous Sem</label>
                <select
                  value={rollbackToSem}
                  onChange={(e) => setRollbackToSem(parseInt(e.target.value, 10))}
                  className="input-field py-1.5 text-xs font-semibold"
                >
                  {[1, 2, 3, 4, 5, 6, 7].map(s => (
                    <option key={s} value={s}>Semester {s}</option>
                  ))}
                </select>
              </div>

              <div className="space-y-1.5 text-xs">
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={cleanupTestMappings}
                    onChange={(e) => setCleanupTestMappings(e.target.checked)}
                    className="rounded text-maroon"
                  />
                  <span>Clean Sem {rollbackFromSem} test faculty mappings</span>
                </label>
                <label className="flex items-center gap-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={cleanupDraftStatus}
                    onChange={(e) => setCleanupDraftStatus(e.target.checked)}
                    className="rounded text-maroon"
                  />
                  <span>Clean Sem {rollbackFromSem} draft result sheets</span>
                </label>
              </div>

              <div className="flex justify-start lg:justify-end">
                <button
                  type="button"
                  onClick={handleRollback}
                  disabled={rollingBack || rollbackFromSem === rollbackToSem}
                  className="w-full lg:w-auto px-4 py-2 bg-maroon hover:bg-maroon-dark text-white text-xs font-semibold rounded-sm transition-colors disabled:opacity-50"
                >
                  {rollingBack ? 'Rolling Back…' : `Roll Back Sem ${rollbackFromSem} → Sem ${rollbackToSem}`}
                </button>
              </div>
            </div>
          </div>

          {/* ─── QUICK ACTIVE SEMESTER TOGGLE UTILITY ─── */}
          <div className="panel p-5 flex flex-col md:flex-row md:items-center justify-between gap-4">
            <div>
              <h3 className="text-sm font-bold text-ink">Active Working Semester Switcher</h3>
              <p className="text-xs text-draft mt-0.5 max-w-xl">
                Quickly toggle active review between Semester 5 and Semester 6 evaluation sheets without re-running rollover.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2.5 flex-shrink-0">
              <select
                value={quickSwitchSem}
                onChange={(e) => setQuickSwitchSem(parseInt(e.target.value, 10))}
                className="input-field w-auto py-1.5 text-xs font-semibold"
              >
                <option value={3}>Semester 3 (SE Sem 1)</option>
                <option value={4}>Semester 4 (SE Sem 2)</option>
                <option value={5}>Semester 5 (TE Sem 1)</option>
                <option value={6}>Semester 6 (TE Sem 2)</option>
                <option value={7}>Semester 7 (BE Sem 1)</option>
              </select>

              <button
                type="button"
                onClick={handleQuickSwitch}
                disabled={switching}
                className="btn-secondary text-xs"
              >
                {switching ? 'Switching…' : `Set Active to Sem ${quickSwitchSem}`}
              </button>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
