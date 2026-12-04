import React, { useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import { BarChart, Bar, XAxis, YAxis, Tooltip, ResponsiveContainer, CartesianGrid } from 'recharts';
import api from '../../api/axios';

function getTodayStr() {
  const now = new Date();
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`;
}

export default function HODAttendance() {
  const [activeTab, setActiveTab] = useState('overview'); // 'overview' | 'compliance' | 'settings'
  const [month, setMonth] = useState(getTodayStr().slice(0, 7));
  const [dateStr, setDateStr] = useState(getTodayStr());

  const [overview, setOverview] = useState({ divisions: [] });
  const [compliance, setCompliance] = useState({ slots: [], total_scheduled: 0, marked_count: 0, pending_count: 0 });
  const [trends, setTrends] = useState([]);
  const [settings, setSettings] = useState({
    min_threshold: 75,
    critical_threshold: 50,
    high_threshold: 65,
    edit_window_hours: 48,
    include_od_in_percentage: true,
  });

  const loadData = useCallback(async () => {
    try {
      const [ovRes, compRes, trendRes, setRes] = await Promise.all([
        api.get(`/attendance/hod/overview?month=${encodeURIComponent(month)}`),
        api.get(`/attendance/hod/compliance?date=${encodeURIComponent(dateStr)}`),
        api.get('/attendance/recovery-comparison'),
        api.get('/attendance/settings?semester=5'),
      ]);
      setOverview(ovRes.data);
      setCompliance(compRes.data);
      setTrends(trendRes.data.trends || []);
      if (setRes.data.settings) setSettings(setRes.data.settings);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to load HOD attendance analytics');
    }
  }, [month, dateStr]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const handleSaveSettings = async (e) => {
    e.preventDefault();
    try {
      await api.put('/attendance/settings', { ...settings, semester: 5, academic_year: '2026-27' });
      toast.success('Attendance threshold policy saved');
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to save policy');
    }
  };

  const handleSyncTermWork = async (division) => {
    try {
      const res = await api.post('/attendance/sync-term-work', { division, semester: 5, academic_year: '2026-27' });
      toast.success(`Synced Term Work attendance marks for ${res.data.updatedCount} student-subject records in ${division}`);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Term Work sync failed');
    }
  };

  return (
    <div className="p-4 sm:p-8 max-w-7xl mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-4 pb-5 mb-6 border-b border-rule">
        <div>
          <h1 className="font-serif text-2xl sm:text-3xl font-bold text-ink">HOD Attendance &amp; Compliance</h1>
          <p className="text-sm text-draft mt-1">
            Department-wide division metrics, daily faculty timetable compliance &amp; Term Work sync
          </p>
        </div>
        <div className="flex gap-2">
          <input type="month" value={month} onChange={e => setMonth(e.target.value)} className="px-3 py-2 text-sm border border-rule bg-surface rounded-sm" />
          <input type="date" value={dateStr} onChange={e => setDateStr(e.target.value)} className="px-3 py-2 text-sm border border-rule bg-surface rounded-sm" />
        </div>
      </div>

      <div className="flex gap-2 mb-6 border-b border-rule">
        {[
          { id: 'overview', label: 'Division Overview & Recovery' },
          { id: 'compliance', label: `Daily Faculty Compliance (${compliance.marked_count}/${compliance.total_scheduled})` },
          { id: 'settings', label: 'Policy & Thresholds' },
        ].map(t => (
          <button
            key={t.id}
            onClick={() => setActiveTab(t.id)}
            className={`px-4 py-2 text-sm font-semibold border-b-2 ${
              activeTab === t.id ? 'border-navy text-navy' : 'border-transparent text-draft'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {activeTab === 'overview' && (
        <div className="space-y-6">
          <div className="panel overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-paper text-xs uppercase text-draft border-b border-rule">
                <tr>
                  <th className="py-2.5 px-4">Division</th>
                  <th className="py-2.5 px-4 text-right">Students</th>
                  <th className="py-2.5 px-4 text-right">Avg Attendance %</th>
                  <th className="py-2.5 px-4 text-right">Defaulters</th>
                  <th className="py-2.5 px-4 text-right">Critical</th>
                  <th className="py-2.5 px-4 text-right">Published</th>
                  <th className="py-2.5 px-4 text-right">Term Work Sync</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-rule">
                {(overview.divisions || []).map(d => (
                  <tr key={d.division}>
                    <td className="py-2.5 px-4 font-bold text-ink">{d.division}</td>
                    <td className="py-2.5 px-4 text-right font-mono">{d.total_students}</td>
                    <td className="py-2.5 px-4 text-right font-mono font-bold text-navy">{d.avg_attendance_pct || 0}%</td>
                    <td className="py-2.5 px-4 text-right font-mono text-fail">{d.defaulter_count}</td>
                    <td className="py-2.5 px-4 text-right font-mono text-maroon">{d.critical_count}</td>
                    <td className="py-2.5 px-4 text-right font-mono text-pass">{d.published_count}</td>
                    <td className="py-2.5 px-4 text-right">
                      <button onClick={() => handleSyncTermWork(d.division)} className="px-2.5 py-1 text-xs border border-navy text-navy rounded-sm">
                        Sync TW Marks
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          {trends.length > 0 && (
            <div className="panel p-5">
              <h3 className="text-base font-bold text-ink mb-4">Month-on-Month Defaulter Trends</h3>
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <BarChart data={trends}>
                    <CartesianGrid strokeDasharray="3 3" stroke="#D4D0C8" />
                    <XAxis dataKey="month" tick={{ fontSize: 12 }} />
                    <YAxis tick={{ fontSize: 12 }} />
                    <Tooltip />
                    <Bar dataKey="total_defaulters" name="Total Defaulters" fill="#6B2737" />
                    <Bar dataKey="critical_count" name="Critical (<50%)" fill="#1E2D5A" />
                  </BarChart>
                </ResponsiveContainer>
              </div>
            </div>
          )}
        </div>
      )}

      {activeTab === 'compliance' && (
        <div className="panel overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-paper text-xs uppercase text-draft border-b border-rule">
              <tr>
                <th className="py-2.5 px-3">Division</th>
                <th className="py-2.5 px-3">Time</th>
                <th className="py-2.5 px-3">Subject</th>
                <th className="py-2.5 px-3">Batch</th>
                <th className="py-2.5 px-3">Faculty</th>
                <th className="py-2.5 px-3">Room</th>
                <th className="py-2.5 px-3">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-rule">
              {(compliance.slots || []).map(sl => (
                <tr key={sl.timetable_slot_id}>
                  <td className="py-2 px-3 font-medium">{sl.division}</td>
                  <td className="py-2 px-3 font-mono text-xs">{sl.start_time}–{sl.end_time}</td>
                  <td className="py-2 px-3 font-semibold">{sl.subject_label}</td>
                  <td className="py-2 px-3 text-xs font-mono">{sl.lab_batch}</td>
                  <td className="py-2 px-3 text-xs">{sl.faculty_abbr} ({sl.faculty_name || '—'})</td>
                  <td className="py-2 px-3 font-mono text-xs">{sl.room_no || '—'}</td>
                  <td className="py-2 px-3">
                    <span className={`px-2 py-0.5 text-2xs font-bold rounded-sm ${
                      sl.session_id ? 'bg-green-50 text-pass' : 'bg-amber-50 text-pending'
                    }`}>
                      {sl.session_id ? sl.session_status : 'PENDING'}
                    </span>
                  </td>
                </tr>
              ))}
              {compliance.slots?.length === 0 && (
                <tr><td colSpan={7} className="py-8 text-center text-draft">No timetable slots scheduled for {dateStr}.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {activeTab === 'settings' && (
        <form onSubmit={handleSaveSettings} className="panel p-6 max-w-lg space-y-4 text-sm">
          <h3 className="text-base font-bold text-ink">Department Attendance Policy (AY 2026-27)</h3>
          <div className="grid grid-cols-3 gap-3">
            <div>
              <label className="block text-xs text-draft mb-1">Min Threshold (%)</label>
              <input type="number" value={settings.min_threshold} onChange={e => setSettings(p => ({ ...p, min_threshold: e.target.value }))} className="w-full px-3 py-2 border border-rule rounded-sm" />
            </div>
            <div>
              <label className="block text-xs text-draft mb-1">High Cutoff (%)</label>
              <input type="number" value={settings.high_threshold} onChange={e => setSettings(p => ({ ...p, high_threshold: e.target.value }))} className="w-full px-3 py-2 border border-rule rounded-sm" />
            </div>
            <div>
              <label className="block text-xs text-draft mb-1">Critical Cutoff (%)</label>
              <input type="number" value={settings.critical_threshold} onChange={e => setSettings(p => ({ ...p, critical_threshold: e.target.value }))} className="w-full px-3 py-2 border border-rule rounded-sm" />
            </div>
          </div>
          <div>
            <label className="block text-xs text-draft mb-1">Faculty Edit Window (Hours)</label>
            <input type="number" value={settings.edit_window_hours} onChange={e => setSettings(p => ({ ...p, edit_window_hours: e.target.value }))} className="w-full px-3 py-2 border border-rule rounded-sm" />
          </div>
          <label className="flex items-center gap-2 text-sm">
            <input type="checkbox" checked={Boolean(settings.include_od_in_percentage)} onChange={e => setSettings(p => ({ ...p, include_od_in_percentage: e.target.checked }))} />
            Count approved OD / Medical leaves toward attendance %
          </label>
          <button type="submit" className="px-4 py-2 text-xs font-semibold bg-navy text-white rounded-sm">Save Policy</button>
        </form>
      )}
    </div>
  );
}
