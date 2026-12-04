const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeDivisionName,
  getIsoDayOfWeek,
  calculateAttendancePercentage,
  computeRecoveryAdvisor,
  classifyDefaulterTier,
  mapAttendancePctToTermWorkMarks,
} = require('./attendanceService');
const { analyzeStudentPattern, synthesizeActionPlan } = require('./attendanceAgent');

test('normalizeDivisionName maps PDF BE/TE aliases cleanly', () => {
  assert.equal(normalizeDivisionName('BE-I'), 'BE Comp 1');
  assert.equal(normalizeDivisionName('TE-II'), 'TE Comp 2');
  assert.equal(normalizeDivisionName('TE Comp 3'), 'TE Comp 3');
});

test('getIsoDayOfWeek resolves Monday-Sunday accurately without TZ drift', () => {
  assert.equal(getIsoDayOfWeek('2026-10-05'), 1); // Monday
  assert.equal(getIsoDayOfWeek('2026-10-09'), 5); // Friday
  assert.equal(getIsoDayOfWeek('2026-10-11'), 7); // Sunday
});

test('calculateAttendancePercentage handles OD inclusion and clamping', () => {
  const withOd = calculateAttendancePercentage(14, 20, 2, true);
  assert.equal(withOd.attendedEffective, 16);
  assert.equal(withOd.percentage, 80);

  const withoutOd = calculateAttendancePercentage(14, 20, 2, false);
  assert.equal(withoutOd.attendedEffective, 14);
  assert.equal(withoutOd.percentage, 70);

  const empty = calculateAttendancePercentage(0, 0, 0, true);
  assert.equal(empty.percentage, 0);
});

test('computeRecoveryAdvisor calculates exact classes needed and safe skips', () => {
  const deficit = computeRecoveryAdvisor(14, 20, 75); // 70% -> need 4 more: 18/24 = 75%
  assert.equal(deficit.classesNeeded, 4);
  assert.equal(deficit.safeToMiss, 0);

  const surplus = computeRecoveryAdvisor(18, 20, 75); // 90% -> can miss 4: 18/24 = 75%
  assert.equal(surplus.classesNeeded, 0);
  assert.equal(surplus.safeToMiss, 4);
});

test('classifyDefaulterTier assigns CRITICAL, HIGH, BORDERLINE, SAFE properly', () => {
  assert.equal(classifyDefaulterTier(42), 'CRITICAL');
  assert.equal(classifyDefaulterTier(58), 'HIGH');
  assert.equal(classifyDefaulterTier(71.5), 'BORDERLINE');
  assert.equal(classifyDefaulterTier(75), 'SAFE');
});

test('mapAttendancePctToTermWorkMarks maps slabs correctly', () => {
  assert.equal(mapAttendancePctToTermWorkMarks(92, 5), 5);
  assert.equal(mapAttendancePctToTermWorkMarks(86, 5), 4);
  assert.equal(mapAttendancePctToTermWorkMarks(81, 5), 3);
  assert.equal(mapAttendancePctToTermWorkMarks(75, 5), 2);
  assert.equal(mapAttendancePctToTermWorkMarks(62, 5), 1);
  assert.equal(mapAttendancePctToTermWorkMarks(48, 5), 0);
});

test('attendanceAgent detects LAB_AVOIDANCE and builds undertaking + tasks', () => {
  const shortfalls = [
    { subject_code: 'TE-DAA', subject_name: 'DAA', category: 'theory', attended: 16, total: 20, percentage: 80 },
    { subject_code: 'TE-LP3-DAA', subject_name: 'LP-III(DAA)', category: 'practical', attended: 4, total: 8, percentage: 50 },
  ];
  const pattern = analyzeStudentPattern(shortfalls);
  assert.equal(pattern.patternCode, 'LAB_AVOIDANCE');

  const plan = synthesizeActionPlan({
    student: { name: 'Test Student', roll_no: 'TE101', enrollment_no: 'F23112050', division: 'TE Comp 1' },
    overallPercentage: 71.43,
    tier: 'BORDERLINE',
    subjectShortfalls: shortfalls,
    patternInfo: pattern,
    thresholdPct: 75,
  });
  assert.equal(plan.remedial_tasks.length, 1);
  assert.equal(plan.remedial_tasks[0].task_type, 'MAKEUP_LAB');
  assert.match(plan.undertaking_text, /F23112050/);
});
