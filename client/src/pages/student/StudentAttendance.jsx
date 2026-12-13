import React, { useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import jsPDF from 'jspdf';
import api from '../../api/axios';
import { useAuth } from '../../contexts/AuthContext';
import { cacheStudentAttendance, getCachedStudentAttendance, formatMonthYear } from '../../utils/offlineAttendanceQueue';

function getTodayStr() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

export default function StudentAttendance() {
  const { user } = useAuth();
  const [activeTab, setActiveTab] = useState('today'); // 'today' | 'daily' | 'subjects' | 'leaves'
  const [selectedDate, setSelectedDate] = useState(getTodayStr());
  const [selectedMonth, setSelectedMonth] = useState(getTodayStr().slice(0, 7));

  const [todayData, setTodayData] = useState(null);
  const [dailyRecords, setDailyRecords] = useState([]);
  const [summary, setSummary] = useState(null);
  const [defaulterData, setDefaulterData] = useState({ audits: [], leaves: [] });
  const [loading, setLoading] = useState(true);

  const [leaveForm, setLeaveForm] = useState({
    leave_type: 'ON_DUTY',
    from_date: getTodayStr(),
    to_date: getTodayStr(),
    reason: '',
    proof_url: '',
  });

  const loadAll = useCallback(async () => {
    const cached = getCachedStudentAttendance(user?.id, selectedDate, selectedMonth);
    if (cached) {
      setTodayData(cached.todayData);
      setDailyRecords(cached.dailyRecords || []);
      setSummary(cached.summary);
      setDefaulterData(cached.defaulterData || { audits: [], leaves: [] });
      setLoading(false);
    } else {
      setLoading(true);
    }
    try {
      const [todayRes, dailyRes, sumRes, defRes] = await Promise.all([
        api.get(`/attendance/student/today?date=${selectedDate}`),
        api.get(`/attendance/student/daily?month=${selectedMonth}`),
        api.get('/attendance/student/summary'),
        api.get('/attendance/student/defaulter-status'),
      ]);
      const fresh = {
        todayData: todayRes.data,
        dailyRecords: dailyRes.data.records || [],
        summary: sumRes.data,
        defaulterData: defRes.data,
      };
      setTodayData(fresh.todayData);
      setDailyRecords(fresh.dailyRecords);
      setSummary(fresh.summary);
      setDefaulterData(fresh.defaulterData);
      cacheStudentAttendance(user?.id, selectedDate, selectedMonth, fresh);
    } catch (err) {
      if (!cached) {
        toast.error(err.response?.data?.error || 'Failed to load attendance data');
      }
    } finally {
      setLoading(false);
    }
  }, [user?.id, selectedDate, selectedMonth]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const handleLeaveSubmit = async (e) => {
    e.preventDefault();
    try {
      await api.post('/attendance/student/leaves', leaveForm);
      toast.success('OD / Medical leave request submitted');
      setLeaveForm(prev => ({ ...prev, reason: '', proof_url: '' }));
      loadAll();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to submit leave request');
    }
  };

  const handleAcknowledgeUndertaking = async (auditId) => {
    try {
      await api.put(`/attendance/student/undertaking/${auditId}/acknowledge`);
      toast.success('Undertaking acknowledged digitally');
      loadAll();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to acknowledge undertaking');
    }
  };

  const downloadUndertakingPDF = (audit) => {
    const doc = new jsPDF();
    doc.setFontSize(14);
    doc.text("M. E. S's Wadia College of Engineering, Pune-01", 105, 18, { align: 'center' });
    doc.setFontSize(11);
    doc.text('Department of Computer Engineering — Student Attendance Undertaking', 105, 26, { align: 'center' });
    doc.line(15, 30, 195, 30);

    doc.setFontSize(10);
    doc.text(`Month: ${formatMonthYear(audit.month)}   |   Division: ${audit.division}   |   Tier: ${audit.defaulter_tier}`, 15, 40);
    doc.text(`Overall Attendance: ${audit.overall_percentage}%   |   Status: ${audit.undertaking_status}`, 15, 47);

    const text = audit.action_plan?.undertaking_text || 'I undertake to improve my attendance above 75%.';
    const split = doc.splitTextToSize(text, 180);
    doc.text(split, 15, 60);

    let y = 60 + split.length * 6 + 10;
    doc.setFontSize(11);
    doc.text('Assigned Remedial Action Plan:', 15, y);
    y += 7;
    doc.setFontSize(9);
    (audit.action_plan?.remedial_tasks || []).forEach((t, idx) => {
      const line = `${idx + 1}. [${t.subject_code}] ${t.description}`;
      const wrapped = doc.splitTextToSize(line, 178);
      doc.text(wrapped, 17, y);
      y += wrapped.length * 5 + 2;
    });

    y += 18;
    doc.text('Student Signature: ____________________', 15, y);
    doc.text('Class Teacher / HOD: ____________________', 120, y);
    doc.save(`Undertaking_${formatMonthYear(audit.month)}_${summary?.student?.university_prn || summary?.student?.enrollment_no || 'student'}.pdf`);
  };

  const overall = summary?.overall || { percentage: 0, attendedEffective: 0, total: 0, classesNeeded: 0, safeToMiss: 0 };
  const threshold = summary?.settings?.min_threshold || 75;
  const standing = overall.total === 0
    ? { label: 'No Sessions Logged', cls: 'text-draft border-rule bg-paper' }
    : overall.percentage >= threshold + 3
    ? { label: 'Good Standing', cls: 'text-pass border-pass bg-green-50' }
    : overall.percentage >= threshold
    ? { label: 'Cautionary Margin', cls: 'text-pending border-pending bg-amber-50' }
    : { label: 'Defaulter Alert (< 75%)', cls: 'text-fail border-fail bg-red-50' };

  return (
    <div className="p-4 sm:p-8 max-w-6xl mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-4 pb-5 mb-6 border-b border-rule">
        <div>
          <h1 className="font-serif text-2xl sm:text-3xl font-bold text-ink">My Attendance</h1>
          <p className="text-sm text-draft mt-1">
            {summary?.student?.university_prn || summary?.student?.enrollment_no} · {summary?.student?.division} · Lab Batch {summary?.student?.lab_batch || 'ALL'}
          </p>
        </div>
        <span className={`px-3 py-1.5 text-xs font-bold border rounded-sm ${standing.cls}`}>
          {standing.label}
        </span>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 mb-6">
        <div className="panel p-4">
          <p className="text-xs text-draft uppercase">Overall Attendance</p>
          <p className={`text-3xl font-mono font-bold mt-1 ${overall.percentage < threshold && overall.total > 0 ? 'text-fail' : 'text-pass'}`}>
            {overall.total > 0 ? `${overall.percentage}%` : '—'}
          </p>
          <p className="text-xs text-draft mt-1">{overall.attendedEffective} / {overall.total} lectures</p>
        </div>
        <div className="panel p-4">
          <p className="text-xs text-draft uppercase">75% Target Advisor</p>
          {overall.total === 0 ? (
            <p className="text-sm text-draft mt-2">Awaiting classes</p>
          ) : overall.classesNeeded > 0 ? (
            <p className="text-sm font-semibold text-fail mt-2">
              Attend next <span className="font-mono text-lg">{overall.classesNeeded}</span> classes continuously
            </p>
          ) : (
            <p className="text-sm font-semibold text-pass mt-2">
              Safe to miss up to <span className="font-mono text-lg">{overall.safeToMiss}</span> classes
            </p>
          )}
        </div>
        <div className="panel p-4">
          <p className="text-xs text-draft uppercase">Today&apos;s Classes</p>
          <p className="text-3xl font-mono font-bold text-navy mt-1">{todayData?.slots?.length || 0}</p>
          <p className="text-xs text-draft mt-1">{selectedDate}</p>
        </div>
        <div className="panel p-4">
          <p className="text-xs text-draft uppercase">Defaulter Notices</p>
          <p className="text-3xl font-mono font-bold text-maroon mt-1">{defaulterData.audits?.length || 0}</p>
          <p className="text-xs text-draft mt-1">Published monthly audits</p>
        </div>
      </div>

      {/* Published Defaulter Action Plan Alert */}
      {defaulterData.audits?.length > 0 && (
        <div className="panel border-l-4 border-l-fail p-5 mb-6 bg-red-50/30 space-y-4">
          <h2 className="text-base font-bold text-fail">Published Defaulter Action Plan & Undertaking</h2>
          {defaulterData.audits.map(audit => (
            <div key={audit.id} className="bg-surface border border-rule p-4 rounded-sm space-y-2">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="font-semibold text-sm text-ink">
                  Month: <span className="font-mono">{formatMonthYear(audit.month)}</span> · {audit.overall_percentage}% ({audit.defaulter_tier})
                </div>
                <div className="flex gap-2">
                  <button
                    onClick={() => downloadUndertakingPDF(audit)}
                    className="px-3 py-1 text-xs font-semibold border border-navy text-navy rounded-sm"
                  >
                    Download Undertaking PDF
                  </button>
                  {audit.undertaking_status === 'PENDING' && (
                    <button
                      onClick={() => handleAcknowledgeUndertaking(audit.id)}
                      className="px-3 py-1 text-xs font-semibold bg-navy text-white rounded-sm"
                    >
                      Digitally Acknowledge
                    </button>
                  )}
                </div>
              </div>
              <p className="text-xs text-draft">{audit.ai_pattern_analysis}</p>
              <ul className="list-disc pl-5 text-xs text-ink space-y-1">
                {(audit.action_plan?.remedial_tasks || []).map((t, i) => (
                  <li key={i}><span className="font-mono font-semibold">[{t.subject_code}]</span> {t.description}</li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      )}

      {/* Tabs */}
      <div className="flex gap-2 mb-5 border-b border-rule overflow-x-auto">
        {[
          { id: 'today', label: "Today's Timetable & Status" },
          { id: 'daily', label: 'Daily Log' },
          { id: 'subjects', label: 'Subject-Wise %' },
          { id: 'leaves', label: 'OD / Medical Leaves' },
        ].map(t => (
          <button
            key={t.id}
            onClick={() => setActiveTab(t.id)}
            className={`px-4 py-2 text-sm font-semibold border-b-2 whitespace-nowrap ${
              activeTab === t.id ? 'border-navy text-navy' : 'border-transparent text-draft hover:text-ink'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {loading && !todayData ? (
        <div className="panel p-8 text-center text-sm text-draft">Loading attendance...</div>
      ) : activeTab === 'today' ? (
        <div className="space-y-4">
          <div className="flex items-center gap-3">
            <label className="text-xs uppercase font-semibold text-draft">Date</label>
            <input
              type="date"
              value={selectedDate}
              onChange={e => setSelectedDate(e.target.value)}
              className="px-3 py-1.5 text-sm border border-rule bg-surface rounded-sm"
            />
          </div>
          {!todayData?.slots?.length ? (
            <div className="panel p-6 text-center text-sm text-draft">No classes scheduled on {selectedDate}.</div>
          ) : (
            <div className="space-y-2">
              {todayData.slots.map(sl => {
                const badge = sl.session_status === 'CANCELLED'
                  ? { label: 'Cancelled', cls: 'bg-paper text-draft border-rule' }
                  : !sl.attendance_status
                  ? { label: 'Not Marked Yet', cls: 'bg-amber-50 text-pending border-pending' }
                  : sl.attendance_status === 'PRESENT'
                  ? { label: 'Present', cls: 'bg-green-50 text-pass border-pass' }
                  : sl.attendance_status === 'ABSENT'
                  ? { label: 'Absent', cls: 'bg-red-50 text-fail border-fail' }
                  : { label: sl.attendance_status, cls: 'bg-blue-50 text-navy border-navy' };

                return (
                  <div key={sl.timetable_slot_id} className="panel p-4 flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <div className="text-xs font-mono text-draft">
                        {sl.start_time} – {sl.end_time} · Room {sl.room_no || '—'} · {sl.faculty_abbr}
                      </div>
                      <div className="text-base font-bold text-ink mt-0.5">{sl.subject_label}</div>
                      {sl.topic_covered && <div className="text-xs text-draft mt-0.5">Topic: {sl.topic_covered}</div>}
                    </div>
                    <span className={`px-3 py-1 text-xs font-bold border rounded-sm ${badge.cls}`}>{badge.label}</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      ) : activeTab === 'daily' ? (
        <div className="panel p-4 space-y-4">
          <div className="flex items-center gap-3">
            <label className="text-xs uppercase font-semibold text-draft">Month</label>
            <input
              type="month"
              value={selectedMonth}
              onChange={e => setSelectedMonth(e.target.value)}
              className="px-3 py-1.5 text-sm border border-rule bg-surface rounded-sm"
            />
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-paper text-xs uppercase text-draft border-b border-rule">
                <tr>
                  <th className="py-2 px-3">Date</th>
                  <th className="py-2 px-3">Time</th>
                  <th className="py-2 px-3">Subject</th>
                  <th className="py-2 px-3">Type</th>
                  <th className="py-2 px-3">Topic</th>
                  <th className="py-2 px-3">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-rule">
                {dailyRecords.map(r => (
                  <tr key={r.session_id}>
                    <td className="py-2 px-3 font-mono text-xs">{String(r.session_date).slice(0, 10)}</td>
                    <td className="py-2 px-3 font-mono text-xs">{r.start_time}–{r.end_time}</td>
                    <td className="py-2 px-3 font-medium">{r.subject_label}</td>
                    <td className="py-2 px-3 text-xs text-draft">{r.session_type}</td>
                    <td className="py-2 px-3 text-xs text-draft">{r.topic_covered || '—'}</td>
                    <td className={`py-2 px-3 font-bold text-xs ${
                      r.attendance_status === 'ABSENT' ? 'text-fail' : 'text-pass'
                    }`}>{r.attendance_status}</td>
                  </tr>
                ))}
                {dailyRecords.length === 0 && (
                  <tr><td colSpan={6} className="py-8 text-center text-draft">No attendance sessions recorded for {selectedMonth}.</td></tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      ) : activeTab === 'subjects' ? (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {(summary?.subjects || []).map(sub => (
            <div key={sub.subject_id} className="panel p-4">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <span className="text-xs font-mono text-navy">{sub.subject_code}</span>
                  <h3 className="text-sm font-bold text-ink">{sub.subject_name}</h3>
                </div>
                <span className={`text-lg font-mono font-bold ${sub.percentage < threshold ? 'text-fail' : 'text-pass'}`}>
                  {sub.percentage}%
                </span>
              </div>
              <div className="w-full h-2 bg-paper rounded-sm mt-3 overflow-hidden">
                <div
                  className={`h-full ${sub.percentage < threshold ? 'bg-fail' : 'bg-pass'}`}
                  style={{ width: `${Math.min(100, sub.percentage)}%` }}
                />
              </div>
              <div className="flex justify-between text-xs text-draft mt-2">
                <span>Attended: {sub.attendedEffective} / {sub.total}</span>
                <span>
                  {sub.classesNeeded > 0 ? `Need ${sub.classesNeeded} more` : `Safe to skip ${sub.safeToMiss}`}
                </span>
              </div>
            </div>
          ))}
          {(!summary?.subjects || summary.subjects.length === 0) && (
            <div className="panel p-6 text-sm text-draft col-span-2 text-center">No subject attendance records yet.</div>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <form onSubmit={handleLeaveSubmit} className="panel p-5 space-y-3">
            <h3 className="text-base font-bold text-ink">Submit OD / Medical Leave</h3>
            <div>
              <label className="block text-xs text-draft mb-1">Leave Type</label>
              <select
                value={leaveForm.leave_type}
                onChange={e => setLeaveForm(p => ({ ...p, leave_type: e.target.value }))}
                className="w-full px-3 py-2 text-sm border border-rule rounded-sm"
              >
                <option value="ON_DUTY">On Duty (Hackathon / Event / Training)</option>
                <option value="MEDICAL">Medical Leave</option>
                <option value="EVENT">College / Technical Club Event</option>
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs text-draft mb-1">From Date</label>
                <input type="date" value={leaveForm.from_date} onChange={e => setLeaveForm(p => ({ ...p, from_date: e.target.value }))} className="w-full px-3 py-2 text-sm border border-rule rounded-sm" required />
              </div>
              <div>
                <label className="block text-xs text-draft mb-1">To Date</label>
                <input type="date" value={leaveForm.to_date} onChange={e => setLeaveForm(p => ({ ...p, to_date: e.target.value }))} className="w-full px-3 py-2 text-sm border border-rule rounded-sm" required />
              </div>
            </div>
            <div>
              <label className="block text-xs text-draft mb-1">Reason / Details</label>
              <textarea
                rows={3}
                value={leaveForm.reason}
                onChange={e => setLeaveForm(p => ({ ...p, reason: e.target.value }))}
                className="w-full px-3 py-2 text-sm border border-rule rounded-sm"
                placeholder="Describe event or medical reason..."
                required
              />
            </div>
            <div>
              <label className="block text-xs text-draft mb-1">Supporting Document Link (optional)</label>
              <input
                type="text"
                value={leaveForm.proof_url}
                onChange={e => setLeaveForm(p => ({ ...p, proof_url: e.target.value }))}
                className="w-full px-3 py-2 text-sm border border-rule rounded-sm"
                placeholder="Google Drive / certificate link"
              />
            </div>
            <button type="submit" className="px-4 py-2 text-sm font-semibold bg-navy text-white rounded-sm">
              Submit Request
            </button>
          </form>

          <div className="panel p-5 space-y-3">
            <h3 className="text-base font-bold text-ink">My Leave Requests</h3>
            {(defaulterData.leaves || []).map(lr => (
              <div key={lr.id} className="border border-rule p-3 rounded-sm flex items-start justify-between gap-2">
                <div>
                  <div className="text-xs font-mono text-navy">{lr.leave_type} · {String(lr.from_date).slice(0, 10)} → {String(lr.to_date).slice(0, 10)}</div>
                  <p className="text-sm text-ink mt-0.5">{lr.reason}</p>
                  {lr.reviewer_remarks && <p className="text-xs text-draft mt-1">Remark: {lr.reviewer_remarks}</p>}
                </div>
                <span className={`px-2 py-0.5 text-2xs font-bold rounded-sm ${
                  lr.status === 'APPROVED' ? 'bg-green-50 text-pass' : lr.status === 'REJECTED' ? 'bg-red-50 text-fail' : 'bg-amber-50 text-pending'
                }`}>{lr.status}</span>
              </div>
            ))}
            {(!defaulterData.leaves || defaulterData.leaves.length === 0) && (
              <p className="text-sm text-draft">No leave requests submitted yet.</p>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
