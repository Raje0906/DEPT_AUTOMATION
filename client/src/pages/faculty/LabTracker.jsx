import React, { useState, useEffect, useCallback, useMemo } from 'react';
import toast from 'react-hot-toast';
import api from '../../api/axios';
import { sortByRollNo } from '../../utils/offlineAttendanceQueue';

export default function LabTracker() {
  const [assignments, setAssignments] = useState([]);
  const [selectedKey, setSelectedKey] = useState('');
  const [batch, setBatch] = useState('B1'); // 'B1' | 'B2' | 'B3' | 'ALL'
  const [board, setBoard] = useState(null);
  const [loading, setLoading] = useState(true);
  const [savingCell, setSavingCell] = useState(false);
  const [syncingTW, setSyncingTW] = useState(false);

  // Add/Edit Task modal
  const [taskModalOpen, setTaskModalOpen] = useState(false);
  const [taskForm, setTaskForm] = useState({
    id: null,
    task_type: 'EXPERIMENT',
    task_no: '',
    title: '',
    description: '',
    max_marks: 10,
    b1_due_date: '',
    b2_due_date: '',
    b3_due_date: '',
  });

  // TW Weight Formula modal
  const [weightsOpen, setWeightsOpen] = useState(false);
  const [weightsForm, setWeightsForm] = useState({
    attendance_weight: 5,
    experiment_weight: 7,
    assignment_weight: 7,
    timely_weight: 6,
  });

  // Review Submission Modal
  const [reviewCtx, setReviewCtx] = useState(null); // { student, taskStatus }
  const [reviewForm, setReviewForm] = useState({ marks_obtained: '', remarks: '' });
  const [reviewing, setReviewing] = useState(false);

  const selectedAssignment = useMemo(() => {
    return assignments.find(a => `${a.subject_id}::${a.division}` === selectedKey) || null;
  }, [assignments, selectedKey]);

  useEffect(() => {
    api.get('/lab-tracker/subjects?semester=5&academic_year=2026-27')
      .then(res => {
        const list = res.data.assignments || [];
        setAssignments(list);
        if (list.length > 0) {
          setSelectedKey(`${list[0].subject_id}::${list[0].division}`);
        } else {
          setLoading(false);
        }
      })
      .catch(err => {
        toast.error(err.response?.data?.error || 'Could not load lab assignments');
        setLoading(false);
      });
  }, []);

  const loadBoard = useCallback(async () => {
    if (!selectedAssignment) return;
    setLoading(true);
    try {
      const q = new URLSearchParams({
        subject_id: selectedAssignment.subject_id,
        division: selectedAssignment.division,
        semester: selectedAssignment.semester || 5,
        academic_year: '2026-27',
        batch,
      });
      const res = await api.get(`/lab-tracker/board?${q.toString()}`);
      setBoard(res.data);
      if (res.data?.config) {
        setWeightsForm({
          attendance_weight: Number(res.data.config.attendance_weight),
          experiment_weight: Number(res.data.config.experiment_weight),
          assignment_weight: Number(res.data.config.assignment_weight),
          timely_weight: Number(res.data.config.timely_weight),
        });
      }
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to load lab tracker board');
    } finally {
      setLoading(false);
    }
  }, [selectedAssignment, batch]);

  useEffect(() => {
    if (selectedAssignment) loadBoard();
  }, [selectedAssignment, batch, loadBoard]);

  const sortedStudents = useMemo(
    () => sortByRollNo(board?.students || []),
    [board?.students]
  );

  const pendingReviewCount = useMemo(() => {
    let cnt = 0;
    for (const st of sortedStudents) {
      for (const ts of st.breakdown.tasks) {
        if (ts.status === 'SUBMITTED') cnt++;
      }
    }
    return cnt;
  }, [sortedStudents]);

  const openCellAction = (student, taskStatus) => {
    if (taskStatus.submission_id && (taskStatus.file_name || taskStatus.status === 'SUBMITTED' || taskStatus.status === 'RETURNED')) {
      setReviewCtx({ student, taskStatus });
      setReviewForm({
        marks_obtained: taskStatus.marks_obtained !== null ? String(taskStatus.marks_obtained) : String(taskStatus.max_marks),
        remarks: taskStatus.remarks || '',
      });
      return;
    }
    handleToggleSubmission(student.student_id, taskStatus);
  };

  const handleToggleSubmission = async (studentId, taskStatus) => {
    if (!selectedAssignment) return;
    const nextStatus = taskStatus.status === 'CHECKED' ? 'PENDING' : 'CHECKED';
    setSavingCell(true);
    try {
      await api.post('/lab-tracker/submissions/bulk', {
        subject_id: selectedAssignment.subject_id,
        division: selectedAssignment.division,
        items: [{
          task_id: taskStatus.task_id,
          student_id: studentId,
          status: nextStatus,
        }],
      });
      await loadBoard();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to update submission');
    } finally {
      setSavingCell(false);
    }
  };

  const handleReviewSubmit = async (status) => {
    if (!reviewCtx?.taskStatus?.submission_id) return;
    setReviewing(true);
    try {
      await api.post(`/lab-tracker/submissions/${reviewCtx.taskStatus.submission_id}/review`, {
        status,
        marks_obtained: status === 'CHECKED' && reviewForm.marks_obtained !== '' ? Number(reviewForm.marks_obtained) : null,
        remarks: reviewForm.remarks.trim(),
      });
      toast.success(status === 'CHECKED' ? 'Approved & checked off' : 'Returned to student for resubmission');
      setReviewCtx(null);
      await loadBoard();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Review failed');
    } finally {
      setReviewing(false);
    }
  };

  const openSubmissionPdf = async (submissionId) => {
    try {
      const res = await api.get(`/lab-tracker/submissions/${submissionId}/file`, { responseType: 'blob' });
      const blobUrl = URL.createObjectURL(new Blob([res.data], { type: 'application/pdf' }));
      window.open(blobUrl, '_blank', 'noopener,noreferrer');
      setTimeout(() => URL.revokeObjectURL(blobUrl), 60000);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Could not load PDF');
    }
  };

  const handleCreateStarterTasks = async () => {
    if (!selectedAssignment) return;
    try {
      await api.post('/lab-tracker/starter-tasks', {
        subject_id: selectedAssignment.subject_id,
        division: selectedAssignment.division,
        semester: selectedAssignment.semester || 5,
        academic_year: '2026-27',
      });
      toast.success('Loaded starter Experiments 1–4 & Assignments 1–2');
      await loadBoard();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Could not create starter tasks');
    }
  };

  const handleBulkTickTask = async (taskId, nextStatus = 'CHECKED') => {
    if (!selectedAssignment || sortedStudents.length === 0) return;
    setSavingCell(true);
    try {
      const items = sortedStudents.map(st => ({
        task_id: taskId,
        student_id: st.student_id,
        status: nextStatus,
      }));
      await api.post('/lab-tracker/submissions/bulk', {
        subject_id: selectedAssignment.subject_id,
        division: selectedAssignment.division,
        items,
      });
      toast.success(`Marked ${items.length} students (${batch}) as ${nextStatus}`);
      await loadBoard();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Bulk update failed');
    } finally {
      setSavingCell(false);
    }
  };

  const openNewTask = () => {
    setTaskForm({
      id: null,
      task_type: 'EXPERIMENT',
      task_no: '',
      title: '',
      description: '',
      max_marks: 10,
      b1_due_date: '',
      b2_due_date: '',
      b3_due_date: '',
    });
    setTaskModalOpen(true);
  };

  const openEditTask = (t) => {
    setTaskForm({
      id: t.id,
      task_type: t.task_type,
      task_no: t.task_no,
      title: t.title,
      description: t.description || '',
      max_marks: Number(t.max_marks) || 10,
      b1_due_date: t.b1_due_date ? String(t.b1_due_date).slice(0, 10) : '',
      b2_due_date: t.b2_due_date ? String(t.b2_due_date).slice(0, 10) : '',
      b3_due_date: t.b3_due_date ? String(t.b3_due_date).slice(0, 10) : '',
    });
    setTaskModalOpen(true);
  };

  const handleSaveTask = async (e) => {
    e.preventDefault();
    if (!selectedAssignment) return;
    try {
      const payload = {
        subject_id: selectedAssignment.subject_id,
        division: selectedAssignment.division,
        semester: selectedAssignment.semester || 5,
        academic_year: '2026-27',
        task_type: taskForm.task_type,
        task_no: taskForm.task_no ? Number(taskForm.task_no) : undefined,
        title: taskForm.title,
        description: taskForm.description,
        max_marks: Number(taskForm.max_marks) || 10,
        b1_due_date: taskForm.b1_due_date || null,
        b2_due_date: taskForm.b2_due_date || null,
        b3_due_date: taskForm.b3_due_date || null,
      };
      if (taskForm.id) {
        await api.put(`/lab-tracker/tasks/${taskForm.id}`, payload);
        toast.success('Task updated');
      } else {
        await api.post('/lab-tracker/tasks', payload);
        toast.success('Task added');
      }
      setTaskModalOpen(false);
      await loadBoard();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Could not save task');
    }
  };

  const handleDeleteTask = async (taskId) => {
    if (!window.confirm('Delete this experiment/assignment and its check-off records?')) return;
    try {
      await api.delete(`/lab-tracker/tasks/${taskId}`);
      toast.success('Task deleted');
      await loadBoard();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to delete task');
    }
  };

  const handleSaveWeights = async (e) => {
    e.preventDefault();
    if (!selectedAssignment) return;
    try {
      await api.put('/lab-tracker/config', {
        subject_id: selectedAssignment.subject_id,
        division: selectedAssignment.division,
        semester: selectedAssignment.semester || 5,
        academic_year: '2026-27',
        ...weightsForm,
      });
      toast.success('Term-Work weights updated');
      setWeightsOpen(false);
      await loadBoard();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to update weights');
    }
  };

  const handleSyncTermWork = async () => {
    if (!selectedAssignment) return;
    setSyncingTW(true);
    try {
      const res = await api.post('/lab-tracker/sync-term-work', {
        subject_id: selectedAssignment.subject_id,
        division: selectedAssignment.division,
        semester: selectedAssignment.semester || 5,
        academic_year: '2026-27',
        batch,
      });
      toast.success(
        `Synced Term Work for ${res.data.synced} student(s)` +
        (res.data.skippedLocked ? ` (${res.data.skippedLocked} published/approved skipped)` : '')
      );
      await loadBoard();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Sync failed');
    } finally {
      setSyncingTW(false);
    }
  };

  const weightTotal = Number(weightsForm.attendance_weight) + Number(weightsForm.experiment_weight)
    + Number(weightsForm.assignment_weight) + Number(weightsForm.timely_weight);

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-7xl mx-auto">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-5 mb-6 border-b border-rule">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-2xl sm:text-3xl font-serif font-bold text-ink">
              Lab Experiment &amp; Term-Work Tracker
            </h1>
            {pendingReviewCount > 0 && (
              <span className="px-2.5 py-0.5 text-xs font-mono font-bold bg-navy text-white rounded-sm">
                {pendingReviewCount} PDF(s) to Review
              </span>
            )}
          </div>
          <p className="text-sm text-draft mt-1">
            Review student handwritten PDFs, manage B1/B2/B3 batch deadlines, and sync transparent Term-Work marks
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => setWeightsOpen(true)}
            disabled={!selectedAssignment}
            className="px-3 py-2 text-xs font-semibold border border-rule bg-surface text-ink hover:border-navy rounded-sm"
          >
            Formula Weights ({weightTotal})
          </button>
          <button
            onClick={openNewTask}
            disabled={!selectedAssignment}
            className="px-3.5 py-2 text-xs font-semibold bg-navy text-white hover:bg-ink rounded-sm"
          >
            + Add Experiment / Assignment
          </button>
          <button
            onClick={handleSyncTermWork}
            disabled={!selectedAssignment || syncingTW || sortedStudents.length === 0}
            className="px-3.5 py-2 text-xs font-semibold bg-maroon text-white hover:bg-maroon-dark rounded-sm disabled:opacity-50"
          >
            {syncingTW ? 'Syncing...' : 'Sync Calculated TW Marks'}
          </button>
        </div>
      </div>

      {/* Subject + Batch Selector */}
      <div className="panel p-4 mb-6 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div className="flex-1 min-w-0">
          <label className="block text-2xs uppercase tracking-wider font-semibold text-draft mb-1">
            Practical Subject &amp; Division
          </label>
          <select
            value={selectedKey}
            onChange={e => setSelectedKey(e.target.value)}
            className="w-full sm:max-w-md px-3 py-2 text-sm border border-rule bg-surface rounded-sm font-medium"
          >
            {assignments.length === 0 && <option value="">No assigned practical subjects found</option>}
            {assignments.map(a => (
              <option key={`${a.subject_id}::${a.division}`} value={`${a.subject_id}::${a.division}`}>
                {a.code} — {a.name} ({a.division})
              </option>
            ))}
          </select>
        </div>

        <div>
          <label className="block text-2xs uppercase tracking-wider font-semibold text-draft mb-1">
            Lab Batch
          </label>
          <div className="inline-flex border border-rule rounded-sm overflow-hidden bg-surface">
            {['B1', 'B2', 'B3', 'ALL'].map(b => (
              <button
                key={b}
                onClick={() => setBatch(b)}
                className={`px-4 py-2 text-xs font-mono font-bold transition ${
                  batch === b ? 'bg-navy text-white' : 'text-draft hover:text-ink hover:bg-paper'
                }`}
              >
                {b === 'ALL' ? 'All Batches' : `Batch ${b}`}
              </button>
            ))}
          </div>
        </div>
      </div>

      {loading ? (
        <div className="panel p-10 text-center text-sm text-draft">Loading lab batch checklist...</div>
      ) : !board ? (
        <div className="panel p-10 text-center text-sm text-draft">Select an assigned practical subject to begin.</div>
      ) : (
        <>
          {board.tasks.length > 0 && (
            <div className="mb-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {board.tasks.map(t => {
                const due = batch === 'B1' ? t.b1_due_date : batch === 'B2' ? t.b2_due_date : batch === 'B3' ? t.b3_due_date : (t.b1_due_date || t.b2_due_date || t.b3_due_date);
                return (
                  <div key={t.id} className="panel p-3.5 flex flex-col justify-between gap-2">
                    <div>
                      <div className="flex items-center justify-between gap-1">
                        <span className={`px-1.5 py-0.5 text-2xs font-mono font-bold rounded-sm ${
                          t.task_type === 'EXPERIMENT' ? 'bg-navy text-white' : 'bg-maroon text-white'
                        }`}>
                          {t.task_type === 'EXPERIMENT' ? `EXP ${t.task_no}` : `ASSG ${t.task_no}`}
                        </span>
                        <div className="flex gap-1.5 text-2xs">
                          <button onClick={() => openEditTask(t)} className="text-navy hover:underline">Edit</button>
                          <button onClick={() => handleDeleteTask(t.id)} className="text-fail hover:underline">Del</button>
                        </div>
                      </div>
                      <p className="text-xs font-bold text-ink mt-1.5 line-clamp-2">{t.title}</p>
                      <p className="text-2xs text-draft mt-0.5">
                        {batch === 'ALL' ? 'Due' : `${batch} Due`}: {due ? String(due).slice(0, 10) : 'No deadline'}
                      </p>
                    </div>
                    <button
                      disabled={savingCell}
                      onClick={() => handleBulkTickTask(t.id, 'CHECKED')}
                      className="w-full py-1 text-2xs font-semibold border border-pass text-pass hover:bg-pass hover:text-white rounded-sm transition"
                    >
                      Tick All ({batch}) Checked
                    </button>
                  </div>
                );
              })}
            </div>
          )}

          {board.tasks.length === 0 ? (
            <div className="panel p-10 text-center space-y-3">
              <p className="text-base font-semibold text-ink">No experiments or assignments added yet for {board.division}</p>
              <p className="text-xs text-draft">
                Students see assignments &amp; experiments here to upload handwritten PDFs. Add tasks manually or load a starter template.
              </p>
              <button
                onClick={handleCreateStarterTasks}
                className="px-4 py-2 text-xs font-semibold bg-navy text-white hover:bg-ink rounded-sm"
              >
                Load Starter Experiments (1–4) &amp; Assignments (1–2)
              </button>
            </div>
          ) : (
            <div className="panel overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="bg-paper border-b border-rule text-left">
                    <th className="p-3 font-mono text-draft">Roll</th>
                    <th className="p-3 font-semibold text-ink min-w-[180px]">Student ({sortedStudents.length})</th>
                    {board.tasks.map(t => (
                      <th key={t.id} className="p-2 text-center font-mono min-w-[78px]" title={t.title}>
                        {t.task_type === 'EXPERIMENT' ? `E${t.task_no}` : `A${t.task_no}`}
                      </th>
                    ))}
                    <th className="p-3 text-right font-semibold text-draft">Lab Att</th>
                    <th className="p-3 text-right font-semibold text-draft">Timely</th>
                    <th className="p-3 text-right font-bold text-navy">Projected TW</th>
                    <th className="p-3 text-right font-semibold text-draft">Saved TW</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-rule">
                  {sortedStudents.map(st => {
                    const b = st.breakdown;
                    return (
                      <tr key={st.student_id} className="hover:bg-paper/60">
                        <td className="p-3 font-mono font-bold text-navy">
                          {st.roll_no}
                          <span className="ml-1.5 text-2xs text-draft">{st.lab_batch}</span>
                        </td>
                        <td className="p-3 font-medium text-ink">
                          {st.name}
                          <span className="block text-2xs text-draft font-mono">{st.enrollment_no}</span>
                        </td>
                        {b.tasks.map(ts => (
                          <td key={ts.task_id} className="p-2 text-center">
                            <button
                              disabled={savingCell}
                              onClick={() => openCellAction(st, ts)}
                              title={ts.file_name ? `Uploaded: ${ts.file_name} — Click to review PDF` : `${ts.title} — Click to toggle`}
                              className={`px-2 py-1 text-2xs font-mono font-bold rounded-sm border transition ${
                                ts.status === 'CHECKED'
                                  ? ts.is_on_time !== false
                                    ? 'bg-green-50 text-pass border-pass'
                                    : 'bg-amber-50 text-pending border-pending'
                                  : ts.status === 'SUBMITTED'
                                  ? 'bg-blue-50 text-navy border-navy animate-pulse'
                                  : ts.status === 'RETURNED' || ts.is_overdue
                                  ? 'bg-red-50 text-fail border-fail'
                                  : 'bg-surface text-draft border-rule hover:border-navy'
                              }`}
                            >
                              {ts.status === 'CHECKED'
                                ? ts.file_name ? 'PDF ✓' : (ts.is_on_time !== false ? '✓ ON' : '✓ LATE')
                                : ts.status === 'SUBMITTED'
                                ? 'REVIEW'
                                : ts.status === 'RETURNED'
                                ? 'RET'
                                : ts.is_overdue ? 'DUE!' : '—'}
                            </button>
                          </td>
                        ))}
                        <td className="p-3 text-right font-mono text-draft">
                          {b.attendance.percentage !== null ? `${b.attendance.percentage}%` : '—'}
                          <span className="block text-2xs">{b.attendance.marks}/{b.attendance.max}</span>
                        </td>
                        <td className="p-3 text-right font-mono text-draft">
                          {b.timely.on_time}/{b.timely.evaluated}
                          <span className="block text-2xs">{b.timely.marks}/{b.timely.max}</span>
                        </td>
                        <td className="p-3 text-right font-mono font-bold text-navy">
                          {b.projected_total_tw} / {b.max_total_tw}
                        </td>
                        <td className="p-3 text-right font-mono">
                          {st.official_tw_marks !== null ? (
                            <span className={st.exam_mark_status !== 'draft' ? 'text-pass font-bold' : 'text-ink'}>
                              {st.official_tw_marks}
                              <span className="block text-2xs uppercase text-draft">{st.exam_mark_status}</span>
                            </span>
                          ) : '—'}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </>
      )}

      {/* Review Student Submission Modal */}
      {reviewCtx && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
          <div className="panel p-6 w-full max-w-lg space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-lg font-bold text-ink">Review Student Handwritten PDF</h3>
                <p className="text-xs text-draft mt-0.5">
                  Roll {reviewCtx.student.roll_no} · {reviewCtx.student.name} ({reviewCtx.student.lab_batch})
                </p>
              </div>
              <button onClick={() => setReviewCtx(null)} className="text-xs px-2 py-1 border border-rule rounded-sm text-draft">
                Close
              </button>
            </div>

            <div className="p-3.5 bg-paper border border-rule rounded-sm space-y-2 text-xs">
              <div className="flex items-center justify-between gap-2">
                <span className="font-bold text-ink">
                  {reviewCtx.taskStatus.task_type} {reviewCtx.taskStatus.task_no}: {reviewCtx.taskStatus.title}
                </span>
                <span className={`px-2 py-0.5 text-2xs font-bold rounded-sm border ${
                  reviewCtx.taskStatus.is_on_time !== false
                    ? 'bg-green-50 text-pass border-pass'
                    : 'bg-amber-50 text-pending border-pending'
                }`}>
                  {reviewCtx.taskStatus.is_on_time !== false ? 'Submitted On Time' : 'Late Submission'}
                </span>
              </div>

              {reviewCtx.taskStatus.file_name && (
                <div className="flex items-center justify-between gap-2 pt-1">
                  <span className="font-mono text-draft truncate">
                    {reviewCtx.taskStatus.file_name} ({reviewCtx.taskStatus.file_size ? `${(reviewCtx.taskStatus.file_size / (1024 * 1024)).toFixed(2)} MB` : 'PDF'})
                  </span>
                  <button
                    onClick={() => openSubmissionPdf(reviewCtx.taskStatus.submission_id)}
                    className="px-3 py-1.5 text-xs font-semibold bg-navy text-white hover:bg-ink rounded-sm shrink-0"
                  >
                    Open / Verify PDF
                  </button>
                </div>
              )}

              {reviewCtx.taskStatus.handwriting_note && (
                <div className={`px-2.5 py-1.5 rounded-sm border text-2xs ${
                  reviewCtx.taskStatus.handwriting_status === 'OCR_SCANNED_WARNING'
                    ? 'bg-amber-50 border-amber-300 text-pending'
                    : 'bg-green-50 border-pass text-pass'
                }`}>
                  {reviewCtx.taskStatus.handwriting_note}
                </div>
              )}

              {reviewCtx.taskStatus.submission_url && (
                <p className="text-2xs">
                  Code Link:{' '}
                  <a href={reviewCtx.taskStatus.submission_url} target="_blank" rel="noopener noreferrer" className="text-navy underline">
                    {reviewCtx.taskStatus.submission_url}
                  </a>
                </p>
              )}
              {reviewCtx.taskStatus.student_note && (
                <p className="text-2xs text-draft italic">Student note: {reviewCtx.taskStatus.student_note}</p>
              )}
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 text-sm">
              <div>
                <label className="block text-xs text-draft mb-1">Marks (out of {reviewCtx.taskStatus.max_marks})</label>
                <input
                  type="number"
                  step="0.5"
                  min={0}
                  max={reviewCtx.taskStatus.max_marks}
                  value={reviewForm.marks_obtained}
                  onChange={e => setReviewForm(p => ({ ...p, marks_obtained: e.target.value }))}
                  className="w-full px-3 py-1.5 border border-rule rounded-sm font-mono"
                />
              </div>
              <div className="sm:col-span-2">
                <label className="block text-xs text-draft mb-1">Remarks / Feedback</label>
                <input
                  type="text"
                  value={reviewForm.remarks}
                  onChange={e => setReviewForm(p => ({ ...p, remarks: e.target.value }))}
                  placeholder="Good diagrams / Incomplete conclusion..."
                  className="w-full px-3 py-1.5 border border-rule rounded-sm text-xs"
                />
              </div>
            </div>

            <div className="flex flex-wrap justify-between gap-2 pt-2">
              <button
                disabled={reviewing}
                onClick={() => handleReviewSubmit('RETURNED')}
                className="px-3.5 py-2 text-xs font-semibold border border-fail text-fail hover:bg-fail hover:text-white rounded-sm"
              >
                Return for Resubmit
              </button>
              <button
                disabled={reviewing}
                onClick={() => handleReviewSubmit('CHECKED')}
                className="px-4 py-2 text-xs font-semibold bg-pass text-white hover:opacity-90 rounded-sm"
              >
                Approve &amp; Check Off
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Add / Edit Task Modal */}
      {taskModalOpen && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
          <form onSubmit={handleSaveTask} className="panel p-6 w-full max-w-lg space-y-4">
            <h3 className="text-lg font-bold text-ink">{taskForm.id ? 'Edit Lab Task' : 'Add Experiment / Assignment'}</h3>
            <div className="grid grid-cols-3 gap-3 text-sm">
              <div>
                <label className="block text-xs text-draft mb-1">Type</label>
                <select
                  disabled={Boolean(taskForm.id)}
                  value={taskForm.task_type}
                  onChange={e => setTaskForm(p => ({ ...p, task_type: e.target.value }))}
                  className="w-full px-2.5 py-2 border border-rule rounded-sm"
                >
                  <option value="EXPERIMENT">Experiment</option>
                  <option value="ASSIGNMENT">Assignment</option>
                </select>
              </div>
              <div>
                <label className="block text-xs text-draft mb-1">Number (Auto if blank)</label>
                <input
                  disabled={Boolean(taskForm.id)}
                  type="number"
                  min={1}
                  value={taskForm.task_no}
                  onChange={e => setTaskForm(p => ({ ...p, task_no: e.target.value }))}
                  className="w-full px-2.5 py-2 border border-rule rounded-sm"
                />
              </div>
              <div>
                <label className="block text-xs text-draft mb-1">Max Rubric</label>
                <input
                  type="number"
                  min={1}
                  value={taskForm.max_marks}
                  onChange={e => setTaskForm(p => ({ ...p, max_marks: e.target.value }))}
                  className="w-full px-2.5 py-2 border border-rule rounded-sm"
                />
              </div>
            </div>
            <div className="text-sm">
              <label className="block text-xs text-draft mb-1">Title</label>
              <input
                required
                type="text"
                value={taskForm.title}
                onChange={e => setTaskForm(p => ({ ...p, title: e.target.value }))}
                placeholder="e.g., Implement ER-to-Relational Schema Mapping in PostgreSQL"
                className="w-full px-3 py-2 border border-rule rounded-sm"
              />
            </div>
            <div className="grid grid-cols-3 gap-2 text-sm">
              <div>
                <label className="block text-xs text-draft mb-1">Batch B1 Due</label>
                <input type="date" value={taskForm.b1_due_date} onChange={e => setTaskForm(p => ({ ...p, b1_due_date: e.target.value }))} className="w-full px-2 py-1.5 border border-rule rounded-sm" />
              </div>
              <div>
                <label className="block text-xs text-draft mb-1">Batch B2 Due</label>
                <input type="date" value={taskForm.b2_due_date} onChange={e => setTaskForm(p => ({ ...p, b2_due_date: e.target.value }))} className="w-full px-2 py-1.5 border border-rule rounded-sm" />
              </div>
              <div>
                <label className="block text-xs text-draft mb-1">Batch B3 Due</label>
                <input type="date" value={taskForm.b3_due_date} onChange={e => setTaskForm(p => ({ ...p, b3_due_date: e.target.value }))} className="w-full px-2 py-1.5 border border-rule rounded-sm" />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setTaskModalOpen(false)} className="px-4 py-2 text-xs border border-rule rounded-sm">Cancel</button>
              <button type="submit" className="px-4 py-2 text-xs font-semibold bg-navy text-white rounded-sm">Save Task</button>
            </div>
          </form>
        </div>
      )}

      {/* Formula Weights Modal */}
      {weightsOpen && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
          <form onSubmit={handleSaveWeights} className="panel p-6 w-full max-w-md space-y-4">
            <h3 className="text-lg font-bold text-ink">Term-Work Formula Weights</h3>
            <p className="text-xs text-draft">Configure how internal Term Work marks calculate transparently from attendance, practicals, assignments, and timeliness.</p>
            <div className="grid grid-cols-2 gap-3 text-sm">
              {[
                ['attendance_weight', 'Lab Attendance'],
                ['experiment_weight', 'Experiments'],
                ['assignment_weight', 'Assignments'],
                ['timely_weight', 'Timely Submission'],
              ].map(([key, label]) => (
                <div key={key}>
                  <label className="block text-xs text-draft mb-1">{label}</label>
                  <input
                    type="number"
                    step="0.5"
                    min={0}
                    value={weightsForm[key]}
                    onChange={e => setWeightsForm(p => ({ ...p, [key]: Number(e.target.value) }))}
                    className="w-full px-3 py-2 border border-rule rounded-sm"
                  />
                </div>
              ))}
            </div>
            <p className="text-xs font-mono font-bold text-navy">Total Max Term Work: {weightTotal}</p>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setWeightsOpen(false)} className="px-4 py-2 text-xs border border-rule rounded-sm">Cancel</button>
              <button type="submit" className="px-4 py-2 text-xs font-semibold bg-navy text-white rounded-sm">Save Formula</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
