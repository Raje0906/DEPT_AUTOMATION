import axios from 'axios';

const getBaseUrl = () => {
  const envUrl = import.meta.env.VITE_API_URL;
  if (envUrl) {
    const trimmed = envUrl.trim().replace(/\/+$/, '');
    return trimmed.endsWith('/api') ? trimmed : `${trimmed}/api`;
  }
  return 'http://localhost:5000/api';
};

export const SESSION_DURATION_MS = 10 * 60 * 1000;
export const SESSION_EXPIRY_KEY = 'session_expires_at';

export function clearStoredAuth() {
  sessionStorage.removeItem('token');
  sessionStorage.removeItem('user');
  sessionStorage.removeItem(SESSION_EXPIRY_KEY);
  localStorage.removeItem('token');
  localStorage.removeItem('user');
  localStorage.removeItem(SESSION_EXPIRY_KEY);
}

export function getSessionExpiresAt() {
  const raw = sessionStorage.getItem(SESSION_EXPIRY_KEY);
  const ts = raw ? Number(raw) : NaN;
  return Number.isFinite(ts) && ts > 0 ? ts : null;
}

export function isSessionExpired() {
  const token = sessionStorage.getItem('token');
  if (!token) return true;
  const expiresAt = getSessionExpiresAt();
  return !expiresAt || Date.now() >= expiresAt;
}

const api = axios.create({
  baseURL: getBaseUrl(),
  headers: { 'Content-Type': 'application/json' },
});

// Attach JWT from tab sessionStorage on every request and block expired sessions
api.interceptors.request.use((config) => {
  const token = sessionStorage.getItem('token');
  if (!token) return config;

  const isAuthReq = config.url?.includes('/auth/');
  if (!isAuthReq && isSessionExpired()) {
    clearStoredAuth();
    window.location.href = '/login';
    return Promise.reject(new Error('Session expired after 10 minutes'));
  }

  config.headers.Authorization = `Bearer ${token}`;
  return config;
});

// Handle 401 — clear session and redirect to login (except for auth requests)
api.interceptors.response.use(
  (response) => response,
  (error) => {
    if (error.response?.status === 401 && !error.config?.url?.includes('/auth/')) {
      clearStoredAuth();
      window.location.href = '/login';
    }
    return Promise.reject(error);
  }
);

export default api;
