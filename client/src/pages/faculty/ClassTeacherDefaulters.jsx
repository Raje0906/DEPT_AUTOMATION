import React, { useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import api from '../../api/axios';
import { useAuth } from '../../contexts/AuthContext';
import { sortByRollNo, formatMonthYear } from '../../utils/offlineAttendanceQueue';

export default function ClassTeacherDefaulters() {
  const { user } = useAuth();
  const availableDivisions = user?.class_teacher_classes?.length
    ? user.class_teacher_classes
    : ['TE Comp 1', 'TE Comp 2', 'TE Comp 3'];

  const [division, setDivision] = useState(availableDivisions[0]);
  const [month, setMonth] = useState(() => {
    const now = new Date();
    return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}`;
  });
  const [activeTab, setActiveTab] = useState('audits'); // 'audits' | 'overview' | 'leaves'
  const [audits, setAudits] = useState([]);
  const [studentsOverview, setStudentsOverview] = useState([]);
  const [leaves, setLeaves] = useState([]);
  const [loading, setLoading] = useState(true);
  const [runningAudit, setRunningAudit] = useState(false);

  // Action plan drawer state
  const [editingAudit, setEditingAudit] = useState(null);
  const [editDiagnosis, setEditDiagnosis] = useState('');
  const [editTasksText, setEditTasksText] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [auditRes, leavesRes] = await Promise.all([
        api.get(`/attendance/audit?division=${encodeURIComponent(division)}&month=${encodeURIComponent(month)}`),
        api.get(`/attendance/leaves?division=${encodeURIComponent(division)}`),
      ]);
      setAudits(auditRes.data.audits || []);
      setStudentsOverview(sortByRollNo(auditRes.data.studentsOverview || []));
      setLeaves(leavesRes.data.leaves || []);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to load defaulter audit');
    } finally {
      setLoading(false);
    }
  }, [division, month]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleRunAudit = async () => {
    setRunningAudit(true);
    try {
      const res = await api.post('/attendance/audit/run', { division, month, semester: 5, academic_year: '2026-27' });
      toast.success(`Audit complete: ${res.data.defaulter_count} defaulter(s) flagged out of ${res.data.total_evaluated} evaluated`);
      loadData();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to run defaulter audit');
    } finally {
      setRunningAudit(false);
    }
  };

  const handlePublish = async () => {
    try {
      const res = await api.post('/attendance/audit/publish', { division, month, academic_year: '2026-27' });
      toast.success(`Published ${res.data.publishedCount} defaulter notice(s)`);
      loadData();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to publish');
    }
  };

  const handleNotify = async () => {
    try {
      const res = await api.post('/attendance/notify-defaulters', {
        division,
        month,
        academic_year: '2026-27',
        channels: ['whatsapp', 'email'],
      });
      const sentCount = (res.data.results || []).filter(r => r.whatsapp?.success || r.email?.success).length;
      toast.success(`Processed ${res.data.total} defaulters (${sentCount} delivered via active channels)`);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Notification dispatch failed');
    }
  };

  const openEditor = (audit) => {
    setEditingAudit(audit);
    setEditDiagnosis(audit.ai_pattern_analysis || '');
    const tasks = (audit.action_plan?.remedial_tasks || []).map(t => `${t.subject_code}: ${t.description}`).join('\n');
    setEditTasksText(tasks);
  };

  const saveActionPlan = async () => {
    if (!editingAudit) return;
    const lines = editTasksText.split('\n').map(l => l.trim()).filter(Boolean);
    const updatedTasks = lines.map(line => {
      const [codePart, ...rest] = line.split(':');
      const hasCode = rest.length > 0;
      return {
        subject_code: hasCode ? codePart.trim() : 'GENERAL',
        subject_name: hasCode ? codePart.trim() : 'General Remedial',
        task_type: 'CUSTOM_REMEDIAL',
        description: hasCode ? rest.join(':').trim() : line,
        completed: false,
      };
    });

    try {
      await api.put(`/attendance/audit/${editingAudit.id}/action-plan`, {
        ai_pattern_analysis: editDiagnosis,
        action_plan: {
          ...(editingAudit.action_plan || {}),
          remedial_tasks: updatedTasks,
        },
      });
      toast.success('Action plan updated');
      setEditingAudit(null);
      loadData();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to save action plan');
    }
  };

  const decideLeave = async (leaveId, status) => {
    try {
      await api.put(`/attendance/leaves/${leaveId}/decide`, { status });
      toast.success(`Leave ${status.toLowerCase()}`);
      loadData();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to update leave');
    }
  };

  const exportNoticeBoardPDF = () => {
    const doc = new jsPDF();
    doc.setFontSize(13);
    doc.text("M. E. S's Wadia College of Engineering, Pune-01", 105, 16, { align: 'center' });
    doc.setFontSize(10);
    const formattedMonth = formatMonthYear(month);
    doc.text(`Department of Computer Engineering — Monthly Attendance Defaulter Notice (${division}, ${formattedMonth})`, 105, 23, { align: 'center' });

    autoTable(doc, {
      startY: 30,
      head: [['Roll No', 'PRN', 'Student Name', 'Attendance %', 'Tier', 'Undertaking']],
      body: audits.map(a => [
        a.roll_no,
        a.university_prn || a.enrollment_no,
        a.name,
        `${a.overall_percentage}%`,
        a.defaulter_tier,
        a.undertaking_status,
      ]),
      styles: { fontSize: 8 },
      headStyles: { fillColor: [30, 45, 90] },
    });

    const finalY = (doc.lastAutoTable?.finalY || 120) + 18;
    doc.setFontSize(9);
    doc.text('Class Teacher Signature', 20, finalY);
    doc.text('Head of Department (Dr. N. F. Shaikh)', 130, finalY);
    doc.save(`Defaulter_Notice_${division.replace(/\s+/g, '_')}_${formatMonthYear(month)}.pdf`);
  };

  const counts = {
    critical: audits.filter(a => a.defaulter_tier === 'CRITICAL').length,
    high: audits.filter(a => a.defaulter_tier === 'HIGH').length,
    borderline: audits.filter(a => a.defaulter_tier === 'BORDERLINE').length,
    pendingLeaves: leaves.filter(l => l.status === 'PENDING').length,
  };

  return (
    <div className="p-4 sm:p-8 max-w-7xl mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-4 pb-5 mb-6 border-b border-rule">
        <div>
          <h1 className="font-serif text-2xl sm:text-3xl font-bold text-ink">Class Teacher Defaulter Desk</h1>
          <p className="text-sm text-draft mt-1">
            Monthly attendance rollup, &lt; 75% tiering, remedial action plans &amp; OD leave governance
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={division}
            onChange={e => setDivision(e.target.value)}
            className="px-3 py-2 text-sm border border-rule bg-surface rounded-sm"
          >
            {availableDivisions.map(d => <option key={d} value={d}>{d}</option>)}
          </select>
          <input
            type="month"
            value={month}
            onChange={e => setMonth(e.target.value)}
            className="px-3 py-2 text-sm border border-rule bg-surface rounded-sm"
          />
          <button
            disabled={runningAudit}
            onClick={handleRunAudit}
            className="px-4 py-2 text-xs font-bold bg-navy text-white hover:bg-ink rounded-sm disabled:opacity-60"
          >
            {runningAudit ? 'Running Audit...' : '⚡ Run Defaulter Audit'}
          </button>
        </div>
      </div>

      {/* Summary Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        <div className="panel p-4 border-l-4 border-l-fail">
          <p className="text-xs text-draft uppercase">Critical (&lt; 50%)</p>
          <p className="text-3xl font-mono font-bold text-fail mt-1">{counts.critical}</p>
        </div>
        <div className="panel p-4 border-l-4 border-l-maroon">
          <p className="text-xs text-draft uppercase">High (50–64.9%)</p>
          <p className="text-3xl font-mono font-bold text-maroon mt-1">{counts.high}</p>
        </div>
        <div className="panel p-4 border-l-4 border-l-pending">
          <p className="text-xs text-draft uppercase">Borderline (65–74.9%)</p>
          <p className="text-3xl font-mono font-bold text-pending mt-1">{counts.borderline}</p>
        </div>
        <div className="panel p-4 border-l-4 border-l-navy">
          <p className="text-xs text-draft uppercase">Pending Leave Requests</p>
          <p className="text-3xl font-mono font-bold text-navy mt-1">{counts.pendingLeaves}</p>
        </div>
      </div>

      {/* Actions & Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 mb-5 border-b border-rule pb-2">
        <div className="flex gap-2">
          {[
            { id: 'audits', label: `Defaulters (${audits.length})` },
            { id: 'overview', label: `Full Class Ledger (${studentsOverview.length})` },
            { id: 'leaves', label: `OD / Medical Leaves (${leaves.length})` },
          ].map(t => (
            <button
              key={t.id}
              onClick={() => setActiveTab(t.id)}
              className={`px-3 py-2 text-sm font-semibold border-b-2 ${
                activeTab === t.id ? 'border-navy text-navy' : 'border-transparent text-draft'
              }`}
            >
              {t.label}
            </button>
          ))}
        </div>
        {audits.length > 0 && (
          <div className="flex flex-wrap gap-2">
            <button onClick={exportNoticeBoardPDF} className="px-3 py-1.5 text-xs font-semibold border border-navy text-navy rounded-sm">
              Notice Board PDF
            </button>
            <button onClick={handlePublish} className="px-3 py-1.5 text-xs font-semibold bg-pass text-white rounded-sm">
              Publish Audit
            </button>
            <button onClick={handleNotify} className="px-3 py-1.5 text-xs font-semibold bg-maroon text-white rounded-sm">
              Send WhatsApp / Email Alerts
            </button>
          </div>
        )}
      </div>

      {loading ? (
        <div className="panel p-8 text-center text-sm text-draft">Loading class audit...</div>
      ) : activeTab === 'audits' ? (
        <div className="panel overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-paper text-xs uppercase text-draft border-b border-rule">
              <tr>
                <th className="py-2.5 px-3">Roll / PRN</th>
                <th className="py-2.5 px-3">Student</th>
                <th className="py-2.5 px-3 text-right">Overall %</th>
                <th className="py-2.5 px-3">Tier</th>
                <th className="py-2.5 px-3">Root-Cause Pattern</th>
                <th className="py-2.5 px-3">Status</th>
                <th className="py-2.5 px-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-rule">
              {audits.map(a => (
                <tr key={a.id}>
                  <td className="py-2.5 px-3 font-mono text-xs">{a.roll_no}<div className="text-draft">{a.university_prn || a.enrollment_no}</div></td>
                  <td className="py-2.5 px-3 font-medium text-ink">{a.name}</td>
                  <td className="py-2.5 px-3 text-right font-mono font-bold text-fail">{a.overall_percentage}%</td>
                  <td className="py-2.5 px-3">
                    <span className={`px-2 py-0.5 text-2xs font-bold rounded-sm ${
                      a.defaulter_tier === 'CRITICAL' ? 'bg-red-100 text-fail'
                        : a.defaulter_tier === 'HIGH' ? 'bg-amber-100 text-maroon'
                        : 'bg-yellow-50 text-pending'
                    }`}>{a.defaulter_tier}</span>
                  </td>
                  <td className="py-2.5 px-3 text-xs text-draft max-w-md">{a.ai_pattern_analysis}</td>
                  <td className="py-2.5 px-3 text-xs font-mono">
                    {a.audit_status} · <span className="text-draft">{a.undertaking_status}</span>
                  </td>
                  <td className="py-2.5 px-3 text-right">
                    <button onClick={() => openEditor(a)} className="px-2.5 py-1 text-xs font-semibold border border-navy text-navy rounded-sm">
                      Edit Plan
                    </button>
                  </td>
                </tr>
              ))}
              {audits.length === 0 && (
                <tr><td colSpan={7} className="py-8 text-center text-draft">No defaulters flagged for {division} ({formatMonthYear(month)}). Mark daily classes or import monthly sheets, then click &quot;Run Defaulter Audit&quot;.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      ) : activeTab === 'overview' ? (
        <div className="panel overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-paper text-xs uppercase text-draft border-b border-rule">
              <tr>
                <th className="py-2.5 px-3">Roll No</th>
                <th className="py-2.5 px-3">PRN</th>
                <th className="py-2.5 px-3">Student Name</th>
                <th className="py-2.5 px-3 text-right">Attended / Total</th>
                <th className="py-2.5 px-3 text-right">%</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-rule">
              {studentsOverview.map(s => (
                <tr key={s.student_id}>
                  <td className="py-2 px-3 font-mono text-xs">{s.roll_no}</td>
                  <td className="py-2 px-3 font-mono text-xs text-draft">{s.university_prn || s.enrollment_no}</td>
                  <td className="py-2 px-3 font-medium">{s.name}</td>
                  <td className="py-2 px-3 text-right font-mono text-xs">{s.attendedEffective} / {s.total}</td>
                  <td className={`py-2 px-3 text-right font-mono font-bold ${
                    s.total === 0 ? 'text-draft' : s.percentage < 75 ? 'text-fail' : 'text-pass'
                  }`}>
                    {s.total === 0 ? '—' : `${s.percentage}%`}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="space-y-3">
          {leaves.map(l => (
            <div key={l.id} className="panel p-4 flex flex-wrap items-center justify-between gap-3">
              <div>
                <div className="text-xs font-mono text-navy">
                  {l.roll_no} · {l.student_name} · {l.leave_type} ({String(l.from_date).slice(0, 10)} → {String(l.to_date).slice(0, 10)})
                </div>
                <p className="text-sm text-ink mt-1">{l.reason}</p>
                {l.proof_url && (
                  <a href={l.proof_url} target="_blank" rel="noreferrer" className="text-xs text-navy underline">View Proof</a>
                )}
              </div>
              <div className="flex items-center gap-2">
                {l.status === 'PENDING' ? (
                  <>
                    <button onClick={() => decideLeave(l.id, 'APPROVED')} className="px-3 py-1.5 text-xs font-semibold bg-pass text-white rounded-sm">Approve</button>
                    <button onClick={() => decideLeave(l.id, 'REJECTED')} className="px-3 py-1.5 text-xs font-semibold bg-fail text-white rounded-sm">Reject</button>
                  </>
                ) : (
                  <span className={`px-2.5 py-1 text-xs font-bold rounded-sm ${l.status === 'APPROVED' ? 'bg-green-50 text-pass' : 'bg-red-50 text-fail'}`}>
                    {l.status}
                  </span>
                )}
              </div>
            </div>
          ))}
          {leaves.length === 0 && <div className="panel p-8 text-center text-sm text-draft">No OD/Medical leave requests for {division}.</div>}
        </div>
      )}

      {/* Action Plan Editor Modal */}
      {editingAudit && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
          <div className="panel p-6 w-full max-w-xl space-y-4">
            <h3 className="text-lg font-bold text-ink">Edit Remedial Action Plan — {editingAudit.name}</h3>
            <div>
              <label className="block text-xs font-semibold text-draft mb-1">Diagnosis / Pattern Analysis</label>
              <textarea rows={3} value={editDiagnosis} onChange={e => setEditDiagnosis(e.target.value)} className="w-full px-3 py-2 text-sm border border-rule rounded-sm" />
            </div>
            <div>
              <label className="block text-xs font-semibold text-draft mb-1">Remedial Tasks (one per line, format: SUBJECT_CODE: Task description)</label>
              <textarea rows={5} value={editTasksText} onChange={e => setEditTasksText(e.target.value)} className="w-full px-3 py-2 text-sm font-mono border border-rule rounded-sm" />
            </div>
            <div className="flex justify-end gap-2">
              <button onClick={() => setEditingAudit(null)} className="px-4 py-2 text-xs border border-rule rounded-sm">Cancel</button>
              <button onClick={saveActionPlan} className="px-4 py-2 text-xs font-semibold bg-navy text-white rounded-sm">Save Changes</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
