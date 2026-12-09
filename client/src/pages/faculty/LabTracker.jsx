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
          <h1 className="text-2xl sm:text-3xl font-serif font-bold text-ink">
            Lab Experiment &amp; Term-Work Tracker
          </h1>
          <p className="text-sm text-draft mt-1">
            Batch-wise practical completion, deadlines (B1/B2/B3), and transparent Term-Work calculation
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
          {/* Tasks Summary Cards */}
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

          {/* Checklist Matrix */}
          {board.tasks.length === 0 ? (
            <div className="panel p-10 text-center space-y-2">
              <p className="text-base font-semibold text-ink">No experiments or assignments added yet</p>
              <p className="text-xs text-draft">Click "+ Add Experiment / Assignment" to set up practical milestones and batch deadlines.</p>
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
                              onClick={() => handleToggleSubmission(st.student_id, ts)}
                              title={`${ts.title} — Click to toggle`}
                              className={`px-2 py-1 text-2xs font-mono font-bold rounded-sm border transition ${
                                ts.status === 'CHECKED'
                                  ? ts.is_on_time !== false
                                    ? 'bg-green-50 text-pass border-pass'
                                    : 'bg-amber-50 text-pending border-pending'
                                  : ts.is_overdue
                                  ? 'bg-red-50 text-fail border-fail'
                                  : 'bg-surface text-draft border-rule hover:border-navy'
                              }`}
                            >
                              {ts.status === 'CHECKED'
                                ? ts.is_on_time !== false ? '✓ ON' : '✓ LATE'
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
