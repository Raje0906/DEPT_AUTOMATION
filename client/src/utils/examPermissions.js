/**
 * Exam Plan Coordinator authorization utilities.
 * Grants exam plan creation, invigilator selection, publishing, and deletion
 * strictly to HOD and the single faculty appointed as Examination Coordinator
 * by HOD in Coordinator Assignment.
 * Regular teachers can view their own assigned invigilation rooms & timings.
 */

export function isExamCoordinator(user) {
  if (!user) return false;
  return user.role === 'hod' || user.is_exam_coordinator === true;
}
