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
const JWT_REFRESH_THRESHOLD_MS = 8 * 60 * 1000;
const JWT_REFRESH_COOLDOWN_MS = 60 * 1000;

let refreshInFlight = null;
let lastRefreshAttemptAt = 0;

export function clearStoredAuth() {
  sessionStorage.removeItem('token');
  sessionStorage.removeItem('user');
  sessionStorage.removeItem(SESSION_EXPIRY_KEY);
  localStorage.removeItem('token');
  localStorage.removeItem('user');
  localStorage.removeItem(SESSION_EXPIRY_KEY);
}

export function getJwtExpiryMs(token = sessionStorage.getItem('token')) {
  try {
    const parts = String(token || '').split('.');
    if (parts.length === 3) {
      const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
      const payload = JSON.parse(atob(base64));
      if (typeof payload?.exp === 'number') {
        return payload.exp * 1000;
      }
    }
  } catch {
    // Ignore malformed token payload
  }
  return null;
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
  if (!expiresAt || Date.now() >= expiresAt) return true;
  const jwtExp = getJwtExpiryMs(token);
  if (jwtExp && Date.now() >= jwtExp) return true;
  return false;
}

export function touchSessionActivity() {
  const token = sessionStorage.getItem('token');
  if (!token || isSessionExpired()) return null;
  const nextExpiry = Date.now() + SESSION_DURATION_MS;
  sessionStorage.setItem(SESSION_EXPIRY_KEY, String(nextExpiry));
  return nextExpiry;
}

const api = axios.create({
  baseURL: getBaseUrl(),
  headers: { 'Content-Type': 'application/json' },
});

export function maybeRefreshBackendToken() {
  const token = sessionStorage.getItem('token');
  if (!token || isSessionExpired()) return Promise.resolve(null);
  const jwtExp = getJwtExpiryMs(token);
  if (!jwtExp || jwtExp - Date.now() > JWT_REFRESH_THRESHOLD_MS) {
    return Promise.resolve(token);
  }
  if (refreshInFlight) return refreshInFlight;
  if (Date.now() - lastRefreshAttemptAt < JWT_REFRESH_COOLDOWN_MS) {
    return Promise.resolve(token);
  }

  lastRefreshAttemptAt = Date.now();
  refreshInFlight = api
    .post('/auth/refresh')
    .then((res) => {
      const newToken = res.data?.token;
      if (newToken && !isSessionExpired()) {
        sessionStorage.setItem('token', newToken);
        return newToken;
      }
      return null;
    })
    .catch(() => null)
    .finally(() => {
      refreshInFlight = null;
    });
  return refreshInFlight;
}

// Attach JWT from tab sessionStorage on every request and slide the 10-min inactivity window
api.interceptors.request.use((config) => {
  const token = sessionStorage.getItem('token');
  if (!token) return config;

  const isAuthReq = config.url?.includes('/auth/');
  if (!isAuthReq && isSessionExpired()) {
    clearStoredAuth();
    window.location.href = '/login';
    return Promise.reject(new Error('Session expired due to 10 minutes of inactivity'));
  }

  if (!isAuthReq) {
    touchSessionActivity();
    maybeRefreshBackendToken();
    window.dispatchEvent(new Event('session-activity'));
  }

  config.headers.Authorization = `Bearer ${sessionStorage.getItem('token') || token}`;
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
