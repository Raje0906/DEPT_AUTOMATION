const QUEUE_STORAGE_KEY = 'wadia_attendance_offline_queue_v1';
const CACHE_STORAGE_PREFIX = 'wadia_attendance_today_cache_v1_';
const STUDENT_CACHE_PREFIX = 'wadia_student_attendance_cache_v1_';

export function generateClientUid() {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return `att_${Date.now()}_${Math.random().toString(36).slice(2, 10)}`;
}

export function getPendingAttendanceQueue() {
  try {
    const raw = localStorage.getItem(QUEUE_STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function savePendingQueue(items) {
  localStorage.setItem(QUEUE_STORAGE_KEY, JSON.stringify(items));
  window.dispatchEvent(new CustomEvent('attendance-queue-changed', { detail: { count: items.length } }));
}

export function queueOfflineAttendance(payload) {
  const queue = getPendingAttendanceQueue();
  const entry = {
    ...payload,
    client_uid: payload.client_uid || generateClientUid(),
    queued_at: new Date().toISOString(),
  };
  // Replace if same timetable_slot_id + session_date is already queued locally
  const filtered = queue.filter(
    item => !(entry.timetable_slot_id && item.timetable_slot_id === entry.timetable_slot_id && item.session_date === entry.session_date)
  );
  filtered.push(entry);
  savePendingQueue(filtered);
  return entry;
}

export async function syncPendingAttendanceQueue(api) {
  const queue = getPendingAttendanceQueue();
  if (!queue.length || !navigator.onLine) {
    return { synced: 0, remaining: queue.length };
  }

  const remaining = [];
  let synced = 0;

  for (const item of queue) {
    try {
      await api.post('/attendance/sessions', item);
      synced++;
    } catch (err) {
      // Keep in queue only on network/5xx errors; drop 4xx validation errors so queue doesn't jam forever
      if (!err.response || err.response.status >= 500) {
        remaining.push(item);
      }
    }
  }

  savePendingQueue(remaining);
  return { synced, remaining: remaining.length };
}

export function cacheTodaySchedule(facultyId, dateStr, data) {
  try {
    localStorage.setItem(`${CACHE_STORAGE_PREFIX}${facultyId}_${dateStr}`, JSON.stringify({
      cached_at: new Date().toISOString(),
      data,
    }));
  } catch {
    // Ignore quota errors
  }
}

export function getCachedTodaySchedule(facultyId, dateStr) {
  try {
    const raw = localStorage.getItem(`${CACHE_STORAGE_PREFIX}${facultyId}_${dateStr}`);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed?.data || null;
  } catch {
    return null;
  }
}

function extractUniversityPrn(student) {
  const direct = String(student?.university_prn || '').trim().toUpperCase();
  if (direct) return direct;
  const candidate = String(student?.prn || student?.enrollment_no || '').trim().toUpperCase();
  return /^7[0-9A-Z]+$/.test(candidate) ? candidate : '';
}

export function sortByUniversityPrn(list = []) {
  return [...list].sort((a, b) => {
    const uprnA = extractUniversityPrn(a);
    const uprnB = extractUniversityPrn(b);
    if (uprnA && uprnB) {
      const numA = parseInt(uprnA.replace(/\D/g, ''), 10);
      const numB = parseInt(uprnB.replace(/\D/g, ''), 10);
      if (!Number.isNaN(numA) && !Number.isNaN(numB) && numA !== numB) return numA - numB;
      return uprnA.localeCompare(uprnB, undefined, { numeric: true, sensitivity: 'base' });
    }
    if (uprnA) return -1;
    if (uprnB) return 1;
    const fallbackA = String(a?.enrollment_no || a?.prn || a?.roll_no || '').trim().toUpperCase();
    const fallbackB = String(b?.enrollment_no || b?.prn || b?.roll_no || '').trim().toUpperCase();
    return fallbackA.localeCompare(fallbackB, undefined, { numeric: true, sensitivity: 'base' });
  });
}

export const sortByRollNo = sortByUniversityPrn;

export function cacheStudentAttendance(userId, dateStr, month, payload) {
  try {
    if (!userId) return;
    localStorage.setItem(`${STUDENT_CACHE_PREFIX}${userId}_${dateStr}_${month}`, JSON.stringify({
      cached_at: new Date().toISOString(),
      payload,
    }));
  } catch {
    // Ignore quota errors
  }
}

export function getCachedStudentAttendance(userId, dateStr, month) {
  try {
    if (!userId) return null;
    const raw = localStorage.getItem(`${STUDENT_CACHE_PREFIX}${userId}_${dateStr}_${month}`);
    if (!raw) return null;
    return JSON.parse(raw)?.payload || null;
  } catch {
    return null;
  }
}

export function clearAllAttendanceCaches() {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const key = localStorage.key(i);
      if (key && (key.startsWith(CACHE_STORAGE_PREFIX) || key.startsWith(STUDENT_CACHE_PREFIX))) {
        localStorage.removeItem(key);
      }
    }
  } catch {
    // Ignore storage errors
  }
}

const SHORT_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Format YYYY-MM (e.g. '2026-12') as Month-Year ('Dec-2026'). */
export function formatMonthYear(ym) {
  const match = String(ym || '').trim().match(/^(\d{4})-(\d{2})$/);
  if (!match) return String(ym || '');
  const monthIdx = Number(match[2]) - 1;
  if (monthIdx < 0 || monthIdx > 11) return String(ym || '');
  return `${SHORT_MONTHS[monthIdx]}-${match[1]}`;
}
