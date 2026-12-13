import React, { useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import api from '../../api/axios';
import { useAuth } from '../../contexts/AuthContext';
import { sortByRollNo } from '../../utils/offlineAttendanceQueue';

const DAYS = [
  { id: 1, name: 'Monday' },
  { id: 2, name: 'Tuesday' },
  { id: 3, name: 'Wednesday' },
  { id: 4, name: 'Thursday' },
  { id: 5, name: 'Friday' },
  { id: 6, name: 'Saturday' },
];

const SLOT_LABELS = {
  2: '09:00–10:00',
  3: '10:15–11:15',
  4: '11:15–12:15',
  5: '01:15–02:15 (or Labs 01:15–03:15)',
  6: '02:15–03:15',
  7: '03:15–04:15',
};

export default function TimetableManager() {
  const { user } = useAuth();
  const isHod = user?.role === 'hod';
  const divisions = isHod
    ? ['TE Comp 1', 'TE Comp 2', 'TE Comp 3']
    : (user?.class_teacher_classes?.length ? user.class_teacher_classes : ['TE Comp 1']);

  const [division, setDivision] = useState(divisions[0]);
  const [activeTab, setActiveTab] = useState('grid'); // 'grid' | 'batches' | 'holidays'
  const [data, setData] = useState({ slots: [], holidays: [], subjects: [], faculty: [] });
  const [students, setStudents] = useState([]);
  const [loading, setLoading] = useState(true);

  const [slotModal, setSlotModal] = useState(false);
  const [slotForm, setSlotForm] = useState({
    day_of_week: 1,
    slot_number: 2,
    start_time: '09:00',
    end_time: '10:00',
    subject_id: '',
    subject_label: '',
    faculty_id: '',
    faculty_abbr: '',
    session_type: 'THEORY',
    lab_batch: 'ALL',
    room_no: '504',
  });

  const [holidayForm, setHolidayForm] = useState({ holiday_date: '', title: '' });

  const loadTimetable = useCallback(async () => {
    setLoading(true);
    try {
      const [ttRes, batchRes] = await Promise.all([
        api.get(`/timetable?academic_year=2026-27&division=${encodeURIComponent(division)}`),
        api.get(`/timetable/students/lab-batches?division=${encodeURIComponent(division)}`),
      ]);
      setData(ttRes.data);
      setStudents(sortByRollNo(batchRes.data.students || []));
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to load timetable');
    } finally {
      setLoading(false);
    }
  }, [division]);

  useEffect(() => {
    loadTimetable();
  }, [loadTimetable]);

  const handleSaveSlot = async (e) => {
    e.preventDefault();
    try {
      const fac = (data.faculty || []).find(f => String(f.id) === String(slotForm.faculty_id));
      await api.post('/timetable/slots', {
        ...slotForm,
        division,
        semester: 5,
        academic_year: '2026-27',
        faculty_abbr: fac?.employee_id || slotForm.faculty_abbr,
      });
      toast.success('Timetable slot saved');
      setSlotModal(false);
      loadTimetable();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to save slot');
    }
  };

  const handleDeleteSlot = async (id) => {
    try {
      await api.delete(`/timetable/slots/${id}`);
      toast.success('Slot removed');
      loadTimetable();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to delete slot');
    }
  };

  const handleAutoSplitBatches = async () => {
    const ordered = sortByRollNo(students);
    const total = ordered.length;
    if (!total) return;
    const b1End = Math.ceil(total / 3);
    const b2End = Math.ceil((2 * total) / 3);
    const assignments = ordered.map((s, idx) => ({
      student_id: s.id,
      lab_batch: idx < b1End ? 'B1' : idx < b2End ? 'B2' : 'B3',
    }));
    try {
      await api.put('/timetable/students/lab-batches', { division, assignments });
      toast.success('Students split evenly into B1 / B2 / B3');
      loadTimetable();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to update batches');
    }
  };

  const handleBatchChange = async (studentId, lab_batch) => {
    try {
      await api.put('/timetable/students/lab-batches', {
        division,
        assignments: [{ student_id: studentId, lab_batch }],
      });
      setStudents(prev => prev.map(s => (s.id === studentId ? { ...s, lab_batch } : s)));
    } catch (err) {
      toast.error('Failed to update student batch');
    }
  };

  const handleAddHoliday = async (e) => {
    e.preventDefault();
    try {
      await api.post('/timetable/holidays', { ...holidayForm, applies_to_division: 'ALL' });
      toast.success('Holiday added');
      setHolidayForm({ holiday_date: '', title: '' });
      loadTimetable();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to add holiday');
    }
  };

  return (
    <div className="p-4 sm:p-8 max-w-7xl mx-auto">
      <div className="flex flex-wrap items-center justify-between gap-4 pb-5 mb-6 border-b border-rule">
        <div>
          <h1 className="font-serif text-2xl sm:text-3xl font-bold text-ink">Timetable &amp; Lab Batches</h1>
          <p className="text-sm text-draft mt-1">
            TE Weekly Schedule (w.e.f. 05/10/2026) · Faculty abbreviations &amp; classrooms
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <select
            value={division}
            onChange={e => setDivision(e.target.value)}
            className="px-3 py-2 text-sm border border-rule bg-surface rounded-sm"
          >
            {divisions.map(d => <option key={d} value={d}>{d}</option>)}
          </select>
          <button
            onClick={() => setSlotModal(true)}
            className="px-4 py-2 text-xs font-bold bg-navy text-white rounded-sm"
          >
            + Add / Edit Slot
          </button>
        </div>
      </div>

      <div className="flex gap-2 mb-5 border-b border-rule">
        {[
          { id: 'grid', label: 'Weekly Timetable' },
          { id: 'batches', label: `Practical Batches (${students.length})` },
          { id: 'holidays', label: `Holidays (${data.holidays?.length || 0})` },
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

      {loading ? (
        <div className="panel p-8 text-center text-sm text-draft">Loading timetable...</div>
      ) : activeTab === 'grid' ? (
        <div className="space-y-4">
          {DAYS.filter(d => d.id <= 5 || data.slots.some(s => s.day_of_week === d.id)).map(day => {
            const daySlots = data.slots.filter(s => s.day_of_week === day.id);
            return (
              <div key={day.id} className="panel p-4">
                <h3 className="text-sm font-bold uppercase tracking-wide text-navy mb-3">{day.name}</h3>
                {daySlots.length === 0 ? (
                  <p className="text-xs text-draft">No slots scheduled.</p>
                ) : (
                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    {daySlots.map(sl => (
                      <div key={sl.id} className="border border-rule bg-paper/40 p-3 rounded-sm flex justify-between gap-2">
                        <div>
                          <div className="font-mono text-2xs text-draft">
                            {sl.start_time}–{sl.end_time} · Room {sl.room_no || '—'}
                          </div>
                          <div className="font-bold text-sm text-ink mt-0.5">{sl.subject_label}</div>
                          <div className="text-xs text-navy font-mono mt-0.5">
                            {sl.faculty_abbr} · {sl.session_type} {sl.lab_batch !== 'ALL' ? `(${sl.lab_batch})` : ''}
                          </div>
                        </div>
                        {isHod && (
                          <button
                            onClick={() => handleDeleteSlot(sl.id)}
                            className="text-xs text-draft hover:text-fail self-start"
                            title="Remove slot"
                          >
                            ✕
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      ) : activeTab === 'batches' ? (
        <div className="panel p-5">
          <div className="flex items-center justify-between mb-4">
            <p className="text-sm text-draft">Students in <strong>{division}</strong> grouped into practical batches B1 / B2 / B3</p>
            <button onClick={handleAutoSplitBatches} className="px-3 py-1.5 text-xs font-semibold bg-navy text-white rounded-sm">
              Auto-Split B1 / B2 / B3
            </button>
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-paper text-xs uppercase text-draft border-b border-rule">
                <tr>
                  <th className="py-2 px-3">Roll No</th>
                  <th className="py-2 px-3">PRN</th>
                  <th className="py-2 px-3">Student Name</th>
                  <th className="py-2 px-3">Lab Batch</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-rule">
                {students.map(st => (
                  <tr key={st.id}>
                    <td className="py-2 px-3 font-mono text-xs">{st.roll_no}</td>
                    <td className="py-2 px-3 font-mono text-xs text-draft">{st.enrollment_no}</td>
                    <td className="py-2 px-3">{st.name}</td>
                    <td className="py-2 px-3">
                      <select
                        value={st.lab_batch || ''}
                        onChange={e => handleBatchChange(st.id, e.target.value)}
                        className="px-2 py-1 text-xs border border-rule rounded-sm"
                      >
                        <option value="">Unassigned</option>
                        <option value="B1">B1</option>
                        <option value="B2">B2</option>
                        <option value="B3">B3</option>
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <form onSubmit={handleAddHoliday} className="panel p-5 space-y-3">
            <h3 className="text-base font-bold text-ink">Declare Academic Holiday</h3>
            <input type="date" value={holidayForm.holiday_date} onChange={e => setHolidayForm(p => ({ ...p, holiday_date: e.target.value }))} className="w-full px-3 py-2 text-sm border border-rule rounded-sm" required />
            <input type="text" value={holidayForm.title} onChange={e => setHolidayForm(p => ({ ...p, title: e.target.value }))} placeholder="Holiday title (e.g. Diwali Break)" className="w-full px-3 py-2 text-sm border border-rule rounded-sm" required />
            <button type="submit" className="px-4 py-2 text-xs font-semibold bg-navy text-white rounded-sm">Add Holiday</button>
          </form>
          <div className="panel p-5 space-y-2">
            <h3 className="text-base font-bold text-ink">Configured Holidays</h3>
            {(data.holidays || []).map(h => (
              <div key={h.id} className="flex justify-between items-center border border-rule p-2.5 rounded-sm text-sm">
                <span><strong className="font-mono text-xs">{String(h.holiday_date).slice(0, 10)}</strong> · {h.title}</span>
                <button onClick={() => api.delete(`/timetable/holidays/${h.id}`).then(loadTimetable)} className="text-xs text-fail">Remove</button>
              </div>
            ))}
            {(!data.holidays || data.holidays.length === 0) && <p className="text-xs text-draft">No holidays added yet.</p>}
          </div>
        </div>
      )}

      {slotModal && (
        <div className="fixed inset-0 bg-black/40 z-50 flex items-center justify-center p-4">
          <form onSubmit={handleSaveSlot} className="panel p-6 w-full max-w-md space-y-3 text-sm">
            <h3 className="text-lg font-bold text-ink">Add / Update Timetable Slot ({division})</h3>
            <div className="grid grid-cols-2 gap-3">
              <select value={slotForm.day_of_week} onChange={e => setSlotForm(p => ({ ...p, day_of_week: Number(e.target.value) }))} className="px-2 py-2 border border-rule rounded-sm">
                {DAYS.map(d => <option key={d.id} value={d.id}>{d.name}</option>)}
              </select>
              <select value={slotForm.slot_number} onChange={e => setSlotForm(p => ({ ...p, slot_number: Number(e.target.value) }))} className="px-2 py-2 border border-rule rounded-sm">
                {Object.entries(SLOT_LABELS).map(([k, v]) => <option key={k} value={k}>Slot {k}: {v}</option>)}
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <input type="text" value={slotForm.start_time} onChange={e => setSlotForm(p => ({ ...p, start_time: e.target.value }))} placeholder="Start (09:00)" className="px-2 py-2 border border-rule rounded-sm" required />
              <input type="text" value={slotForm.end_time} onChange={e => setSlotForm(p => ({ ...p, end_time: e.target.value }))} placeholder="End (10:00)" className="px-2 py-2 border border-rule rounded-sm" required />
            </div>
            <select
              value={slotForm.subject_id}
              onChange={e => {
                const sub = (data.subjects || []).find(s => String(s.id) === e.target.value);
                setSlotForm(p => ({ ...p, subject_id: e.target.value, subject_label: p.subject_label || sub?.name || '' }));
              }}
              className="w-full px-2 py-2 border border-rule rounded-sm"
            >
              <option value="">-- Link Subject (Optional) --</option>
              {(data.subjects || []).map(s => <option key={s.id} value={s.id}>{s.code} — {s.name}</option>)}
            </select>
            <input type="text" value={slotForm.subject_label} onChange={e => setSlotForm(p => ({ ...p, subject_label: e.target.value }))} placeholder="Display Label (e.g. DAA, LP-III(ML))" className="w-full px-2 py-2 border border-rule rounded-sm" required />
            <select value={slotForm.faculty_id} onChange={e => setSlotForm(p => ({ ...p, faculty_id: e.target.value }))} className="w-full px-2 py-2 border border-rule rounded-sm">
              <option value="">-- Select Faculty --</option>
              {(data.faculty || []).map(f => <option key={f.id} value={f.id}>{f.employee_id} — {f.name}</option>)}
            </select>
            <div className="grid grid-cols-3 gap-2">
              <select value={slotForm.session_type} onChange={e => setSlotForm(p => ({ ...p, session_type: e.target.value }))} className="px-2 py-2 border border-rule rounded-sm">
                <option value="THEORY">THEORY</option>
                <option value="PRACTICAL">PRACTICAL</option>
                <option value="TUTORIAL">TUTORIAL</option>
                <option value="PROJECT">PROJECT</option>
                <option value="COUNSELLING">COUNSELLING</option>
              </select>
              <select value={slotForm.lab_batch} onChange={e => setSlotForm(p => ({ ...p, lab_batch: e.target.value }))} className="px-2 py-2 border border-rule rounded-sm">
                <option value="ALL">ALL</option>
                <option value="B1">B1</option>
                <option value="B2">B2</option>
                <option value="B3">B3</option>
              </select>
              <input type="text" value={slotForm.room_no} onChange={e => setSlotForm(p => ({ ...p, room_no: e.target.value }))} placeholder="Room (504)" className="px-2 py-2 border border-rule rounded-sm" />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setSlotModal(false)} className="px-4 py-2 text-xs border border-rule rounded-sm">Cancel</button>
              <button type="submit" className="px-4 py-2 text-xs font-semibold bg-navy text-white rounded-sm">Save Slot</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
