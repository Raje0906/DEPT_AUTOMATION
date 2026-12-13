import React, { useState, useEffect, useCallback, useMemo } from 'react';
import api from '../../api/axios';
import { useAuth } from '../../contexts/AuthContext';
import toast from 'react-hot-toast';

const CATEGORIES = [
  { key: 'ALL', label: 'All Rooms & Halls' },
  { key: 'CLASSROOM', label: 'Classrooms' },
  { key: 'LAB', label: 'Computer Labs' },
  { key: 'SEMINAR_HALL', label: 'Seminar Halls' },
];

const PURPOSES_BY_CATEGORY = {
  CLASSROOM: [
    { key: 'EXTRA_LECTURE', label: 'Extra Lecture' },
    { key: 'EXAM', label: 'Theory Examination' },
    { key: 'WORKSHOP', label: 'Workshop / Seminar' },
    { key: 'MEETING', label: 'Department Meeting' },
  ],
  LAB: [
    { key: 'PROJECT_LAB', label: 'Project Lab Session' },
    { key: 'EXAM', label: 'Practical Exam' },
    { key: 'EXTRA_LECTURE', label: 'Extra Practical / Lab' },
    { key: 'WORKSHOP', label: 'Hands-on Workshop' },
  ],
  SEMINAR_HALL: [
    { key: 'CLUB_EVENT', label: 'Club Event' },
    { key: 'WORKSHOP', label: 'Workshop / Seminar Event' },
    { key: 'MEETING', label: 'Department Event / Meeting' },
  ],
};

function getPurposesForResource(resource) {
  return PURPOSES_BY_CATEGORY[resource?.category] || PURPOSES_BY_CATEGORY.CLASSROOM;
}

const CATEGORY_BADGE = {
  CLASSROOM: 'bg-blue-50 text-blue-800 border-blue-200',
  LAB: 'bg-indigo-50 text-indigo-800 border-indigo-200',
  SEMINAR_HALL: 'bg-purple-50 text-purple-800 border-purple-200',
};

const STATUS_BADGE = {
  CONFIRMED: 'bg-emerald-50 text-emerald-800 border-emerald-200',
  PENDING: 'bg-amber-50 text-amber-800 border-amber-200',
  CANCELLED: 'bg-slate-100 text-slate-500 border-slate-200',
};

