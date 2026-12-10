import React, { Suspense, lazy } from 'react'
import { BrowserRouter, Routes, Route, Navigate } from 'react-router-dom'
import { Toaster } from 'react-hot-toast'
import { AuthProvider } from './contexts/AuthContext'
import { MagazineProvider } from './contexts/MagazineContext'
import ProtectedRoute from './components/ProtectedRoute'
import Layout from './components/Layout'
import { Analytics } from '@vercel/analytics/react'

// Auth (keep eager for instant landing)
import Login from './pages/auth/Login'
import Register from './pages/auth/Register'

// Lazy-loaded role pages for fast mobile bundle loading
const StudentDashboard = lazy(() => import('./pages/student/StudentDashboard'))
const StudentResults = lazy(() => import('./pages/student/StudentResults'))
const CGPAView = lazy(() => import('./pages/student/CGPAView'))
const StudentProject = lazy(() => import('./pages/student/StudentProject'))
const SeminarGroupRegistration = lazy(() => import('./pages/student/SeminarGroupRegistration'))
const StudentMagazine = lazy(() => import('./pages/student/StudentMagazine'))
const StudentClubActivities = lazy(() => import('./pages/student/StudentClubActivities'))
const StudentFeedback = lazy(() => import('./pages/student/StudentFeedback'))
const StudentAttendance = lazy(() => import('./pages/student/StudentAttendance'))
const StudentLabTracker = lazy(() => import('./pages/student/StudentLabTracker'))

const FacultyDashboard = lazy(() => import('./pages/faculty/FacultyDashboard'))
const ResultGeneration = lazy(() => import('./pages/faculty/ResultGeneration'))
const MarksEntry = lazy(() => import('./pages/faculty/MarksEntry'))
const ClassReports = lazy(() => import('./pages/faculty/ClassReports'))
const ProjectEval = lazy(() => import('./pages/faculty/ProjectEval'))
const BEProjectGovernance = lazy(() => import('./pages/faculty/BEProjectGovernance'))
const BEProjectSchedule = lazy(() => import('./pages/faculty/BEProjectSchedule'))
const Magazines = lazy(() => import('./pages/faculty/Magazines'))
const CreateMagazineForm = lazy(() => import('./pages/faculty/magazine/CreateMagazineForm'))
const MagazineEditor = lazy(() => import('./pages/faculty/magazine/MagazineEditor'))
const MagazinePreview = lazy(() => import('./pages/faculty/magazine/MagazinePreview'))
const OnlineMagazineViewer = lazy(() => import('./pages/faculty/magazine/OnlineMagazineViewer'))
const FeedbackDashboard = lazy(() => import('./pages/faculty/feedback/FeedbackDashboard'))
const ManageClubs = lazy(() => import('./pages/faculty/ManageClubs'))
const RemedialClasses = lazy(() => import('./pages/faculty/RemedialClasses'))
const InsemMarksheetAnalysis = lazy(() => import('./pages/faculty/InsemMarksheetAnalysis'))
const EndTermInternalMarksheet = lazy(() => import('./pages/faculty/EndTermInternalMarksheet'))
const ClassTeacherNamelist = lazy(() => import('./pages/faculty/ClassTeacherNamelist'))
const TakeAttendancePWA = lazy(() => import('./pages/faculty/TakeAttendancePWA'))
const ClassTeacherDefaulters = lazy(() => import('./pages/faculty/ClassTeacherDefaulters'))
const LabTracker = lazy(() => import('./pages/faculty/LabTracker'))

const HODDashboard = lazy(() => import('./pages/hod/HODDashboard'))
const TeacherManagement = lazy(() => import('./pages/hod/TeacherManagement'))
const CoordinatorAssignment = lazy(() => import('./pages/hod/CoordinatorAssignment'))
const MarksApproval = lazy(() => import('./pages/hod/MarksApproval'))
const PublishResults = lazy(() => import('./pages/hod/PublishResults'))
const HODAnalytics = lazy(() => import('./pages/hod/HODAnalytics'))
const HODProjectView = lazy(() => import('./pages/hod/HODProjectView'))
const HODMagazineApprovals = lazy(() => import('./pages/hod/HODMagazineApprovals'))
const TermRollover = lazy(() => import('./pages/hod/TermRollover'))
const HODAttendance = lazy(() => import('./pages/hod/HODAttendance'))
const TimetableManager = lazy(() => import('./pages/hod/TimetableManager'))

