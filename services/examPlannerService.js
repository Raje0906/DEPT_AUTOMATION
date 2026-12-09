const { timesOverlap, getIsoDayOfWeek } = require('./bookingService');

function parseRollParts(rollNo) {
  const raw = String(rollNo || '').trim();
  const numMatch = raw.match(/(\d+)$/);
  return {
    raw,
    num: numMatch ? parseInt(numMatch[1], 10) : Number.MAX_SAFE_INTEGER,
  };
}

function compareStudentsByRoll(a, b) {
  const pa = parseRollParts(a.roll_no || a.enrollment_no);
  const pb = parseRollParts(b.roll_no || b.enrollment_no);
  if (pa.num !== pb.num) return pa.num - pb.num;
  return pa.raw.localeCompare(pb.raw);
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
    c.queue.sort(compareStudentsByRoll);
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
    const seatsPerBench = Math.max(1, Math.min(3, Number(room.seats_per_bench) || 2));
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

          const seatSuffix = seatsPerBench === 1 ? '' : `-${String.fromCharCode(64 + pos)}`;
          const seatLabel = `R${r}-C${c}${seatSuffix}`;

          allocations.push({
            room_no: roomNo,
            bench_row: r,
            bench_col: c,
            seat_position: pos,
            seat_label: seatLabel,
            student_id: student.id,
            roll_no: student.roll_no || student.enrollment_no || String(student.id),
            enrollment_no: student.enrollment_no || null,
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
 * Assigns balanced faculty invigilation duties with zero timetable clashes.
 */
function assignInvigilators({
  rooms,
  facultyList,
  timetableSlots,
  historicalCounts = {},
  examDate,
  startTime,
  endTime,
  invigilatorsPerRoom = 1,
}) {
  const dayOfWeek = getIsoDayOfWeek(examDate);
  const perRoom = Math.max(1, Math.min(3, Number(invigilatorsPerRoom) || 1));

  const eligibleFaculty = [];
  const clashedFaculty = [];

  for (const fac of facultyList || []) {
    const clashes = (timetableSlots || []).filter((slot) => {
      if (slot.is_active === false) return false;
      if (!dayOfWeek || Number(slot.day_of_week) !== dayOfWeek) return false;
      const isPrimary = Number(slot.faculty_id) === Number(fac.id);
      const isCo = Array.isArray(slot.co_faculty_ids) && slot.co_faculty_ids.map(Number).includes(Number(fac.id));
      if (!isPrimary && !isCo) return false;
      return timesOverlap(startTime, endTime, slot.start_time, slot.end_time);
    });

    const dutyCount = Number(historicalCounts[fac.id] || 0);
    if (clashes.length > 0) {
      clashedFaculty.push({
        faculty_id: fac.id,
        name: fac.name,
        employee_id: fac.employee_id,
        clashes: clashes.map((c) => ({
          division: c.division,
          subject_label: c.subject_label,
          start_time: c.start_time,
          end_time: c.end_time,
          room_no: c.room_no,
        })),
      });
    } else {
      eligibleFaculty.push({
        ...fac,
        historical_duty_count: dutyCount,
      });
    }
  }

  // Balance duties: lowest historical duty count first, deterministic tie-breaker by employee_id
  eligibleFaculty.sort(
    (a, b) =>
      a.historical_duty_count - b.historical_duty_count ||
      String(a.employee_id || '').localeCompare(String(b.employee_id || ''))
  );

  const duties = [];
  const shortfallRooms = [];
  let cursor = 0;

  for (const room of rooms || []) {
    const roomNo = String(room.room_no || room.code || 'Room').trim();
    for (let i = 0; i < perRoom; i += 1) {
      if (cursor >= eligibleFaculty.length) {
        shortfallRooms.push(roomNo);
        break;
      }
      const fac = eligibleFaculty[cursor++];
      duties.push({
        room_no: roomNo,
        faculty_id: fac.id,
        faculty_name: fac.name,
        employee_id: fac.employee_id,
        designation: fac.designation,
        duty_role: perRoom > 1 && i === 0 ? 'CHIEF_INVIGILATOR' : 'INVIGILATOR',
        clash_checked: true,
        historical_duty_count: fac.historical_duty_count,
      });
    }
  }

  return {
    duties,
    clashedFaculty,
    eligibleRemaining: eligibleFaculty.slice(cursor).map((f) => ({
      faculty_id: f.id,
      name: f.name,
      employee_id: f.employee_id,
      historical_duty_count: f.historical_duty_count,
    })),
    shortfallRooms,
  };
}

module.exports = {
  compareStudentsByRoll,
  generateSeatingChart,
  assignInvigilators,
};
