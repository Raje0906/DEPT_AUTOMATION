import React from 'react';
import { Navigate, useLocation } from 'react-router-dom';
import { useAuth } from '../contexts/AuthContext';
import { isAuthorizedMagazineCreator } from '../utils/magazinePermissions';
import { isAuthorizedFeedbackCoordinator } from '../utils/feedbackPermissions';

export default function ProtectedRoute({ children, role, requireCoordinator, requireMagazineCreator, requireFeedbackCoordinator, requireClassTeacher }) {
  const { user, loading } = useAuth();
  const location = useLocation();

  if (loading) {
    return (
      <div className="min-h-screen bg-paper flex items-center justify-center">
        <div className="text-sm text-draft">Loading...</div>
      </div>
    );
  }

  if (!user) return <Navigate to="/login" state={{ from: location }} replace />;

  if (role && user.role !== role) {
    // Redirect to correct dashboard
    const roleRoutes = { student: '/student', faculty: '/faculty', hod: '/hod' };
    return <Navigate to={roleRoutes[user.role] || '/login'} replace />;
  }

  if (requireCoordinator && user.role === 'faculty' && !user.is_seminar_coordinator) {
    return <Navigate to="/faculty" replace />;
  }

  if (requireClassTeacher && user.role === 'faculty' && !user.is_class_teacher && !(user.class_teacher_classes?.length > 0)) {
    return <Navigate to="/faculty" replace />;
  }

  if (requireMagazineCreator && !isAuthorizedMagazineCreator(user)) {
    return <Navigate to="/faculty/magazines" replace />;
  }

  if (requireFeedbackCoordinator && !isAuthorizedFeedbackCoordinator(user)) {
    return <Navigate to="/faculty" replace />;
  }

  return children;
}