const SeminarSessions = lazy(() => import('./pages/seminar/SeminarSessions'))
const SeminarUpload = lazy(() => import('./pages/seminar/SeminarUpload'))
const SeminarAssignment = lazy(() => import('./pages/seminar/SeminarAssignment'))
const SeminarReview = lazy(() => import('./pages/seminar/SeminarReview'))
const SeminarGuideView = lazy(() => import('./pages/seminar/SeminarGuideView'))
const SeminarEvaluation = lazy(() => import('./pages/seminar/SeminarEvaluation'))
const SeminarMarksOverview = lazy(() => import('./pages/seminar/SeminarMarksOverview'))
const SeminarSchedule = lazy(() => import('./pages/seminar/SeminarSchedule'))
const SeminarMetricsConfig = lazy(() => import('./pages/seminar/SeminarMetricsConfig'))

const AlumniFeedback = lazy(() => import('./pages/alumni/AlumniFeedback'))
const DistinguishedAlumni = lazy(() => import('./pages/alumni/DistinguishedAlumni'))
const HODSeminarMgmt = lazy(() => import('./pages/hod/HODSeminarMgmt'))
const ResourceBookingCalendar = lazy(() => import('./pages/shared/ResourceBookingCalendar'))
const ExamSeatingPlanner = lazy(() => import('./pages/exam/ExamSeatingPlanner'))
const NotFound = lazy(() => import('./pages/NotFound'))

function PageFallback() {
  return (
    <div className="min-h-screen bg-paper flex items-center justify-center">
      <div className="text-sm text-draft font-medium">Loading view…</div>
    </div>
  )
}

function StudentLayout({ children }) {
  return <ProtectedRoute role="student"><Layout>{children}</Layout></ProtectedRoute>
}
function FacultyLayout({ children }) {
  return <ProtectedRoute role="faculty"><Layout>{children}</Layout></ProtectedRoute>
}
function HODLayout({ children }) {
  return <ProtectedRoute role="hod"><Layout>{children}</Layout></ProtectedRoute>
}
function CoordinatorLayout({ children }) {
  return <ProtectedRoute role="faculty" requireCoordinator={true}><Layout>{children}</Layout></ProtectedRoute>
}
function MagazineCreatorLayout({ children }) {
  return <ProtectedRoute role="faculty" requireMagazineCreator={true}><Layout>{children}</Layout></ProtectedRoute>
}
function FeedbackCoordinatorLayout({ children }) {
  return <ProtectedRoute requireFeedbackCoordinator={true}><Layout>{children}</Layout></ProtectedRoute>
}
function ClassTeacherLayout({ children }) {
  return <ProtectedRoute requireClassTeacher={true}><Layout>{children}</Layout></ProtectedRoute>
}
// Alumni pages are accessible to any authenticated user (no role restriction)
function AnyLayout({ children }) {
  return <ProtectedRoute><Layout>{children}</Layout></ProtectedRoute>
}

