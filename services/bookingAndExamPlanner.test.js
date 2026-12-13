const test = require('node:test');
const assert = require('node:assert/strict');
const {
  parseTimeToMinutes,
  timesOverlap,
  getIsoDayOfWeek,
  findTimetableRoomClashes,
  findBookingConflicts,
} = require('./bookingService');
const {
  generateSeatingChart,
  assignInvigilators,
  getFreeAndBusyFaculty,
  isExamCoordinator,
} = require('./examPlannerService');

test('bookingService: time parsing and overlap handle boundary touches cleanly', () => {
  assert.equal(parseTimeToMinutes('10:15'), 615);
  assert.equal(parseTimeToMinutes('02:30 PM'), 870);
  assert.equal(timesOverlap('10:15', '11:15', '11:15', '12:15'), false);
  assert.equal(timesOverlap('10:15', '11:15', '11:00', '12:00'), true);
  assert.equal(getIsoDayOfWeek('2026-12-09'), 3); // Wednesday
});

test('bookingService: detects timetable room clashes for classrooms but ignores hardware kits', () => {
  const slots = [
    { day_of_week: 3, start_time: '10:15', end_time: '11:15', room_no: '401', division: 'TE Comp 1', subject_label: 'CN', is_active: true },
  ];
  const room = { id: 1, code: '401', name: 'Classroom 401', category: 'CLASSROOM' };
  const kit = { id: 12, code: 'KIT-IOT-A', name: 'IoT Sensor & ESP32 Kit', category: 'HARDWARE_KIT' };

  const roomClashes = findTimetableRoomClashes({
    resource: room,
    bookingDate: '2026-12-09',
    startTime: '10:30',
    endTime: '11:30',
    timetableSlots: slots,
  });
  assert.equal(roomClashes.length, 1);

  const kitClashes = findTimetableRoomClashes({
    resource: kit,
    bookingDate: '2026-12-09',
    startTime: '10:30',
    endTime: '11:30',
    timetableSlots: slots,
  });
  assert.equal(kitClashes.length, 0);
});

test('bookingService: ignores cancelled bookings and handles pg Date instances when checking conflicts', () => {
  const existing = [
    { id: 1, resource_id: 2, booking_date: new Date(2026, 11, 9), start_time: '14:00', end_time: '16:00', status: 'CANCELLED' },
    { id: 2, resource_id: 2, booking_date: new Date(2026, 11, 9), start_time: '14:00', end_time: '16:00', status: 'CONFIRMED' },
  ];
  const conflicts = findBookingConflicts({
    resourceId: 2,
    bookingDate: '2026-12-09',
    startTime: '15:00',
    endTime: '17:00',
    existingBookings: existing,
  });
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].id, 2);
});

test('examPlannerService: generates alternating multi-division seating in roll order', () => {
  const students = [
    { id: 1, roll_no: '10', name: 'TE Ten', division: 'TE Comp 1', semester: 5 },
    { id: 2, roll_no: '2', name: 'TE Two', division: 'TE Comp 1', semester: 5 },
    { id: 3, roll_no: '1', name: 'TE One', division: 'TE Comp 1', semester: 5 },
    { id: 4, roll_no: '1', name: 'SE One', division: 'SE Comp 1', semester: 3 },
    { id: 5, roll_no: '2', name: 'SE Two', division: 'SE Comp 1', semester: 3 },
    { id: 6, roll_no: '3', name: 'SE Three', division: 'SE Comp 1', semester: 3 },
  ];
  const rooms = [{ room_no: '401', rows: 2, cols: 2, seats_per_bench: 2 }];

  const result = generateSeatingChart(students, rooms);
  assert.equal(result.allocations.length, 6);
  assert.equal(result.unseatedStudents.length, 0);
  assert.equal(result.adjacencyStats.sameCohortBenchPairs, 0);
  assert.equal(result.adjacencyStats.alternationRatePct, 100);

  // First bench pairs roll 1 of one cohort with roll 1 of the other
  const bench1 = result.allocations.filter((a) => a.bench_row === 1 && a.bench_col === 1);
  assert.equal(bench1.length, 2);
  assert.notEqual(bench1[0].division, bench1[1].division);
  assert.equal(bench1[0].roll_no, '1');
  assert.equal(bench1[1].roll_no, '1');
});

