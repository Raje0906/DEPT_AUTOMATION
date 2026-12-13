const { timesOverlap, getIsoDayOfWeek, toIsoDateString } = require('./bookingService');

/**
 * Checks whether a user has Exam Plan Coordinator privileges.
 * Strictly grants creation, invigilator selection, publishing, and deletion
 * to HOD and the single faculty appointed as EXAM_COORDINATOR by HOD.
 */
function isExamCoordinator(user) {
  if (!user) return false;
  return user.role === 'hod' || user.is_exam_coordinator === true;
}

/**
 * Partitions faculty into free vs busy teachers for a specific exam date and time slot,
 * checking both weekly timetable lectures/labs and overlapping exam invigilation duties.
 */
function getFreeAndBusyFaculty({
  facultyList,
  timetableSlots,
  historicalCounts = {},
  existingExamDuties = [],
  examDate,
  startTime,
  endTime,
  excludePlanId = null,
}) {
  const dayOfWeek = getIsoDayOfWeek(examDate);
  const targetDateIso = toIsoDateString(examDate);

  const freeFaculty = [];
  const busyFaculty = [];

  for (const fac of facultyList || []) {
    const clashes = (timetableSlots || []).filter((slot) => {
      if (slot.is_active === false) return false;
      if (!dayOfWeek || Number(slot.day_of_week) !== dayOfWeek) return false;
      const isPrimary = Number(slot.faculty_id) === Number(fac.id);
      const isCo = Array.isArray(slot.co_faculty_ids) && slot.co_faculty_ids.map(Number).includes(Number(fac.id));
      if (!isPrimary && !isCo) return false;
      return timesOverlap(startTime, endTime, slot.start_time, slot.end_time);
    });

    const examClashes = (existingExamDuties || []).filter((duty) => {
      if (excludePlanId && Number(duty.plan_id) === Number(excludePlanId)) return false;
      if (Number(duty.faculty_id) !== Number(fac.id)) return false;
      if (toIsoDateString(duty.exam_date) !== targetDateIso) return false;
      return timesOverlap(startTime, endTime, duty.start_time, duty.end_time);
    });

    const dutyCount = Number(historicalCounts[fac.id] || 0);
    if (clashes.length > 0 || examClashes.length > 0) {
      busyFaculty.push({
        faculty_id: fac.id,
        name: fac.name,
        employee_id: fac.employee_id,
        designation: fac.designation,
        historical_duty_count: dutyCount,
        clashes: clashes.map((c) => ({
          type: 'TIMETABLE',
          division: c.division,
          subject_label: c.subject_label,
          start_time: c.start_time,
          end_time: c.end_time,
          room_no: c.room_no,
        })),
        exam_clashes: examClashes.map((e) => ({
          type: 'EXAM_DUTY',
          plan_id: e.plan_id,
          title: e.title,
          room_no: e.room_no,
          start_time: e.start_time,
          end_time: e.end_time,
        })),
      });
    } else {
      freeFaculty.push({
        ...fac,
        faculty_id: fac.id,
        historical_duty_count: dutyCount,
      });
    }
  }

  // Balance duties: lowest historical duty count first, deterministic tie-breaker by employee_id
  freeFaculty.sort(
    (a, b) =>
      a.historical_duty_count - b.historical_duty_count ||
      String(a.employee_id || '').localeCompare(String(b.employee_id || ''))
  );

  return { freeFaculty, busyFaculty };
}

function getUniversityPrn(student) {
  const direct = String(student?.university_prn || '').trim().toUpperCase();
  if (direct) return direct;
  const enr = String(student?.enrollment_no || '').trim().toUpperCase();
  if (/^7[0-9A-Z]+$/.test(enr)) return enr;
  return '';
}

function parseUniversityPrnParts(prn) {
  const raw = String(prn || '').trim().toUpperCase();
  const match = raw.match(/^(\d+)([A-Z]*)$/);
  if (match) {
    return {
      raw,
      hasNum: true,
      num: parseInt(match[1], 10),
      suffix: match[2] || '',
    };
  }
  return {
    raw,
    hasNum: false,
    num: Number.MAX_SAFE_INTEGER,
    suffix: raw,
  };
}

function parseRollParts(rollNo) {
  const raw = String(rollNo || '').trim();
  const numMatch = raw.match(/(\d+)$/);
  return {
    raw,
    num: numMatch ? parseInt(numMatch[1], 10) : Number.MAX_SAFE_INTEGER,
  };
}

