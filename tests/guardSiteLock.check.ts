/**
 * PER-SITE PAYROLL LOCK CHECK
 *
 * Submitting one site's guard payroll must lock only the guards THAT SITE pays:
 * their hours at every site, their assignments and the rates their pay used.
 * Every other site stays open for entry, calculation and submission.
 *
 * Requires an isolated local replica set, like guardSiteWorkflow.check.ts.
 * Default: mongodb://127.0.0.1:27039/guard_site_lock_<timestamp>?replicaSet=guardSiteRs
 * Override with GUARD_SITE_LOCK_TEST_URI. The database is dropped at the end.
 */
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import app from '../src/app';
import { Site } from '../src/models/Site';
import { Employee } from '../src/models/Employee';
import { Contract } from '../src/models/Contract';
import { PrimarySiteAssignment } from '../src/models/PrimarySiteAssignment';
import { GuardMonthlyHours } from '../src/models/GuardMonthlyHours';
import { GuardSiteCompensation } from '../src/models/GuardSiteCompensation';
import { TaxBracket } from '../src/models/TaxBracket';
import { PensionRule } from '../src/models/PensionRule';
import { AccessPolicy } from '../src/models/AccessPolicy';
import { User } from '../src/models/User';
import { registerCorePermissions } from '../src/core/permissions/core.permissions';
import { registerHRPermissions } from '../src/modules/hr/permissions/hr.permissions';
import { registerPayrollPermissions } from '../src/modules/hr/permissions/payroll.permissions';

let checks = 0;
function check(name: string, actual: unknown, expected: unknown) {
  assert.deepEqual(actual, expected, name);
  checks++;
  console.log(`PASS ${name}`);
}
function checkTrue(name: string, condition: unknown, detail?: unknown) {
  assert.ok(condition, `${name}${detail === undefined ? '' : ` (got ${JSON.stringify(detail)})`}`);
  checks++;
  console.log(`PASS ${name}`);
}

// The current month: removing an assignment and moving a primary site act on today's date.
const now = new Date();
const YEAR = now.getUTCFullYear();
const MONTH = now.getUTCMonth() + 1;
const PERIOD = `${YEAR}-${String(MONTH).padStart(2, '0')}`;
const DAY = `${PERIOD}-01`;
const before = new Date(Date.UTC(YEAR, MONTH - 2, 1));
const LEGACY = `${before.getUTCFullYear()}-${String(before.getUTCMonth() + 1).padStart(2, '0')}`;
const FROM = new Date('2025-01-01T00:00:00.000Z');

