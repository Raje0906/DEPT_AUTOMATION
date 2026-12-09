/**
 * Pure conflict-detection and time utilities for Resource Bookings & Exam Planner.
 */

function parseTimeToMinutes(timeStr) {
  if (!timeStr || typeof timeStr !== 'string') return null;
  const trimmed = timeStr.trim();
  const match = trimmed.match(/^(\d{1,2}):(\d{2})(?:\s*(AM|PM))?$/i);
  if (!match) return null;
  let hours = parseInt(match[1], 10);
  const mins = parseInt(match[2], 10);
  const meridiem = match[3] ? match[3].toUpperCase() : null;
  if (Number.isNaN(hours) || Number.isNaN(mins) || mins < 0 || mins > 59) return null;
  if (meridiem) {
    if (hours < 1 || hours > 12) return null;
    if (meridiem === 'PM' && hours !== 12) hours += 12;
    if (meridiem === 'AM' && hours === 12) hours = 0;
  } else if (hours < 0 || hours > 23) {
    return null;
  }
  return hours * 60 + mins;
}

function timesOverlap(startA, endA, startB, endB) {
  const a1 = typeof startA === 'number' ? startA : parseTimeToMinutes(startA);
  const a2 = typeof endA === 'number' ? endA : parseTimeToMinutes(endA);
  const b1 = typeof startB === 'number' ? startB : parseTimeToMinutes(startB);
  const b2 = typeof endB === 'number' ? endB : parseTimeToMinutes(endB);
  if ([a1, a2, b1, b2].some((v) => v === null)) return false;
  return a1 < b2 && b1 < a2;
}

function toIsoDateString(val) {
  if (!val) return '';
  if (val instanceof Date) {
    const y = val.getFullYear();
    const m = String(val.getMonth() + 1).padStart(2, '0');
    const d = String(val.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
  }
  return String(val).slice(0, 10);
}

function getIsoDayOfWeek(dateInput) {
  if (!dateInput) return null;
  const iso = toIsoDateString(dateInput);
  const parts = iso.split('-').map(Number);
  if (parts.length !== 3 || parts.some(Number.isNaN)) return null;
  const utc = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  const day = utc.getUTCDay();
  return day === 0 ? 7 : day; // 1=Mon ... 7=Sun
}

function normalizeRoomKey(roomStr) {
  if (!roomStr) return '';
  return String(roomStr)
    .trim()
    .toLowerCase()
    .replace(/^(classroom|class\s*room|room|lab|computer\s*lab)\s+/i, '')
    .replace(/\s+/g, ' ');
}

function findTimetableRoomClashes({ resource, bookingDate, startTime, endTime, timetableSlots }) {
  if (!resource || resource.category === 'HARDWARE_KIT') return [];
  const dayOfWeek = getIsoDayOfWeek(bookingDate);
  if (!dayOfWeek || dayOfWeek === 7) return [];

  const resourceKeys = new Set(
    [normalizeRoomKey(resource.code), normalizeRoomKey(resource.name)].filter(Boolean)
  );
  if (resourceKeys.size === 0) return [];

  return (timetableSlots || []).filter((slot) => {
    if (slot.is_active === false) return false;
    if (Number(slot.day_of_week) !== dayOfWeek) return false;
    const slotRoomKey = normalizeRoomKey(slot.room_no);
    if (!slotRoomKey || !resourceKeys.has(slotRoomKey)) return false;
    return timesOverlap(startTime, endTime, slot.start_time, slot.end_time);
  });
}

function findBookingConflicts({ resourceId, bookingDate, startTime, endTime, existingBookings, excludeBookingId = null }) {
  const targetDate = toIsoDateString(bookingDate);
  return (existingBookings || []).filter((b) => {
    if (excludeBookingId && Number(b.id) === Number(excludeBookingId)) return false;
    if (Number(b.resource_id) !== Number(resourceId)) return false;
    if (String(b.status).toUpperCase() === 'CANCELLED') return false;
    if (toIsoDateString(b.booking_date) !== targetDate) return false;
    return timesOverlap(startTime, endTime, b.start_time, b.end_time);
  });
}

module.exports = {
  parseTimeToMinutes,
  timesOverlap,
  toIsoDateString,
  getIsoDayOfWeek,
  normalizeRoomKey,
  findTimetableRoomClashes,
  findBookingConflicts,
};