function compareStudentsByUniversityPrn(a, b) {
  const prnA = getUniversityPrn(a);
  const prnB = getUniversityPrn(b);
  if (prnA && prnB) {
    const pa = parseUniversityPrnParts(prnA);
    const pb = parseUniversityPrnParts(prnB);
    if (pa.num !== pb.num) return pa.num - pb.num;
    return pa.suffix.localeCompare(pb.suffix);
  }
  if (prnA) return -1;
  if (prnB) return 1;

  const ra = parseRollParts(a.roll_no || a.enrollment_no);
  const rb = parseRollParts(b.roll_no || b.enrollment_no);
  if (ra.num !== rb.num) return ra.num - rb.num;
  return ra.raw.localeCompare(rb.raw);
}

/**
 * Generates an alternating division/year classroom seating chart.
 * Pairs students from distinct cohorts (different semester or division) on the same bench
 * and avoids placing identical cohorts on adjacent grid seats.
 */
function generateSeatingChart(students, rooms) {
  const cohortMap = new Map();
  for (const s of students || []) {
    const key = `${s.semester || 0}::${s.division || 'General'}`;
    if (!cohortMap.has(key)) {
      cohortMap.set(key, {
        key,
        semester: Number(s.semester || 0),
        division: s.division || 'General',
        queue: [],
      });
    }
    cohortMap.get(key).queue.push(s);
  }

  const cohorts = Array.from(cohortMap.values()).sort((a, b) =>
    a.semester !== b.semester ? a.semester - b.semester : a.division.localeCompare(b.division)
  );
  for (const c of cohorts) {
    c.queue.sort(compareStudentsByUniversityPrn);
  }

  const pickCohort = (forbiddenKeys = [], preferDifferentSemesterFrom = null) => {
    const active = cohorts.filter((c) => c.queue.length > 0);
    if (active.length === 0) return null;

    const forbiddenSet = new Set(forbiddenKeys.filter(Boolean));
    let candidates = active.filter((c) => !forbiddenSet.has(c.key));
    if (candidates.length === 0) {
      candidates = active;
    }

    if (preferDifferentSemesterFrom !== null) {
      const diffSem = candidates.filter((c) => c.semester !== preferDifferentSemesterFrom);
      if (diffSem.length > 0) {
        candidates = diffSem;
      }
    }

    // Pick candidate with most remaining students so cohorts drain evenly
    candidates.sort((a, b) => b.queue.length - a.queue.length || a.key.localeCompare(b.key));
    return candidates[0];
  };

  const allocations = [];
  const roomSummaries = [];
  let sameCohortBenchPairs = 0;
  let totalBenchPairs = 0;

  for (const room of rooms || []) {
    const rows = Math.max(1, Number(room.rows) || 5);
    const cols = Math.max(1, Number(room.cols) || 4);
    const seatsPerBench = Math.max(1, Math.min(3, Number(room.seats_per_bench) || 1));
    const roomNo = String(room.room_no || room.code || 'Room').trim();

    let seatedInRoom = 0;
    const divisionCounts = {};
    const gridLastCohort = new Map(); // `${r}:${c}` -> cohortKey

    for (let r = 1; r <= rows; r += 1) {
      for (let c = 1; c <= cols; c += 1) {
        const benchCohorts = [];
        for (let pos = 1; pos <= seatsPerBench; pos += 1) {
          const forbidden = [...benchCohorts];
          let preferDiffSem = null;

          if (pos === 1) {
            // Alternate against left and top bench neighbors for 1-seater or leading seats
            const leftKey = gridLastCohort.get(`${r}:${c - 1}`);
            const topKey = gridLastCohort.get(`${r - 1}:${c}`);
            if (seatsPerBench === 1) {
              if (leftKey) forbidden.push(leftKey);
              if (topKey) forbidden.push(topKey);
            }
          } else if (benchCohorts.length > 0) {
            const firstCohort = cohorts.find((ch) => ch.key === benchCohorts[0]);
            if (firstCohort) preferDiffSem = firstCohort.semester;
          }

          const chosen = pickCohort(forbidden, preferDiffSem);
          if (!chosen) break;

          const student = chosen.queue.shift();
          benchCohorts.push(chosen.key);
          gridLastCohort.set(`${r}:${c}`, chosen.key);

          const seatLabel = String(seatedInRoom + 1);

          allocations.push({
            room_no: roomNo,
            bench_row: r,
            bench_col: c,
            seat_position: pos,
            seat_label: seatLabel,
            student_id: student.id,
            roll_no: student.roll_no || student.enrollment_no || String(student.id),
            enrollment_no: student.enrollment_no || null,
            university_prn: getUniversityPrn(student) || null,
            student_name: student.name,
            division: student.division || 'General',
            semester: Number(student.semester || 0),
          });

          seatedInRoom += 1;
          divisionCounts[student.division] = (divisionCounts[student.division] || 0) + 1;
        }

        if (benchCohorts.length >= 2) {
          totalBenchPairs += 1;
          if (benchCohorts[0] === benchCohorts[1]) {
            sameCohortBenchPairs += 1;
          }
        }
      }
    }

    const capacity = rows * cols * seatsPerBench;
    roomSummaries.push({
      room_no: roomNo,
      rows,
      cols,
      seats_per_bench: seatsPerBench,
      capacity,
      seated: seatedInRoom,
      division_counts: divisionCounts,
    });
  }

  const unseatedStudents = cohorts.flatMap((c) => c.queue);
  const alternationRatePct =
    totalBenchPairs === 0
      ? 100
      : Math.round(((totalBenchPairs - sameCohortBenchPairs) / totalBenchPairs) * 1000) / 10;

  return {
    allocations,
    unseatedStudents,
    roomSummaries,
    adjacencyStats: {
      totalBenchPairs,
      sameCohortBenchPairs,
      alternationRatePct,
    },
  };
}

