import React, { useState, useEffect, useMemo, useCallback } from 'react';
import toast from 'react-hot-toast';
import * as XLSX from 'xlsx';
import api from '../../api/axios';
import { useAuth } from '../../contexts/AuthContext';
import {
  cacheTodaySchedule,
  getCachedTodaySchedule,
  getPendingAttendanceQueue,
  queueOfflineAttendance,
  syncPendingAttendanceQueue,
  generateClientUid,
  sortByRollNo,
} from '../../utils/offlineAttendanceQueue';

function getTodayStr() {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export default function TakeAttendancePWA() {
  const { user } = useAuth();
  const [activeTab, setActiveTab] = useState('today'); // 'today' | 'register' | 'history'
  const [selectedDate, setSelectedDate] = useState(getTodayStr());
  const [schedule, setSchedule] = useState(null);
  const [loading, setLoading] = useState(true);
  const [isOnline, setIsOnline] = useState(typeof navigator !== 'undefined' ? navigator.onLine : true);
  const [pendingCount, setPendingCount] = useState(() => getPendingAttendanceQueue().length);

  // Active marking modal/view
  const [activeSlot, setActiveSlot] = useState(null);
  const [roster, setRoster] = useState([]);
  const [attendanceMap, setAttendanceMap] = useState({});
  const [topicCovered, setTopicCovered] = useState('');
  const [searchTerm, setSearchTerm] = useState('');
  const [saving, setSaving] = useState(false);

  // Extra / Substitute class modal
  const [extraOpen, setExtraOpen] = useState(false);
  const [extraForm, setExtraForm] = useState({
    division: 'TE Comp 1',
    subject_id: '',
    session_type: 'THEORY',
    lab_batch: 'ALL',
    start_time: '15:15',
    end_time: '16:15',
    room_no: '504',
  });

  // Subject Register tab state
  const [regSubjectId, setRegSubjectId] = useState('');
  const [regDivision, setRegDivision] = useState('TE Comp 1');
  const [regMonth, setRegMonth] = useState('');
  const [regStudents, setRegStudents] = useState([]);
  const [regLoading, setRegLoading] = useState(false);
  const [importMonth, setImportMonth] = useState(getTodayStr().slice(0, 7));

  // History tab state
  const [sessions, setSessions] = useState([]);

  // Smart Proxy & Swap Finder state
  const [proxyModalSlot, setProxyModalSlot] = useState(null);
  const [proxyLoading, setProxyLoading] = useState(false);
  const [freeCandidates, setFreeCandidates] = useState([]);
  const [proxyMode, setProxyMode] = useState('PROXY'); // 'PROXY' | 'SWAP'
  const [proxyReason, setProxyReason] = useState('On Duty / Leave');
  const [selectedSwapSlotByFac, setSelectedSwapSlotByFac] = useState({});
  const [proxySubmitting, setProxySubmitting] = useState(false);
  const [proxyLists, setProxyLists] = useState({ incoming: [], outgoing: [] });

  const loadSchedule = useCallback(async (dateStr) => {
    const cached = getCachedTodaySchedule(user?.faculty_id || user?.id, dateStr);
    if (cached) {
      setSchedule(cached);
      setLoading(false);
    } else {
      setLoading(true);
    }
    try {
      const res = await api.get(`/attendance/today?date=${encodeURIComponent(dateStr)}`);
      setSchedule(res.data);
      cacheTodaySchedule(user?.faculty_id || user?.id, dateStr, res.data);
      if (!extraForm.subject_id && res.data.subjects?.length) {
        setExtraForm(prev => ({ ...prev, subject_id: String(res.data.subjects[0].id) }));
      }
      if (!regSubjectId && res.data.subjects?.length) {
        const teSubj = res.data.subjects.find(s => s.semester === 5) || res.data.subjects[0];
        setRegSubjectId(String(teSubj.id));
      }
    } catch (err) {
      if (cached) {
        toast('Showing cached schedule (offline)', { icon: '📶' });
      } else {
        toast.error(err.response?.data?.error || 'Could not load today schedule');
      }
    } finally {
      setLoading(false);
    }
  }, [user?.faculty_id, user?.id]);

  useEffect(() => {
    loadSchedule(selectedDate);
  }, [selectedDate, loadSchedule]);

  useEffect(() => {
    const handleOnline = async () => {
      setIsOnline(true);
      const result = await syncPendingAttendanceQueue(api);
      setPendingCount(result.remaining);
      if (result.synced > 0) {
        toast.success(`Synced ${result.synced} offline attendance session(s)`);
        loadSchedule(selectedDate);
      }
    };
    const handleOffline = () => setIsOnline(false);
    const handleQueueChange = (e) => setPendingCount(e.detail?.count ?? getPendingAttendanceQueue().length);

    window.addEventListener('online', handleOnline);
    window.addEventListener('offline', handleOffline);
    window.addEventListener('attendance-queue-changed', handleQueueChange);
    return () => {
      window.removeEventListener('online', handleOnline);
      window.removeEventListener('offline', handleOffline);
      window.removeEventListener('attendance-queue-changed', handleQueueChange);
    };
  }, [loadSchedule, selectedDate]);

  const openSlotMarker = (slot) => {
    const slotRoster = sortByRollNo(schedule?.rosters?.[slot.roster_key] || []);
    const existingById = new Map((slot.existing_records || []).map(r => [r.student_id, r.status]));
    const initialMap = {};
    for (const st of slotRoster) {
      initialMap[st.student_id] = existingById.get(st.student_id) || 'PRESENT';
    }
    setActiveSlot(slot);
    setRoster(slotRoster);
    setAttendanceMap(initialMap);
    setTopicCovered(slot.topic_covered || '');
    setSearchTerm('');
  };

  const openExtraClassMarker = async () => {
    try {
      const subj = (schedule?.subjects || []).find(s => String(s.id) === String(extraForm.subject_id));
      if (!subj) return toast.error('Select a subject');
      const res = await api.get(`/attendance/roster?division=${encodeURIComponent(extraForm.division)}&lab_batch=${encodeURIComponent(extraForm.lab_batch)}`);
      const students = sortByRollNo(res.data.students || []);
      const initialMap = {};
      students.forEach(s => { initialMap[s.student_id] = 'PRESENT'; });
      setActiveSlot({
        id: null,
        is_extra_class: true,
        subject_id: subj.id,
        subject_label: subj.name,
        subject_code: subj.code,
        division: extraForm.division,
        lab_batch: extraForm.lab_batch,
        session_type: extraForm.session_type,
        start_time: extraForm.start_time,
        end_time: extraForm.end_time,
        room_no: extraForm.room_no,
        semester: subj.semester || 5,
      });
      setRoster(students);
      setAttendanceMap(initialMap);
      setTopicCovered('');
      setExtraOpen(false);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to load roster for extra class');
    }
  };

  const toggleStatus = (studentId, nextStatus) => {
    setAttendanceMap(prev => {
      if (nextStatus) return { ...prev, [studentId]: nextStatus };
      return { ...prev, [studentId]: prev[studentId] === 'PRESENT' ? 'ABSENT' : 'PRESENT' };
    });
  };

  const markAll = (status) => {
    const next = {};
    roster.forEach(st => { next[st.student_id] = status; });
    setAttendanceMap(next);
  };

  const saveSession = async (sessionStatus = 'CONDUCTED') => {
    if (!activeSlot) return;
    setSaving(true);
    const lectureUnits = activeSlot.session_type === 'PRACTICAL' ? 2 : 1;
    const payload = {
      client_uid: generateClientUid(),
      timetable_slot_id: activeSlot.id || null,
      subject_id: activeSlot.subject_id || null,
      subject_label: activeSlot.subject_label,
      scheduled_faculty_id: activeSlot.faculty_id || user?.faculty_id,
      semester: activeSlot.semester || 5,
      academic_year: '2026-27',
      division: activeSlot.division,
      lab_batch: activeSlot.lab_batch || 'ALL',
      session_type: activeSlot.session_type || 'THEORY',
      session_date: selectedDate,
      start_time: activeSlot.start_time,
      end_time: activeSlot.end_time,
      room_no: activeSlot.room_no,
      lecture_units: lectureUnits,
      topic_covered: topicCovered,
      is_extra_class: Boolean(activeSlot.is_extra_class),
      status: sessionStatus,
      records: sessionStatus === 'CANCELLED'
        ? []
        : roster.map(st => ({ student_id: st.student_id, status: attendanceMap[st.student_id] || 'PRESENT' })),
    };

    try {
      if (!navigator.onLine) {
        queueOfflineAttendance(payload);
        setPendingCount(getPendingAttendanceQueue().length);
        toast.success('Saved offline! Will auto-sync when online.');
        setActiveSlot(null);
        return;
      }
      const saveRes = await api.post('/attendance/sessions', payload);
      const savedSession = saveRes.data?.session;
      // Optimistically update local schedule & cache immediately for snappy mobile UX
      if (savedSession && activeSlot.id) {
        setSchedule(prev => {
          if (!prev) return prev;
          const next = {
            ...prev,
            slots: prev.slots.map(s => (
              s.id === activeSlot.id
                ? {
                    ...s,
                    session_id: savedSession.id,
                    session_status: savedSession.status,
                    topic_covered: topicCovered,
                    existing_records: payload.records,
                  }
                : s
            )),
          };
          cacheTodaySchedule(user?.faculty_id || user?.id, selectedDate, next);
          return next;
        });
      }
      toast.success(sessionStatus === 'CANCELLED' ? 'Slot marked as cancelled' : 'Attendance saved to database');
      setActiveSlot(null);
    } catch (err) {
      if (!err.response || err.response.status >= 500) {
        queueOfflineAttendance(payload);
        setPendingCount(getPendingAttendanceQueue().length);
        toast('Network issue — saved to offline queue for auto-sync', { icon: '💾' });
        setActiveSlot(null);
      } else {
        toast.error(err.response?.data?.error || 'Failed to save attendance');
      }
    } finally {
      setSaving(false);
    }
  };

  const handleManualSync = async () => {
    const res = await syncPendingAttendanceQueue(api);
    setPendingCount(res.remaining);
    if (res.synced > 0) {
      toast.success(`Synced ${res.synced} queued session(s)`);
      loadSchedule(selectedDate);
    } else if (res.remaining > 0) {
      toast.error('Still offline or server unreachable');
    }
  };

  const loadRegister = async () => {
    if (!regSubjectId) return;
    setRegLoading(true);
    try {
      const q = new URLSearchParams({ subject_id: regSubjectId, division: regDivision, semester: '5' });
      if (regMonth) q.set('month', regMonth);
      const res = await api.get(`/attendance/subject-register?${q.toString()}`);
      setRegStudents(sortByRollNo(res.data.students || []));
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to load register');
    } finally {
      setRegLoading(false);
    }
  };

  useEffect(() => {
    if (activeTab === 'register' && regSubjectId) loadRegister();
  }, [activeTab, regSubjectId, regDivision, regMonth]);

  useEffect(() => {
    if (activeTab === 'history') {
      api.get('/attendance/sessions?mine_only=true')
        .then(r => setSessions(r.data.sessions || []))
        .catch(() => {});
    }
    if (activeTab === 'proxy') {
      api.get('/attendance/proxy/requests')
        .then(r => setProxyLists({ incoming: r.data.incoming || [], outgoing: r.data.outgoing || [] }))
        .catch(() => {});
    }
  }, [activeTab]);

  const openProxyFinder = async (slot) => {
    setProxyModalSlot(slot);
    setProxyMode('PROXY');
    setProxyReason('On Duty / Leave');
    setSelectedSwapSlotByFac({});
    setProxyLoading(true);
    try {
      const res = await api.get(`/attendance/proxy/free-faculty?slot_id=${slot.id}&date=${encodeURIComponent(selectedDate)}`);
      setFreeCandidates(res.data.candidates || []);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Could not load free faculty');
      setFreeCandidates([]);
    } finally {
      setProxyLoading(false);
    }
  };

  const sendProxyRequest = async ({ targetFacultyId = null, candidateIds = [] }) => {
    if (!proxyModalSlot) return;
    const swapSlotId = proxyMode === 'SWAP' && targetFacultyId ? Number(selectedSwapSlotByFac[targetFacultyId]) : null;
    if (proxyMode === 'SWAP' && !swapSlotId) {
      return toast.error('Pick one of their same-day slots for mutual swap');
    }
    setProxySubmitting(true);
    try {
      await api.post('/attendance/proxy/requests', {
        timetable_slot_id: proxyModalSlot.id,
        target_date: selectedDate,
        target_faculty_id: targetFacultyId,
        candidate_faculty_ids: candidateIds,
        request_mode: proxyMode,
        swap_slot_id: swapSlotId || null,
        swap_date: swapSlotId ? selectedDate : null,
        reason: proxyReason.trim() || 'Absent / On Duty',
      });
      toast.success(targetFacultyId ? 'Proxy request sent' : `Broadcast sent to ${candidateIds.length} free faculty`);
      setProxyModalSlot(null);
      loadSchedule(selectedDate);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to send proxy request');
    } finally {
      setProxySubmitting(false);
    }
  };

  const respondProxy = async (requestId, action) => {
    try {
      await api.post(`/attendance/proxy/requests/${requestId}/respond`, { action });
      toast.success(
        action === 'ACCEPTED'
          ? 'Proxy accepted — slot added to your schedule'
          : action === 'DECLINED'
          ? 'Proxy request declined'
          : 'Proxy request cancelled'
      );
      loadSchedule(selectedDate);
      if (activeTab === 'proxy') {
        const r = await api.get('/attendance/proxy/requests');
        setProxyLists({ incoming: r.data.incoming || [], outgoing: r.data.outgoing || [] });
      }
    } catch (err) {
      toast.error(err.response?.data?.error || 'Could not update request');
    }
  };

  const handleExcelUpload = async (e) => {
    const file = e.target.files?.[0];
    if (!file || !regSubjectId) return;
    const formData = new FormData();
    formData.append('file', file);
    formData.append('subject_id', regSubjectId);
    formData.append('division', regDivision);
    formData.append('month', importMonth);
    formData.append('semester', '5');
    try {
      const res = await api.post('/attendance/import', formData, {
        headers: { 'Content-Type': 'multipart/form-data' },
      });
      toast.success(`Imported ${res.data.imported} student records (${res.data.unmatched?.length || 0} unmatched)`);
      loadRegister();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Excel import failed');
    } finally {
      e.target.value = '';
    }
  };

  const exportRegisterExcel = () => {
    if (!regStudents.length) return;
    const rows = regStudents.map(s => ({
      'Roll No': s.roll_no,
      'PRN / Enrollment': s.university_prn || s.enrollment_no,
      'Student Name': s.name,
      'Batch': s.lab_batch,
      'Total Lectures': s.total,
      'Attended': s.attendedEffective,
      'OD/Medical': s.od_medical_lectures,
      'Percentage (%)': s.percentage,
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Attendance Register');
    XLSX.writeFile(wb, `Attendance_${regDivision}_Subj${regSubjectId}.xlsx`);
  };

  const filteredRoster = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return roster;
    return roster.filter(s =>
      s.roll_no?.toLowerCase().includes(q) ||
      s.name?.toLowerCase().includes(q) ||
      s.university_prn?.toLowerCase().includes(q) ||
      s.enrollment_no?.toLowerCase().includes(q)
    );
  }, [roster, searchTerm]);

  const presentCount = useMemo(
    () => Object.values(attendanceMap).filter(v => v === 'PRESENT' || v === 'LATE' || v === 'ON_DUTY').length,
    [attendanceMap]
  );

  // Fullscreen Mobile-First Marker View when a slot is open
  if (activeSlot) {
    return (
      <div className="p-4 sm:p-6 max-w-4xl mx-auto">
        <div className="panel p-4 sm:p-6 mb-4 sticky top-2 z-10 shadow-sm">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <div className="flex items-center gap-2">
                <span className="px-2 py-0.5 text-2xs font-mono uppercase bg-navy text-white rounded-sm">
                  {activeSlot.division} · {activeSlot.lab_batch || 'ALL'}
                </span>
                <span className="px-2 py-0.5 text-2xs font-mono uppercase border border-rule text-draft rounded-sm">
                  {activeSlot.session_type} · Room {activeSlot.room_no || '—'}
                </span>
              </div>
              <h2 className="text-xl font-bold text-ink mt-1">{activeSlot.subject_label}</h2>
              <p className="text-xs text-draft">{selectedDate} · {activeSlot.start_time} – {activeSlot.end_time}</p>
            </div>
            <button
              onClick={() => setActiveSlot(null)}
              className="px-3 py-1.5 text-xs font-medium border border-rule text-draft hover:text-ink rounded-sm"
            >
              ← Back to Schedule
            </button>
          </div>

          <div className="mt-4 grid grid-cols-1 sm:grid-cols-2 gap-3">
            <input
              type="text"
              value={topicCovered}
              onChange={(e) => setTopicCovered(e.target.value)}
              placeholder="Topic covered in class (optional)..."
              className="px-3 py-2 text-sm border border-rule bg-surface rounded-sm focus:outline-none focus:border-navy"
            />
            <input
              type="text"
              value={searchTerm}
              onChange={(e) => setSearchTerm(e.target.value)}
              placeholder="Filter roll no or student name..."
              className="px-3 py-2 text-sm border border-rule bg-surface rounded-sm focus:outline-none focus:border-navy"
            />
          </div>

          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 pt-3 border-t border-rule">
            <div className="text-xs font-medium text-ink">
              Present: <span className="text-pass font-bold">{presentCount}</span> / {roster.length}
              <span className="ml-3 text-fail font-semibold">Absent: {roster.length - presentCount}</span>
            </div>
            <div className="flex gap-2">
              <button onClick={() => markAll('PRESENT')} className="px-2.5 py-1 text-xs border border-pass text-pass hover:bg-pass hover:text-white rounded-sm">
                All Present
              </button>
              <button onClick={() => markAll('ABSENT')} className="px-2.5 py-1 text-xs border border-fail text-fail hover:bg-fail hover:text-white rounded-sm">
                All Absent
              </button>
            </div>
          </div>
        </div>

        <div className="space-y-2 mb-24">
          {filteredRoster.map((st) => {
            const stStatus = attendanceMap[st.student_id] || 'PRESENT';
            const isPresent = stStatus === 'PRESENT';
            const isAbsent = stStatus === 'ABSENT';
            return (
              <div
                key={st.student_id}
                onClick={() => toggleStatus(st.student_id)}
                className={`panel p-3 flex items-center justify-between gap-3 cursor-pointer select-none transition ${
                  isAbsent ? 'border-l-4 border-l-fail bg-red-50/40' : 'border-l-4 border-l-pass'
                }`}
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-xs font-bold text-navy">{st.roll_no}</span>
                    {st.lab_batch && st.lab_batch !== 'ALL' && (
                      <span className="text-2xs font-mono px-1.5 py-0.5 bg-paper text-draft rounded-sm">{st.lab_batch}</span>
                    )}
                  </div>
                  <p className="text-sm font-medium text-ink truncate">{st.name}</p>
                </div>
                <div className="flex items-center gap-1.5 shrink-0" onClick={(e) => e.stopPropagation()}>
                  {['PRESENT', 'ABSENT', 'LATE'].map((opt) => (
                    <button
                      key={opt}
                      onClick={() => toggleStatus(st.student_id, opt)}
                      className={`px-3 py-2 text-xs font-bold rounded-sm border transition ${
                        stStatus === opt
                          ? opt === 'PRESENT'
                            ? 'bg-pass text-white border-pass'
                            : opt === 'ABSENT'
                            ? 'bg-fail text-white border-fail'
                            : 'bg-pending text-white border-pending'
                          : 'bg-surface text-draft border-rule hover:border-ink'
                      }`}
                    >
                      {opt === 'PRESENT' ? 'P' : opt === 'ABSENT' ? 'A' : 'L'}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>

        <div className="fixed bottom-0 left-0 right-0 lg:left-64 bg-surface border-t border-rule p-3 flex items-center justify-between gap-3 z-20">
          <button
            disabled={saving}
            onClick={() => saveSession('CANCELLED')}
            className="px-3 py-2.5 text-xs font-semibold border border-rule text-draft hover:text-fail rounded-sm"
          >
            Mark Slot Cancelled
          </button>
          <button
            disabled={saving}
            onClick={() => saveSession('CONDUCTED')}
            className="flex-1 sm:flex-none sm:min-w-[220px] px-5 py-2.5 text-sm font-bold bg-navy text-white hover:bg-ink rounded-sm disabled:opacity-60"
          >
            {saving ? 'Saving...' : isOnline ? 'Save Attendance' : 'Save Offline (Queue)'}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="p-4 sm:p-8 max-w-7xl mx-auto">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-4 pb-5 mb-6 border-b border-rule">
        <div>
          <h1 className="font-serif text-2xl sm:text-3xl font-bold text-ink">
            Classroom Attendance (PWA)
          </h1>
          <p className="text-sm text-draft mt-1">
            Timetable-linked 1-tap attendance marking · {user?.employee_id || user?.name}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className={`px-2.5 py-1 text-xs font-mono rounded-sm border ${
            isOnline ? 'border-pass text-pass bg-surface' : 'border-fail text-fail bg-red-50'
          }`}>
            {isOnline ? '● Online' : '○ Offline Mode'}
          </span>
          {pendingCount > 0 && (
            <button
              onClick={handleManualSync}
              className="px-3 py-1 text-xs font-semibold bg-pending text-white rounded-sm"
            >
              Sync Pending ({pendingCount})
            </button>
          )}
          <button
            onClick={() => setExtraOpen(true)}
            className="px-3.5 py-2 text-xs font-semibold bg-maroon text-white hover:bg-maroon-dark rounded-sm"
          >
            + Extra / Substitute Class
          </button>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-2 mb-6 border-b border-rule">
        {[
          { id: 'today', label: "Today's Timetable Slots" },
          { id: 'register', label: 'Subject Register & Excel' },
          { id: 'history', label: 'Marked Sessions' },
          {
            id: 'proxy',
            label: `Proxy & Swaps${schedule?.incoming_proxy_requests?.length ? ` (${schedule.incoming_proxy_requests.length})` : ''}`,
          },
        ].map(t => (
          <button
            key={t.id}
            onClick={() => setActiveTab(t.id)}
            className={`px-4 py-2.5 text-sm font-semibold border-b-2 transition ${
              activeTab === t.id ? 'border-navy text-navy' : 'border-transparent text-draft hover:text-ink'
            }`}
          >
            {t.label}
          </button>
        ))}
      </div>

      {activeTab === 'today' && (
        <div>
          <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
            <div className="flex items-center gap-3">
              <label className="text-xs font-semibold uppercase tracking-wide text-draft">Date</label>
              <input
                type="date"
                value={selectedDate}
                onChange={(e) => setSelectedDate(e.target.value)}
                className="px-3 py-1.5 text-sm border border-rule bg-surface rounded-sm"
              />
            </div>
            {schedule?.holidays?.length > 0 && (
              <div className="px-3 py-1.5 text-xs bg-amber-50 border border-pending text-pending rounded-sm">
                Holiday: {schedule.holidays.map(h => h.title).join(', ')}
              </div>
            )}
          </div>

          {/* Incoming 1-Tap Proxy / Swap Requests */}
          {schedule?.incoming_proxy_requests?.length > 0 && (
            <div className="mb-5 p-4 border-l-4 border-l-navy bg-amber-50/70 border border-amber-200 rounded-sm space-y-3">
              <div className="flex items-center justify-between">
                <p className="text-xs font-bold uppercase tracking-wider text-navy">
                  Incoming Proxy / Swap Requests ({schedule.incoming_proxy_requests.length})
                </p>
                <span className="text-2xs text-draft">1-tap accept adds slot to your attendance board</span>
              </div>
              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {schedule.incoming_proxy_requests.map(reqItem => (
                  <div key={reqItem.id} className="bg-surface border border-rule p-3 rounded-sm flex items-center justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="text-2xs font-mono px-1.5 py-0.5 bg-navy text-white rounded-sm">
                          {reqItem.request_mode}
                        </span>
                        <span className="text-xs font-bold text-ink">{reqItem.subject_label}</span>
                        <span className="text-2xs text-draft">· {reqItem.division} ({reqItem.lab_batch})</span>
                      </div>
                      <p className="text-xs text-draft mt-1">
                        From <strong className="text-ink">{reqItem.requester_name} ({reqItem.requester_abbr})</strong> · {String(reqItem.target_date).slice(0, 10)} · {reqItem.start_time}–{reqItem.end_time}
                      </p>
                      {reqItem.request_mode === 'SWAP' && reqItem.swap_subject_label && (
                        <p className="text-2xs text-navy mt-0.5">
                          In return for your: {reqItem.swap_subject_label} ({reqItem.swap_start_time}–{reqItem.swap_end_time})
                        </p>
                      )}
                      {reqItem.reason && (
                        <p className="text-2xs text-draft italic mt-0.5">Reason: {reqItem.reason}</p>
                      )}
                    </div>
                    <div className="flex flex-col gap-1.5 shrink-0">
                      <button
                        onClick={() => respondProxy(reqItem.id, 'ACCEPTED')}
                        className="px-3 py-1.5 text-xs font-semibold bg-pass text-white rounded-sm hover:opacity-90"
                      >
                        Accept
                      </button>
                      <button
                        onClick={() => respondProxy(reqItem.id, 'DECLINED')}
                        className="px-3 py-1 text-2xs font-medium border border-rule text-draft hover:text-fail rounded-sm"
                      >
                        Decline
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          {loading ? (
            <div className="panel p-8 text-center text-sm text-draft">Loading your timetable slots...</div>
          ) : !schedule?.slots?.length ? (
            <div className="panel p-8 text-center">
              <p className="text-base font-semibold text-ink">No timetable slots scheduled for {selectedDate}</p>
              <p className="text-xs text-draft mt-1">
                Use "+ Extra / Substitute Class" above if you are taking a substitution or extra lecture.
              </p>
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {schedule.slots.map(slot => {
                const isMarked = Boolean(slot.session_id);
                const isCancelled = slot.session_status === 'CANCELLED';
                const isCoveredByOther = slot.proxy_status === 'ACCEPTED' && !slot.is_proxy_for;
                const isPendingProxy = slot.proxy_status === 'PENDING' && !slot.is_proxy_for;
                return (
                  <div key={slot.id} className={`panel p-5 flex flex-col justify-between gap-4 ${slot.is_proxy_for ? 'border-l-4 border-l-maroon' : ''}`}>
                    <div>
                      <div className="flex items-center justify-between gap-2 mb-2 flex-wrap">
                        <span className="font-mono text-xs font-bold text-navy">
                          {slot.start_time} – {slot.end_time}
                        </span>
                        <div className="flex items-center gap-1.5">
                          {slot.is_proxy_for && (
                            <span className="px-2 py-0.5 text-2xs font-bold uppercase bg-maroon text-white rounded-sm">
                              {slot.proxy_mode === 'SWAP' ? 'Swap' : 'Proxy'} · {slot.proxy_from_abbr}
                            </span>
                          )}
                          {isCoveredByOther && (
                            <span className="px-2 py-0.5 text-2xs font-bold uppercase bg-blue-50 text-navy border border-navy rounded-sm">
                              Covered by {slot.proxy_covered_by_abbr}
                            </span>
                          )}
                          {isPendingProxy && (
                            <span className="px-2 py-0.5 text-2xs font-bold uppercase bg-amber-50 text-pending border border-pending rounded-sm">
                              Proxy Pending
                            </span>
                          )}
                          <span className={`px-2 py-0.5 text-2xs font-bold uppercase rounded-sm ${
                            isCancelled
                              ? 'bg-paper text-draft border border-rule'
                              : isMarked
                              ? 'bg-green-50 text-pass border border-pass'
                              : 'bg-amber-50 text-pending border border-pending'
                          }`}>
                            {isCancelled ? 'Cancelled' : isMarked ? 'Marked' : 'Pending'}
                          </span>
                        </div>
                      </div>
                      <h3 className="text-lg font-bold text-ink">{slot.subject_label}</h3>
                      <p className="text-xs text-draft mt-0.5">{slot.subject_name || slot.session_type}</p>

                      <div className="mt-3 flex flex-wrap gap-1.5 text-xs">
                        <span className="px-2 py-0.5 bg-paper border border-rule rounded-sm font-medium text-ink">
                          {slot.division}
                        </span>
                        {slot.lab_batch !== 'ALL' && (
                          <span className="px-2 py-0.5 bg-navy text-white rounded-sm font-mono">
                            Batch {slot.lab_batch}
                          </span>
                        )}
                        <span className="px-2 py-0.5 bg-paper border border-rule rounded-sm text-draft">
                          Room {slot.room_no || '—'}
                        </span>
                        <span className="px-2 py-0.5 bg-paper border border-rule rounded-sm text-draft">
                          {slot.student_count} students
                        </span>
                      </div>
                    </div>

                    <div className="space-y-2">
                      {!isCoveredByOther ? (
                        <button
                          onClick={() => openSlotMarker(slot)}
                          disabled={Boolean(slot.holiday)}
                          className={`w-full py-2.5 text-sm font-semibold rounded-sm transition ${
                            slot.holiday
                              ? 'bg-paper text-draft cursor-not-allowed'
                              : isMarked
                              ? 'border border-navy text-navy hover:bg-navy hover:text-white'
                              : 'bg-navy text-white hover:bg-ink'
                          }`}
                        >
                          {slot.holiday ? `Holiday: ${slot.holiday}` : isMarked ? 'View / Edit Attendance' : 'Mark Attendance'}
                        </button>
                      ) : (
                        <div className="text-xs text-draft bg-paper border border-rule p-2 rounded-sm text-center">
                          Handed over to <strong>{slot.proxy_covered_by_name}</strong>
                        </div>
                      )}

                      {!isMarked && !slot.holiday && !slot.is_proxy_for && (
                        isPendingProxy || isCoveredByOther ? (
                          <button
                            onClick={() => respondProxy(slot.proxy_request_id, 'CANCELLED')}
                            className="w-full py-1.5 text-xs font-medium border border-rule text-draft hover:text-fail rounded-sm"
                          >
                            Cancel {isPendingProxy ? 'Proxy Request' : 'Proxy Cover'}
                          </button>
                        ) : (
                          <button
                            onClick={() => openProxyFinder(slot)}
                            className="w-full py-1.5 text-xs font-semibold border border-maroon text-maroon hover:bg-maroon hover:text-white rounded-sm transition"
                          >
                            Need Proxy / Swap
                          </button>
                        )
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}

      {activeTab === 'register' && (
        <div className="panel p-5">
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 mb-4">
            <select
              value={regDivision}
              onChange={(e) => setRegDivision(e.target.value)}
              className="px-3 py-2 text-sm border border-rule bg-surface rounded-sm"
            >
              {['TE Comp 1', 'TE Comp 2', 'TE Comp 3', 'SE Comp 1', 'SE Comp 2', 'BE Comp 1'].map(d => (
                <option key={d} value={d}>{d}</option>
              ))}
            </select>
            <select
              value={regSubjectId}
              onChange={(e) => setRegSubjectId(e.target.value)}
              className="px-3 py-2 text-sm border border-rule bg-surface rounded-sm sm:col-span-2"
            >
              {(schedule?.subjects || []).map(s => (
                <option key={s.id} value={s.id}>{s.code} — {s.name} (Sem {s.semester})</option>
              ))}
            </select>
            <input
              type="month"
              value={regMonth}
              onChange={(e) => setRegMonth(e.target.value)}
              className="px-3 py-2 text-sm border border-rule bg-surface rounded-sm"
              title="Leave blank for cumulative"
            />
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pb-4 mb-4 border-b border-rule">
            <div className="flex items-center gap-2">
              <span className="text-xs text-draft">Import Month:</span>
              <input
                type="month"
                value={importMonth}
                onChange={(e) => setImportMonth(e.target.value)}
                className="px-2 py-1 text-xs border border-rule rounded-sm"
              />
              <label className="px-3 py-1.5 text-xs font-semibold bg-paper border border-rule hover:border-navy cursor-pointer rounded-sm">
                Upload Excel/CSV
                <input type="file" accept=".xlsx,.xls,.csv" onChange={handleExcelUpload} className="hidden" />
              </label>
            </div>
            <button
              onClick={exportRegisterExcel}
              className="px-3 py-1.5 text-xs font-semibold bg-navy text-white rounded-sm"
            >
              Export Register (.xlsx)
            </button>
          </div>

          {regLoading ? (
            <div className="py-8 text-center text-sm text-draft">Loading register...</div>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-paper text-xs uppercase text-draft border-b border-rule">
                  <tr>
                    <th className="py-2.5 px-3">Roll No</th>
                    <th className="py-2.5 px-3">PRN</th>
                    <th className="py-2.5 px-3">Name</th>
                    <th className="py-2.5 px-3">Batch</th>
                    <th className="py-2.5 px-3 text-right">Attended / Total</th>
                    <th className="py-2.5 px-3 text-right">%</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-rule">
                  {regStudents.map(st => (
                    <tr key={st.student_id}>
                      <td className="py-2 px-3 font-mono text-xs">{st.roll_no}</td>
                      <td className="py-2 px-3 font-mono text-xs text-draft">{st.university_prn || st.enrollment_no}</td>
                      <td className="py-2 px-3 font-medium text-ink">{st.name}</td>
                      <td className="py-2 px-3 text-xs text-draft">{st.lab_batch}</td>
                      <td className="py-2 px-3 text-right font-mono text-xs">{st.attendedEffective} / {st.total}</td>
                      <td className={`py-2 px-3 text-right font-mono font-bold ${
                        st.total === 0 ? 'text-draft' : st.percentage < 75 ? 'text-fail' : 'text-pass'
                      }`}>
                        {st.total === 0 ? '—' : `${st.percentage}%`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {activeTab === 'history' && (
        <div className="panel overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-paper text-xs uppercase text-draft border-b border-rule">
              <tr>
                <th className="py-2.5 px-3">Date</th>
                <th className="py-2.5 px-3">Time</th>
                <th className="py-2.5 px-3">Division / Batch</th>
                <th className="py-2.5 px-3">Subject</th>
                <th className="py-2.5 px-3">Topic</th>
                <th className="py-2.5 px-3 text-right">Present</th>
                <th className="py-2.5 px-3">Status</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-rule">
              {sessions.map(s => (
                <tr key={s.id}>
                  <td className="py-2 px-3 font-mono text-xs">{String(s.session_date).slice(0, 10)}</td>
                  <td className="py-2 px-3 font-mono text-xs">{s.start_time}–{s.end_time}</td>
                  <td className="py-2 px-3 text-xs">{s.division} ({s.lab_batch})</td>
                  <td className="py-2 px-3 font-medium">{s.subject_label}</td>
                  <td className="py-2 px-3 text-xs text-draft">{s.topic_covered || '—'}</td>
                  <td className="py-2 px-3 text-right font-mono text-xs">{s.present_count}/{s.total_marked}</td>
                  <td className="py-2 px-3 text-xs">{s.status}</td>
                </tr>
              ))}
              {sessions.length === 0 && (
                <tr><td colSpan={7} className="py-8 text-center text-draft">No sessions marked yet.</td></tr>
              )}
            </tbody>
          </table>
        </div>
      )}

      {activeTab === 'proxy' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="panel p-5">
            <h3 className="text-base font-bold text-ink mb-3">Incoming Requests & Covers</h3>
            {!proxyLists.incoming.length ? (
              <p className="text-xs text-draft">No incoming proxy or swap requests.</p>
            ) : (
              <div className="space-y-3">
                {proxyLists.incoming.map(item => (
                  <div key={item.id} className="border border-rule p-3 rounded-sm bg-surface flex items-center justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-2xs font-mono px-1.5 py-0.5 bg-paper border border-rule">{item.request_mode}</span>
                        <span className="text-sm font-bold text-ink">{item.subject_label}</span>
                        <span className="text-xs text-draft">({item.division})</span>
                      </div>
                      <p className="text-xs text-draft mt-0.5">
                        {item.requester_name} · {String(item.target_date).slice(0, 10)} · {item.start_time}–{item.end_time}
                      </p>
                      <span className="inline-block mt-1 text-2xs font-mono uppercase px-1.5 py-0.5 bg-paper border border-rule">
                        {item.status}
                      </span>
                    </div>
                    {item.status === 'PENDING' && (
                      <div className="flex gap-1.5">
                        <button onClick={() => respondProxy(item.id, 'ACCEPTED')} className="px-2.5 py-1 text-xs font-semibold bg-pass text-white rounded-sm">Accept</button>
                        <button onClick={() => respondProxy(item.id, 'DECLINED')} className="px-2.5 py-1 text-xs border border-rule text-draft rounded-sm">Decline</button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="panel p-5">
            <h3 className="text-base font-bold text-ink mb-3">My Outgoing Proxy / Swap Requests</h3>
            {!proxyLists.outgoing.length ? (
              <p className="text-xs text-draft">You have not requested any lecture proxies yet.</p>
            ) : (
              <div className="space-y-3">
                {proxyLists.outgoing.map(item => (
                  <div key={item.id} className="border border-rule p-3 rounded-sm bg-surface flex items-center justify-between gap-3">
                    <div>
                      <div className="flex items-center gap-2">
                        <span className="text-2xs font-mono px-1.5 py-0.5 bg-paper border border-rule">{item.request_mode}</span>
                        <span className="text-sm font-bold text-ink">{item.subject_label}</span>
                        <span className="text-xs text-draft">({item.division})</span>
                      </div>
                      <p className="text-xs text-draft mt-0.5">
                        {String(item.target_date).slice(0, 10)} · {item.start_time}–{item.end_time}
                        {item.accepter_name ? ` · Covered by ${item.accepter_name}` : ''}
                      </p>
                      <span className="inline-block mt-1 text-2xs font-mono uppercase px-1.5 py-0.5 bg-paper border border-rule">
                        {item.status}
                      </span>
                    </div>
                    {(item.status === 'PENDING' || item.status === 'ACCEPTED') && (
                      <button
                        onClick={() => respondProxy(item.id, 'CANCELLED')}
                        className="px-2.5 py-1 text-xs border border-rule text-draft hover:text-fail rounded-sm"
                      >
                        Cancel
                      </button>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}

      {/* Smart Proxy & Swap Finder Modal */}
      {proxyModalSlot && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
          <div className="panel p-6 w-full max-w-2xl max-h-[85vh] overflow-y-auto space-y-4">
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-lg font-bold text-ink">Smart Lecture Proxy &amp; Swap Finder</h3>
                <p className="text-xs text-draft mt-0.5">
                  {proxyModalSlot.subject_label} · {proxyModalSlot.division} ({proxyModalSlot.lab_batch}) · {selectedDate} · {proxyModalSlot.start_time}–{proxyModalSlot.end_time}
                </p>
              </div>
              <button onClick={() => setProxyModalSlot(null)} className="text-xs text-draft hover:text-ink px-2 py-1 border border-rule rounded-sm">Close</button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-sm">
              <div>
                <label className="block text-xs text-draft mb-1">Mode</label>
                <div className="flex gap-2">
                  {['PROXY', 'SWAP'].map(m => (
                    <button
                      key={m}
                      onClick={() => setProxyMode(m)}
                      className={`flex-1 py-1.5 text-xs font-semibold border rounded-sm ${
                        proxyMode === m ? 'bg-navy text-white border-navy' : 'border-rule text-draft'
                      }`}
                    >
                      {m === 'PROXY' ? 'Simple Proxy' : 'Mutual Swap'}
                    </button>
                  ))}
                </div>
              </div>
              <div>
                <label className="block text-xs text-draft mb-1">Reason</label>
                <input
                  type="text"
                  value={proxyReason}
                  onChange={e => setProxyReason(e.target.value)}
                  className="w-full px-3 py-1.5 text-sm border border-rule rounded-sm"
                  placeholder="On Duty / Leave / Exam Duty"
                />
              </div>
            </div>

            {proxyLoading ? (
              <div className="py-8 text-center text-sm text-draft">Checking free faculty for {proxyModalSlot.start_time}–{proxyModalSlot.end_time}...</div>
            ) : freeCandidates.length === 0 ? (
              <div className="py-6 text-center text-sm text-draft border border-dashed border-rule rounded-sm">
                No free faculty found at this exact hour on {selectedDate}.
              </div>
            ) : (
              <div className="space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-semibold text-ink">
                    {freeCandidates.length} Free Faculty Available at {proxyModalSlot.start_time}–{proxyModalSlot.end_time}
                  </p>
                  {proxyMode === 'PROXY' && (
                    <button
                      disabled={proxySubmitting}
                      onClick={() => sendProxyRequest({ candidateIds: freeCandidates.slice(0, 5).map(c => c.faculty_id) })}
                      className="px-3 py-1.5 text-xs font-semibold bg-maroon text-white rounded-sm hover:bg-maroon-dark disabled:opacity-50"
                    >
                      Broadcast to Top {Math.min(5, freeCandidates.length)} Free Faculty
                    </button>
                  )}
                </div>

                <div className="divide-y divide-rule border border-rule rounded-sm">
                  {freeCandidates.map(cand => (
                    <div key={cand.faculty_id} className="p-3 bg-surface flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                      <div>
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-mono text-xs font-bold text-navy">{cand.employee_id}</span>
                          <span className="text-sm font-semibold text-ink">{cand.name}</span>
                          {cand.teaches_subject && (
                            <span className="px-1.5 py-0.5 text-2xs bg-green-50 text-pass border border-pass rounded-sm font-medium">Same Subject</span>
                          )}
                          {cand.teaches_division && (
                            <span className="px-1.5 py-0.5 text-2xs bg-paper text-navy border border-rule rounded-sm font-medium">Knows Division</span>
                          )}
                        </div>
                        <p className="text-2xs text-draft mt-0.5">
                          {cand.designation || 'Faculty'} · {cand.day_load} scheduled class(es) today
                        </p>
                        {proxyMode === 'SWAP' && (
                          <div className="mt-2">
                            {cand.same_day_slots?.length ? (
                              <select
                                value={selectedSwapSlotByFac[cand.faculty_id] || ''}
                                onChange={e => setSelectedSwapSlotByFac(p => ({ ...p, [cand.faculty_id]: e.target.value }))}
                                className="px-2 py-1 text-xs border border-rule rounded-sm bg-paper"
                              >
                                <option value="">Select partner slot to swap...</option>
                                {cand.same_day_slots.map(ss => (
                                  <option key={ss.id} value={ss.id}>
                                    {ss.start_time}–{ss.end_time} · {ss.subject_label} ({ss.division})
                                  </option>
                                ))}
                              </select>
                            ) : (
                              <span className="text-2xs text-draft italic">No slots today to swap</span>
                            )}
                          </div>
                        )}
                      </div>
                      <button
                        disabled={proxySubmitting || (proxyMode === 'SWAP' && !cand.same_day_slots?.length)}
                        onClick={() => sendProxyRequest({ targetFacultyId: cand.faculty_id })}
                        className="px-3 py-1.5 text-xs font-semibold bg-navy text-white rounded-sm hover:bg-ink disabled:opacity-40 shrink-0"
                      >
                        1-Tap Request
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      {/* Extra / Substitute Class Modal */}
      {extraOpen && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
          <div className="panel p-6 w-full max-w-md space-y-4">
            <h3 className="text-lg font-bold text-ink">Take Extra / Substitute Class</h3>
            <div className="space-y-3 text-sm">
              <div>
                <label className="block text-xs text-draft mb-1">Division</label>
                <select
                  value={extraForm.division}
                  onChange={e => setExtraForm(p => ({ ...p, division: e.target.value }))}
                  className="w-full px-3 py-2 border border-rule rounded-sm"
                >
                  {(schedule?.divisions || ['TE Comp 1', 'TE Comp 2', 'TE Comp 3']).map(d => (
                    <option key={d} value={d}>{d}</option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs text-draft mb-1">Subject</label>
                <select
                  value={extraForm.subject_id}
                  onChange={e => setExtraForm(p => ({ ...p, subject_id: e.target.value }))}
                  className="w-full px-3 py-2 border border-rule rounded-sm"
                >
                  {(schedule?.subjects || []).map(s => (
                    <option key={s.id} value={s.id}>{s.code} — {s.name}</option>
                  ))}
                </select>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-draft mb-1">Type</label>
                  <select
                    value={extraForm.session_type}
                    onChange={e => setExtraForm(p => ({ ...p, session_type: e.target.value }))}
                    className="w-full px-3 py-2 border border-rule rounded-sm"
                  >
                    <option value="THEORY">Theory</option>
                    <option value="PRACTICAL">Practical</option>
                    <option value="TUTORIAL">Tutorial</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-draft mb-1">Batch</label>
                  <select
                    value={extraForm.lab_batch}
                    onChange={e => setExtraForm(p => ({ ...p, lab_batch: e.target.value }))}
                    className="w-full px-3 py-2 border border-rule rounded-sm"
                  >
                    <option value="ALL">ALL</option>
                    <option value="P">P</option>
                    <option value="Q">Q</option>
                    <option value="R">R</option>
                  </select>
                </div>
              </div>
              <div className="grid grid-cols-3 gap-2">
                <input type="text" value={extraForm.start_time} onChange={e => setExtraForm(p => ({ ...p, start_time: e.target.value }))} className="px-2 py-2 border border-rule rounded-sm" placeholder="Start" />
                <input type="text" value={extraForm.end_time} onChange={e => setExtraForm(p => ({ ...p, end_time: e.target.value }))} className="px-2 py-2 border border-rule rounded-sm" placeholder="End" />
                <input type="text" value={extraForm.room_no} onChange={e => setExtraForm(p => ({ ...p, room_no: e.target.value }))} className="px-2 py-2 border border-rule rounded-sm" placeholder="Room" />
              </div>
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button onClick={() => setExtraOpen(false)} className="px-4 py-2 text-xs border border-rule rounded-sm">Cancel</button>
              <button onClick={openExtraClassMarker} className="px-4 py-2 text-xs font-semibold bg-navy text-white rounded-sm">Open Roster</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