export default function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <MagazineProvider>
          <Toaster
            position="top-right"
            toastOptions={{
              style: { fontSize: '0.875rem', fontFamily: 'Inter, sans-serif', border: '1px solid #D4D0C8', borderRadius: '2px' },
              duration: 4000,
            }}
          />
          <Suspense fallback={<PageFallback />}>
            <Routes>
            <Route path="/" element={<Navigate to="/login" replace />} />
            <Route path="/login" element={<Login />} />
            <Route path="/register" element={<Register />} />

            {/* Student */}
            <Route path="/student" element={<StudentLayout><StudentDashboard /></StudentLayout>} />
            <Route path="/student/results" element={<StudentLayout><StudentResults /></StudentLayout>} />
            <Route path="/student/cgpa" element={<StudentLayout><CGPAView /></StudentLayout>} />
            <Route path="/student/project" element={<StudentLayout><StudentProject /></StudentLayout>} />
            <Route path="/student/seminar" element={<StudentLayout><SeminarGroupRegistration /></StudentLayout>} />
            <Route path="/student/magazine" element={<StudentLayout><StudentMagazine /></StudentLayout>} />
            <Route path="/student/magazine/view/:id" element={<ProtectedRoute role="student"><OnlineMagazineViewer /></ProtectedRoute>} />
            <Route path="/student/clubs" element={<StudentLayout><StudentClubActivities /></StudentLayout>} />
            <Route path="/student/feedback" element={<StudentLayout><StudentFeedback /></StudentLayout>} />
            <Route path="/student/attendance" element={<StudentLayout><StudentAttendance /></StudentLayout>} />
            <Route path="/student/lab-tracker" element={<StudentLayout><StudentLabTracker /></StudentLayout>} />
            <Route path="/student/bookings" element={<StudentLayout><ResourceBookingCalendar /></StudentLayout>} />
            <Route path="/student/exam-seating" element={<StudentLayout><ExamSeatingPlanner /></StudentLayout>} />

            {/* Faculty */}
            <Route path="/faculty" element={<FacultyLayout><FacultyDashboard /></FacultyLayout>} />
            <Route path="/faculty/subjects" element={<FacultyLayout><ResultGeneration /></FacultyLayout>} />
            <Route path="/faculty/marks/:subjectId" element={<FacultyLayout><MarksEntry /></FacultyLayout>} />
            <Route path="/faculty/remedial" element={<FacultyLayout><RemedialClasses /></FacultyLayout>} />
            <Route path="/faculty/marksheet/insem-cce" element={<FacultyLayout><InsemMarksheetAnalysis /></FacultyLayout>} />
            <Route path="/faculty/marksheet/end-term-internal" element={<FacultyLayout><EndTermInternalMarksheet /></FacultyLayout>} />
            <Route path="/faculty/reports" element={<FacultyLayout><ClassReports /></FacultyLayout>} />
            <Route path="/faculty/project-eval" element={<FacultyLayout><ProjectEval /></FacultyLayout>} />
            <Route path="/faculty/project-coordination" element={<FacultyLayout><BEProjectGovernance /></FacultyLayout>} />
            <Route path="/faculty/project-coordination/schedule" element={<FacultyLayout><BEProjectSchedule /></FacultyLayout>} />
            <Route path="/hod/project-governance" element={<Navigate to="/hod/projects" replace />} />
            <Route path="/hod/projects/schedule" element={<HODLayout><BEProjectSchedule /></HODLayout>} />
            <Route path="/faculty/magazines" element={<FacultyLayout><Magazines /></FacultyLayout>} />
            <Route path="/faculty/magazines/create" element={<MagazineCreatorLayout><CreateMagazineForm /></MagazineCreatorLayout>} />
            <Route path="/faculty/magazines/editor/:id" element={<MagazineEditor />} />
            <Route path="/faculty/magazines/preview/:id" element={<MagazinePreview />} />
            <Route path="/faculty/magazines/view/:id" element={<OnlineMagazineViewer />} />
            <Route path="/faculty/feedback" element={<FeedbackCoordinatorLayout><FeedbackDashboard /></FeedbackCoordinatorLayout>} />
            <Route path="/faculty/clubs" element={<FacultyLayout><ManageClubs /></FacultyLayout>} />
            <Route path="/hod/clubs" element={<Navigate to="/hod" replace />} />
            <Route path="/faculty/class-namelist" element={<AnyLayout><ClassTeacherNamelist /></AnyLayout>} />
            <Route path="/faculty/attendance" element={<FacultyLayout><TakeAttendancePWA /></FacultyLayout>} />
            <Route path="/faculty/lab-tracker" element={<FacultyLayout><LabTracker /></FacultyLayout>} />
            <Route path="/faculty/attendance/defaulters" element={<ClassTeacherLayout><ClassTeacherDefaulters /></ClassTeacherLayout>} />
            <Route path="/faculty/timetable" element={<ClassTeacherLayout><TimetableManager /></ClassTeacherLayout>} />
            <Route path="/faculty/bookings" element={<FacultyLayout><ResourceBookingCalendar /></FacultyLayout>} />
            <Route path="/faculty/exam-planner" element={<FacultyLayout><ExamSeatingPlanner /></FacultyLayout>} />

            {/* Seminar Tool — Coordinator */}
            <Route path="/faculty/seminar" element={<CoordinatorLayout><SeminarSessions /></CoordinatorLayout>} />
            <Route path="/faculty/seminar/import-assign" element={<Navigate to="/faculty/seminar" replace />} />
            <Route path="/faculty/seminar/schedule" element={<CoordinatorLayout><SeminarSchedule /></CoordinatorLayout>} />
            <Route path="/faculty/seminar/metrics" element={<CoordinatorLayout><SeminarMetricsConfig /></CoordinatorLayout>} />
            <Route path="/faculty/seminar/:id/metrics" element={<CoordinatorLayout><SeminarMetricsConfig /></CoordinatorLayout>} />
            <Route path="/faculty/seminar/:id/upload" element={<CoordinatorLayout><SeminarUpload /></CoordinatorLayout>} />
            <Route path="/faculty/seminar/:id/assign" element={<CoordinatorLayout><SeminarAssignment /></CoordinatorLayout>} />
            <Route path="/faculty/seminar/:id/review" element={<CoordinatorLayout><SeminarReview /></CoordinatorLayout>} />
            <Route path="/faculty/seminar/:id/marks-overview" element={<CoordinatorLayout><SeminarMarksOverview /></CoordinatorLayout>} />
            {/* Seminar Tool — Guide view and Evaluation */}
            <Route path="/faculty/seminar/my-groups" element={<FacultyLayout><SeminarGuideView /></FacultyLayout>} />
            <Route path="/faculty/seminar/evaluate" element={<FacultyLayout><SeminarEvaluation /></FacultyLayout>} />
            <Route path="/faculty/seminar/evaluate/:groupId" element={<FacultyLayout><SeminarEvaluation /></FacultyLayout>} />
            {/* HOD also accesses seminar */}
            <Route path="/hod/seminar" element={<HODLayout><SeminarSessions /></HODLayout>} />
            <Route path="/hod/seminar/metrics" element={<HODLayout><SeminarMetricsConfig /></HODLayout>} />
            <Route path="/hod/seminar/:id/marks-overview" element={<HODLayout><SeminarMarksOverview /></HODLayout>} />
            <Route path="/hod/seminar-approvals" element={<HODLayout><HODSeminarMgmt /></HODLayout>} />

            {/* HOD */}
            <Route path="/hod" element={<HODLayout><HODDashboard /></HODLayout>} />
            <Route path="/hod/teachers" element={<HODLayout><TeacherManagement /></HODLayout>} />
            <Route path="/hod/coordinators" element={<HODLayout><CoordinatorAssignment /></HODLayout>} />
            <Route path="/hod/approval" element={<HODLayout><MarksApproval /></HODLayout>} />
            <Route path="/hod/remedial" element={<HODLayout><RemedialClasses /></HODLayout>} />
            <Route path="/hod/marksheet/insem-cce" element={<HODLayout><InsemMarksheetAnalysis /></HODLayout>} />
            <Route path="/hod/marksheet/end-term-internal" element={<HODLayout><EndTermInternalMarksheet /></HODLayout>} />
            <Route path="/hod/magazine-approvals" element={<HODLayout><HODMagazineApprovals /></HODLayout>} />
            <Route path="/hod/magazines/preview/:id" element={<HODLayout><MagazinePreview /></HODLayout>} />
            <Route path="/hod/feedback" element={<HODLayout><FeedbackDashboard /></HODLayout>} />
            <Route path="/hod/publish" element={<HODLayout><PublishResults /></HODLayout>} />
            <Route path="/hod/rollover" element={<HODLayout><TermRollover /></HODLayout>} />
            <Route path="/hod/analytics" element={<HODLayout><HODAnalytics /></HODLayout>} />
            <Route path="/hod/projects" element={<HODLayout><HODProjectView /></HODLayout>} />
            <Route path="/hod/attendance" element={<HODLayout><HODAttendance /></HODLayout>} />
            <Route path="/hod/timetable" element={<HODLayout><TimetableManager /></HODLayout>} />
            <Route path="/hod/bookings" element={<HODLayout><ResourceBookingCalendar /></HODLayout>} />
            <Route path="/hod/exam-planner" element={<HODLayout><ExamSeatingPlanner /></HODLayout>} />

            {/* Alumni */}
            <Route path="/alumni/feedback" element={<AnyLayout><AlumniFeedback /></AnyLayout>} />
            <Route path="/alumni/distinguished" element={<AnyLayout><DistinguishedAlumni /></AnyLayout>} />

            {/* Fallback 404 */}
            <Route path="*" element={<NotFound />} />
            </Routes>
          </Suspense>
        </MagazineProvider>
      </AuthProvider>
      <Analytics />
    </BrowserRouter>
  )
}
