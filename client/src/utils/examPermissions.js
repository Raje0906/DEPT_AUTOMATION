/**
 * Exam Plan Coordinator authorization utilities.
 * Grants exam plan creation, invigilator selection, publishing, and deletion
 * to Chanchal Vakte Ma'am (Ms. C. Y. Vakte, employee ID: CYV) and HOD.
 * Regular teachers can view their own assigned invigilation rooms & timings.
 */

export function isExamCoordinator(user) {
  if (!user) return false;
  if (user.role === 'hod' || user.is_exam_coordinator === true) return true;
  const isMatchId = Number(user.id) === 280 || Number(user.faculty_id) === 40;
  const isMatchEmail = typeof user.email === 'string' && user.email.toLowerCase().trim() === 'cyv@meswadiacoe.edu';
  const isMatchEmp = typeof user.employee_id === 'string' && user.employee_id.toUpperCase().trim() === 'CYV';
  const isMatchName = typeof user.name === 'string' && (user.name.includes('Vakte') || user.name.includes('Chanchal'));
  return isMatchId || isMatchEmail || isMatchEmp || isMatchName;
}
