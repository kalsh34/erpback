/**
 * Registers 5 office staff and 5 guards through the running API
 * (POST /api/employees and POST /api/guards/register), so the same
 * validation, audit log and guard-profile/login creation runs as in the UI.
 *
 * Usage: node scripts-register-sample-people.cjs
 */
const BASE = process.env.API_BASE || 'http://127.0.0.1:5000/api';

async function call(method, path, body, token) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { raw: text }; }
  if (!res.ok || json.success === false) {
    throw new Error(`${method} ${path} -> ${res.status}: ${json.message || text.slice(0, 300)}`);
  }
  return json;
}

const staff = [
  { employeeCode: 'VSP-201', firstName: 'Selamawit', lastName: 'Bekele', gender: 'FEMALE', position: 'HR Officer', department: 'Human Resources', salary: 18000, phone: '0911000101', email: 'selamawit.bekele@vitalpayroll.com' },
  { employeeCode: 'VSP-202', firstName: 'Dawit', lastName: 'Mekonnen', gender: 'MALE', position: 'Accountant', department: 'Finance', salary: 22000, phone: '0911000102', email: 'dawit.mekonnen@vitalpayroll.com' },
  { employeeCode: 'VSP-203', firstName: 'Hanna', lastName: 'Girma', gender: 'FEMALE', position: 'Administrative Assistant', department: 'Administration', salary: 14000, phone: '0911000103', email: 'hanna.girma@vitalpayroll.com' },
  { employeeCode: 'VSP-204', firstName: 'Yonas', lastName: 'Tesfaye', gender: 'MALE', position: 'IT Support Officer', department: 'IT', salary: 20000, phone: '0911000104', email: 'yonas.tesfaye@vitalpayroll.com' },
  { employeeCode: 'VSP-205', firstName: 'Meron', lastName: 'Alemu', gender: 'FEMALE', position: 'Payroll Clerk', department: 'Finance', salary: 16000, phone: '0911000105', email: 'meron.alemu@vitalpayroll.com' },
];

const guards = [
  { firstName: 'Getachew', lastName: 'Wolde', phone: '0911100201', idCardNumber: 'ID-G-1001', email: 'getachew.wolde@vitalpayroll.com' },
  { firstName: 'Tesfaye', lastName: 'Abebe', phone: '0911100202', idCardNumber: 'ID-G-1002', email: 'tesfaye.abebe@vitalpayroll.com' },
  { firstName: 'Biruk', lastName: 'Haile', phone: '0911100203', idCardNumber: 'ID-G-1003', email: 'biruk.haile@vitalpayroll.com' },
  { firstName: 'Solomon', lastName: 'Desta', phone: '0911100204', idCardNumber: 'ID-G-1004', email: 'solomon.desta@vitalpayroll.com' },
  { firstName: 'Kebede', lastName: 'Assefa', phone: '0911100205', idCardNumber: 'ID-G-1005', email: 'kebede.assefa@vitalpayroll.com' },
];

(async () => {
  const login = await call('POST', '/auth/login', { email: 'admin@vitalpayroll.com', password: 'password123' });
  const token = login.data.accessToken || login.data.token || login.data.tokens?.accessToken;
  if (!token) throw new Error('No access token in login response');

  console.log('--- office staff ---');
  for (const s of staff) {
    try {
      const r = await call('POST', '/employees', {
        ...s,
        category: 'OFFICE_STAFF',
        hireDate: '2025-01-06',
        education: 'Degree',
      }, token);
      console.log(`created ${r.data.employeeCode}  ${r.data.firstName} ${r.data.lastName}  (${r.data.position}, ${r.data.status})`);
    } catch (e) {
      console.log(`SKIP ${s.employeeCode}: ${e.message}`);
    }
  }

  console.log('--- guards ---');
  for (const g of guards) {
    try {
      const r = await call('POST', '/guards/register', {
        ...g,
        employmentType: 'PERMANENT',
        password: 'password123',
        rate: 26.63,
        transportAllowance: 500,
      }, token);
      console.log(`created ${r.data.employee.employeeCode}  ${r.data.employee.firstName} ${r.data.employee.lastName}  login=${r.data.user.email} (${r.data.employee.status})`);
    } catch (e) {
      console.log(`SKIP ${g.firstName} ${g.lastName}: ${e.message}`);
    }
  }

  const employees = await call('GET', '/employees?page=1&limit=100', undefined, token);
  const office = await call('GET', '/employees?page=1&limit=100&category=OFFICE_STAFF', undefined, token);
  const guardEmp = await call('GET', '/employees?page=1&limit=100&category=GUARD', undefined, token);
  const guardList = await call('GET', '/guards', undefined, token);
  console.log('--- totals ---');
  console.log(`employees=${employees.pagination?.total} officeStaff=${office.pagination?.total} guards=${guardEmp.pagination?.total} guardList=${(guardList.data || []).length}`);
  console.log('guard codes:', (guardList.data || []).map((g) => `${g.employeeCode}:${g.firstName} ${g.lastName}`).join(', '));
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
