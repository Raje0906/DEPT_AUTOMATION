import React, { useState, useEffect, useCallback, useMemo } from 'react';
import api from '../../api/axios';
import { useAuth } from '../../contexts/AuthContext';
import { isExamCoordinator } from '../../utils/examPermissions';
import toast from 'react-hot-toast';

const EXAM_TYPES = [
  { key: 'TW', label: 'Term Work (TW)' },
  { key: 'UT', label: 'Unit Tests (UT)' },
  { key: 'INSEM', label: 'In-Sem Exam (CCE)' },
  { key: 'ENDSEM', label: 'End Term Exam - Internal' },
  { key: 'PRACTICAL', label: 'Practical / Lab Exam' },
];

const EXAM_TYPE_LABELS = {
  TW: 'Term Work (TW)',
  UT: 'Unit Tests (UT)',
  UT1: 'Unit Test 1 (UT1)',
  UT2: 'Unit Test 2 (UT2)',
  MOCK: 'Mock Exam',
  INSEM: 'In-Sem Exam (CCE)',
  ENDSEM: 'End Term Exam - Internal',
  PRACTICAL: 'Practical / Lab Exam',
};

function getExamTypeLabel(code) {
  return EXAM_TYPE_LABELS[code] || code;
}

const WRITTEN_EXAM_TYPES = new Set(['UT', 'UT1', 'UT2', 'MOCK', 'INSEM', 'ENDSEM']);

function matchesScheduleExamType(subjectType, examType) {
  const st = String(subjectType || 'theory').toLowerCase();
  if (WRITTEN_EXAM_TYPES.has(examType)) {
    return st === 'theory' || st === 'theory_practical';
  }
  if (examType === 'PRACTICAL') {
    return st === 'practical' || st === 'theory_practical';
  }
  return true;
}

const COHORT_COLORS = [
  'bg-blue-50 border-blue-200 text-blue-900',
  'bg-emerald-50 border-emerald-200 text-emerald-900',
  'bg-amber-50 border-amber-200 text-amber-900',
  'bg-purple-50 border-purple-200 text-purple-900',
  'bg-rose-50 border-rose-200 text-rose-900',
  'bg-cyan-50 border-cyan-200 text-cyan-900',
];

const YEAR_GROUPS = [
  { key: 'SE', label: 'SE (Second Year)' },
  { key: 'TE', label: 'TE (Third Year)' },
  { key: 'BE', label: 'BE (Final Year)' },
];

const YEAR_SEMESTERS = {
  SE: [3, 4],
  TE: [5, 6],
  BE: [7, 8],
};

const CTRL_CLS =
  'w-full min-w-0 h-10 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-900 leading-normal focus:outline-none focus:border-[var(--navy)] focus:ring-1 focus:ring-[var(--navy)]';

function getYearGroup(division, semester) {
  const d = String(division || '').trim().toUpperCase();
  if (d.startsWith('SE')) return 'SE';
  if (d.startsWith('TE')) return 'TE';
  if (d.startsWith('BE')) return 'BE';
  const sem = Number(semester);
  if (sem <= 4) return 'SE';
  if (sem <= 6) return 'TE';
  return 'BE';
}

function getTodayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export default function ExamSeatingPlanner() {
  const { user } = useAuth();
  const isStaff = user?.role === 'hod' || user?.role === 'faculty';
  const canManageExamPlan = isExamCoordinator(user);
  const isRegularTeacher = isStaff && !canManageExamPlan;

  const [meta, setMeta] = useState({ years: [], divisions: [], rooms: [], faculty: [], subjects: [], active_semesters: { SE: 3, TE: 5, BE: 7 } });
  const [plans, setPlans] = useState([]);
  const [schedules, setSchedules] = useState([]);
  const [mainSection, setMainSection] = useState(() => (isStaff ? 'plans' : 'schedules')); // 'plans' | 'schedules'
  const [scheduleYearFilter, setScheduleYearFilter] = useState('ALL');
  const [showScheduleBuilder, setShowScheduleBuilder] = useState(false);
  const [savingSchedule, setSavingSchedule] = useState(false);
  const [scheduleSubjects, setScheduleSubjects] = useState([]);
  const [loadingScheduleSubjects, setLoadingScheduleSubjects] = useState(false);
  const [schedForm, setSchedForm] = useState({
    title: 'Unit Tests (UT)',
    exam_type: 'UT',
    year_group: 'TE',
    semester: 5,
    publish: true,
    entries: [
      {
        subject_name: '',
        subject_code: '',
        custom_subject: false,
        exam_date: getTodayIso(),
        start_time: '10:00',
        end_time: '11:30',
        notes: '',
      },
    ],
  });
  const [planYearFilter, setPlanYearFilter] = useState('ALL');
  const [selectedPlanId, setSelectedPlanId] = useState(null);
  const [planDetail, setPlanDetail] = useState(null);
  const [activeRoom, setActiveRoom] = useState('');
  const [activeTab, setActiveTab] = useState('seating'); // 'seating' | 'invigilation'
  const [searchTerm, setSearchTerm] = useState('');
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [showBuilder, setShowBuilder] = useState(false);

  const [selectedYear, setSelectedYear] = useState('TE');

  // Free teachers state for coordinator (create form + roster editor)
  const [freeMeta, setFreeMeta] = useState({ free_faculty: [], busy_faculty: [] });
  const [roomAvailabilityMap, setRoomAvailabilityMap] = useState({});
  const [loadingFree, setLoadingFree] = useState(false);
  const [manualAssignments, setManualAssignments] = useState({});
  const [showBusyDrawer, setShowBusyDrawer] = useState(false);

  const [editingRoster, setEditingRoster] = useState(false);
  const [rosterFreeMeta, setRosterFreeMeta] = useState({ free_faculty: [], busy_faculty: [] });
  const [rosterEdits, setRosterEdits] = useState([]);
  const [savingRoster, setSavingRoster] = useState(false);

  const [form, setForm] = useState({
    title: 'Unit Tests (UT)',
    exam_type: 'UT',
    exam_date: getTodayIso(),
    start_time: '10:00',
    end_time: '11:30',
    invigilators_per_room: 1,
    publish: true,
    year: 'TE',
    rooms: [],
  });

  const loadPlanDetail = useCallback(async (planId) => {
    if (!planId) {
      setPlanDetail(null);
      return;
    }
    try {
      setEditingRoster(false);
      const res = await api.get(`/exam-planner/plans/${planId}`);
      setPlanDetail(res.data);
      const firstRoom =
        res.data.my_duty?.room_no ||
        res.data.plan?.rooms?.[0]?.room_no ||
        res.data.seating?.[0]?.room_no ||
        '';
      setActiveRoom(firstRoom);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to load exam plan details');
    }
  }, []);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [plansRes, schedRes, metaRes, bookingRes] = await Promise.all([
        api.get('/exam-planner/plans'),
        api.get('/exam-planner/schedules').catch(() => ({ data: { schedules: [] } })),
        canManageExamPlan ? api.get('/exam-planner/meta') : Promise.resolve({ data: { years: [], divisions: [], rooms: [], faculty: [], subjects: [] } }),
        canManageExamPlan ? api.get('/bookings/resources').catch(() => ({ data: { resources: [] } })) : Promise.resolve({ data: { resources: [] } }),
      ]);

      const fetchedPlans = plansRes.data.plans || [];
      setPlans(fetchedPlans);
      setSchedules(schedRes.data.schedules || []);
      if (canManageExamPlan) {
        const bookingRooms = (bookingRes.data.resources || []).filter(
          (r) => r.category === 'CLASSROOM' || r.category === 'LAB'
        );
        const combinedRooms = bookingRooms.length > 0 ? bookingRooms : (metaRes.data.rooms || []);
        setMeta({
          ...metaRes.data,
          rooms: combinedRooms,
          active_semesters: metaRes.data.active_semesters || { SE: 3, TE: 5, BE: 7 },
        });
        setSchedForm((prev) => {
          const activeSem = metaRes.data.active_semesters?.[prev.year_group];
          if (!activeSem || activeSem === prev.semester) return prev;
          const validSems = YEAR_SEMESTERS[prev.year_group] || [activeSem];
          if (!validSems.includes(prev.semester)) {
            return { ...prev, semester: activeSem };
          }
          return prev;
        });
        setForm((prev) => {
          if (prev.rooms.length > 0) return prev;
          const years = metaRes.data.years || [];
          const hasTe = years.some((y) => y.year === 'TE') || (metaRes.data.divisions || []).some((d) => getYearGroup(d.division, d.semester) === 'TE');
          const defaultYear = hasTe ? 'TE' : (years[0]?.year || 'SE');
          setSelectedYear(defaultYear);
          const classrooms = combinedRooms.filter((r) => r.category === 'CLASSROOM').slice(0, 3);
          const defaultRooms = classrooms.map((r) => ({
            room_no: r.code,
            rows: 5,
            cols: 5,
            seats_per_bench: 1,
          }));
          return {
            ...prev,
            title: getExamTypeLabel(prev.exam_type),
            year: defaultYear,
            rooms: defaultRooms,
          };
        });
      }

      if (fetchedPlans.length > 0) {
        const targetId = fetchedPlans[0].id;
        setSelectedPlanId(targetId);
        await loadPlanDetail(targetId);
      } else {
        setShowBuilder(canManageExamPlan);
      }
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to load exam planner');
    } finally {
      setLoading(false);
    }
  }, [canManageExamPlan, loadPlanDetail]);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  // Fetch free teachers & Room & Lab Bookings availability dynamically when builder date/time changes
  useEffect(() => {
    if (!canManageExamPlan || !showBuilder || !form.exam_date || !form.start_time || !form.end_time) return;
    if (form.start_time >= form.end_time) return;
    let active = true;
    setLoadingFree(true);
    Promise.all([
      api.get('/exam-planner/free-faculty', {
        params: {
          exam_date: form.exam_date,
          start_time: form.start_time,
          end_time: form.end_time,
        },
      }),
      api.get('/bookings/availability', {
        params: {
          date: form.exam_date,
          start_time: form.start_time,
          end_time: form.end_time,
        },
      }).catch(() => ({ data: { availability: [] } })),
    ])
      .then(([facRes, availRes]) => {
        if (!active) return;
        const freeList = facRes.data.free_faculty || [];
        setFreeMeta({
          free_faculty: freeList,
          busy_faculty: facRes.data.busy_faculty || [],
        });
        const freeIds = new Set(freeList.map((f) => String(f.id)));
        setManualAssignments((prev) => {
          const next = {};
          for (const [k, fid] of Object.entries(prev)) {
            if (freeIds.has(String(fid))) next[k] = fid;
          }
          return next;
        });

        const availList = availRes.data.availability || [];
        const availByCode = {};
        const bookedCodes = new Set();
        for (const item of availList) {
          availByCode[item.code] = item;
          if (item.availability_status === 'BOOKED') {
            bookedCodes.add(item.code);
          }
        }
        setRoomAvailabilityMap(availByCode);
        if (bookedCodes.size > 0) {
          setForm((prev) => ({
            ...prev,
            rooms: prev.rooms.filter((rm) => !bookedCodes.has(rm.room_no)),
          }));
        }
      })
      .catch(() => {
        if (active) setFreeMeta({ free_faculty: [], busy_faculty: [] });
      })
      .finally(() => {
        if (active) setLoadingFree(false);
      });
    return () => {
      active = false;
    };
  }, [canManageExamPlan, showBuilder, form.exam_date, form.start_time, form.end_time]);

  // Retrieve subjects directly from DB filtered strictly by selected year, semester, and written/practical type
  useEffect(() => {
    if (!canManageExamPlan || !schedForm.year_group || !schedForm.semester) return;
    let active = true;
    setLoadingScheduleSubjects(true);
    setScheduleSubjects([]);
    api
      .get('/exam-planner/subjects', {
        params: {
          year_group: schedForm.year_group,
          semester: schedForm.semester,
          exam_type: schedForm.exam_type,
        },
      })
      .then((res) => {
        if (!active) return;
        setScheduleSubjects(res.data.subjects || []);
      })
      .catch(() => {
        if (!active) return;
        setScheduleSubjects(
          (meta.subjects || []).filter(
            (sub) =>
              Number(sub.semester) === Number(schedForm.semester) &&
              matchesScheduleExamType(sub.subject_type, schedForm.exam_type)
          )
        );
      })
      .finally(() => {
        if (active) setLoadingScheduleSubjects(false);
      });
    return () => {
      active = false;
    };
  }, [canManageExamPlan, showScheduleBuilder, schedForm.year_group, schedForm.semester, schedForm.exam_type, meta.subjects]);

  const handleYearChange = (nextYear) => {
    setSelectedYear(nextYear);
    setForm((prev) => ({
      ...prev,
      year: nextYear,
    }));
  };

  const yearOptions = useMemo(() => {
    if (Array.isArray(meta.years) && meta.years.length > 0) {
      return meta.years;
    }
    const counts = new Map();
    for (const d of meta.divisions || []) {
      const yg = d.year_group || getYearGroup(d.division, d.semester);
      counts.set(yg, (counts.get(yg) || 0) + Number(d.student_count || 0));
    }
    return YEAR_GROUPS
      .filter((yg) => counts.has(yg.key))
      .map((yg) => ({ year: yg.key, label: yg.label, student_count: counts.get(yg.key) }));
  }, [meta.years, meta.divisions]);

  const requiredRoomCategory = form.exam_type === 'PRACTICAL' ? 'LAB' : 'CLASSROOM';

  const availableRooms = useMemo(() => {
    return (meta.rooms || []).filter((r) => r.category === requiredRoomCategory);
  }, [meta.rooms, requiredRoomCategory]);

  const handleExamTypeChange = (nextType) => {
    const nextCategory = nextType === 'PRACTICAL' ? 'LAB' : 'CLASSROOM';
    const matchingDefaults = (meta.rooms || [])
      .filter((r) => r.category === nextCategory)
      .slice(0, nextCategory === 'LAB' ? 2 : 3)
      .map((r) => ({
        room_no: r.code,
        rows: 5,
        cols: nextCategory === 'LAB' ? 3 : 5,
        seats_per_bench: 1,
      }));
    setForm((prev) => ({
      ...prev,
      exam_type: nextType,
      title: getExamTypeLabel(nextType),
      rooms: matchingDefaults,
    }));
  };

  const totalSelectedStudents = useMemo(() => {
    const match = yearOptions.find((y) => y.year === selectedYear);
    return Number(match?.student_count || 0);
  }, [yearOptions, selectedYear]);

  const totalConfiguredCapacity = useMemo(() => {
    return form.rooms.reduce(
      (acc, r) => acc + (Number(r.rows) || 1) * (Number(r.cols) || 1) * (Number(r.seats_per_bench) || 1),
      0
    );
  }, [form.rooms]);

  const toggleRoom = (roomCode) => {
    setForm((prev) => {
      const exists = prev.rooms.some((r) => r.room_no === roomCode);
      return {
        ...prev,
        rooms: exists
          ? prev.rooms.filter((r) => r.room_no !== roomCode)
          : [...prev.rooms, { room_no: roomCode, rows: 5, cols: 5, seats_per_bench: 1 }],
      };
    });
  };

  const updateRoomConfig = (roomNo, field, value) => {
    setForm((prev) => ({
      ...prev,
      rooms: prev.rooms.map((r) => (r.room_no === roomNo ? { ...r, [field]: Math.max(1, Number(value) || 1) } : r)),
    }));
  };

  const handleAutoFillFreeTeachers = () => {
    const freeList = freeMeta.free_faculty || [];
    if (freeList.length === 0) {
      toast.error('No free teachers available for this exam date and time.');
      return;
    }
    const perRoom = Math.max(1, Number(form.invigilators_per_room) || 1);
    const next = {};
    let idx = 0;
    for (const rm of form.rooms) {
      for (let i = 0; i < perRoom; i += 1) {
        if (idx >= freeList.length) break;
        next[`${rm.room_no}__${i}`] = String(freeList[idx++].id);
      }
    }
    setManualAssignments(next);
    toast.success('Auto-filled rooms with free teachers.');
  };

  const handleGenerate = async (e) => {
    e.preventDefault();
    if (!selectedYear || form.rooms.length === 0) {
      toast.error('Select a year (SE, TE, or BE) and at least one room.');
      return;
    }
    const perRoom = Math.max(1, Number(form.invigilators_per_room) || 1);
    const manual_invigilators = [];
    for (const rm of form.rooms) {
      for (let i = 0; i < perRoom; i += 1) {
        const fid = manualAssignments[`${rm.room_no}__${i}`];
        if (fid) {
          manual_invigilators.push({
            room_no: rm.room_no,
            faculty_id: Number(fid),
            duty_role: perRoom > 1 && i === 0 ? 'CHIEF_INVIGILATOR' : 'INVIGILATOR',
          });
        }
      }
    }
    setGenerating(true);
    try {
      const res = await api.post('/exam-planner/plans/generate', {
        title: form.title,
        exam_type: form.exam_type,
        exam_date: form.exam_date,
        start_time: form.start_time,
        end_time: form.end_time,
        invigilators_per_room: form.invigilators_per_room,
        publish: form.publish,
        year: selectedYear,
        rooms: form.rooms,
        manual_invigilators,
      });
      toast.success(
        `Generated seating for ${res.data.seating?.length || 0} students & ${res.data.invigilation_duties?.length || 0} clash-free invigilators!`
      );
      setShowBuilder(false);
      setManualAssignments({});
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

  const handleStartEditRoster = async () => {
    if (!planDetail?.plan) return;
    const plan = planDetail.plan;
    const existing = planDetail.invigilation_duties || [];
    const rooms = plan.rooms || [];

    // Seed one row per room (or existing duties per room)
    const initialRows = [];
    for (const rm of rooms) {
      const rmDuties = existing.filter((d) => d.room_no === rm.room_no);
      if (rmDuties.length > 0) {
        rmDuties.forEach((d) => {
          initialRows.push({
            room_no: rm.room_no,
            faculty_id: String(d.faculty_id),
            duty_role: d.duty_role || 'INVIGILATOR',
          });
        });
      } else {
        initialRows.push({
          room_no: rm.room_no,
          faculty_id: '',
          duty_role: 'INVIGILATOR',
        });
      }
    }
    setRosterEdits(initialRows);
    setEditingRoster(true);

    try {
      const res = await api.get('/exam-planner/free-faculty', {
        params: {
          exam_date: String(plan.exam_date).slice(0, 10),
          start_time: plan.start_time,
          end_time: plan.end_time,
          academic_year: plan.academic_year || '2026-27',
          exclude_plan_id: plan.id,
        },
      });
      setRosterFreeMeta({
        free_faculty: res.data.free_faculty || [],
        busy_faculty: res.data.busy_faculty || [],
      });
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to load free teachers');
    }
  };

  const handleSaveRoster = async () => {
    if (!planDetail?.plan) return;
    const missing = rosterEdits.find((r) => !r.faculty_id);
    if (missing) {
      toast.error(`Please select a free teacher for Room ${missing.room_no}.`);
      return;
    }
    setSavingRoster(true);
    try {
      const res = await api.patch(`/exam-planner/plans/${planDetail.plan.id}/invigilators`, {
        duties: rosterEdits.map((r) => ({
          room_no: r.room_no,
          faculty_id: Number(r.faculty_id),
          duty_role: r.duty_role,
        })),
      });
      toast.success('Invigilation roster updated cleanly.');
      setEditingRoster(false);
      setPlanDetail((prev) =>
        prev
          ? {
              ...prev,
              invigilation_duties: res.data.invigilation_duties,
              plan: { ...prev.plan, summary: res.data.summary },
            }
          : prev
      );
      await loadAll();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to save invigilators');
    } finally {
      setSavingRoster(false);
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

  const seatNumberById = useMemo(() => {
    const map = {};
    const countByRoom = {};
    for (const s of planDetail?.seating || []) {
      const rm = s.room_no || '';
      countByRoom[rm] = (countByRoom[rm] || 0) + 1;
      const raw = String(s.seat_label || '').trim();
      map[s.id] = /^\d+$/.test(raw) ? raw : String(countByRoom[rm]);
    }
    return map;
  }, [planDetail]);

  const exportSeatingCsv = () => {
    if (!planDetail?.seating?.length) return;
    const headers = ['Room', 'Seat No', 'Roll No', 'PRN', 'Student Name', 'Year', 'Semester'];
    const rows = planDetail.seating.map((s) => [
      s.room_no,
      seatNumberById[s.id] || s.seat_label,
      s.roll_no,
      s.enrollment_no || '',
      `"${String(s.student_name || '').replace(/"/g, '""')}"`,
      getYearGroup(s.division, s.semester),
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
    const years = Array.from(new Set((planDetail?.seating || []).map((s) => getYearGroup(s.division, s.semester))));
    years.forEach((y, idx) => {
      map[y] = COHORT_COLORS[idx % COHORT_COLORS.length];
    });
    return map;
  }, [planDetail]);

  const filteredPlans = useMemo(() => {
    if (planYearFilter === 'ALL') return plans;
    return plans.filter((p) => {
      const planYears = Array.from(new Set((p.divisions || []).map((d) => getYearGroup(d, null))));
      return planYears.includes(planYearFilter);
    });
  }, [plans, planYearFilter]);

  const filteredSchedules = useMemo(() => {
    if (!isStaff || scheduleYearFilter === 'ALL') return schedules;
    return schedules.filter((s) => s.year_group === scheduleYearFilter);
  }, [schedules, scheduleYearFilter, isStaff]);

  const visibleScheduleSubjects = useMemo(() => {
    return (scheduleSubjects || []).filter(
      (sub) =>
        Number(sub.semester) === Number(schedForm.semester) &&
        matchesScheduleExamType(sub.subject_type, schedForm.exam_type)
    );
  }, [scheduleSubjects, schedForm.semester, schedForm.exam_type]);

  const handleAddScheduleRow = () => {
    setSchedForm((prev) => ({
      ...prev,
      entries: [
        ...prev.entries,
        {
          subject_name: '',
          subject_code: '',
          custom_subject: false,
          exam_date: prev.entries[prev.entries.length - 1]?.exam_date || getTodayIso(),
          start_time: prev.entries[prev.entries.length - 1]?.start_time || '10:00',
          end_time: prev.entries[prev.entries.length - 1]?.end_time || '11:30',
          notes: '',
        },
      ],
    }));
  };

  const handleUpdateScheduleRow = (idx, field, value) => {
    setSchedForm((prev) => ({
      ...prev,
      entries: prev.entries.map((row, i) => {
        if (i !== idx) return row;
        if (field === 'subject_select') {
          if (value === '__CUSTOM__') {
            return { ...row, custom_subject: true, subject_name: '', subject_code: '' };
          }
          const matchedSub = visibleScheduleSubjects.find(
            (sub) => `${sub.name}`.toLowerCase() === String(value || '').trim().toLowerCase()
          );
          return {
            ...row,
            custom_subject: false,
            subject_name: value,
            subject_code: matchedSub?.code || '',
          };
        }
        return { ...row, [field]: value };
      }),
    }));
  };

  const handleScheduleYearChange = (nextYear) => {
    const nextSem = meta.active_semesters?.[nextYear] || YEAR_SEMESTERS[nextYear]?.[0] || 5;
    setSchedForm((f) => ({
      ...f,
      year_group: nextYear,
      semester: nextSem,
      title: getExamTypeLabel(f.exam_type),
      entries: f.entries.map((row) =>
        row.custom_subject ? row : { ...row, subject_name: '', subject_code: '' }
      ),
    }));
  };

  const handleScheduleSemesterChange = (nextSem) => {
    const semNum = Number(nextSem);
    setSchedForm((f) => ({
      ...f,
      semester: semNum,
      entries: f.entries.map((row) =>
        row.custom_subject ? row : { ...row, subject_name: '', subject_code: '' }
      ),
    }));
  };

  const handleRemoveScheduleRow = (idx) => {
    setSchedForm((prev) => ({
      ...prev,
      entries: prev.entries.length > 1 ? prev.entries.filter((_, i) => i !== idx) : prev.entries,
    }));
  };

  const handleCreateSchedule = async (e) => {
    e.preventDefault();
    setSavingSchedule(true);
    try {
      await api.post('/exam-planner/schedules', {
        title: schedForm.title,
        exam_type: schedForm.exam_type,
        year_group: schedForm.year_group,
        semester: schedForm.semester,
        status: schedForm.publish ? 'PUBLISHED' : 'DRAFT',
        entries: schedForm.entries,
      });
      toast.success(`Added ${schedForm.entries.length} upcoming exam schedule entry(s)!`);
      setShowScheduleBuilder(false);
      setSchedForm((prev) => ({
        ...prev,
        entries: [
          {
            subject_name: '',
            subject_code: '',
            custom_subject: false,
            exam_date: getTodayIso(),
            start_time: '10:00',
            end_time: '11:30',
            notes: '',
          },
        ],
      }));
      await loadAll();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to create upcoming exam schedule');
    } finally {
      setSavingSchedule(false);
    }
  };

  const handleToggleScheduleStatus = async (sched) => {
    const nextStatus = sched.status === 'PUBLISHED' ? 'DRAFT' : 'PUBLISHED';
    try {
      await api.patch(`/exam-planner/schedules/${sched.id}`, { status: nextStatus });
      toast.success(`Schedule entry marked ${nextStatus}.`);
      await loadAll();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to update schedule status');
    }
  };

  const handleDeleteSchedule = async (sched) => {
    try {
      await api.delete(`/exam-planner/schedules/${sched.id}`);
      toast.success('Schedule entry deleted.');
      await loadAll();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to delete schedule entry');
    }
  };

  const handlePlanFromSchedule = (sched) => {
    if (!canManageExamPlan) return;
    const targetCategory = sched.exam_type === 'PRACTICAL' ? 'LAB' : 'CLASSROOM';
    const matchingDefaults = (meta.rooms || [])
      .filter((r) => r.category === targetCategory)
      .slice(0, targetCategory === 'LAB' ? 2 : 3)
      .map((r) => ({
        room_no: r.code,
        rows: 5,
        cols: targetCategory === 'LAB' ? 3 : 5,
        seats_per_bench: 1,
      }));
    setSelectedYear(sched.year_group);
    const mappedExamType = EXAM_TYPES.some((t) => t.key === sched.exam_type) ? sched.exam_type : 'UT';
    setForm((prev) => ({
      ...prev,
      title: getExamTypeLabel(mappedExamType),
      exam_type: mappedExamType,
      exam_date: String(sched.exam_date).slice(0, 10),
      start_time: sched.start_time,
      end_time: sched.end_time,
      year: sched.year_group,
      rooms: matchingDefaults,
    }));
    setMainSection('plans');
    setShowBuilder(true);
  };

  const renderUpcomingScheduleSection = () => (
    <div className="space-y-4">
      <div className="bg-white border border-[var(--rule)] rounded-xl p-4 shadow-2xs flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold text-[var(--navy)]">Upcoming Exam Plans Schedule</h2>
          <p className="text-[11px] text-slate-500 mt-0.5">
            {canManageExamPlan
              ? 'Only the Exam Coordinator (or HOD) can create, publish, or update upcoming exam timetables.'
              : 'Published upcoming examination dates, subjects, and timings.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isStaff && (
            <div className="flex items-center gap-1">
              {['ALL', 'SE', 'TE', 'BE'].map((yr) => (
                <button
                  key={yr}
                  type="button"
                  onClick={() => setScheduleYearFilter(yr)}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-bold border ${
                    scheduleYearFilter === yr
                      ? 'bg-[var(--navy)] text-white border-[var(--navy)]'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {yr === 'ALL' ? 'All Years' : yr}
                </button>
              ))}
            </div>
          )}
          {canManageExamPlan && (
            <button
              type="button"
              onClick={() => setShowScheduleBuilder((v) => !v)}
              className="h-8 px-3 text-xs font-semibold bg-[var(--navy)] text-white hover:bg-[#2a3d7a] rounded-lg"
            >
              {showScheduleBuilder ? 'Close Schedule Form' : '+ Create Upcoming Exam Schedule'}
            </button>
          )}
        </div>
      </div>

      {canManageExamPlan && showScheduleBuilder && (
        <form onSubmit={handleCreateSchedule} className="bg-white border border-[var(--rule)] rounded-xl p-5 shadow-2xs space-y-4">
          <div className="flex items-center justify-between border-b border-slate-100 pb-2.5">
            <h3 className="text-sm font-bold text-[var(--navy)]">Create Upcoming Exam Schedule</h3>
            <span className="text-[11px] font-semibold text-emerald-800 bg-emerald-50 border border-emerald-200 px-2.5 py-0.5 rounded">
              Exam Coordinator Only
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-[11px] font-bold uppercase text-slate-500 mb-1">Schedule Title / Exam Type *</label>
              <select
                value={schedForm.exam_type}
                onChange={(e) => {
                  const nextType = e.target.value;
                  setSchedForm((f) => ({
                    ...f,
                    exam_type: nextType,
                    title: getExamTypeLabel(nextType),
                    entries: f.entries.map((row) =>
                      row.custom_subject ? row : { ...row, subject_name: '', subject_code: '' }
                    ),
                  }));
                }}
                className={CTRL_CLS}
              >
                {EXAM_TYPES.map((t) => (
                  <option key={t.key} value={t.key}>{t.label}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-bold uppercase text-slate-500 mb-1">Year *</label>
              <select
                value={schedForm.year_group}
                onChange={(e) => handleScheduleYearChange(e.target.value)}
                className={CTRL_CLS}
              >
                {(yearOptions.length > 0 ? yearOptions : YEAR_GROUPS.map((yg) => ({ year: yg.key, label: yg.label }))).map((y) => (
                  <option key={y.year} value={y.year}>
                    {y.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-[11px] font-bold uppercase text-slate-500 mb-1">Semester *</label>
              <select
                value={schedForm.semester}
                onChange={(e) => handleScheduleSemesterChange(e.target.value)}
                className={CTRL_CLS}
              >
                {(meta.year_semesters?.[schedForm.year_group] || YEAR_SEMESTERS[schedForm.year_group] || []).map((sem) => {
                  const isActiveSem = Number(meta.active_semesters?.[schedForm.year_group]) === Number(sem);
                  return (
                    <option key={sem} value={sem}>
                      Sem {sem} ({schedForm.year_group}){isActiveSem ? ' — Active' : ''}
                    </option>
                  );
                })}
              </select>
            </div>
          </div>

          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="block text-[11px] font-bold uppercase text-slate-500">
                Exam Papers &amp; Dates — Showing {schedForm.year_group} Sem {schedForm.semester}{' '}
                {WRITTEN_EXAM_TYPES.has(schedForm.exam_type)
                  ? 'Written'
                  : schedForm.exam_type === 'PRACTICAL'
                    ? 'Practical / Lab'
                    : ''}{' '}
                Subjects ({visibleScheduleSubjects.length})
              </label>
              <button
                type="button"
                onClick={handleAddScheduleRow}
                className="h-7 px-2.5 text-[11px] font-semibold border border-blue-200 bg-blue-50 text-[var(--navy)] hover:bg-blue-100 rounded"
              >
                + Add Paper Row
              </button>
            </div>

            <div className="space-y-2">
              {schedForm.entries.map((entry, idx) => (
                <div key={idx} className="grid grid-cols-1 md:grid-cols-12 gap-2 p-3 rounded-lg border border-slate-200 bg-slate-50/70 items-end">
                  <div className="md:col-span-3">
                    <span className="block text-[10px] font-bold uppercase text-slate-500 mb-1">
                      Subject ({schedForm.year_group} Sem {schedForm.semester}) *
                    </span>
                    {entry.custom_subject ? (
                      <div className="flex gap-1">
                        <input
                          type="text"
                          required
                          value={entry.subject_name}
                          onChange={(e) => handleUpdateScheduleRow(idx, 'subject_name', e.target.value)}
                          placeholder="Type subject name"
                          className={CTRL_CLS}
                        />
                        <button
                          type="button"
                          onClick={() => handleUpdateScheduleRow(idx, 'subject_select', '')}
                          className="h-10 px-2 text-[10px] font-semibold border border-slate-300 bg-white hover:bg-slate-100 rounded-lg shrink-0"
                          title="Back to database subjects list"
                        >
                          List
                        </button>
                      </div>
                    ) : (
                      <select
                        required
                        value={entry.subject_name}
                        onChange={(e) => handleUpdateScheduleRow(idx, 'subject_select', e.target.value)}
                        className={CTRL_CLS}
                      >
                        <option value="">
                          {loadingScheduleSubjects
                            ? 'Loading subjects...'
                            : visibleScheduleSubjects.length > 0
                              ? `-- Select Sem ${schedForm.semester} Subject --`
                              : `-- No subjects in DB for Sem ${schedForm.semester} --`}
                        </option>
                        {visibleScheduleSubjects.map((sub) => (
                          <option key={sub.id} value={sub.name}>
                            {sub.code} — {sub.name}
                          </option>
                        ))}
                        <option value="__CUSTOM__">+ Enter Custom Subject…</option>
                      </select>
                    )}
                  </div>
                  <div className="md:col-span-2">
                    <span className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Code</span>
                    <input
                      type="text"
                      value={entry.subject_code}
                      onChange={(e) => handleUpdateScheduleRow(idx, 'subject_code', e.target.value)}
                      placeholder="e.g. 310241"
                      className={CTRL_CLS}
                    />
                  </div>
                  <div className="md:col-span-2">
                    <span className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Date *</span>
                    <input
                      type="date"
                      required
                      value={entry.exam_date}
                      onChange={(e) => handleUpdateScheduleRow(idx, 'exam_date', e.target.value)}
                      className={CTRL_CLS}
                    />
                  </div>
                  <div className="md:col-span-2">
                    <span className="block text-[10px] font-bold uppercase text-slate-500 mb-1">Start *</span>
                    <input
                      type="time"
                      required
                      value={entry.start_time}
                      onChange={(e) => handleUpdateScheduleRow(idx, 'start_time', e.target.value)}
                      className={CTRL_CLS}
                    />
                  </div>
                  <div className="md:col-span-2">
                    <span className="block text-[10px] font-bold uppercase text-slate-500 mb-1">End *</span>
                    <input
                      type="time"
                      required
                      value={entry.end_time}
                      onChange={(e) => handleUpdateScheduleRow(idx, 'end_time', e.target.value)}
                      className={CTRL_CLS}
                    />
                  </div>
                  <div className="md:col-span-1 flex justify-end">
                    <button
                      type="button"
                      disabled={schedForm.entries.length <= 1}
                      onClick={() => handleRemoveScheduleRow(idx)}
                      className="h-10 px-2.5 text-xs font-semibold border border-red-200 text-red-700 bg-white hover:bg-red-50 rounded-lg disabled:opacity-40"
                      title="Remove paper row"
                    >
                      ✕
                    </button>
                  </div>
                  <div className="md:col-span-12">
                    <input
                      type="text"
                      value={entry.notes}
                      onChange={(e) => handleUpdateScheduleRow(idx, 'notes', e.target.value)}
                      placeholder="Optional syllabus / instructions note (e.g. Units 1 & 2)"
                      className={CTRL_CLS}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-slate-100">
            <label className="flex items-center gap-2 text-xs font-medium text-slate-700">
              <input
                type="checkbox"
                checked={schedForm.publish}
                onChange={(e) => setSchedForm((f) => ({ ...f, publish: e.target.checked }))}
              />
              <span>Publish immediately to students and faculty</span>
            </label>
            <button
              type="submit"
              disabled={savingSchedule}
              className="h-9 px-5 text-xs font-semibold bg-[var(--navy)] text-white hover:bg-[#2a3d7a] rounded-lg disabled:opacity-50"
            >
              {savingSchedule ? 'Saving Schedule…' : 'Save Exam Schedule'}
            </button>
          </div>
        </form>
      )}

      {filteredSchedules.length === 0 ? (
        <div className="bg-white border border-[var(--rule)] rounded-xl p-10 text-center text-xs text-slate-500">
          No upcoming exam schedules have been published yet.
        </div>
      ) : (
        <div className="bg-white border border-[var(--rule)] rounded-xl overflow-x-auto shadow-2xs">
          <table className="min-w-full text-xs">
            <thead className="bg-slate-50 border-b border-[var(--rule)] text-slate-600 uppercase text-[10px] font-bold">
              <tr>
                <th className="px-4 py-3 text-left">Date</th>
                <th className="px-4 py-3 text-left">Time</th>
                <th className="px-4 py-3 text-left">Year</th>
                <th className="px-4 py-3 text-left">Exam Type</th>
                <th className="px-4 py-3 text-left">Subject</th>
                <th className="px-4 py-3 text-left">Schedule / Notes</th>
                {canManageExamPlan && <th className="px-4 py-3 text-left">Status &amp; Actions</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filteredSchedules.map((s) => (
                <tr key={s.id} className="hover:bg-slate-50/70">
                  <td className="px-4 py-3 font-mono font-semibold text-slate-900 whitespace-nowrap">
                    {String(s.exam_date).slice(0, 10)}
                  </td>
                  <td className="px-4 py-3 font-mono text-slate-700 whitespace-nowrap">
                    {s.start_time} – {s.end_time}
                  </td>
                  <td className="px-4 py-3">
                    <span className="px-2 py-0.5 rounded border bg-blue-50 text-[var(--navy)] border-blue-200 text-[10px] font-bold">
                      {s.year_group}{s.semester ? ` · Sem ${s.semester}` : ''}
                    </span>
                  </td>
                  <td className="px-4 py-3 font-semibold text-slate-700">{getExamTypeLabel(s.exam_type)}</td>
                  <td className="px-4 py-3">
                    <div className="font-semibold text-slate-900">{s.subject_name}</div>
                    {s.subject_code && <div className="text-[10px] font-mono text-slate-500">{s.subject_code}</div>}
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-medium text-slate-800">{s.title}</div>
                    {s.notes && <div className="text-[11px] text-slate-500 mt-0.5">{s.notes}</div>}
                  </td>
                  {canManageExamPlan && (
                    <td className="px-4 py-3">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`px-2 py-0.5 rounded border text-[10px] font-bold ${
                            s.status === 'PUBLISHED'
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                              : 'bg-amber-50 text-amber-800 border-amber-200'
                          }`}
                        >
                          {s.status}
                        </span>
                        <button
                          type="button"
                          onClick={() => handlePlanFromSchedule(s)}
                          className="px-2 py-1 text-[10px] font-semibold bg-[var(--navy)] text-white hover:bg-[#2a3d7a] rounded"
                        >
                          Plan Seating →
                        </button>
                        <button
                          type="button"
                          onClick={() => handleToggleScheduleStatus(s)}
                          className="px-2 py-1 text-[10px] font-semibold border border-slate-200 bg-white hover:bg-slate-50 rounded text-slate-700"
                        >
                          {s.status === 'PUBLISHED' ? 'Unpublish' : 'Publish'}
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDeleteSchedule(s)}
                          className="px-2 py-1 text-[10px] font-semibold border border-red-200 text-red-700 bg-white hover:bg-red-50 rounded"
                        >
                          Delete
                        </button>
                      </div>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );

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

  // ─── STUDENT VIEW ──────────────────────────────────────────────────────────
  if (!isStaff) {
    return (
      <div className="p-6 lg:p-8 max-w-5xl mx-auto space-y-6">
        <div className="pb-5 border-b border-[var(--rule)] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h1 className="font-serif text-2xl sm:text-3xl font-bold text-[var(--navy)]">Upcoming Examinations</h1>
            <p className="text-xs sm:text-sm text-slate-600 mt-1">
              View upcoming exam schedules and your published classroom and seat assignments.
            </p>
          </div>
        </div>

        <div className="flex gap-2 border-b border-[var(--rule)] pb-2">
          <button
            type="button"
            onClick={() => setMainSection('schedules')}
            className={`px-4 py-2 text-xs font-semibold rounded-lg ${
              mainSection === 'schedules' ? 'bg-[var(--navy)] text-white' : 'bg-white border border-[var(--rule)] text-slate-700'
            }`}
          >
            Upcoming Exam Schedule ({schedules.length})
          </button>
          <button
            type="button"
            onClick={() => setMainSection('plans')}
            className={`px-4 py-2 text-xs font-semibold rounded-lg ${
              mainSection === 'plans' ? 'bg-[var(--navy)] text-white' : 'bg-white border border-[var(--rule)] text-slate-700'
            }`}
          >
            My Exam Seating ({plans.length})
          </button>
        </div>

        {mainSection === 'schedules' ? (
          renderUpcomingScheduleSection()
        ) : loading ? (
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
                    {getExamTypeLabel(p.exam_type)}
                  </span>
                  <span className="text-xs font-mono text-slate-500">
                    {String(p.exam_date).slice(0, 10)} · {p.start_time}–{p.end_time}
                  </span>
                </div>
                <h3 className="font-bold text-base text-slate-900">{p.title}</h3>
                {p.my_seat ? (
                  <div className="p-3.5 rounded-lg bg-emerald-50 border border-emerald-200 space-y-1">
                    <div className="text-xs font-bold text-emerald-900">
                      Room {p.my_seat.room_no} · Seat {p.my_seat.seat_number || (/^\d+$/.test(String(p.my_seat.seat_label || '').trim()) ? p.my_seat.seat_label : '—')}
                    </div>
                    <div className="text-[11px] text-emerald-800">
                      Roll No: {p.my_seat.roll_no} · Year: {getYearGroup(p.my_seat.division, p.my_seat.semester)}
                    </div>
                  </div>
                ) : (
                  <p className="text-xs text-slate-500">Your year is not included in this exam plan.</p>
                )}
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  // ─── REGULAR TEACHER VIEW (Assigned Invigilation Duties Only) ──────────────
  if (isRegularTeacher) {
    const selectedPlanObj = plans.find((p) => p.id === selectedPlanId) || planDetail?.plan;
    const myDuty = planDetail?.my_duty || selectedPlanObj?.my_duty;

    return (
      <div className="p-6 lg:p-8 max-w-6xl mx-auto space-y-6">
        <div className="pb-5 border-b border-[var(--rule)]">
          <h1 className="font-serif text-2xl sm:text-3xl font-bold text-[var(--navy)] tracking-tight">
            My Exam Invigilation Duties
          </h1>
          <p className="text-xs sm:text-sm text-slate-600 mt-1">
            View the examination classroom/lab, date, timing, and student seating roster assigned to you, or check upcoming exam schedules.
          </p>
        </div>

        <div className="flex gap-2 border-b border-[var(--rule)] pb-2">
          <button
            type="button"
            onClick={() => setMainSection('plans')}
            className={`px-4 py-2 text-xs font-semibold rounded-lg ${
              mainSection === 'plans' ? 'bg-[var(--navy)] text-white' : 'bg-white border border-[var(--rule)] text-slate-700'
            }`}
          >
            My Invigilation Duties ({plans.length})
          </button>
          <button
            type="button"
            onClick={() => setMainSection('schedules')}
            className={`px-4 py-2 text-xs font-semibold rounded-lg ${
              mainSection === 'schedules' ? 'bg-[var(--navy)] text-white' : 'bg-white border border-[var(--rule)] text-slate-700'
            }`}
          >
            Upcoming Exam Schedule ({schedules.length})
          </button>
        </div>

        {mainSection === 'schedules' ? (
          renderUpcomingScheduleSection()
        ) : loading ? (
          <div className="bg-white border border-[var(--rule)] rounded-xl p-10 text-center text-xs text-slate-500">
            Loading your invigilation schedule…
          </div>
        ) : plans.length === 0 ? (
          <div className="bg-white border border-[var(--rule)] rounded-xl p-10 text-center space-y-2">
            <p className="text-sm font-semibold text-slate-800">No Exam Invigilation Duties Assigned Yet</p>
            <p className="text-xs text-slate-500">
              Once the Exam Coordinator assigns you to an examination classroom or lab, your room and timings will appear here.
            </p>
          </div>
        ) : (
          <div className="space-y-6">
            {/* Assigned Duties Cards */}
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
              {plans.map((p) => {
                const duty = p.my_duty || {};
                const isSelected = p.id === selectedPlanId;
                return (
                  <button
                    key={p.id}
                    type="button"
                    onClick={() => {
                      setSelectedPlanId(p.id);
                      loadPlanDetail(p.id);
                    }}
                    className={`text-left rounded-xl p-4 border transition-all space-y-2 shadow-2xs ${
                      isSelected
                        ? 'bg-blue-50/70 border-[var(--navy)] ring-1 ring-[var(--navy)]'
                        : 'bg-white border-[var(--rule)] hover:border-blue-300'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-sm font-bold text-[var(--navy)]">
                        {duty.room_name || `Room ${duty.room_no || '—'}`}
                      </span>
                      <span className="text-[10px] font-bold px-2 py-0.5 rounded bg-white border border-blue-200 text-[var(--navy)]">
                        {getExamTypeLabel(p.exam_type)}
                      </span>
                    </div>
                    <h3 className="font-bold text-sm text-slate-900">{p.title}</h3>
                    <div className="text-xs font-mono font-semibold text-slate-700">
                      {String(p.exam_date).slice(0, 10)} · {p.start_time} – {p.end_time}
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-1 pt-2 border-t border-slate-200/80 text-[11px]">
                      <span className="text-slate-600">
                        {duty.room_years?.length > 0 ? `Year: ${duty.room_years.join(', ')}` : 'Assigned Hall'} ({duty.room_student_count || 0} students)
                      </span>
                      <span className="px-2 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200 font-bold text-[10px]">
                        {String(duty.duty_role || 'INVIGILATOR').replace('_', ' ')}
                      </span>
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Detailed Duty Banner & Assigned Room Seating */}
            {planDetail?.plan && myDuty && (
              <div className="bg-white border border-[var(--rule)] rounded-xl p-5 shadow-2xs space-y-4">
                <div className="p-4 rounded-lg bg-emerald-50/70 border border-emerald-200 flex flex-wrap items-center justify-between gap-4">
                  <div className="space-y-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[10px] font-extrabold uppercase tracking-wider px-2 py-0.5 rounded bg-emerald-800 text-white">
                        Assigned Room: {myDuty.room_no}
                      </span>
                      {myDuty.room_name && (
                        <span className="text-xs font-semibold text-emerald-950">{myDuty.room_name}</span>
                      )}
                      {myDuty.room_location && (
                        <span className="text-xs text-emerald-800">· {myDuty.room_location}</span>
                      )}
                    </div>
                    <h2 className="font-serif text-lg font-bold text-slate-900">{planDetail.plan.title}</h2>
                    <p className="text-xs text-slate-700 font-mono">
                      Date: <strong>{String(planDetail.plan.exam_date).slice(0, 10)}</strong> · Time: <strong>{planDetail.plan.start_time} – {planDetail.plan.end_time}</strong> · Role: <strong>{String(myDuty.duty_role || 'INVIGILATOR').replace('_', ' ')}</strong>
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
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
                      Print Duty Sheet
                    </button>
                  </div>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-2 text-[11px]">
                    <span className="font-semibold text-slate-600">
                      Students in Room {activeRoom} ({activeRoomSeats.length}):
                    </span>
                    {Object.entries(cohortColorMap).map(([divName, cls]) => (
                      <span key={divName} className={`px-2 py-0.5 rounded border font-semibold ${cls}`}>
                        {divName}
                      </span>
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

                <div className="overflow-x-auto border border-slate-200 rounded-lg">
                  <table className="min-w-full text-xs">
                    <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase text-[10px] font-bold">
                      <tr>
                        <th className="px-4 py-2.5 text-left">Seat No</th>
                        <th className="px-4 py-2.5 text-left">Roll No</th>
                        <th className="px-4 py-2.5 text-left">PRN</th>
                        <th className="px-4 py-2.5 text-left">Student Name</th>
                        <th className="px-4 py-2.5 text-left">Year</th>
                        <th className="px-4 py-2.5 text-left">Semester</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {activeRoomSeats.length === 0 ? (
                        <tr>
                          <td colSpan={6} className="px-4 py-8 text-center text-slate-400">
                            No students seated in Room {activeRoom}.
                          </td>
                        </tr>
                      ) : (
                        activeRoomSeats.map((seat) => (
                          <tr key={seat.id} className="hover:bg-slate-50/70">
                            <td className="px-4 py-2.5 font-mono font-bold text-[var(--navy)]">{seatNumberById[seat.id] || seat.seat_label}</td>
                            <td className="px-4 py-2.5 font-mono font-semibold text-slate-900">{seat.roll_no}</td>
                            <td className="px-4 py-2.5 font-mono text-slate-500">{seat.enrollment_no || '—'}</td>
                            <td className="px-4 py-2.5 font-medium text-slate-900">{seat.student_name}</td>
                            <td className="px-4 py-2.5">
                              <span className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${cohortColorMap[getYearGroup(seat.division, seat.semester)] || 'bg-slate-50 border-slate-200 text-slate-700'}`}>
                                {getYearGroup(seat.division, seat.semester)}
                              </span>
                            </td>
                            <td className="px-4 py-2.5 font-mono text-slate-600">Sem {seat.semester}</td>
                          </tr>
                        ))
                      )}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    );
  }

  // ─── EXAM COORDINATOR / HOD VIEW ───────────────────────────────────────────
  const summary = planDetail?.plan?.summary || {};
  const clashedSkipped = summary.clashed_faculty_skipped || [];

  return (
    <div className="p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
      {/* Header */}
      <div className="pb-5 border-b border-[var(--rule)] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2 mb-1">
            <span className="text-[10px] font-extrabold uppercase tracking-wider px-2.5 py-0.5 rounded bg-emerald-50 text-emerald-800 border border-emerald-200">
              {user?.role === 'hod' ? 'HOD Oversight' : 'Exam Plan Coordinator'}
            </span>
          </div>
          <h1 className="font-serif text-2xl sm:text-3xl font-bold text-[var(--navy)] tracking-tight">
            Automated Invigilation &amp; Exam Seating Planner
          </h1>
          <p className="text-xs sm:text-sm text-slate-600 mt-1">
            Keep SE, TE, and BE exams separate (no divisions), default 1 bench per student, and select invigilators from free teachers.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <button
            type="button"
            onClick={() => {
              setMainSection('schedules');
              setShowScheduleBuilder(true);
            }}
            className="h-9 px-3.5 text-xs font-semibold border border-[var(--navy)] text-[var(--navy)] bg-white hover:bg-blue-50 rounded-lg transition-colors"
          >
            + Upcoming Exam Schedule
          </button>
          <button
            type="button"
            onClick={() => {
              setMainSection('plans');
              setShowBuilder((v) => !v);
            }}
            className="h-9 px-4 text-xs font-semibold bg-[var(--navy)] text-white hover:bg-[#2a3d7a] rounded-lg transition-colors shadow-xs"
          >
            {mainSection === 'plans' && showBuilder ? 'Close Generator' : '+ Create Exam Plan'}
          </button>
        </div>
      </div>

      {/* Main Section Tabs */}
      <div className="flex gap-2 border-b border-[var(--rule)] pb-2">
        <button
          type="button"
          onClick={() => setMainSection('plans')}
          className={`px-4 py-2 text-xs font-semibold rounded-lg ${
            mainSection === 'plans' ? 'bg-[var(--navy)] text-white' : 'bg-white border border-[var(--rule)] text-slate-700'
          }`}
        >
          Seating &amp; Invigilation Plans ({plans.length})
        </button>
        <button
          type="button"
          onClick={() => setMainSection('schedules')}
          className={`px-4 py-2 text-xs font-semibold rounded-lg ${
            mainSection === 'schedules' ? 'bg-[var(--navy)] text-white' : 'bg-white border border-[var(--rule)] text-slate-700'
          }`}
        >
          Upcoming Exam Schedule ({schedules.length})
        </button>
      </div>

      {mainSection === 'schedules' && renderUpcomingScheduleSection()}

      {/* Generator Wizard */}
      {mainSection === 'plans' && showBuilder && (
        <form onSubmit={handleGenerate} className="bg-white border border-[var(--rule)] rounded-xl p-5 shadow-2xs space-y-5">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <h2 className="text-sm font-bold text-[var(--navy)]">Configure Exam Plan &amp; Auto-Generate</h2>
            <span className="text-xs text-slate-500">
              Selected: <strong>{totalSelectedStudents}</strong> students · Room Capacity: <strong className={totalConfiguredCapacity >= totalSelectedStudents ? 'text-emerald-700' : 'text-red-600'}>{totalConfiguredCapacity}</strong> seats
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
            <div className="sm:col-span-2">
              <label className="block text-[11px] font-bold uppercase text-slate-500 mb-1">Exam Title / Exam Type *</label>
              <select
                value={form.exam_type}
                onChange={(e) => handleExamTypeChange(e.target.value)}
                className={CTRL_CLS}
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
                className={CTRL_CLS}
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
                  className={CTRL_CLS}
                />
              </div>
              <div>
                <label className="block text-[11px] font-bold uppercase text-slate-500 mb-1">End</label>
                <input
                  type="time"
                  required
                  value={form.end_time}
                  onChange={(e) => setForm((f) => ({ ...f, end_time: e.target.value }))}
                  className={CTRL_CLS}
                />
              </div>
            </div>
          </div>

          {/* Year Selector (Separate: SE, TE, or BE — no divisions) */}
          <div className="space-y-2">
            <label className="block text-[11px] font-bold uppercase text-slate-500">
              1. Select Year (TE &amp; SE Kept Separate — No Divisions)
            </label>
            <div className="flex flex-wrap gap-2">
              {yearOptions.map((yg) => {
                const active = selectedYear === yg.year;
                return (
                  <button
                    key={yg.year}
                    type="button"
                    onClick={() => handleYearChange(yg.year)}
                    className={`px-4 py-2 rounded-lg border text-xs font-bold transition-colors ${
                      active
                        ? 'bg-[var(--navy)] text-white border-[var(--navy)]'
                        : 'bg-white text-slate-700 border-slate-300 hover:bg-slate-50'
                    }`}
                  >
                    {yg.label} <span className="opacity-80 font-mono">({yg.student_count} students)</span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Rooms Configurator (Fetched from Room & Lab Bookings) */}
          <div>
            <label className="block text-[11px] font-bold uppercase text-slate-500 mb-2">
              {form.exam_type === 'PRACTICAL'
                ? '2. Select Practical Exam Labs (from Room & Lab Bookings) & Bench Layout'
                : '2. Select Examination Classrooms (from Room & Lab Bookings) & Bench Layout'}
            </label>
            <div className="flex flex-wrap gap-2 mb-3">
              {availableRooms.map((r) => {
                const active = form.rooms.some((rm) => rm.room_no === r.code);
                const availInfo = roomAvailabilityMap[r.code];
                const isBooked = availInfo?.availability_status === 'BOOKED';
                const conflictTitle = availInfo?.booking_conflicts?.[0]?.title;
                return (
                  <button
                    key={r.id}
                    type="button"
                    disabled={isBooked}
                    title={isBooked ? `Booked in Room & Lab Bookings: ${conflictTitle || 'Unavailable'}` : `${r.name} (${r.location || ''})`}
                    onClick={() => toggleRoom(r.code)}
                    className={`px-3 py-1.5 rounded-lg border text-xs font-semibold transition-colors ${
                      isBooked
                        ? 'bg-red-50 text-red-700 border-red-200 cursor-not-allowed opacity-75'
                        : active
                        ? 'bg-emerald-700 text-white border-emerald-700'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    {r.code} · {r.name || r.category.replace('_', ' ')}
                    {isBooked ? ' (Booked)' : ''}
                  </button>
                );
              })}
            </div>

            {form.rooms.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                {form.rooms.map((rm) => (
                  <div key={rm.room_no} className="min-w-0 p-3 rounded-lg border border-slate-200 bg-slate-50/70 space-y-2">
                    <div className="flex items-center justify-between text-xs font-bold text-slate-800">
                      <span>Room {rm.room_no}</span>
                      <span className="text-emerald-700 font-mono">
                        {rm.rows * rm.cols * rm.seats_per_bench} seats
                      </span>
                    </div>
                    <div className="grid grid-cols-3 gap-2 text-[11px]">
                      <div className="min-w-0">
                        <span className="text-slate-500 block mb-1">Rows</span>
                        <input
                          type="number"
                          min={1}
                          max={20}
                          value={rm.rows}
                          onChange={(e) => updateRoomConfig(rm.room_no, 'rows', e.target.value)}
                          className={CTRL_CLS}
                        />
                      </div>
                      <div className="min-w-0">
                        <span className="text-slate-500 block mb-1">Cols</span>
                        <input
                          type="number"
                          min={1}
                          max={15}
                          value={rm.cols}
                          onChange={(e) => updateRoomConfig(rm.room_no, 'cols', e.target.value)}
                          className={CTRL_CLS}
                        />
                      </div>
                      <div className="min-w-0">
                        <span className="text-slate-500 block mb-1">Seats / Bench</span>
                        <select
                          value={Number(rm.seats_per_bench) || 1}
                          onChange={(e) => updateRoomConfig(rm.room_no, 'seats_per_bench', e.target.value)}
                          className={CTRL_CLS}
                        >
                          <option value={1}>1 (1 / bench)</option>
                          <option value={2}>2 (Alt)</option>
                        </select>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Step 3: Select Invigilators from Free Teachers */}
          {form.rooms.length > 0 && (
            <div className="space-y-3 pt-3 border-t border-slate-100">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <label className="block text-[11px] font-bold uppercase text-slate-500">
                    3. Select Invigilators from Free Teachers
                  </label>
                  <p className="text-[11px] text-slate-500 mt-0.5">
                    {loadingFree ? (
                      'Checking timetable & exam availability…'
                    ) : (
                      <>
                        <strong className="text-emerald-700">{freeMeta.free_faculty.length} Free</strong> teachers available for{' '}
                        {form.exam_date} ({form.start_time}–{form.end_time}) ·{' '}
                        <strong className="text-amber-700">{freeMeta.busy_faculty.length} Busy</strong>
                      </>
                    )}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={handleAutoFillFreeTeachers}
                    disabled={loadingFree || freeMeta.free_faculty.length === 0}
                    className="h-8 px-3 text-[11px] font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200 hover:bg-emerald-100 rounded-lg disabled:opacity-50"
                  >
                    Auto-Fill Free Teachers
                  </button>
                  {freeMeta.busy_faculty.length > 0 && (
                    <button
                      type="button"
                      onClick={() => setShowBusyDrawer((v) => !v)}
                      className="h-8 px-3 text-[11px] font-semibold bg-amber-50 text-amber-900 border border-amber-200 hover:bg-amber-100 rounded-lg"
                    >
                      {showBusyDrawer ? 'Hide Busy Teachers' : `View Busy (${freeMeta.busy_faculty.length})`}
                    </button>
                  )}
                </div>
              </div>

              <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                {form.rooms.map((rm) => {
                  const perRoom = Math.max(1, Number(form.invigilators_per_room) || 1);
                  return (
                    <div key={rm.room_no} className="min-w-0 p-3.5 rounded-lg border border-slate-200 bg-slate-50/50 space-y-2">
                      <div className="text-xs font-bold text-[var(--navy)]">Room {rm.room_no} Invigilator</div>
                      {Array.from({ length: perRoom }).map((_, slotIdx) => {
                        const slotKey = `${rm.room_no}__${slotIdx}`;
                        const currentVal = manualAssignments[slotKey] || '';
                        const takenElsewhere = new Set(
                          Object.entries(manualAssignments)
                            .filter(([k, v]) => k !== slotKey && v)
                            .map(([, v]) => String(v))
                        );
                        return (
                          <div key={slotKey} className="min-w-0 space-y-1">
                            {perRoom > 1 && (
                              <span className="text-[10px] font-semibold uppercase text-slate-500">
                                {slotIdx === 0 ? 'Chief Invigilator' : `Invigilator ${slotIdx + 1}`}
                              </span>
                            )}
                            <select
                              value={currentVal}
                              onChange={(e) =>
                                setManualAssignments((prev) => ({
                                  ...prev,
                                  [slotKey]: e.target.value,
                                }))
                              }
                              className={CTRL_CLS}
                            >
                              <option value="">Auto-assign remaining free teacher</option>
                              {freeMeta.free_faculty.map((f) => {
                                const fidStr = String(f.id);
                                const isTaken = takenElsewhere.has(fidStr);
                                return (
                                  <option key={f.id} value={fidStr} disabled={isTaken}>
                                    {f.name} ({f.employee_id}) · Prior: {f.historical_duty_count}
                                    {isTaken ? ' [Selected]' : ''}
                                  </option>
                                );
                              })}
                            </select>
                          </div>
                        );
                      })}
                    </div>
                  );
                })}
              </div>

              {showBusyDrawer && freeMeta.busy_faculty.length > 0 && (
                <div className="p-3 rounded-lg bg-amber-50/70 border border-amber-200 space-y-2">
                  <div className="text-[11px] font-bold text-amber-950">
                    Busy Teachers Excluded from Dropdown ({freeMeta.busy_faculty.length})
                  </div>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px]">
                    {freeMeta.busy_faculty.map((bf) => (
                      <div key={bf.faculty_id} className="p-2 rounded bg-white border border-amber-200 text-amber-950">
                        <strong>{bf.name}</strong> ({bf.employee_id}) —{' '}
                        {[
                          ...(bf.clashes || []).map(
                            (c) => `Lecture: ${c.division} ${c.subject_label} (${c.start_time}–${c.end_time})`
                          ),
                          ...(bf.exam_clashes || []).map(
                            (e) => `Exam Duty: Room ${e.room_no} (${e.start_time}–${e.end_time})`
                          ),
                        ].join('; ')}
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-3 pt-3 border-t border-slate-100">
            <div className="flex flex-wrap items-center gap-4 text-xs">
              <label className="flex items-center gap-2">
                <span className="font-semibold text-slate-700 shrink-0">Invigilators / Room:</span>
                <select
                  value={form.invigilators_per_room}
                  onChange={(e) => setForm((f) => ({ ...f, invigilators_per_room: Number(e.target.value) }))}
                  className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:outline-none focus:border-[var(--navy)]"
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

      {/* Existing Plans Selector (Separate Year Filter) */}
      {mainSection === 'plans' && plans.length > 0 && (
        <div className="bg-white border border-[var(--rule)] rounded-xl p-4 shadow-2xs flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1 mr-1">
              {['ALL', 'SE', 'TE', 'BE'].map((yr) => (
                <button
                  key={yr}
                  type="button"
                  onClick={() => {
                    setPlanYearFilter(yr);
                    const matching = yr === 'ALL'
                      ? plans
                      : plans.filter((p) => (p.divisions || []).some((d) => getYearGroup(d, null) === yr));
                    if (matching.length > 0 && !matching.some((m) => m.id === selectedPlanId)) {
                      setSelectedPlanId(matching[0].id);
                      loadPlanDetail(matching[0].id);
                    }
                  }}
                  className={`px-2.5 py-1 rounded-md text-[11px] font-bold border ${
                    planYearFilter === yr
                      ? 'bg-[var(--navy)] text-white border-[var(--navy)]'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {yr === 'ALL' ? 'All Years' : yr}
                </button>
              ))}
            </div>
            <span className="text-xs font-bold uppercase text-slate-500">Exam Plan:</span>
            <select
              value={selectedPlanId || ''}
              onChange={(e) => {
                const id = Number(e.target.value);
                setSelectedPlanId(id);
                loadPlanDetail(id);
              }}
              className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-900 min-w-[260px] max-w-full focus:outline-none focus:border-[var(--navy)]"
            >
              {filteredPlans.length === 0 ? (
                <option value="">No plans for {planYearFilter}</option>
              ) : (
                filteredPlans.map((p) => (
                  <option key={p.id} value={p.id}>
                    [{p.status}] {p.title} ({String(p.exam_date).slice(0, 10)} · {p.start_time}–{p.end_time})
                  </option>
                ))
              )}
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
      {mainSection === 'plans' && planDetail?.plan && (
        <div className="space-y-5">
          {Object.keys(cohortColorMap).length > 1 && (
            <div className="p-3 rounded-lg bg-amber-50 border border-amber-300 text-xs text-amber-950 font-medium">
              Note: This is an older demo plan mixing {Object.keys(cohortColorMap).join(' & ')} from before year separation was enabled. New plans keep TE, SE, and BE strictly in separate rooms (you can delete this old plan using the Delete button above).
            </div>
          )}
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

              {/* Assigned Invigilator(s) for Active Room */}
              {(() => {
                const roomDuties = (planDetail.invigilation_duties || []).filter((d) => d.room_no === activeRoom);
                return roomDuties.length > 0 ? (
                  <div className="flex flex-wrap items-center gap-2 p-2.5 rounded-lg bg-blue-50/70 border border-blue-200 text-xs">
                    <span className="font-bold text-[var(--navy)]">Room {activeRoom} Invigilator:</span>
                    {roomDuties.map((d) => (
                      <span
                        key={d.id || d.faculty_id}
                        className="px-2.5 py-0.5 rounded bg-white border border-blue-200 font-semibold text-slate-900"
                      >
                        {d.faculty_name} ({d.employee_id}) · {String(d.duty_role || 'INVIGILATOR').replace('_', ' ')}
                      </span>
                    ))}
                  </div>
                ) : null;
              })()}

              {/* Year Badge */}
              <div className="flex flex-wrap items-center gap-2 text-[11px]">
                <span className="font-semibold text-slate-500">Year:</span>
                {Object.entries(cohortColorMap).map(([yrName, cls]) => (
                  <span key={yrName} className={`px-2 py-0.5 rounded border font-semibold ${cls}`}>
                    {yrName}
                  </span>
                ))}
              </div>

              {/* Seating Table */}
              <div className="overflow-x-auto border border-slate-200 rounded-lg">
                <table className="min-w-full text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 uppercase text-[10px] font-bold">
                    <tr>
                      <th className="px-4 py-2.5 text-left">Seat No</th>
                      <th className="px-4 py-2.5 text-left">Roll No</th>
                      <th className="px-4 py-2.5 text-left">PRN</th>
                      <th className="px-4 py-2.5 text-left">Student Name</th>
                      <th className="px-4 py-2.5 text-left">Year</th>
                      <th className="px-4 py-2.5 text-left">Semester</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {activeRoomSeats.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="px-4 py-8 text-center text-slate-400">
                          No students matched in Room {activeRoom}.
                        </td>
                      </tr>
                    ) : (
                      activeRoomSeats.map((seat) => (
                        <tr key={seat.id} className="hover:bg-slate-50/70">
                          <td className="px-4 py-2.5 font-mono font-bold text-[var(--navy)]">{seatNumberById[seat.id] || seat.seat_label}</td>
                          <td className="px-4 py-2.5 font-mono font-semibold text-slate-900">{seat.roll_no}</td>
                          <td className="px-4 py-2.5 font-mono text-slate-500">{seat.enrollment_no || '—'}</td>
                          <td className="px-4 py-2.5 font-medium text-slate-900">{seat.student_name}</td>
                          <td className="px-4 py-2.5">
                            <span className={`px-2 py-0.5 rounded border text-[10px] font-semibold ${cohortColorMap[getYearGroup(seat.division, seat.semester)] || 'bg-slate-50 border-slate-200 text-slate-700'}`}>
                              {getYearGroup(seat.division, seat.semester)}
                            </span>
                          </td>
                          <td className="px-4 py-2.5 font-mono text-slate-600">Sem {seat.semester}</td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          ) : (
            <div className="space-y-4">
              {/* Coordinator Action Bar for Invigilation Roster */}
              <div className="bg-white border border-[var(--rule)] rounded-xl p-4 shadow-2xs flex flex-wrap items-center justify-between gap-3">
                <div>
                  <h3 className="text-xs font-bold text-[var(--navy)]">Room Invigilation Assignments</h3>
                  <p className="text-[11px] text-slate-500">
                    {editingRoster
                      ? `${rosterFreeMeta.free_faculty.length} free teacher(s) available for ${String(planDetail.plan.exam_date).slice(0, 10)} (${planDetail.plan.start_time}–${planDetail.plan.end_time}).`
                      : 'Assigned teachers can immediately view their room & timing in their login.'}
                  </p>
                </div>
                {!editingRoster ? (
                  <button
                    type="button"
                    onClick={handleStartEditRoster}
                    className="h-8 px-3 text-xs font-semibold bg-[var(--navy)] text-white hover:bg-[#2a3d7a] rounded-lg"
                  >
                    Change / Assign from Free Teachers
                  </button>
                ) : (
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setEditingRoster(false)}
                      className="h-8 px-3 text-xs font-semibold border border-slate-200 bg-white hover:bg-slate-50 rounded-lg text-slate-700"
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      disabled={savingRoster}
                      onClick={handleSaveRoster}
                      className="h-8 px-4 text-xs font-semibold bg-emerald-700 text-white hover:bg-emerald-800 rounded-lg disabled:opacity-50"
                    >
                      {savingRoster ? 'Saving…' : 'Save Invigilators'}
                    </button>
                  </div>
                )}
              </div>

              {editingRoster ? (
                <div className="bg-white border border-[var(--rule)] rounded-xl p-4 shadow-2xs space-y-3">
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    {rosterEdits.map((row, idx) => {
                      const takenElsewhere = new Set(
                        rosterEdits
                          .filter((_, i) => i !== idx)
                          .map((r) => String(r.faculty_id))
                          .filter(Boolean)
                      );
                      return (
                        <div key={`${row.room_no}-${idx}`} className="min-w-0 p-3.5 rounded-lg border border-slate-200 bg-slate-50/70 space-y-2">
                          <div className="flex items-center justify-between gap-2 text-xs font-bold text-[var(--navy)]">
                            <span className="shrink-0">Room {row.room_no}</span>
                            <select
                              value={row.duty_role}
                              onChange={(e) =>
                                setRosterEdits((prev) =>
                                  prev.map((item, i) => (i === idx ? { ...item, duty_role: e.target.value } : item))
                                )
                              }
                              className="rounded border border-slate-300 bg-white px-2 py-1 text-[11px] font-semibold text-slate-800 focus:outline-none focus:border-[var(--navy)]"
                            >
                              <option value="INVIGILATOR">INVIGILATOR</option>
                              <option value="CHIEF_INVIGILATOR">CHIEF INVIGILATOR</option>
                            </select>
                          </div>
                          <select
                            value={row.faculty_id}
                            onChange={(e) =>
                              setRosterEdits((prev) =>
                                prev.map((item, i) => (i === idx ? { ...item, faculty_id: e.target.value } : item))
                              )
                            }
                            className={CTRL_CLS}
                          >
                            <option value="">Select free teacher…</option>
                            {rosterFreeMeta.free_faculty.map((f) => {
                              const fidStr = String(f.id);
                              const isTaken = takenElsewhere.has(fidStr);
                              return (
                                <option key={f.id} value={fidStr} disabled={isTaken}>
                                  {f.name} ({f.employee_id}) · Prior: {f.historical_duty_count}
                                  {isTaken ? ' [Assigned]' : ''}
                                </option>
                              );
                            })}
                          </select>
                        </div>
                      );
                    })}
                  </div>
                </div>
              ) : (
                <div className="bg-white border border-[var(--rule)] rounded-xl overflow-x-auto shadow-2xs">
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
              )}

              {clashedSkipped.length > 0 && (
                <div className="bg-white border border-[var(--rule)] rounded-xl p-4 shadow-2xs space-y-2">
                  <h4 className="text-xs font-bold text-slate-800">
                    Faculty Automatically Excluded Due to Clashes ({clashedSkipped.length})
                  </h4>
                  <div className="grid grid-cols-1 md:grid-cols-2 gap-2 text-[11px]">
                    {clashedSkipped.map((cf) => (
                      <div key={cf.faculty_id} className="p-2.5 rounded border border-amber-200 bg-amber-50/60 text-amber-950">
                        <strong>{cf.name}</strong> ({cf.employee_id}) —{' '}
                        {[
                          ...(cf.clashes || []).map((c) => `Teaching ${c.division} ${c.subject_label} (${c.start_time}–${c.end_time})`),
                          ...(cf.exam_clashes || []).map((e) => `Exam Duty Room ${e.room_no} (${e.start_time}–${e.end_time})`),
                        ].join(', ')}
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
