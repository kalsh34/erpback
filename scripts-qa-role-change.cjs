/**
 * QA — assignment POST change (normal guard ⇄ site leader).
 *
 * Run from erpback (backend must be running):
 *   node scripts-qa-role-change.cjs [GUARD_CODE] [YYYY-MM]
 *
 * Exercises: mid-month rejection, split promotion, roster sync, readiness tier
 * per month, in-place demotion on the same start date, the payroll lock on a
 * submitted month, and the audit trail.
 */
const mongoose = require('mongoose');

const BASE = process.env.API_BASE || 'http://127.0.0.1:5000/api';
const GUARD_CODE = process.argv[2] || 'VSP-2';
const MONTH = process.argv[3] || '2026-12';
const PREV_MONTH = (() => {
  const [y, m] = MONTH.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
})();

let pass = 0;
let fail = 0;
const check = (name, cond, detail) => {
  if (cond) { pass += 1; console.log(`  PASS  ${name}`); }
  else { fail += 1; console.error(`  FAIL  ${name}${detail ? ` — ${detail}` : ''}`); }
};

async function api(token, path, method = 'GET', body) {
  const res = await fetch(BASE + path, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json = null;
  try { json = await res.json(); } catch { /* empty */ }
  return { status: res.status, body: json };
}

const readGuard = async (token, id) => {
  const detail = await api(token, `/guards/${id}`);
  const sites = await api(token, `/guards/${id}/sites`);
  return { detail: detail.body.data, assignments: sites.body.data || [] };
};

const readinessRow = async (token, periodKey) => {
  const res = await api(token, `/guard-payroll/readiness?periodKey=${periodKey}`);
  const row = (res.body.data?.rows || []).find((r) => r.employeeCode === GUARD_CODE);
  const site = row?.sites?.find((s) => s.isPrimary) || row?.sites?.[0];
  return site ? { role: site.role, comp: site.compensationAmount } : null;
};

(async () => {
  const login = await api(null, '/auth/login', 'POST', { email: 'admin@vitalpayroll.com', password: 'password123' });
  if (!login.body?.data?.token) throw new Error('Login failed — is the backend running?');
  const token = login.body.data.token;

  const guards = await api(token, '/guards');
  const guard = (guards.body.data || []).find((g) => g.employee.employeeCode === GUARD_CODE);
  if (!guard) throw new Error(`Guard ${GUARD_CODE} not found`);
  const employeeId = guard.employee._id;
  const primary = guard.currentAssignments.find((a) => a.isPrimary);
  if (!primary) throw new Error(`${GUARD_CODE} has no primary assignment`);

  console.log(`\n${GUARD_CODE} · ${guard.employee.firstName} ${guard.employee.lastName} · assignment ${primary._id}`);
  console.log(`start ${String(primary.effectiveFrom).slice(0, 10)} · role ${primary.role}`);

  console.log('\n== rejected: mid-month effective date ==');
  const midMonth = await api(token, `/guards/site-assignment/${primary._id}/role`, 'PUT', {
    role: 'SUPERVISOR', effectiveFrom: `${MONTH}-15`, reason: 'QA mid-month check',
  });
  check('mid-month change is 400', midMonth.status === 400, `got ${midMonth.status} ${JSON.stringify(midMonth.body)}`);
  check('message names the 1st of a month', /1st of a month/i.test(midMonth.body?.message || ''), midMonth.body?.message);

  console.log(`\n== promote to SUPERVISOR effective ${MONTH}-01 ==`);
  const promote = await api(token, `/guards/site-assignment/${primary._id}/role`, 'PUT', {
    role: 'SUPERVISOR', effectiveFrom: `${MONTH}-01`, reason: 'QA promotion to site leader',
  });
  check('promotion accepted', promote.status === 200, `got ${promote.status} ${JSON.stringify(promote.body)}`);
  check('interval was split (new row)', promote.body?.data?.split === true, JSON.stringify(promote.body?.data?.split));
  const newAssignmentId = promote.body?.data?.assignment?._id;

  const afterPromote = await readGuard(token, employeeId);
  const closed = afterPromote.assignments.find((a) => a._id === primary._id);
  const opened = afterPromote.assignments.find((a) => a._id === newAssignmentId);
  check('old interval closed the day before', String(closed?.effectiveTo).slice(0, 10) === `${MONTH}-01` ? false : String(closed?.effectiveTo).slice(0, 10) === prevDay(MONTH), String(closed?.effectiveTo));
  check('old interval is no longer current', closed?.isCurrent === false, String(closed?.isCurrent));
  check('new interval carries SUPERVISOR', opened?.role === 'SUPERVISOR', String(opened?.role));
  check('new interval starts on the 1st', String(opened?.effectiveFrom).slice(0, 10) === `${MONTH}-01`, String(opened?.effectiveFrom));
  check('roster position synced to SITE_LEADER', afterPromote.detail?.profile?.position === 'SITE_LEADER', afterPromote.detail?.profile?.position);

  console.log('\n== readiness prices each month from its own tier ==');
  const thisMonth = await readinessRow(token, MONTH);
  const lastMonth = await readinessRow(token, PREV_MONTH);
  check(`${MONTH} => SUPERVISOR`, thisMonth?.role === 'SUPERVISOR', JSON.stringify(thisMonth));
  check(`${MONTH} => site-leader amount`, thisMonth?.comp === 9000, String(thisMonth?.comp));
  check(`${PREV_MONTH} => GUARD`, lastMonth?.role === 'GUARD', JSON.stringify(lastMonth));
  check(`${PREV_MONTH} => guard amount`, lastMonth?.comp === 6391.2, String(lastMonth?.comp));

  console.log(`\n== demote back to GUARD from the same start date (in place) ==`);
  const demote = await api(token, `/guards/site-assignment/${newAssignmentId}/role`, 'PUT', {
    role: 'GUARD', effectiveFrom: `${MONTH}-01`, reason: 'QA demotion back to guard',
  });
  check('demotion accepted', demote.status === 200, `got ${demote.status} ${JSON.stringify(demote.body)}`);
  check('same-start change is in place (no new split)', demote.body?.data?.split === false, String(demote.body?.data?.split));
  const afterDemote = await readGuard(token, employeeId);
  const demoted = afterDemote.assignments.find((a) => a._id === newAssignmentId);
  check('assignment is GUARD again', demoted?.role === 'GUARD', String(demoted?.role));
  check('roster position synced back to GUARD', afterDemote.detail?.profile?.position === 'GUARD', afterDemote.detail?.profile?.position);

  console.log('\n== accepted: privilege lock on a submitted payroll month ==');
  await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/vitalpayroll');
  const runs = mongoose.connection.db.collection('guardpayrollruns');
  const lockMonth = '2027-03';
  await runs.deleteOne({ periodKey: lockMonth });
  await runs.insertOne({ periodKey: lockMonth, status: 'SUBMITTED', problems: [], returnHistory: [], totals: {}, createdAt: new Date(), updatedAt: new Date() });
  const locked = await api(token, `/guards/site-assignment/${newAssignmentId}/role`, 'PUT', {
    role: 'SUPERVISOR', effectiveFrom: `${lockMonth}-01`, reason: 'QA lock check',
  });
  check('submitted month blocks the change', locked.status === 409, `got ${locked.status} ${JSON.stringify(locked.body)}`);
  check('lock message mentions returning payroll', /return/i.test(locked.body?.message || ''), locked.body?.message);
  await runs.deleteOne({ periodKey: lockMonth });

  const auditCount = await mongoose.connection.db.collection('auditlogs').countDocuments({ action: 'GUARD_ASSIGNMENT_ROLE_CHANGE' });
  check('audit entries written', auditCount >= 2, `count=${auditCount}`);
  await mongoose.disconnect();

  console.log(`\n${fail === 0 ? 'ALL ROLE-CHANGE CHECKS PASSED' : `${fail} CHECK(S) FAILED`} (${pass} passed)`);
  process.exit(fail === 0 ? 0 : 1);
})().catch(async (err) => {
  console.error('QA FAILED:', err.message);
  try { await mongoose.disconnect(); } catch { /* ignore */ }
  process.exit(1);
});

function prevDay(monthKey) {
  const [y, m] = monthKey.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1, 0));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}