function getTodayIso() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export default function ResourceBookingCalendar() {
  const { user } = useAuth();
  const isStaff = user?.role === 'hod' || user?.role === 'faculty';
  const isHod = user?.role === 'hod';

  const [selectedDate, setSelectedDate] = useState(getTodayIso);
  const [startTime, setStartTime] = useState('14:15');
  const [endTime, setEndTime] = useState('16:15');
  const [categoryFilter, setCategoryFilter] = useState('ALL');

  const [availability, setAvailability] = useState([]);
  const [bookings, setBookings] = useState([]);
  const [timetableSlots, setTimetableSlots] = useState([]);
  const [clubs, setClubs] = useState([]);
  const [divisions, setDivisions] = useState([]);
  const [loading, setLoading] = useState(true);

  // Booking modal
  const [showBookingModal, setShowBookingModal] = useState(false);
  const [bookingError, setBookingError] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [form, setForm] = useState({
    resource_id: '',
    title: '',
    purpose_type: isStaff ? 'EXTRA_LECTURE' : 'CLUB_EVENT',
    booking_date: getTodayIso(),
    start_time: '14:15',
    end_time: '16:15',
    division: '',
    club_id: '',
    notes: '',
    override_timetable: false,
  });

  // Resource creation modal (staff)
  const [showResourceModal, setShowResourceModal] = useState(false);
  const [resForm, setResForm] = useState({
    name: '',
    code: '',
    category: 'CLASSROOM',
    location: '',
    capacity: 60,
    specs: '',
  });

  const loadMeta = useCallback(async () => {
    try {
      const res = await api.get('/bookings/resources');
      setClubs(res.data.clubs || []);
      setDivisions(res.data.divisions || []);
    } catch {
      // handled in main loader
    }
  }, []);

  const loadSchedule = useCallback(async () => {
    setLoading(true);
    try {
      const [availRes, bookingsRes] = await Promise.all([
        api.get('/bookings/availability', {
          params: { date: selectedDate, start_time: startTime, end_time: endTime },
        }),
        api.get('/bookings', { params: { date: selectedDate } }),
      ]);
      setAvailability(availRes.data.availability || []);
      setBookings(bookingsRes.data.bookings || []);
      setTimetableSlots(bookingsRes.data.timetable_slots || []);
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to load resource schedule');
    } finally {
      setLoading(false);
    }
  }, [selectedDate, startTime, endTime]);

  useEffect(() => {
    loadMeta();
  }, [loadMeta]);

  useEffect(() => {
    loadSchedule();
  }, [loadSchedule]);

  const filteredResources = useMemo(() => {
    if (categoryFilter === 'ALL') return availability;
    return availability.filter((r) => r.category === categoryFilter);
  }, [availability, categoryFilter]);

  const filteredBookings = useMemo(() => {
    if (categoryFilter === 'ALL') return bookings;
    return bookings.filter((b) => b.resource_category === categoryFilter);
  }, [bookings, categoryFilter]);

  const counts = useMemo(() => {
    const avail = filteredResources.filter((r) => r.availability_status === 'AVAILABLE').length;
    const booked = filteredResources.filter((r) => r.availability_status === 'BOOKED').length;
    const tt = filteredResources.filter((r) => r.availability_status === 'TIMETABLE_OCCUPIED').length;
    return { total: filteredResources.length, avail, booked, tt };
  }, [filteredResources]);

  const openBookingFor = (resource = null) => {
    setBookingError('');
    const targetResource = resource || availability[0] || null;
    const allowed = getPurposesForResource(targetResource);
    setForm({
      resource_id: targetResource ? String(targetResource.id) : '',
      title: '',
      purpose_type: allowed[0].key,
      booking_date: selectedDate,
      start_time: startTime,
      end_time: endTime,
      division: '',
      club_id: '',
      notes: '',
      override_timetable: false,
    });
    setShowBookingModal(true);
  };

  const selectedModalResource = useMemo(
    () => availability.find((r) => String(r.id) === String(form.resource_id)) || null,
    [availability, form.resource_id]
  );
  const allowedModalPurposes = useMemo(
    () => getPurposesForResource(selectedModalResource),
    [selectedModalResource]
  );

  const handleResourceSelect = (nextResourceId) => {
    const nextRes = availability.find((r) => String(r.id) === String(nextResourceId)) || null;
    const allowed = getPurposesForResource(nextRes);
    setForm((f) => ({
      ...f,
      resource_id: nextResourceId,
      purpose_type: allowed.some((p) => p.key === f.purpose_type) ? f.purpose_type : allowed[0].key,
    }));
  };

  const handleCreateBooking = async (e) => {
    e.preventDefault();
    setBookingError('');
    setSubmitting(true);
    try {
      const res = await api.post('/bookings', {
        ...form,
        resource_id: Number(form.resource_id),
        club_id: form.club_id ? Number(form.club_id) : null,
      });
      const status = res.data.booking?.status;
      toast.success(
        status === 'CONFIRMED'
          ? 'Booking confirmed with zero clashes.'
          : 'Booking request submitted (pending Faculty/HOD approval).'
      );
      setShowBookingModal(false);
      await loadSchedule();
    } catch (err) {
      const msg = err.response?.data?.error || 'Failed to create booking';
      setBookingError(msg);
      toast.error(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const handleBookingStatus = async (id, status) => {
    try {
      await api.patch(`/bookings/${id}/status`, { status });
      toast.success(`Booking ${status.toLowerCase()}.`);
      await loadSchedule();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to update booking');
    }
  };

  const handleCreateResource = async (e) => {
    e.preventDefault();
    try {
      await api.post('/bookings/resources', resForm);
      toast.success('Department resource added.');
      setShowResourceModal(false);
      setResForm({ name: '', code: '', category: 'CLASSROOM', location: '', capacity: 60, specs: '' });
      await loadSchedule();
    } catch (err) {
      toast.error(err.response?.data?.error || 'Failed to add resource');
    }
  };

  return (
    <div className="p-6 lg:p-8 max-w-7xl mx-auto space-y-6">
      {/* Header */}
      <div className="pb-5 border-b border-[var(--rule)] flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="font-serif text-2xl sm:text-3xl font-bold text-[var(--navy)] tracking-tight">
            Classroom, Lab &amp; Seminar Hall Booking Calendar
          </h1>
          <p className="text-xs sm:text-sm text-slate-600 mt-1">
            Shared clash-free scheduling for classrooms, computer labs, and seminar halls.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {isStaff && (
            <button
              type="button"
              onClick={() => setShowResourceModal(true)}
              className="h-9 px-3.5 text-xs font-semibold border border-[var(--rule)] bg-white text-slate-700 hover:bg-slate-50 rounded-lg transition-colors"
            >
              + Add Room / Hall
            </button>
          )}
          <button
            type="button"
            onClick={() => openBookingFor(null)}
            className="h-9 px-4 text-xs font-semibold bg-[var(--navy)] text-white hover:bg-[#2a3d7a] rounded-lg transition-colors shadow-xs"
          >
            + New Booking
          </button>
        </div>
      </div>

      {/* Filter & Time Slot Bar */}
      <div className="bg-white border border-[var(--rule)] rounded-xl p-4 shadow-2xs space-y-4">
        <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
              Target Date
            </label>
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => setSelectedDate(e.target.value)}
              className="input-field h-9 text-xs"
            />
          </div>
          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
              From Time
            </label>
            <input
              type="time"
              value={startTime}
              onChange={(e) => setStartTime(e.target.value)}
              className="input-field h-9 text-xs"
            />
          </div>
          <div>
            <label className="block text-[11px] font-bold uppercase tracking-wider text-slate-500 mb-1">
              To Time
            </label>
            <input
              type="time"
              value={endTime}
              onChange={(e) => setEndTime(e.target.value)}
              className="input-field h-9 text-xs"
            />
          </div>
          <div className="flex items-center gap-2 text-xs">
            <span className="px-2.5 py-1.5 rounded-lg bg-emerald-50 text-emerald-800 border border-emerald-200 font-semibold">
              {counts.avail} Available
            </span>
            <span className="px-2.5 py-1.5 rounded-lg bg-amber-50 text-amber-800 border border-amber-200 font-semibold">
              {counts.booked} Booked
            </span>
            <span className="px-2.5 py-1.5 rounded-lg bg-blue-50 text-blue-800 border border-blue-200 font-semibold">
              {counts.tt} Timetable
            </span>
          </div>
        </div>

        {/* Category Pills */}
        <div className="flex flex-wrap gap-2 pt-2 border-t border-slate-100">
          {CATEGORIES.map((c) => (
            <button
              key={c.key}
              type="button"
              onClick={() => setCategoryFilter(c.key)}
              className={`px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                categoryFilter === c.key
                  ? 'bg-[var(--navy)] text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {c.label}
            </button>
          ))}
        </div>
      </div>

      {/* Live Availability Grid */}
      <div>
        <h2 className="text-xs font-bold uppercase tracking-wider text-slate-600 mb-3">
          Live Resource Availability ({selectedDate} · {startTime} – {endTime})
        </h2>
        {loading ? (
          <div className="bg-white border border-[var(--rule)] rounded-xl p-10 text-center text-xs text-slate-500">
            Checking timetable slots &amp; booking collisions…
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {filteredResources.map((r) => {
              const isAvail = r.availability_status === 'AVAILABLE';
              const isBooked = r.availability_status === 'BOOKED';
              return (
                <div
                  key={r.id}
                  className="bg-white border border-[var(--rule)] rounded-xl p-4 shadow-2xs flex flex-col justify-between gap-3"
                >
                  <div className="space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <span className={`inline-block text-[10px] font-bold px-2 py-0.5 rounded border ${CATEGORY_BADGE[r.category] || 'bg-slate-50 text-slate-700'}`}>
                          {r.category.replace('_', ' ')}
                        </span>
                        <h3 className="font-bold text-sm text-slate-900 mt-1">{r.name}</h3>
                        <p className="text-[11px] text-slate-500">
                          Code: <span className="font-mono font-semibold text-slate-700">{r.code}</span> · {r.location || 'Dept'}
                        </p>
                      </div>
                      <span
                        className={`text-[10px] font-bold px-2 py-1 rounded-full border shrink-0 ${
                          isAvail
                            ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                            : isBooked
                              ? 'bg-red-50 text-red-700 border-red-200'
                              : 'bg-blue-50 text-blue-800 border-blue-200'
                        }`}
                      >
                        {isAvail ? 'Available' : isBooked ? 'Booked' : 'Timetable Busy'}
                      </span>
                    </div>

                    <p className="text-xs text-slate-600">
                      Capacity: {r.capacity} seats
                      {r.specs ? ` · ${r.specs}` : ''}
                    </p>

                    {r.booking_conflicts?.length > 0 && (
                      <div className="p-2 rounded bg-red-50/80 border border-red-200 text-[11px] text-red-800">
                        <strong>Clash:</strong> {r.booking_conflicts[0].title} ({r.booking_conflicts[0].start_time}–{r.booking_conflicts[0].end_time})
                      </div>
                    )}
                    {r.timetable_clashes?.length > 0 && (
                      <div className="p-2 rounded bg-blue-50/80 border border-blue-200 text-[11px] text-blue-900">
                        <strong>Regular Class:</strong> {r.timetable_clashes[0].division} · {r.timetable_clashes[0].subject_label} ({r.timetable_clashes[0].start_time}–{r.timetable_clashes[0].end_time})
                      </div>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => openBookingFor(r)}
                    disabled={!isAvail && !isHod}
                    className={`w-full h-8 text-xs font-semibold rounded-lg transition-colors ${
                      isAvail
                        ? 'bg-[var(--navy)] text-white hover:bg-[#2a3d7a]'
                        : isHod
                          ? 'border border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'
                          : 'bg-slate-100 text-slate-400 cursor-not-allowed'
                    }`}
                  >
                    {isAvail ? 'Book This Slot' : isHod ? 'Book / Override (HOD)' : 'Unavailable in Selected Slot'}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Day Schedule Split: Bookings + Regular Timetable */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Bookings List */}
        <div className="bg-white border border-[var(--rule)] rounded-xl p-5 shadow-2xs space-y-3">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <h3 className="text-sm font-bold text-slate-900">
              Scheduled Bookings on {selectedDate}
            </h3>
            <span className="text-xs text-slate-500 font-medium">{filteredBookings.length} entries</span>
          </div>

          {filteredBookings.length === 0 ? (
            <p className="text-xs text-slate-500 py-6 text-center">
              No room, lab, or seminar hall bookings on {selectedDate}.
            </p>
          ) : (
            <div className="space-y-2.5">
              {filteredBookings.map((b) => {
                const canCancel = isStaff || Number(b.booked_by_user_id) === Number(user?.id);
                return (
                  <div key={b.id} className="p-3 rounded-lg border border-slate-200 bg-slate-50/60 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-bold text-xs text-slate-900">{b.title}</span>
                          <span className={`text-[10px] font-bold px-2 py-0.5 rounded border ${STATUS_BADGE[b.status]}`}>
                            {b.status}
                          </span>
                        </div>
                        <p className="text-[11px] text-slate-600 mt-0.5">
                          <strong>{b.resource_name}</strong> ({b.resource_code}) · {b.start_time}–{b.end_time} · {b.purpose_type.replace('_', ' ')}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          Booked by {b.booked_by_name}
                          {b.division ? ` · ${b.division}` : ''}
                          {b.club_name ? ` · Club: ${b.club_name}` : ''}
                        </p>
                      </div>
                    </div>

                    {b.status !== 'CANCELLED' && (isStaff || canCancel) && (
                      <div className="flex items-center gap-2 pt-1">
                        {isStaff && b.status === 'PENDING' && (
                          <button
                            type="button"
                            onClick={() => handleBookingStatus(b.id, 'CONFIRMED')}
                            className="px-2.5 py-1 text-[11px] font-semibold bg-emerald-600 text-white rounded hover:bg-emerald-700"
                          >
                            Approve
                          </button>
                        )}
                        {canCancel && (
                          <button
                            type="button"
                            onClick={() => handleBookingStatus(b.id, 'CANCELLED')}
                            className="px-2.5 py-1 text-[11px] font-semibold border border-red-200 text-red-700 bg-white rounded hover:bg-red-50"
                          >
                            Cancel
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </div>

        {/* Regular Timetable Occupancy for Reference */}
        <div className="bg-white border border-[var(--rule)] rounded-xl p-5 shadow-2xs space-y-3">
          <div className="flex items-center justify-between border-b border-slate-100 pb-3">
            <h3 className="text-sm font-bold text-slate-900">
              Regular Timetable Rooms ({selectedDate})
            </h3>
            <span className="text-xs text-slate-500 font-medium">{timetableSlots.length} active slots</span>
          </div>

          {timetableSlots.length === 0 ? (
            <p className="text-xs text-slate-500 py-6 text-center">
              No regular timetable slots scheduled for this day.
            </p>
          ) : (
            <div className="max-h-80 overflow-y-auto divide-y divide-slate-100">
              {timetableSlots.map((slot) => (
                <div key={slot.id} className="py-2 flex items-center justify-between gap-3 text-xs">
                  <div>
                    <span className="font-mono font-bold text-[var(--navy)]">Room {slot.room_no}</span>
                    <span className="mx-1.5 text-slate-300">·</span>
                    <span className="font-semibold text-slate-800">{slot.division}</span>
                    <span className="mx-1.5 text-slate-300">·</span>
                    <span className="text-slate-600">{slot.subject_label}</span>
                  </div>
                  <span className="font-mono text-[11px] text-slate-500 shrink-0">
                    {slot.start_time}–{slot.end_time}
                  </span>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {/* Create Booking Modal */}
      {showBookingModal && (
        <div className="fixed inset-0 bg-slate-900/45 backdrop-blur-[2px] z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl shadow-xl border border-slate-200 w-full max-w-lg p-6 space-y-4 max-h-[90vh] overflow-y-auto">
            <div className="flex items-start justify-between border-b border-slate-100 pb-3">
              <div>
                <h2 className="text-base font-bold text-[var(--navy)]">Book Classroom, Lab, or Seminar Hall</h2>
                <p className="text-xs text-slate-500">Automatically checks overlapping bookings and regular timetable slots.</p>
              </div>
              <button type="button" onClick={() => setShowBookingModal(false)} className="text-slate-400 hover:text-slate-700 text-sm font-bold">
                ✕
              </button>
            </div>

            {bookingError && (
              <div className="p-3 rounded-lg bg-red-50 border border-red-200 text-xs text-red-800 font-medium">
                {bookingError}
              </div>
            )}

            <form onSubmit={handleCreateBooking} className="space-y-3">
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Resource *</label>
                <select
                  value={form.resource_id}
                  onChange={(e) => handleResourceSelect(e.target.value)}
                  className="input-field h-9 text-xs"
                  required
                >
                  <option value="">Select room, lab, or seminar hall</option>
                  {availability.map((r) => (
                    <option key={r.id} value={r.id}>
                      [{r.category.replace('_', ' ')}] {r.name} ({r.code})
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Event / Session Title *</label>
                <input
                  type="text"
                  value={form.title}
                  onChange={(e) => setForm((f) => ({ ...f, title: e.target.value }))}
                  placeholder="e.g., ACM Coding Workshop / TE Comp 1 Extra DBMS"
                  className="input-field h-9 text-xs"
                  required
                />
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Purpose *</label>
                  <select
                    value={form.purpose_type}
                    onChange={(e) => setForm((f) => ({ ...f, purpose_type: e.target.value }))}
                    className="input-field h-9 text-xs"
                  >
                    {allowedModalPurposes.map((p) => (
                      <option key={p.key} value={p.key}>{p.label}</option>
                    ))}
                  </select>
                  {selectedModalResource?.category === 'SEMINAR_HALL' && (
                    <p className="text-[10px] text-purple-700 mt-1">
                      Seminar Hall is reserved for events, workshops, and meetings.
                    </p>
                  )}
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Date *</label>
                  <input
                    type="date"
                    value={form.booking_date}
                    onChange={(e) => setForm((f) => ({ ...f, booking_date: e.target.value }))}
                    className="input-field h-9 text-xs"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Start Time *</label>
                  <input
                    type="time"
                    value={form.start_time}
                    onChange={(e) => setForm((f) => ({ ...f, start_time: e.target.value }))}
                    className="input-field h-9 text-xs"
                    required
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">End Time *</label>
                  <input
                    type="time"
                    value={form.end_time}
                    onChange={(e) => setForm((f) => ({ ...f, end_time: e.target.value }))}
                    className="input-field h-9 text-xs"
                    required
                  />
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Division (Optional)</label>
                  <select
                    value={form.division}
                    onChange={(e) => setForm((f) => ({ ...f, division: e.target.value }))}
                    className="input-field h-9 text-xs"
                  >
                    <option value="">None / General</option>
                    {divisions.map((d) => (
                      <option key={`${d.semester}-${d.division}`} value={d.division}>
                        {d.division} (Sem {d.semester})
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Club Link (Optional)</label>
                  <select
                    value={form.club_id}
                    onChange={(e) => setForm((f) => ({ ...f, club_id: e.target.value }))}
                    className="input-field h-9 text-xs"
                  >
                    <option value="">None</option>
                    {clubs.map((c) => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Notes / Equipment Required</label>
                <textarea
                  rows={2}
                  value={form.notes}
                  onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
                  placeholder="Optional requirements or lab setup notes"
                  className="input-field text-xs py-2"
                />
              </div>

              {isHod && (
                <label className="flex items-center gap-2 text-xs text-amber-900 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                  <input
                    type="checkbox"
                    checked={form.override_timetable}
                    onChange={(e) => setForm((f) => ({ ...f, override_timetable: e.target.checked }))}
                  />
                  <span>HOD Override: allow booking even if regular timetable occupies this room</span>
                </label>
              )}

              <div className="flex justify-end gap-2 pt-2 border-t border-slate-100">
                <button
                  type="button"
                  onClick={() => setShowBookingModal(false)}
                  className="h-9 px-3.5 text-xs font-semibold border border-slate-200 rounded-lg text-slate-600 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={submitting}
                  className="h-9 px-4 text-xs font-semibold bg-[var(--navy)] text-white rounded-lg hover:bg-[#2a3d7a] disabled:opacity-50"
                >
                  {submitting ? 'Checking Clashes…' : isStaff ? 'Confirm Booking' : 'Submit Request'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* Add Resource Modal */}
      {showResourceModal && (
        <div className="fixed inset-0 bg-slate-900/45 backdrop-blur-[2px] z-50 flex items-center justify-center p-4">
          <div className="bg-white rounded-xl shadow-xl border border-slate-200 w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between border-b border-slate-100 pb-3">
              <h2 className="text-base font-bold text-[var(--navy)]">Add Room / Hall</h2>
              <button type="button" onClick={() => setShowResourceModal(false)} className="text-slate-400 hover:text-slate-700 text-sm font-bold">
                ✕
              </button>
            </div>
            <form onSubmit={handleCreateResource} className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Name *</label>
                  <input
                    type="text"
                    required
                    value={resForm.name}
                    onChange={(e) => setResForm((f) => ({ ...f, name: e.target.value }))}
                    placeholder="e.g., Classroom 401"
                    className="input-field h-9 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Code *</label>
                  <input
                    type="text"
                    required
                    value={resForm.code}
                    onChange={(e) => setResForm((f) => ({ ...f, code: e.target.value }))}
                    placeholder="e.g., CR-401"
                    className="input-field h-9 text-xs"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Category *</label>
                  <select
                    value={resForm.category}
                    onChange={(e) => setResForm((f) => ({ ...f, category: e.target.value }))}
                    className="input-field h-9 text-xs"
                  >
                    <option value="CLASSROOM">Classroom</option>
                    <option value="LAB">Computer Lab</option>
                    <option value="SEMINAR_HALL">Seminar Hall</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">Capacity (Seats)</label>
                  <input
                    type="number"
                    min={1}
                    value={resForm.capacity}
                    onChange={(e) => setResForm((f) => ({ ...f, capacity: Number(e.target.value) }))}
                    className="input-field h-9 text-xs"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Location</label>
                <input
                  type="text"
                  value={resForm.location}
                  onChange={(e) => setResForm((f) => ({ ...f, location: e.target.value }))}
                  placeholder="e.g., 4th Floor, Academic Block"
                  className="input-field h-9 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-700 mb-1">Specifications</label>
                <input
                  type="text"
                  value={resForm.specs}
                  onChange={(e) => setResForm((f) => ({ ...f, specs: e.target.value }))}
                  placeholder="e.g., Projector, Smart Board, 65 Seats"
                  className="input-field h-9 text-xs"
                />
              </div>
              <div className="flex justify-end gap-2 pt-2">
                <button type="button" onClick={() => setShowResourceModal(false)} className="h-9 px-3 text-xs font-semibold border border-slate-200 rounded-lg">
                  Cancel
                </button>
                <button type="submit" className="h-9 px-4 text-xs font-semibold bg-[var(--navy)] text-white rounded-lg">
                  Save Resource
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
