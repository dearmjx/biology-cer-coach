export const API_BASE = (import.meta.env.VITE_API_BASE_URL || '').replace(/\/$/, '');

let studentToken = sessionStorage.getItem('cer_student_token') || '';
let adminToken = sessionStorage.getItem('cer_admin_token') || '';

export function setStudentToken(token) {
  studentToken = token || '';
  if (token) sessionStorage.setItem('cer_student_token', token);
  else sessionStorage.removeItem('cer_student_token');
}

export function setAdminToken(token) {
  adminToken = token || '';
  if (token) sessionStorage.setItem('cer_admin_token', token);
  else sessionStorage.removeItem('cer_admin_token');
}

export async function apiRequest(path, { method = 'GET', body, admin = false } = {}) {
  const headers = { 'Content-Type': 'application/json' };
  if (studentToken && !admin) headers['x-student-token'] = studentToken;
  if (adminToken && admin) headers.Authorization = `Bearer ${adminToken}`;

  const res = await fetch(`${API_BASE}${path}`, {
    method,
    headers,
    credentials: 'include',
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data.error || `Request failed (${res.status})`);
    err.status = res.status;
    err.code = data.code;
    throw err;
  }
  return data;
}