/**
 * Assigns balanced faculty invigilation duties with zero timetable or exam clashes.
 * Supports optional coordinator-picked manualInvigilators ({ room_no, faculty_id, duty_role })
 * and auto-fills remaining slots from free teachers.
 */
function assignInvigilators({
  rooms,
  facultyList,
  timetableSlots,
  historicalCounts = {},
  existingExamDuties = [],
  examDate,
  startTime,
  endTime,
  invigilatorsPerRoom = 1,
  manualInvigilators = [],
  excludePlanId = null,
}) {
  const perRoom = Math.max(1, Math.min(3, Number(invigilatorsPerRoom) || 1));
  const { freeFaculty, busyFaculty } = getFreeAndBusyFaculty({
    facultyList,
    timetableSlots,
    historicalCounts,
    existingExamDuties,
    examDate,
    startTime,
    endTime,
    excludePlanId,
  });

  const freeById = new Map(freeFaculty.map((f) => [Number(f.id), f]));
  const usedFacultyIds = new Set();
  const manualByRoom = new Map();

  for (const m of manualInvigilators || []) {
    const roomKey = String(m.room_no || '').trim();
    const fid = Number(m.faculty_id);
    if (!roomKey || !fid || usedFacultyIds.has(fid)) continue;
    const fac = freeById.get(fid);
    if (!fac) continue;
    usedFacultyIds.add(fid);
    if (!manualByRoom.has(roomKey)) manualByRoom.set(roomKey, []);
    manualByRoom.get(roomKey).push({ fac, dutyRole: m.duty_role });
  }

  const remainingFree = freeFaculty.filter((f) => !usedFacultyIds.has(Number(f.id)));
  const duties = [];
  const shortfallRooms = [];
  let cursor = 0;

  for (const room of rooms || []) {
    const roomNo = String(room.room_no || room.code || 'Room').trim();
    const roomManual = manualByRoom.get(roomNo) || [];

    for (let i = 0; i < perRoom; i += 1) {
      let chosenFac = null;
      let chosenRole = perRoom > 1 && i === 0 ? 'CHIEF_INVIGILATOR' : 'INVIGILATOR';

      if (i < roomManual.length) {
        chosenFac = roomManual[i].fac;
        if (roomManual[i].dutyRole) chosenRole = roomManual[i].dutyRole;
      } else if (cursor < remainingFree.length) {
        chosenFac = remainingFree[cursor++];
      } else {
        shortfallRooms.push(roomNo);
        break;
      }

      duties.push({
        room_no: roomNo,
        faculty_id: chosenFac.id,
        faculty_name: chosenFac.name,
        employee_id: chosenFac.employee_id,
        designation: chosenFac.designation,
        duty_role: chosenRole,
        clash_checked: true,
        historical_duty_count: chosenFac.historical_duty_count,
      });
    }
  }

  return {
    duties,
    clashedFaculty: busyFaculty,
    eligibleRemaining: remainingFree.slice(cursor).map((f) => ({
      faculty_id: f.id,
      name: f.name,
      employee_id: f.employee_id,
      historical_duty_count: f.historical_duty_count,
    })),
    shortfallRooms,
  };
}

module.exports = {
  compareStudentsByUniversityPrn,
  compareStudentsByRoll: compareStudentsByUniversityPrn,
  generateSeatingChart,
  assignInvigilators,
  getFreeAndBusyFaculty,
  isExamCoordinator,
};
