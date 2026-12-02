#!/usr/bin/env node
/**
 * Demo/QA helper: give a real guard an app login (the guard portal, shifts and
 * SOS all resolve the guard through User.employeeId).
 *
 * Run: node scripts-seed-guard-login.cjs [EMPLOYEE_CODE] [EMAIL]
 * Defaults: VSP-2 → tesfaye.abebe@vitalpayroll.com / password123
 */

const BASE = process.env.API_BASE || 'http://127.0.0.1:5000';
const CODE = process.argv[2] || 'VSP-2';
const EMAIL = process.argv[3] || 'tesfaye.abebe@vitalpayroll.com';
const PASSWORD = 'password123';

async function api(token, method, path, body) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = {};
  try { json = await res.json(); } catch { /* empty */ }
  return { status: res.status, body: json, data: json.data };
}

async function main() {
  const login = await api(null, 'POST', '/api/auth/login', {
    email: 'admin@vitalpayroll.com',
    password: 'password123',
  });
  const token = login.body?.data?.token;
  if (!token) throw new Error(`admin login failed: ${login.status}`);

  const employees = await api(token, 'GET', `/api/employees?search=${encodeURIComponent(CODE)}&limit=50`);
  const list = employees.data || [];
  const guard = list.find((e) => e.employeeCode === CODE);
  if (!guard) throw new Error(`guard ${CODE} not found (got ${list.length} matches)`);
  if (guard.category !== 'GUARD') throw new Error(`${CODE} is ${guard.category}, not a GUARD`);

  const users = await api(token, 'GET', `/api/users?search=${encodeURIComponent(EMAIL)}&limit=50`);
  const existing = (users.data || []).find((u) => u.email === EMAIL);
  if (existing) {
    console.log(`Login already exists: ${EMAIL} → employeeId=${existing.employeeId || 'null'} (role ${existing.role})`);
    if (!existing.employeeId) console.log('WARNING: this login is not linked to an employee; delete it in Settings → Users and re-run.');
    return;
  }

  const created = await api(token, 'POST', '/api/users', {
    email: EMAIL,
    password: PASSWORD,
    firstName: guard.firstName,
    lastName: guard.lastName,
    role: 'GUARD',
    employeeId: guard._id,
  });
  if (created.status !== 201) {
    throw new Error(`could not create guard login: ${created.status} ${JSON.stringify(created.body).slice(0, 300)}`);
  }
  console.log(`Created guard login ${EMAIL} / ${PASSWORD} for ${guard.employeeCode} ${guard.firstName} ${guard.lastName} (${guard.status})`);
}

main().catch((err) => {
  console.error('Failed:', err.message);
  process.exitCode = 1;
});
