import React, { createContext, useContext, useState, useEffect, useCallback } from 'react';
import toast from 'react-hot-toast';
import api, {
  SESSION_DURATION_MS,
  SESSION_EXPIRY_KEY,
  clearStoredAuth,
  getSessionExpiresAt,
  isSessionExpired,
  maybeRefreshBackendToken,
  touchSessionActivity,
} from '../api/axios';
import { clearAllAttendanceCaches } from '../utils/offlineAttendanceQueue';

const AuthContext = createContext(null);

const DEMO_USERS = {
  'nfs@meswadiacoe.edu': {
    id: 1,
    name: 'Dr.(Mrs.) N. F. Shaikh',
    email: 'nfs@meswadiacoe.edu',
    role: 'hod',
    employee_id: 'NFS',
  },
  'skw@meswadiacoe.edu': {
    id: 2,
    name: 'Dr. (Mrs.) S. K. Wagh',
    email: 'skw@meswadiacoe.edu',
    role: 'faculty',
    employee_id: 'SKW',
  },
  'ssr@meswadiacoe.edu': {
    id: 10,
    name: 'Dr. (Mrs.) S. S. Raskar',
    email: 'ssr@meswadiacoe.edu',
    role: 'faculty',
    employee_id: 'SSR',
    is_seminar_coordinator: true,
  },
  'ce6a001@meswadiacoe.edu': {
    id: 3,
    name: 'Aditya Deshmukh',
    email: 'ce6a001@meswadiacoe.edu',
    role: 'student',
    roll_no: 'CE6A001',
    current_semester: 6,
    division: 'A',
    batch: '2021–25',
  },
  'ce6a001': {
    id: 3,
    name: 'Aditya Deshmukh',
    email: 'ce6a001@meswadiacoe.edu',
    role: 'student',
    roll_no: 'CE6A001',
    current_semester: 6,
    division: 'A',
    batch: '2021–25',
  },
};

function computeSessionExpiryMs(token) {
  const clientCap = Date.now() + SESSION_DURATION_MS;
  try {
    const parts = String(token || '').split('.');
    if (parts.length === 3) {
      const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const payload = JSON.parse(atob(base64));
      if (typeof payload?.exp === 'number') {
        return Math.min(clientCap, payload.exp * 1000);
      }
    }
  } catch {
    // Fallback to fixed 10-minute client cap
  }
  return clientCap;
}

export function AuthProvider({ children }) {
  const [user, setUser]       = useState(null);
  const [loading, setLoading] = useState(true);

  const logout = useCallback(() => {
    clearStoredAuth();
    clearAllAttendanceCaches();
    setUser(null);
  }, []);

  useEffect(() => {
    // Purge legacy persistent tokens so direct links / new tabs always ask for login first
    localStorage.removeItem('token');
    localStorage.removeItem('user');
    localStorage.removeItem(SESSION_EXPIRY_KEY);

    if (isSessionExpired()) {
      clearStoredAuth();
      setLoading(false);
      return;
    }

    const stored = sessionStorage.getItem('user');
    if (stored) {
      try {
        setUser(JSON.parse(stored));
      } catch {
        sessionStorage.removeItem('user');
      }
    }

    api.get('/auth/me')
      .then((res) => {
        if (isSessionExpired()) {
          logout();
          return;
        }
        if (res.data?.user) {
          sessionStorage.setItem('user', JSON.stringify(res.data.user));
          setUser(res.data.user);
        }
      })
      .catch((err) => {
        if (err.response?.status === 401 || err.response?.status === 403 || !stored) {
          logout();
        }
      })
      .finally(() => {
        setLoading(false);
      });
  }, [logout]);

  // Enforce 10-minute INACTIVITY timeout: stays active while working, logs out after 10 min idle
  useEffect(() => {
    if (!user) return undefined;

    let timerId = null;
    let lastTouchAt = 0;

    const handleExpire = () => {
      logout();
      toast.error('Session expired after 10 minutes of inactivity. Please sign in again.');
    };

    const scheduleTimer = () => {
      if (timerId) window.clearTimeout(timerId);
      const expiresAt = getSessionExpiresAt();
      if (!expiresAt || isSessionExpired()) {
        handleExpire();
        return;
      }
      const remainingMs = Math.max(0, expiresAt - Date.now());
      timerId = window.setTimeout(() => {
        if (isSessionExpired()) {
          handleExpire();
        } else {
          scheduleTimer();
        }
      }, remainingMs);
    };

    const recordActivity = () => {
      const now = Date.now();
      if (now - lastTouchAt < 15000) return;
      lastTouchAt = now;
      if (isSessionExpired()) {
        handleExpire();
        return;
      }
      touchSessionActivity();
      maybeRefreshBackendToken();
      scheduleTimer();
    };

    const onApiActivity = () => {
      lastTouchAt = Date.now();
      scheduleTimer();
    };

    const checkOnResume = () => {
      if (isSessionExpired()) {
        handleExpire();
      } else {
        scheduleTimer();
      }
    };

    scheduleTimer();

    const activityEvents = ['pointerdown', 'keydown', 'scroll', 'touchstart', 'mousemove'];
    activityEvents.forEach((evt) => window.addEventListener(evt, recordActivity, { passive: true }));
    window.addEventListener('session-activity', onApiActivity);
    window.addEventListener('focus', checkOnResume);
    document.addEventListener('visibilitychange', checkOnResume);

    return () => {
      if (timerId) window.clearTimeout(timerId);
      activityEvents.forEach((evt) => window.removeEventListener(evt, recordActivity));
      window.removeEventListener('session-activity', onApiActivity);
      window.removeEventListener('focus', checkOnResume);
      document.removeEventListener('visibilitychange', checkOnResume);
    };
  }, [user, logout]);

  const login = async (identifier, password) => {
    const res = await api.post('/auth/login', { identifier, password });
    const { token, user: userData } = res.data;
    const expiresAt = computeSessionExpiryMs(token);
    sessionStorage.setItem('token', token);
    sessionStorage.setItem('user', JSON.stringify(userData));
    sessionStorage.setItem(SESSION_EXPIRY_KEY, String(expiresAt));
    setUser(userData);
    return userData;
  };

  const loginDemo = async (role = 'student') => {
    const credsMap = {
      hod: { id: 'nfs', pw: 'hod@123' },
      faculty: { id: 'skw', pw: 'faculty@123' },
      coordinator: { id: 'ssr', pw: 'faculty@123' },
      student: { id: 'F23112050', pw: 'student@123' },
    };
    const target = credsMap[role] || credsMap.student;
    return await login(target.id, target.pw);
  };

  const refreshUser = async () => {
    if (isSessionExpired()) {
      logout();
      return null;
    }
    try {
      const res = await api.get('/auth/me');
      if (res.data?.user && !isSessionExpired()) {
        sessionStorage.setItem('user', JSON.stringify(res.data.user));
        setUser(res.data.user);
        return res.data.user;
      }
    } catch {
      // ignore
    }
  };

  return (
    <AuthContext.Provider value={{ user, login, loginDemo, logout, refreshUser, loading }}>
      {children}
    </AuthContext.Provider>
  );
}

export function useAuth() {
  return useContext(AuthContext);
}