async function main() {
  const uri = process.env.GUARD_SITE_LOCK_TEST_URI || `mongodb://127.0.0.1:27039/guard_site_lock_${Date.now()}?replicaSet=guardSiteRs`;
  const parsed = new URL(uri);
  assert.ok(['127.0.0.1', 'localhost'].includes(parsed.hostname), 'Test database must be local');
  assert.ok(parsed.pathname.slice(1).startsWith('guard_site_lock_'), 'Test database must be isolated');
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 8000 });
  registerCorePermissions(); registerHRPermissions(); registerPayrollPermissions();
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
  await AccessPolicy.create({ twoPersonRule: false });

  const password = 'SiteLock-Test-2026!';
  const admin = await User.create({ email: 'site-lock-admin@vital-test.invalid', password: await bcrypt.hash(password, 4), firstName: 'Admin', lastName: 'Test', role: 'SUPER_ADMIN', isActive: true });

  const makeSite = (name: string, code: string) => Site.create({ siteName: name, siteCode: `${code}-${Date.now()}`, location: 'Test only', siteType: 'COMMERCIAL', agreedManpower: 2, actualManpower: 2 } as any);
  const [alpha, beta, gamma] = [await makeSite('Lock Alpha', 'LKA'), await makeSite('Lock Beta', 'LKB'), await makeSite('Lock Gamma', 'LKC')];
  const id = (doc: any) => String(doc._id);
  const [rateA, rateB, rateC] = await GuardSiteCompensation.create([alpha, beta, gamma].map((s) => (
    { siteId: s._id, compensationAmount: 12000, effectiveFrom: before, isCurrent: true, createdBy: admin._id })));
  await TaxBracket.create({ name: 'Lock test tax', kind: 'GUARD', effectiveFrom: before, brackets: [{ min: 0, max: 2000, rate: 0 }, { min: 2000, max: null, rate: 10 }] });
  await PensionRule.create({ name: 'Lock test pension', kind: 'GUARD', effectiveFrom: before, employeePercent: 7, employerPercent: 11, createdBy: admin._id });

  const assignRow = (guardId: any, siteId: any, isPrimary: boolean) => PrimarySiteAssignment.create({ guardId, siteId, role: 'GUARD', isPrimary, effectiveFrom: FROM, standardMonthlyHours: 240, hourlyRate: 0, isCurrent: true });
  const makeGuard = async (code: string, site?: any) => {
    const g = await Employee.create({ employeeCode: code, firstName: code, lastName: 'Fixture', gender: 'MALE', category: 'GUARD', status: 'CONTRACTED', bankName: 'Test Bank', accountNumber: `TEST-${code}` } as any);
    await Contract.create({ employeeId: g._id, contractStartDate: FROM, contractType: 'Full-Time', wage: 12000, pensionEnrolled: true, status: 'ACTIVE' });
    return { guard: g, row: site ? await assignRow(g._id, site._id, true) : null };
  };
  const a1 = await makeGuard('LK-A1', alpha);
  const a2 = await makeGuard('LK-A2', alpha);
  const b1 = await makeGuard('LK-B1', beta);
  const c1 = await makeGuard('LK-C1', gamma);
  const free = await makeGuard('LK-NEW');
  const a1AtBeta = await assignRow(a1.guard._id, beta._id, false); // paid by Alpha
  const b1AtAlpha = await assignRow(b1.guard._id, alpha._id, false); // paid by Beta

  const hours = (g: any, s: any, n: number, sun: number, ot: number, periodKey = PERIOD) =>
    GuardMonthlyHours.create({ guardId: g.guard._id, siteId: s._id, periodKey, normalHours: n, sundayHours: sun, otHours: ot, recordedBy: admin._id });
  await hours(a1, alpha, 192, 32, 0);
  await hours(a1, beta, 0, 0, 10);
  await hours(a2, alpha, 192, 32, 0);
  await hours(b1, beta, 192, 32, 0);
  await hours(b1, alpha, 0, 0, 5);
  await hours(a1, alpha, 192, 32, 0, LEGACY);
  await hours(a1, beta, 0, 0, 10, LEGACY);

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve, reject) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    listener.on('error', reject);
  });
  const origin = `http://127.0.0.1:${(server.address() as any).port}/api`;
  let token = '';
  async function api(method: string, route: string, body?: unknown) {
    const response = await fetch(`${origin}${route}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(20000),
    });
    const parsedBody: any = await response.json();
    return { status: response.status, data: parsedBody?.data, message: String(parsedBody?.message || '') };
  }
  async function ok(method: string, route: string, body?: unknown) {
    const res = await api(method, route, body);
    assert.ok(res.status < 300, `${method} ${route}: ${res.status} ${res.message}`);
    return res.data;
  }
  const saveHours = (rows: [any, any, number, number, number][], [year, month] = [YEAR, MONTH]) => api('POST', '/attendance/monthly-sheet', {
    year, month, entries: rows.map(([g, s, normalHours, sundayHours, otHours]) => ({ guardId: id(g.guard), siteId: id(s), normalHours, sundayHours, otHours })),
  });
  const storedOt = async (g: any, s: any) => (await GuardMonthlyHours.findOne({ guardId: g.guard._id, siteId: s._id, periodKey: PERIOD }).lean())?.otHours;
  const lockInfo = (siteId?: string) => ok('GET', `/guard-payroll/attendance-lock?periodKey=${PERIOD}${siteId ? `&siteId=${siteId}` : ''}`);
  const readiness = (...sites: any[]) => ok('GET', `/guard-payroll/readiness?periodKey=${PERIOD}&siteIds=${sites.map(id).join(',')}`);
  const calculate = (s: any) => ok('POST', '/guard-payroll/runs', { periodKey: PERIOD, siteId: id(s) });

  try {
    token = (await ok('POST', '/auth/login', { email: admin.email, password })).token;

    // ── Nothing is locked while payroll is only calculated ──────────────
    const runId = String((await calculate(alpha)).run._id);
    await calculate(beta);
    const act = (action: string, s: any, body: object = {}) => api('POST', `/guard-payroll/runs/${runId}/${action}`, { siteId: id(s), ...body });
    const dailyA = (await ok('POST', '/attendance/day', { siteId: id(alpha), date: DAY, entries: [{ guardId: id(a2.guard), hoursWorked: 8 }] })).saved[0].record;
    const dailyB = (await ok('POST', '/attendance/day', { siteId: id(beta), date: DAY, entries: [{ guardId: id(b1.guard), hoursWorked: 8 }] })).saved[0].record;
    check('a calculated month is open', [(await lockInfo()).locked, (await lockInfo()).lockedSites], [false, []]);

    // ── Submit Alpha only ───────────────────────────────────────────────
    const submitted = await act('submit', alpha);
    check('Alpha is submitted', [submitted.status, submitted.data?.run.status], [200, 'SUBMITTED']);
    const month = await lockInfo();
    check('the month itself stays open and names the submitted site', [month.locked, month.lockedSites], [false, [{ siteId: id(alpha), siteName: 'Lock Alpha', status: 'SUBMITTED' }]]);
    check('the submitted site is locked', [(await lockInfo(id(alpha))).locked, (await lockInfo(id(alpha))).runStatus], [true, 'SUBMITTED']);
    check('the other sites are not', [(await lockInfo(id(beta))).locked, (await lockInfo(id(gamma))).locked], [false, false]);

    // ── Monthly hours ───────────────────────────────────────────────────
    const gammaSave = await saveHours([[c1, gamma, 192, 32, 0]]);
    check('hours of a site that was never calculated can be entered', [gammaSave.status, gammaSave.data?.saved.length, gammaSave.data?.failed.length], [201, 1, 0]);
    const betaSave = await saveHours([[b1, beta, 192, 32, 7]]);
    check('hours of a calculated, not submitted site can be corrected', [betaSave.status, await storedOt(b1, beta)], [201, 7]);
    const betaAtAlpha = await saveHours([[b1, alpha, 0, 0, 6]]);
    check('extra hours at the submitted site stay open for a guard another site pays', [betaAtAlpha.status, await storedOt(b1, alpha)], [201, 6]);
    const alphaSave = await saveHours([[a1, alpha, 192, 32, 9]]);
    check('hours of a guard the submitted site pays are refused', [alphaSave.status, await storedOt(a1, alpha)], [409, 0]);
    checkTrue('the refusal names the site to return', /Lock Alpha.*SUBMITTED.*RETURN/.test(alphaSave.message), alphaSave.message);
    const alphaAtBeta = await saveHours([[a1, beta, 0, 0, 99]]);
    check('their extra hours at an open site are refused too, because Alpha pays them', [alphaAtBeta.status, await storedOt(a1, beta)], [409, 10]);
    const mixed = await saveHours([[a2, alpha, 1, 0, 0], [c1, gamma, 192, 32, 3]]);
    check('a mixed sheet saves the open rows and reports the locked one', [mixed.status, mixed.data?.saved.length, mixed.data?.failed.map((f: any) => f.guardId), await storedOt(c1, gamma)], [207, 1, [id(a2.guard)], 3]);

    const remove = (g: any, s: any) => ({ guardId: id(g.guard), siteId: id(s), normalHours: 0, sundayHours: 0, otHours: 0, remove: true });
    const removal = await api('POST', '/attendance/monthly-sheet', { year: YEAR, month: MONTH, entries: [remove(a1, alpha)] });
    const removalMixed = await api('POST', '/attendance/monthly-sheet', { year: YEAR, month: MONTH, entries: [remove(a1, beta), { guardId: id(c1.guard), siteId: id(gamma), normalHours: 192, sundayHours: 32, otHours: 3 }] });
    check('hours of a guard the submitted site pays cannot be removed', [removal.status, removalMixed.status, removalMixed.data?.removed.length, await storedOt(a1, alpha), await storedOt(a1, beta)], [409, 207, 0, 0, 10]);

    const sheet = await ok('GET', `/attendance/monthly-sheet?year=${YEAR}&month=${MONTH}`);
    const flags = Object.fromEntries(sheet.rows.map((r: any) => [`${r.guard.employeeCode}@${r.site.siteName}`, r.payrollLock?.siteName ?? null]));
    check('the sheet marks each row with the payroll that locks it', flags, {
      'LK-A1@Lock Alpha': 'Lock Alpha', 'LK-A2@Lock Alpha': 'Lock Alpha', 'LK-A1@Lock Beta': 'Lock Alpha',
      'LK-B1@Lock Beta': null, 'LK-B1@Lock Alpha': null, 'LK-C1@Lock Gamma': null,
    });

    // ── Daily hours ─────────────────────────────────────────────────────
    const dayAlpha = await ok('POST', '/attendance/day', { siteId: id(alpha), date: DAY, entries: [{ guardId: id(a2.guard), hoursWorked: 12 }, { guardId: id(b1.guard), hoursWorked: 2 }] });
    check('daily entry at the submitted site refuses only the guards it pays', [dayAlpha.saved.map((s: any) => s.guardId), dayAlpha.failed.map((f: any) => f.guardId)], [[id(b1.guard)], [id(a2.guard)]]);
    const dayGamma = await ok('POST', '/attendance/day', { siteId: id(gamma), date: DAY, entries: [{ guardId: id(c1.guard), hoursWorked: 8 }] });
    check('daily entry at another site still works', [dayGamma.saved.length, dayGamma.failed.length], [1, 0]);
    const rosterA = await ok('GET', `/attendance/day?siteId=${id(alpha)}&date=${DAY}`);
    check('the day roster marks the same guards', Object.fromEntries(rosterA.rows.map((r: any) => [r.guard.employeeCode, !!r.payrollLock])), { 'LK-A1': true, 'LK-A2': true, 'LK-B1': false });
    check('a day record of the submitted payroll cannot be voided', (await api('POST', `/attendance/${dailyA._id}/void`, { reason: 'test' })).status, 409);
    check('a day record of another site can', (await api('POST', `/attendance/${dailyB._id}/void`, { reason: 'test' })).status, 200);

    // ── Readiness, calculation and submission of the other sites ────────
    const several = await readiness(alpha, beta, gamma);
    check('readiness of several sites leaves the submitted one out', [several.lock.locked, several.guardCount, several.rows.map((r: any) => r.employeeCode)], [false, 2, ['LK-B1', 'LK-C1']]);
    check('readiness of the submitted site alone is locked', (await readiness(alpha)).lock.locked, true);
    const gammaRun = await calculate(gamma);
    check('another site can be calculated for the first time', [gammaRun.run.status, gammaRun.records.length], ['CALCULATED', 1]);
    check('the submitted site cannot be recalculated', (await act('recalculate', alpha)).status, 409);

    // ── Site assignments ────────────────────────────────────────────────
    const history = (row: any, extra: object = {}) => api('PUT', `/guards/site-assignment/${id(row)}/history`, { effectiveFrom: '2025-01-02', isPrimary: true, reason: 'test', ...extra });
    check('an assignment of the submitted payroll cannot be corrected', (await history(a2.row)).status, 409);
    check('an assignment of another site can', (await history(c1.row)).status, 200);
    const role = (row: any) => api('PUT', `/guards/site-assignment/${id(row)}/role`, { role: 'SITE_LEADER', effectiveFrom: DAY, reason: 'test' });
    check('a post change is refused for a guard the submitted site pays', (await role(a2.row)).status, 409);
    const roleC = await role(c1.row);
    check('a post change works at another site and asks for a recalculation', [roleC.status, /already calculated/.test(roleC.data?.warning || '')], [200, true]);
    const assign = (g: any, s: any) => api('POST', '/guards/assign-site', { guardId: id(g.guard), siteId: id(s), effectiveFrom: DAY });
    check('a guard of the submitted payroll cannot get an extra site', (await assign(a2, gamma)).status, 409);
    check('a new guard cannot join the submitted site this month', (await assign(free, alpha)).status, 409);
    check('a new guard can join an open site', (await assign(free, gamma)).status, 201);
    check('a guard of an open site can get extra work at the submitted site', (await assign(c1, alpha)).status, 201);
    check('an extra site of the submitted payroll cannot be removed', (await api('DELETE', `/guards/site-assignment/${id(a1AtBeta)}`)).status, 409);
    check('an extra site of an open payroll can', (await api('DELETE', `/guards/site-assignment/${id(b1AtAlpha)}`)).status, 200);
    if (new Date(Date.now() + 86400000).getUTCMonth() + 1 === MONTH) {
      check('a guard of the submitted payroll cannot change primary site', (await api('PUT', `/guards/${id(a1.guard)}/primary-site`, { siteId: id(beta) })).status, 409);
      check('nor can another guard become primary at the submitted site', (await api('PUT', `/guards/${id(c1.guard)}/primary-site`, { siteId: id(alpha) })).status, 409);
    } else console.log('SKIP primary-site change: it takes effect tomorrow, which is another month');

    // ── Rates: frozen only where submitted pay used them ────────────────
    const changeRate = (row: any) => api('PATCH', `/guard-payroll/compensations/${id(row)}`, { compensationAmount: 12500, reason: 'test' });
    check('the submitted site\'s rate is frozen', (await changeRate(rateA)).status, 400);
    check('so is a rate that priced extra hours in the submitted pay', (await changeRate(rateB)).status, 400);
    check('a rate only open sites use can be corrected', (await changeRate(rateC)).status, 200);

    // ── Every later step keeps the lock; return opens only that site ────
    check('checked keeps it locked', [(await act('check', alpha)).status, (await saveHours([[a1, alpha, 1, 0, 0]])).status, (await saveHours([[c1, gamma, 192, 32, 4]])).status], [200, 409, 201]);
    check('approved keeps it locked', [(await act('approve', alpha)).status, (await saveHours([[a1, alpha, 1, 0, 0]])).status, (await saveHours([[c1, gamma, 192, 32, 5]])).status], [200, 409, 201]);
    await calculate(beta);
    check('a second site is submitted on its own', (await act('submit', beta)).data?.run.status, 'SUBMITTED');
    check('now both are locked and the third is open', [(await lockInfo()).lockedSites.map((s: any) => [s.siteName, s.status]), (await saveHours([[b1, beta, 1, 0, 0]])).status, (await saveHours([[c1, gamma, 192, 32, 6]])).status],
      [[['Lock Alpha', 'APPROVED'], ['Lock Beta', 'SUBMITTED']], 409, 201]);
    check('a selection of only submitted sites is locked', [(await readiness(alpha, beta)).lock.locked, (await readiness(alpha, beta)).lock.runStatus], [true, 'APPROVED']);
    check('Alpha is returned', (await act('return', alpha, { reason: 'test correction' })).data?.run.status, 'RETURNED');
    check('return opens only that site', [(await saveHours([[a1, alpha, 192, 32, 9]])).status, (await saveHours([[a1, beta, 0, 0, 11]])).status, (await saveHours([[b1, beta, 1, 0, 0]])).status], [201, 201, 409]);

    // ── A payroll made for the whole month at once still locks the month ─
    const legacyId = String((await ok('POST', '/guard-payroll/runs', { periodKey: LEGACY })).run._id);
    await ok('POST', `/guard-payroll/runs/${legacyId}/submit`);
    const legacyMonth: [number, number] = [before.getUTCFullYear(), before.getUTCMonth() + 1];
    const whole = await ok('GET', `/guard-payroll/attendance-lock?periodKey=${LEGACY}`);
    check('a whole-month payroll locks the whole month', [whole.locked, whole.runStatus, (await saveHours([[c1, gamma, 192, 0, 0]], legacyMonth)).status], [true, 'SUBMITTED', 409]);
    check('and does not touch the next month', (await saveHours([[c1, gamma, 192, 32, 7]])).status, 201);

    console.log(`\n${checks} per-site payroll lock checks passed`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (mongoose.connection.db!.databaseName.startsWith('guard_site_lock_')) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
