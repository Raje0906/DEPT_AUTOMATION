import React, { useEffect, useState } from 'react';
import toast from 'react-hot-toast';
import api from '../../api/axios';

export default function StudentLabTracker() {
  const [data, setData] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    api.get('/lab-tracker/student/overview?semester=5&academic_year=2026-27')
      .then(res => setData(res.data))
      .catch(err => toast.error(err.response?.data?.error || 'Could not load lab & term-work tracker'))
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return <div className="p-8 text-center text-sm text-draft">Loading your lab progress &amp; Term Work breakdown...</div>;
  }

  if (!data) {
    return <div className="p-8 text-center text-sm text-draft">No lab records available.</div>;
  }

  const { student, labs } = data;
  const totalOverdue = labs.reduce((sum, l) => sum + (l.breakdown.overdue_count || 0), 0);
  const totalTasks = labs.reduce((sum, l) => sum + l.breakdown.tasks.length, 0);
  const totalDone = labs.reduce((sum, l) => sum + l.breakdown.tasks.filter(t => t.status === 'CHECKED').length, 0);

  return (
    <div className="p-4 sm:p-6 lg:p-8 max-w-6xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-5 border-b border-rule">
        <div>
          <div className="flex items-center gap-2.5 flex-wrap">
            <h1 className="text-2xl sm:text-3xl font-serif font-bold text-ink">Lab Work &amp; Term-Work Tracker</h1>
            <span className="px-2.5 py-0.5 text-xs font-mono font-bold bg-navy text-white rounded-sm">
              Batch {student.lab_batch}
            </span>
          </div>
          <p className="text-sm text-draft mt-1">
            {student.name} · Roll {student.roll_no} · {student.division} · Transparent TW Marks Breakdown
          </p>
        </div>

        <div className="flex gap-3 text-center">
          <div className="panel px-4 py-2">
            <span className="block text-2xs uppercase text-draft">Completed</span>
            <span className="font-mono text-lg font-bold text-pass">{totalDone} / {totalTasks}</span>
          </div>
          <div className="panel px-4 py-2">
            <span className="block text-2xs uppercase text-draft">Overdue</span>
            <span className={`font-mono text-lg font-bold ${totalOverdue > 0 ? 'text-fail' : 'text-ink'}`}>
              {totalOverdue}
            </span>
          </div>
        </div>
      </div>

      {/* Per Lab Cards */}
      <div className="space-y-6">
        {labs.map(lab => {
          const b = lab.breakdown;
          return (
            <div key={lab.subject_id} className="panel overflow-hidden">
              <div className="p-5 border-b border-rule bg-paper/50 flex flex-col md:flex-row md:items-center justify-between gap-4">
                <div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs font-bold text-navy">{lab.subject_code}</span>
                    <span className="text-2xs text-draft">· {lab.credits} Credits</span>
                  </div>
                  <h2 className="text-lg font-bold text-ink mt-0.5">{lab.subject_name}</h2>
                </div>

                {/* Transparent TW Pill Breakdown */}
                <div className="flex flex-wrap items-center gap-2 text-xs font-mono">
                  <span className="px-2.5 py-1 bg-surface border border-rule rounded-sm">
                    Att: <strong>{b.attendance.marks}</strong>/{b.attendance.max}
                  </span>
                  <span className="px-2.5 py-1 bg-surface border border-rule rounded-sm">
                    Exp: <strong>{b.experiments.marks}</strong>/{b.experiments.max}
                  </span>
                  <span className="px-2.5 py-1 bg-surface border border-rule rounded-sm">
                    Assg: <strong>{b.assignments.marks}</strong>/{b.assignments.max}
                  </span>
                  <span className="px-2.5 py-1 bg-surface border border-rule rounded-sm">
                    Timely: <strong>{b.timely.marks}</strong>/{b.timely.max}
                  </span>
                  <span className="px-3 py-1 bg-navy text-white font-bold rounded-sm">
                    Projected TW: {b.projected_total_tw} / {b.max_total_tw}
                  </span>
                  {lab.official_tw_marks !== null && (
                    <span className="px-2.5 py-1 bg-green-50 text-pass border border-pass font-bold rounded-sm">
                      Official: {lab.official_tw_marks} ({lab.exam_mark_status})
                    </span>
                  )}
                </div>
              </div>

              {b.tasks.length === 0 ? (
                <div className="p-5 text-xs text-draft">
                  No experiments or assignments uploaded yet by your batch instructor for {student.division}.
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-xs border-collapse">
                    <thead>
                      <tr className="bg-paper border-b border-rule text-left text-draft uppercase text-2xs">
                        <th className="p-3">Task</th>
                        <th className="p-3">Title</th>
                        <th className="p-3">{student.lab_batch} Deadline</th>
                        <th className="p-3">Checked Date</th>
                        <th className="p-3 text-center">Status</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-rule">
                      {b.tasks.map(t => (
                        <tr key={t.task_id} className="hover:bg-paper/40">
                          <td className="p-3 font-mono font-bold text-navy">
                            {t.task_type === 'EXPERIMENT' ? `EXP ${t.task_no}` : `ASSG ${t.task_no}`}
                          </td>
                          <td className="p-3 font-medium text-ink">{t.title}</td>
                          <td className="p-3 font-mono text-draft">{t.due_date || '—'}</td>
                          <td className="p-3 font-mono text-draft">{t.submitted_date || '—'}</td>
                          <td className="p-3 text-center">
                            {t.status === 'CHECKED' ? (
                              <span className={`px-2 py-0.5 text-2xs font-bold rounded-sm border ${
                                t.is_on_time !== false
                                  ? 'bg-green-50 text-pass border-pass'
                                  : 'bg-amber-50 text-pending border-pending'
                              }`}>
                                {t.is_on_time !== false ? 'Checked On Time' : 'Checked Late'}
                              </span>
                            ) : t.is_overdue ? (
                              <span className="px-2 py-0.5 text-2xs font-bold rounded-sm bg-red-50 text-fail border border-fail">
                                Overdue
                              </span>
                            ) : (
                              <span className="px-2 py-0.5 text-2xs font-medium rounded-sm bg-paper text-draft border border-rule">
                                Pending
                              </span>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
