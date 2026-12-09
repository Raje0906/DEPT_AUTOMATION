import React, { useState, useEffect, useCallback, useMemo } from 'react';
import api from '../../api/axios';
import { useAuth } from '../../contexts/AuthContext';
import toast from 'react-hot-toast';

const EXAM_TYPES = [
  { key: 'UT1', label: 'Unit Test 1 (UT1)' },
  { key: 'UT2', label: 'Unit Test 2 (UT2)' },
  { key: 'MOCK', label: 'Mock Exam' },
  { key: 'INSEM', label: 'In-Sem Exam' },
  { key: 'ENDSEM', label: 'End-Sem Exam' },
];

const COHORT_COLORS = [
  'bg-blue-50 border-blue-200 text-blue-900',
  'bg-emerald-50 border-emerald-200 text-emerald-900',
  'bg-amber-50 border-amber-200 text-amber-900',
  'bg-purple-50 border-purple-200 text-purple-900',
  'bg-rose-50 border-rose-200 text-rose-900',
  'bg-cyan-50 border-cyan-200 text-cyan-900',
];

function getTodayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export default function ExamSeatingPlanner() {
  const { user } = useAuth();
  const isStaff = user?.role === 'hod' || user?.role === 'faculty';

  const [meta, setMeta] = useState({ divisions: [], rooms: [], faculty: [] });
  const [plans, setPlans] = useState([]);
  const [selectedPlanId, setSelectedPlanId] = useState(null);
  const [planDetail, setPlanDetail] = useState(null);
  const [activeRoom, setActiveRoom] = useState('');
  const [activeTab, setActiveTab] = useState('seating'); // 'seating' | 'invigilation'
  const [searchTerm, setSearchTerm] = useState('');
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [showBuilder, setShowBuilder] = useState(false);

  const [form, setForm] = useState({
    title: 'TE & SE Unit Test 1 — Paper 1',
    exam_type: 'UT1',
    exam_date: getTodayIso(),
    start_time: '10:00',
    end_time: '11:30',
    invigilators_per_room: 1,
    publish: true,
    divisions: [],
    rooms: [],
  });

  const loadPlanDetail = useCallback(async (planId) => {
    if (!planId) {
      setPlanDetail(null);
      return;
    }
    try {
      const res = await api.get(`/exam-planner/plans/${planId}`);
      setPlanDetail(res.data);
      const firstRoom = res.data.plan?.rooms?.[0]?.room_no || res.data.seating?.[0]?.room_no || '';
      setActiveRoom(firstRoom);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to load exam plan details');
    }
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [plansRes, metaRes] = await Promise.all([
        api.get('/exam-planner/plans'),
        isStaff ? api.get('/exam-planner/meta') : Promise.resolve({ data: { divisions: [], rooms: [], faculty: [] } }),
      ]);

      const fetchedPlans = plansRes.data.plans || [];
      setPlans(fetchedPlans);
      if (isStaff) {
        setMeta(metaRes.data);
        // Pre-select two contrasting cohorts & classrooms for quick demo ergonomics
        setForm((prev) => {
          if (prev.divisions.length > 0 || prev.rooms.length > 0) return prev;
          const divs = metaRes.data.divisions || [];
          const defaultDivs = [
            divs.find((d) => d.division === 'TE Comp 1')?.division,
            divs.find((d) => d.division === 'SE Comp 1')?.division,
          ].filter(Boolean);
          const classrooms = (metaRes.data.rooms || []).filter((r) => r.category === 'CLASSROOM').slice(0, 3);
          const defaultRooms = classrooms.map((r) => ({
            room_no: r.code,
            rows: 5,
            cols: 5,
            seats_per_bench: 2,
          }));
          return {
            ...prev,
            divisions: defaultDivs.length ? defaultDivs : divs.slice(0, 2).map((d) => d.division),
            rooms: defaultRooms,
          };
        });
      }

      if (fetchedPlans.length > 0) {
        const targetId = fetchedPlans[0].id;
        setSelectedPlanId(targetId);
        await loadPlanDetail(targetId);
      } else {
        setShowBuilder(isStaff);
      }
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to load exam planner');
    } finally {
      setLoading(false);
    }
  }, [isStaff, loadPlanDetail]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const totalSelectedStudents = useMemo(() => {
    const selected = new Set(form.divisions);
    return (meta.divisions || [])
      .filter((d) => selected.has(d.division))
      .reduce((acc, d) => acc + Number(d.student_count || 0), 0);
  }, [meta.divisions, form.divisions]);

  const totalConfiguredCapacity = useMemo(() => {
    return form.rooms.reduce(
      (acc, r) => acc + (Number(r.rows) || 1) * (Number(r.cols) || 1) * (Number(r.seats_per_bench) || 2),
      0
    );
  }, [form.rooms]);

  const toggleDivision = (divName) => {
    setForm((prev) => ({
      ...prev,
      divisions: prev.divisions.includes(divName)
        ? prev.divisions.filter((d) => d !== divName)
        : [...prev.divisions, divName],
    }));
  };

  const toggleRoom = (roomCode) => {
    setForm((prev) => {
      const exists = prev.rooms.some((r) => r.room_no === roomCode);
      return {
        ...prev,
        rooms: exists
          ? prev.rooms.filter((r) => r.room_no !== roomCode)
          : [...prev.rooms, { room_no: roomCode, rows: 5, cols: 5, seats_per_bench: 2 }],
      };
    });
  };

  const updateRoomConfig = (roomNo, field, value) => {
    setForm((prev) => ({
      ...prev,
      rooms: prev.rooms.map((r) => (r.room_no === roomNo ? { ...r, [field]: Math.max(1, Number(value) || 1) } : r)),
    }));
  };

  const handleGenerate = async (e) => {
    e.preventDefault();
    if (form.divisions.length === 0 || form.rooms.length === 0) {
      toast.error('Select at least one division and one room.');
      return;
    }
    setGenerating(true);
    try {
      const res = await api.post('/exam-planner/plans/generate', form);
      toast.success(
        `Generated seating for ${res.data.seating?.length || 0} students & ${res.data.invigilation_duties?.length || 0} clash-free invigilators!`
      );
      setShowBuilder(false);
      await loadAll();
      if (res.data.plan?.id) {
        setSelectedPlanId(res.data.plan.id);
        await loadPlanDetail(res.data.plan.id);
      }
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to generate exam plan');
    } finally {
      setGenerating(false);
    }
  };

  const handleTogglePublish = async (plan) => {
    const nextStatus = plan.status === 'PUBLISHED' ? 'DRAFT' : 'PUBLISHED';
    try {
      await api.patch(`/exam-planner/plans/${plan.id}/publish`, { status: nextStatus });
      toast.success(`Plan marked ${nextStatus}.`);
      await loadAll();
      await loadPlanDetail(plan.id);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to update status');
    }
  };

  const handleDeletePlan = async (plan) => {
    try {
      await api.delete(`/exam-planner/plans/${plan.id}`);
      toast.success('Exam plan deleted.');
      setSelectedPlanId(null);
      setPlanDetail(null);
      await loadAll();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to delete plan');
    }
  };

  const exportSeatingCsv = () => {
    if (!planDetail?.seating?.length) return;
    const headers = ['Room', 'Seat', 'Row', 'Col', 'Roll No', 'PRN', 'Student Name', 'Division', 'Semester'];
    const rows = planDetail.seating.map((s) => [
      s.room_no,
      s.seat_label,
      s.bench_row,
      s.bench_col,
      s.roll_no,
      s.enrollment_no || '',
      `"${String(s.student_name || '').replace(/"/g, '""')}"`,
      s.division,
      s.semester,
    ]);
    const csv = [headers.join(','), ...rows.map((r) => r.join(','))].join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${(planDetail.plan?.title || 'exam-seating').replace(/\s+/g, '_')}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const cohortColorMap = useMemo(() => {
    const map = {};
    const divs = Array.from(new Set((planDetail?.seating || []).map((s) => s.division)));
    divs.forEach((d, idx) => {
      map[d] = COHORT_COLORS[idx % COHORT_COLORS.length];
    });
    return map;
  }, [planDetail]);

  const activeRoomSeats = useMemo(() => {
    const all = (planDetail?.seating || []).filter((s) => s.room_no === activeRoom);
    if (!searchTerm.trim()) return all;
    const q = searchTerm.trim().toLowerCase();
    return all.filter(
      (s) =>
        String(s.roll_no || '').toLowerCase().includes(q) ||
        String(s.enrollment_no || '').toLowerCase().includes(q) ||
        String(s.student_name || '').toLowerCase().includes(q)
    );
  }, [planDetail, activeRoom, searchTerm]);

  const activeRoomGrid = useMemo(() => {
    const roomMeta = planDetail?.plan?.rooms?.find((r) => r.room_no === activeRoom) || { rows: 5, cols: 5, seats_per_bench: 2 };
    const map = new Map();
    for (const seat of activeRoomSeats) {
      const k = `${seat.bench_row}:${seat.bench_col}`;
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(seat);
    }
    return { roomMeta, map };
  }, [planDetail, activeRoom, activeRoomSeats]);

  // ─── STUDENT VIEW ──────────────────────────────────────────────────────────
  if (!isStaff) {
    return (
      <div className="p-6 lg:p-8 max-w-5xl mx-auto space-y-6">
        <div className="pb-5 border-b border-[var(--rule)]">
          <h1 className="font-serif text-2xl sm:text-3xl font-bold text-[var(--navy)]">My Exam Seating &amp; Hall Allocation</h1>
          <p className="text-xs sm:text-sm text-slate-600 mt-1">
            View your published Unit Test and Mock Exam classroom and bench assignments.
          </p>
        </div>
        {loading ? (
          <div className="bg-white border border-[var(--rule)] rounded-xl p-10 text-center text-xs text-slate-500">
            Loading published exam schedules…
          </div>
        ) : plans.length === 0 ? (
          <div className="bg-white border border-[var(--rule)] rounded-xl p-10 text-center text-xs text-slate-500">
            No exam seating charts have been published yet.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {plans.map((p) => (
              <div key={p.id} className="bg-white border border-[var(--rule)] rounded-xl p-5 shadow-2xs space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-blue-50 text-[var(--navy)] border border-blue-200">
                    {p.exam_type}
                  </span>
                  <span className="text-xs font-mono text-slate-500">
                    {String(p.exam_date).slice(0, 10)} · {p.start_time}–{p.end_time}
                  </span>
                </div>
                <h3 className="font-bold text-base text-slate-900">{p.title}</h3>
                {p.my_seat ? (
                  <div className="p-3.5 rounded-lg bg-emerald-50 border border-emerald-200 space-y-1">
                    <div className="text-xs font-bold text-emerald-900">
                      Room {p.my_seat.room_no} · Seat {p.my_seat.seat_label}
                    </div>
                    <div className="text-[11px] text-emerald-800">
                      Bench Row {p.my_seat.bench_row}, Column {p.my_seat.bench_col} · Roll No: {p.my_seat.roll_no} ({p.my_seat.division})
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-slate-500">Your division is not included in this exam plan.</p>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // ─── FACULTY / HOD VIEW ────────────────────────────────────────────────────
  const summary = planDetail?.plan?.summary || {};
  const clashedSkipped = summary.clashed_faculty_skipped || [];

  return (
    <div className="p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
      {/* Header */}
      <div className="pb-5 border-b border-[var(--rule)] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="font-serif text-2xl sm:text-3xl font-bold text-[var(--navy)] tracking-tight">
            Automated Invigilation &amp; Exam Seating Planner
          </h1>
          <p className="text-xs sm:text-sm text-slate-600 mt-1">
            Generate alternating division/year classroom seating charts and balanced zero-clash faculty invigilation rosters.
          </p>
        </div>
        <button
          type="button"
          onClick={() => setShowBuilder((v) => !v)}
          className="h-9 px-4 text-xs font-semibold bg-[var(--navy)] text-white hover:bg-[#2a3d7a] rounded-lg transition-colors shadow-xs shrink-0"
        >
          {showBuilder ? 'Close Generator' : '+ Generate Exam Plan'}
        </button>
      </div>

      {/* Generator Wizard */}
      {showBuilder && (
        <form onSubmit={handleGenerate} className="bg-white border border-[var(--rule)] rounded-xl p-5 shadow-2xs space-y-5">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <h2 className="text-sm font-bold text-[var(--navy)]">Configure Exam Plan &amp; Auto-Generate</h2>
            <span className="text-xs text-slate-500">
              Selected: <strong>{totalSelectedStudents}</strong> students · Room Capacity: <strong className={totalConfiguredCapacity >= totalSelectedStudents ? 'text-emerald-700' : 'text-red-600'}>{totalConfiguredCapacity}</strong> seats
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-5 gap-3">
            <div className="sm:col-span-2">
              <label className="block text-[11px] font-bold uppercase text-slate-500 mb-1">Exam Title *</label>
              <input
                type="text"
                required
                value={form.title}
                onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
                className="input-field h-9 text-xs"
              />
            </div>
            <div>
              <label className="block text-[11px] font-bold uppercase text-slate-500 mb-1">Exam Type</label>
              <select
                value={form.exam_type}
                onChange={(e) => setForm((f) => ({ ...f, exam_type: e.target.value }))}
                className="input-field h-9 text-xs"
              >
                {EXAM_TYPES.map((t) => (
                  <option key={t.key} value={t.key}>{t.label}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-bold uppercase text-slate-500 mb-1">Exam Date *</label>
              <input
                type="date"
                required
                value={form.exam_date}
                onChange={(e) => setForm((f) => ({ ...f, exam_date: e.target.value }))}
                className="input-field h-9 text-xs"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-[11px] font-bold uppercase text-slate-500 mb-1">Start</label>
                <input
                  type="time"
                  required
                  value={form.start_time}
                  onChange={(e) => setForm((f) => ({ ...f, start_time: e.target.value }))}
                  className="input-field h-9 text-xs"
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold uppercase text-slate-500 mb-1">End</label>
                <input
                  type="time"
                  required
                  value={form.end_time}
                  onChange={(e) => setForm((f) => ({ ...f, end_time: e.target.value }))}
                  className="input-field h-9 text-xs"
                />
              </div>
            </div>
          </div>

          {/* Divisions Multi-Select */}
          <div>
            <label className="block text-[11px] font-bold uppercase text-slate-500 mb-2">
              1. Select Divisions / Years to Interleave (Alternating Seating)
            </label>
            <div className="flex flex-wrap gap-2">
              {(meta.divisions || []).map((d) => {
                const active = form.divisions.includes(d.division);
                return (
                  <button
                    key={`${d.semester}-${d.division}`}
                    type="button"
                    onClick={() => toggleDivision(d.division)}
                    className={`px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors ${
                      active
                        ? 'bg-[var(--navy)] text-white border-[var(--navy)]'
                        : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                    }`}
                  >
                    {d.division} <span className="opacity-75 font-mono">({d.student_count})</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Rooms Configurator */}
          <div>
            <label className="block text-[11px] font-bold uppercase text-slate-500 mb-2">
              2. Select Exam Rooms &amp; Bench Layout
            </label>
            <div className="flex flex-wrap gap-2 mb-3">
              {(meta.rooms || []).map((r) => {
                const active = form.rooms.some((rm) => rm.room_no === r.code);
                return (
                  <button
                    key={r.id}
                    type="button"
                    onClick={() => toggleRoom(r.code)}
                    className={`px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors ${
                      active
                        ? 'bg-emerald-700 text-white border-emerald-700'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {r.code} ({r.category.replace('_', ' ')})
                  </button>
                );
              })}
            </div>

            {form.rooms.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                {form.rooms.map((rm) => (
                  <div key={rm.room_no} className="p-3 rounded-lg border border-slate-200 bg-slate-50/70 space-y-2">
                    <div className="flex items-center justify-between text-xs font-bold text-slate-800">
                      <span>Room {rm.room_no}</span>
                      <span className="text-emerald-700 font-mono">
                        {rm.rows * rm.cols * rm.seats_per_bench} seats
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-2 text-[11px]">
                      <div>
                        <span className="text-slate-500 block">Rows</span>
                        <input
                          type="number"
                          min={1}
                          max={20}
                          value={rm.rows}
                          onChange={(e) => updateRoomConfig(rm.room_no, 'rows', e.target.value)}
                          className="input-field h-7 text-xs px-2"
                        />
                      </div>
                      <div>
                        <span className="text-slate-500 block">Cols</span>
                        <input
                          type="number"
                          min={1}
                          max={15}
                          value={rm.cols}
                          onChange={(e) => updateRoomConfig(rm.room_no, 'cols', e.target.value)}
                          className="input-field h-7 text-xs px-2"
                        />
                      </div>
                      <div>
                        <span className="text-slate-500 block">Seats/Bench</span>
                        <select
                          value={rm.seats_per_bench}
                          onChange={(e) => updateRoomConfig(rm.room_no, 'seats_per_bench', e.target.value)}
                          className="input-field h-7 text-xs px-1"
                        >
                          <option value={1}>1</option>
                          <option value={2}>2 (Alt)</option>
                        </select>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-100">
            <div className="flex items-center gap-4 text-xs">
              <label className="flex items-center gap-2">
                <span className="font-semibold text-slate-700">Invigilators / Room:</span>
                <select
                  value={form.invigilators_per_room}
                  onChange={(e) => setForm((f) => ({ ...f, invigilators_per_room: Number(e.target.value) }))}
                  className="input-field h-8 text-xs w-16"
                >
                  <option value={1}>1</option>
                  <option value={2}>2</option>
                </select>
              </label>
              <label className="flex items-center gap-1.5 text-slate-700 font-medium">
                <input
                  type="checkbox"
                  checked={form.publish}
                  onChange={(e) => setForm((f) => ({ ...f, publish: e.target.checked }))}
                />
                <span>Publish immediately to students</span>
              </label>
            </div>
            <button
              type="submit"
              disabled={generating}
              className="h-9 px-5 text-xs font-semibold bg-[var(--navy)] text-white hover:bg-[#2a3d7a] rounded-lg disabled:opacity-50"
            >
              {generating ? 'Generating Seating & Invigilation…' : 'Generate Seating & Duties'}
            </button>
          </div>
        </form>
      )}

      {/* Existing Plans Selector */}
      {plans.length > 0 && (
        <div className="bg-white border border-[var(--rule)] rounded-xl p-4 shadow-2xs flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-xs font-bold uppercase text-slate-500">Exam Plan:</span>
            <select
              value={selectedPlanId || ''}
              onChange={(e) => {
                const id = Number(e.target.value);
                setSelectedPlanId(id);
                loadPlanDetail(id);
              }}
              className="input-field h-9 text-xs font-semibold min-w-[260px]"
            >
              {plans.map((p) => (
                <option key={p.id} value={p.id}>
                  [{p.status}] {p.title} ({String(p.exam_date).slice(0, 10)} · {p.start_time}–{p.end_time})
                </option>
              ))}
            </select>
          </div>

          {planDetail?.plan && (
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => handleTogglePublish(planDetail.plan)}
                className={`h-8 px-3 text-xs font-semibold rounded-lg border ${
                  planDetail.plan.status === 'PUBLISHED'
                    ? 'border-amber-300 bg-amber-50 text-amber-900'
                    : 'border-emerald-300 bg-emerald-50 text-emerald-900'
                }`}
              >
                {planDetail.plan.status === 'PUBLISHED' ? 'Unpublish' : 'Publish'}
              </button>
              <button
                type="button"
                onClick={exportSeatingCsv}
                className="h-8 px-3 text-xs font-semibold border border-slate-200 bg-white hover:bg-slate-50 rounded-lg text-slate-700"
              >
                Export CSV
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="h-8 px-3 text-xs font-semibold border border-slate-200 bg-white hover:bg-slate-50 rounded-lg text-slate-700"
              >
                Print Chart
              </button>
              <button
                type="button"
                onClick={() => handleDeletePlan(planDetail.plan)}
                className="h-8 px-3 text-xs font-semibold border border-red-200 text-red-700 bg-white hover:bg-red-50 rounded-lg"
              >
                Delete
              </button>
            </div>
          )}
        </div>
      )}

      {/* Plan Detail View */}
      {planDetail?.plan && (
        <div className="space-y-5">
          {/* KPI Summary Strip */}
          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            <div className="bg-white border border-[var(--rule)] rounded-xl p-4 shadow-2xs">
              <span className="text-[10px] font-bold uppercase text-slate-500">Seated Students</span>
              <p className="font-serif text-2xl font-bold text-[var(--navy)] mt-1">
                {summary.seated_students || 0} <span className="text-xs font-sans text-slate-400">/ {summary.total_students || 0}</span>
              </p>
            </div>
            <div className="bg-white border border-[var(--rule)] rounded-xl p-4 shadow-2xs">
              <span className="text-[10px] font-bold uppercase text-slate-500">Room Capacity</span>
              <p className="font-serif text-2xl font-bold text-slate-800 mt-1">{summary.total_capacity || 0}</p>
            </div>
            <div className="bg-white border border-[var(--rule)] rounded-xl p-4 shadow-2xs">
              <span className="text-[10px] font-bold uppercase text-slate-500">Bench Alternation</span>
              <p className="font-serif text-2xl font-bold text-emerald-700 mt-1">
                {summary.adjacency_stats?.alternationRatePct ?? 100}%
              </p>
            </div>
            <div className="bg-white border border-[var(--rule)] rounded-xl p-4 shadow-2xs">
              <span className="text-[10px] font-bold uppercase text-slate-500">Invigilators</span>
              <p className="font-serif text-2xl font-bold text-slate-800 mt-1">{planDetail.invigilation_duties?.length || 0}</p>
            </div>
            <div className="bg-white border border-[var(--rule)] rounded-xl p-4 shadow-2xs">
              <span className="text-[10px] font-bold uppercase text-slate-500">Timetable Clashes</span>
              <p className="font-serif text-2xl font-bold text-emerald-700 mt-1">0</p>
            </div>
          </div>

          {summary.unseated_count > 0 && (
            <div className="p-3 rounded-lg bg-amber-50 border border-amber-200 text-xs text-amber-900 font-medium">
              Warning: {summary.unseated_count} student(s) could not be seated because total room capacity ({summary.total_capacity}) is lower than total students ({summary.total_students}). Add another room and regenerate.
            </div>
          )}

          {/* View Switcher Tabs */}
          <div className="flex gap-2 border-b border-[var(--rule)] pb-2">
            <button
              type="button"
              onClick={() => setActiveTab('seating')}
              className={`px-4 py-2 text-xs font-semibold rounded-lg ${
                activeTab === 'seating' ? 'bg-[var(--navy)] text-white' : 'bg-white border border-[var(--rule)] text-slate-700'
              }`}
            >
              Classroom Seating Charts
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('invigilation')}
              className={`px-4 py-2 text-xs font-semibold rounded-lg ${
                activeTab === 'invigilation' ? 'bg-[var(--navy)] text-white' : 'bg-white border border-[var(--rule)] text-slate-700'
              }`}
            >
              Balanced Invigilation Roster ({planDetail.invigilation_duties?.length || 0})
            </button>
          </div>

          {activeTab === 'seating' ? (
            <div className="bg-white border border-[var(--rule)] rounded-xl p-5 shadow-2xs space-y-4">
              {/* Room Tabs + Student Search */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap gap-2">
                  {(planDetail.plan.rooms || []).map((r) => (
                    <button
                      key={r.room_no}
                      type="button"
                      onClick={() => setActiveRoom(r.room_no)}
                      className={`px-3 py-1.5 rounded-lg text-xs font-semibold border ${
                        activeRoom === r.room_no
                          ? 'bg-[var(--navy)] text-white border-[var(--navy)]'
                          : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                      }`}
                    >
                      Room {r.room_no}
                    </button>
                  ))}
                </div>
                <input
                  type="text"
                  value={searchTerm}
                  onChange={(e) => setSearchTerm(e.target.value)}
                  placeholder="Filter by roll no, PRN, or name…"
                  className="input-field h-8 text-xs w-64"
                />
              </div>

              {/* Division Color Legend */}
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <span className="font-semibold text-slate-500">Division Legend:</span>
                {Object.entries(cohortColorMap).map(([divName, cls]) => (
                  <span key={divName} className={`px-2 py-0.5 rounded border font-semibold ${cls}`}>
                    {divName}
                  </span>
                ))}
              </div>

              {/* Visual Bench Grid */}
              <div className="overflow-x-auto pb-2">
                <div className="text-center text-[11px] font-bold uppercase tracking-widest text-slate-400 py-1.5 mb-3 bg-slate-50 border border-dashed border-slate-200 rounded">
                  Blackboard / Invigilator Desk (Front of Room {activeRoom})
                </div>
                <div
                  className="grid gap-3 min-w-[680px]"
                  style={{
                    gridTemplateColumns: `repeat(${activeRoomGrid.roomMeta.cols || 5}, minmax(140px, 1fr))`,
                  }}
                >
                  {Array.from({ length: activeRoomGrid.roomMeta.rows || 5 }, (_, rIdx) =>
                    Array.from({ length: activeRoomGrid.roomMeta.cols || 5 }, (_, cIdx) => {
                      const r = rIdx + 1;
                      const c = cIdx + 1;
                      const seats = activeRoomGrid.map.get(`${r}:${c}`) || [];
                      return (
                        <div key={`${r}-${c}`} className="border border-slate-200 rounded-lg p-2 bg-slate-50/40 space-y-1.5">
                          <div className="text-[10px] font-mono font-bold text-slate-400">
                            Bench R{r}-C{c}
                          </div>
                          {seats.length === 0 ? (
                            <div className="text-[10px] text-slate-300 italic py-2 text-center">Empty</div>
                          ) : (
                            <div className="space-y-1">
                              {seats.map((seat) => (
                                <div
                                  key={seat.id}
                                  className={`px-2 py-1 rounded border text-[11px] ${cohortColorMap[seat.division] || 'bg-white border-slate-200'}`}
                                >
                                  <div className="flex items-center justify-between gap-1 font-bold">
                                    <span className="font-mono">{seat.roll_no}</span>
                                    <span className="text-[9px] opacity-75">{seat.division}</span>
                                  </div>
                                  <div className="truncate text-[10px] opacity-90">{seat.student_name}</div>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      );
                    })
                  )}
                </div>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              <div className="bg-white border border-[var(--rule)] rounded-xl overflow-hidden shadow-2xs">
                <table className="min-w-full text-xs">
                  <thead className="bg-slate-50 border-b border-[var(--rule)] text-slate-600 uppercase text-[10px] font-bold">
                    <tr>
                      <th className="px-4 py-3 text-left">Room</th>
                      <th className="px-4 py-3 text-left">Assigned Faculty</th>
                      <th className="px-4 py-3 text-left">Emp ID</th>
                      <th className="px-4 py-3 text-left">Duty Role</th>
                      <th className="px-4 py-3 text-left">Prior Duties</th>
                      <th className="px-4 py-3 text-left">Timetable Check</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {(planDetail.invigilation_duties || []).map((d) => (
                      <tr key={d.id} className="hover:bg-slate-50/70">
                        <td className="px-4 py-3 font-mono font-bold text-[var(--navy)]">{d.room_no}</td>
                        <td className="px-4 py-3 font-semibold text-slate-900">{d.faculty_name}</td>
                        <td className="px-4 py-3 font-mono text-slate-600">{d.employee_id}</td>
                        <td className="px-4 py-3">
                          <span className="px-2 py-0.5 rounded bg-blue-50 text-[var(--navy)] border border-blue-200 text-[10px] font-bold">
                            {d.duty_role.replace('_', ' ')}
                          </span>
                        </td>
                        <td className="px-4 py-3 font-mono text-slate-600">{d.historical_duty_count}</td>
                        <td className="px-4 py-3">
                          <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 text-[10px] font-bold">
                            0 Clashes
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>

              {clashedSkipped.length > 0 && (
                <div className="bg-white border border-[var(--rule)] rounded-xl p-4 shadow-2xs space-y-2">
                  <h4 className="text-xs font-bold text-slate-800">
                    Faculty Automatically Excluded Due to Timetable Clashes ({clashedSkipped.length})
                  </h4>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px]">
                    {clashedSkipped.map((cf) => (
                      <div key={cf.faculty_id} className="p-2.5 rounded border border-amber-200 bg-amber-50/60 text-amber-950">
                        <strong>{cf.name}</strong> ({cf.employee_id}) — Teaching{' '}
                        {cf.clashes.map((c) => `${c.division} ${c.subject_label} (${c.start_time}–${c.end_time})`).join(', ')}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