test('examPlannerService: assigns balanced invigilators with zero timetable clashes', () => {
  const facultyList = [
    { id: 1, employee_id: 'FAC1', name: 'Prof A', designation: 'Asst Prof' },
    { id: 2, employee_id: 'FAC2', name: 'Prof B', designation: 'Asst Prof' },
    { id: 3, employee_id: 'FAC3', name: 'Prof C', designation: 'Assoc Prof' },
  ];
  const timetableSlots = [
    { day_of_week: 3, start_time: '10:00', end_time: '11:00', faculty_id: 1, co_faculty_ids: [], division: 'TE Comp 1', subject_label: 'DBMS', room_no: '401', is_active: true },
  ];
  const historicalCounts = { 1: 0, 2: 4, 3: 1 };
  const rooms = [{ room_no: '401' }];

  const res = assignInvigilators({
    rooms,
    facultyList,
    timetableSlots,
    historicalCounts,
    examDate: '2026-12-09', // Wednesday
    startTime: '10:00',
    endTime: '11:30',
    invigilatorsPerRoom: 1,
  });

  // FAC1 has a clash so must be excluded; FAC3 has lower historical count (1) than FAC2 (4)
  assert.equal(res.clashedFaculty.length, 1);
  assert.equal(res.clashedFaculty[0].faculty_id, 1);
  assert.equal(res.duties.length, 1);
  assert.equal(res.duties[0].faculty_id, 3);
});

test('examPlannerService: isExamCoordinator restricts access to HOD-appointed Examination Coordinator and HOD', () => {
  assert.equal(isExamCoordinator({ id: 280, role: 'faculty', is_exam_coordinator: true }), true);
  assert.equal(isExamCoordinator({ id: 280, role: 'faculty', email: 'cyv@meswadiacoe.edu', employee_id: 'CYV', is_exam_coordinator: false }), false);
  assert.equal(isExamCoordinator({ id: 1, role: 'hod', email: 'nfs@meswadiacoe.edu' }), true);
  assert.equal(isExamCoordinator({ id: 99, faculty_id: 2, role: 'faculty', email: 'skw@meswadiacoe.edu', employee_id: 'SKW', name: 'Dr. S. K. Wagh' }), false);
  assert.equal(isExamCoordinator({ id: 500, role: 'student' }), false);
});

test('examPlannerService: getFreeAndBusyFaculty filters timetable & exam clashes and respects manual picks', () => {
  const facultyList = [
    { id: 1, employee_id: 'FAC1', name: 'Busy Lecture', designation: 'Asst Prof' },
    { id: 2, employee_id: 'FAC2', name: 'Busy Exam', designation: 'Asst Prof' },
    { id: 3, employee_id: 'FAC3', name: 'Free One', designation: 'Assoc Prof' },
    { id: 4, employee_id: 'FAC4', name: 'Free Two', designation: 'Asst Prof' },
  ];
  const timetableSlots = [
    { day_of_week: 1, start_time: '10:00', end_time: '11:00', faculty_id: 1, co_faculty_ids: [], division: 'TE Comp 1', subject_label: 'CN', room_no: '303', is_active: true },
  ];
  const existingExamDuties = [
    { plan_id: 99, faculty_id: 2, room_no: '403', title: 'Other Exam', exam_date: '2026-12-21', start_time: '10:00', end_time: '11:30' },
  ];
  const { freeFaculty, busyFaculty } = getFreeAndBusyFaculty({
    facultyList,
    timetableSlots,
    historicalCounts: { 3: 5, 4: 0 },
    existingExamDuties,
    examDate: '2026-12-21', // Monday
    startTime: '10:00',
    endTime: '11:30',
  });
  assert.deepEqual(freeFaculty.map((f) => f.id), [4, 3]);
  assert.equal(busyFaculty.length, 2);

  // Manual assignment picks FAC3 for Room 303 even though FAC4 has fewer prior duties
  const res = assignInvigilators({
    rooms: [{ room_no: '303' }, { room_no: '305' }],
    facultyList,
    timetableSlots,
    historicalCounts: { 3: 5, 4: 0 },
    existingExamDuties,
    examDate: '2026-12-21',
    startTime: '10:00',
    endTime: '11:30',
    invigilatorsPerRoom: 1,
    manualInvigilators: [{ room_no: '303', faculty_id: 3 }],
  });
  assert.equal(res.duties.find((d) => d.room_no === '303').faculty_id, 3);
  assert.equal(res.duties.find((d) => d.room_no === '305').faculty_id, 4);
});

test('examPlannerService: sorts and maps single-year exam seating by University PRN', () => {
  const students = [
    { id: 10, roll_no: '46', enrollment_no: 'F23111050', university_prn: '72313192K', division: 'TE', semester: 5, name: 'Soham' },
    { id: 11, roll_no: '46', enrollment_no: 'F23113051', university_prn: '72312799K', division: 'TE', semester: 5, name: 'Aadish' },
    { id: 12, roll_no: '1', enrollment_no: 'F23112050', university_prn: '72313148B', division: 'TE', semester: 5, name: 'Aditya' },
  ];
  const rooms = [{ room_no: '303', rows: 1, cols: 3, seats_per_bench: 1 }];
  const res = generateSeatingChart(students, rooms);
  assert.deepEqual(
    res.allocations.map((a) => ({ seat: a.seat_label, univ: a.university_prn })),
    [
      { seat: '1', univ: '72312799K' },
      { seat: '2', univ: '72313148B' },
      { seat: '3', univ: '72313192K' },
    ]
  );
});
