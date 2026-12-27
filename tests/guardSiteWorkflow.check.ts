/**
 * INDIVIDUAL-SITE GUARD PAYROLL WORKFLOW CHECK
 *
 * Requires an isolated single-node replica set (transactions verified via hello).
 * Default: mongodb://127.0.0.1:27039/guard_site_workflow_<timestamp>?replicaSet=guardSiteRs
 * Override with GUARD_SITE_TEST_URI. Refuses non-local hosts, unverified
 * transaction support, or database names outside guard_site_workflow_*.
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
import { GuardPayrollRun } from '../src/models/GuardPayrollRun';
import { GuardPayrollRecord } from '../src/models/GuardPayrollRecord';
import { registerCorePermissions } from '../src/core/permissions/core.permissions';
import { registerHRPermissions } from '../src/modules/hr/permissions/hr.permissions';
import { registerPayrollPermissions } from '../src/modules/hr/permissions/payroll.permissions';

const r2 = (n: number) => Math.round(n * 100) / 100;
const PERIOD = '2026-10';
const START = new Date('2026-10-01T00:00:00.000Z');
const ASSIGN_FROM = new Date('2025-01-01T00:00:00.000Z');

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

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let cur = '';
  let quoted = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (quoted) {
      if (ch === '"' && line[i + 1] === '"') { cur += '"'; i++; }
      else if (ch === '"') quoted = false;
      else cur += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') { out.push(cur); cur = ''; }
    else cur += ch;
  }
  out.push(cur);
  return out;
}

async function main() {
  const defaultUri = `mongodb://127.0.0.1:27039/guard_site_workflow_${Date.now()}?replicaSet=guardSiteRs`;
  const uri = process.env.GUARD_SITE_TEST_URI || defaultUri;
  const parsed = new URL(uri);
  assert.ok(['127.0.0.1', 'localhost'].includes(parsed.hostname), 'Test database must be local');
  assert.ok(parsed.pathname.replace(/^\//, '').startsWith('guard_site_workflow_'), 'Test database must be isolated');
  assert.ok(parsed.searchParams.get('replicaSet'), 'Test URI must name a replica set');
  if (process.env.PAYROLL_REQUIRE_TRANSACTIONS === 'true') {
    throw new Error('Run this test with PAYROLL_REQUIRE_TRANSACTIONS unset; transaction support is verified by hello, not forced.');
  }

  await mongoose.connect(uri, { serverSelectionTimeoutMS: 8000 });
  // One admin runs the whole payroll here; the two-person rule has its own suite (accountAccess).
  await AccessPolicy.create({ twoPersonRule: false });
  const hello = await mongoose.connection.db!.admin().command({ hello: 1 });
  assert.ok(hello.setName || hello.msg === 'isdbgrid', 'Isolated test database must support transactions');
  assert.ok(hello.isWritablePrimary || hello.msg === 'isdbgrid', 'Replica set must have a writable primary');
  console.log(`PASS isolated transaction-capable database ${parsed.pathname.slice(1)} (setName=${hello.setName || hello.msg})`);

  registerCorePermissions(); registerHRPermissions(); registerPayrollPermissions();
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));

  const password = 'SiteWorkflow-Test-2026!';
  const hash = await bcrypt.hash(password, 10);
  const finance = await User.create({ email: 'site-workflow-finance@vital-test.invalid', password: hash, firstName: 'Finance', lastName: 'Test', role: 'FINANCE_OFFICER', isActive: true });
  const head = await User.create({ email: 'site-workflow-head@vital-test.invalid', password: hash, firstName: 'Head', lastName: 'Test', role: 'HEAD', isActive: true });
  const setupUser = await User.create({ email: 'site-workflow-admin@vital-test.invalid', password: hash, firstName: 'Setup', lastName: 'Test', role: 'SUPER_ADMIN', isActive: true });

  const siteA = await Site.create({ siteName: 'Site Alpha', siteCode: `SWA-${Date.now()}`, location: 'Test only', siteType: 'COMMERCIAL', agreedManpower: 2, actualManpower: 2, taxCenter: 'TAX-A', pensionSite: 'PEN-A' });
  const siteB = await Site.create({ siteName: 'Site Beta', siteCode: `SWB-${Date.now()}`, location: 'Test only', siteType: 'COMMERCIAL', agreedManpower: 1, actualManpower: 1, taxCenter: 'TAX-B', pensionSite: 'PEN-B' });

  await GuardSiteCompensation.create([
    { siteId: siteA._id, compensationAmount: 12000, effectiveFrom: START, isCurrent: true, createdBy: setupUser._id },
    { siteId: siteB._id, compensationAmount: 9000, effectiveFrom: START, isCurrent: true, createdBy: setupUser._id },
  ]);
  await TaxBracket.create({ name: 'Site workflow test tax', kind: 'GUARD', effectiveFrom: START, brackets: [
    { min: 0, max: 2000, rate: 0 },
    { min: 2000, max: null, rate: 10 },
  ] });
  await PensionRule.create({ name: 'Site workflow test pension', kind: 'GUARD', effectiveFrom: START, employeePercent: 7, employerPercent: 11, createdBy: setupUser._id });

  const makeGuard = async (code: string, first: string, siteId: any, bankName: string, accountNumber: string, middleName = '') => {
    const employee = await Employee.create({
      employeeCode: code, firstName: first, middleName: middleName || undefined, lastName: 'Fixture', gender: 'MALE',
      category: 'GUARD', status: 'CONTRACTED', homeSiteId: siteId,
      bankName, accountNumber,
    });
    await Contract.create({ employeeId: employee._id, contractStartDate: ASSIGN_FROM, contractType: 'Full-Time', wage: 12000, pensionEnrolled: true, status: 'ACTIVE' });
    await PrimarySiteAssignment.create({ guardId: employee._id, siteId, role: 'GUARD', isPrimary: true, effectiveFrom: ASSIGN_FROM, standardMonthlyHours: 240, hourlyRate: 0, isCurrent: true });
    return employee;
  };

  const guardA1 = await makeGuard('SW-A1', 'Alpha One', siteA._id, 'Test Bank A', 'TEST-A1-NOT-REAL', 'Middle');
  const guardA2 = await makeGuard('SW-A2', 'Alpha Two', siteA._id, 'Test Bank A', 'TEST-A2-NOT-REAL');
  const guardB1 = await makeGuard('SW-B1', 'Beta One', siteB._id, 'Test Bank B', 'TEST-B1-NOT-REAL');

  // A1 also works extra hours at Site Beta. Those earnings belong to A1's primary-site record.
  await PrimarySiteAssignment.create({ guardId: guardA1._id, siteId: siteB._id, role: 'GUARD', isPrimary: false, effectiveFrom: ASSIGN_FROM, standardMonthlyHours: 240, hourlyRate: 0, isCurrent: true });

  const hours = async (guardId: any, siteId: any, normalHours: number, sundayHours: number, otHours: number) =>
    GuardMonthlyHours.create({ guardId, siteId, periodKey: PERIOD, normalHours, sundayHours, otHours, recordedBy: setupUser._id });
  const a1Hours = await hours(guardA1._id, siteA._id, 200, 16, 0);
  await hours(guardA1._id, siteB._id, 0, 0, 10);
  const a2Hours = await hours(guardA2._id, siteA._id, 192, 8, 4);
  const b1Hours = await hours(guardB1._id, siteB._id, 208, 16, 8);

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve, reject) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    listener.on('error', reject);
  });
  const address = server.address();
  assert.ok(address && typeof address !== 'string');
  const origin = `http://127.0.0.1:${address.port}`;

  const tokens: Record<string, string> = {};
  async function login(user: any) {
    const response = await fetch(`${origin}/api/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email: user.email, password }), signal: AbortSignal.timeout(15000),
    });
    const text = await response.text();
    assert.equal(response.status, 200, `login ${user.email}: ${text}`);
    return (JSON.parse(text) as any).data.token as string;
  }

  async function api(method: string, route: string, who: string, body?: unknown, expected = 200) {
    const response = await fetch(`${origin}/api${route}`, {
      method,
      headers: { 'Content-Type': 'application/json', ...(tokens[who] ? { Authorization: `Bearer ${tokens[who]}` } : {}) },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(20000),
    });
    const text = await response.text();
    let parsedBody: any = null;
    try { parsedBody = JSON.parse(text); } catch { /* CSV or other text */ }
    assert.equal(response.status, expected, `${method} ${route} expected ${expected}, got ${response.status}: ${text}`);
    return { text, body: parsedBody, data: parsedBody?.data };
  }
  async function csv(route: string, expected = 200) {
    const response = await fetch(`${origin}/api${route}`, {
      headers: { Authorization: `Bearer ${tokens.finance}` }, signal: AbortSignal.timeout(20000),
    });
    const text = await response.text();
    assert.equal(response.status, expected, `GET ${route} expected ${expected}, got ${response.status}: ${text}`);
    return text;
  }
  const recordsForSite = async (runId: string, siteId: string) =>
    GuardPayrollRecord.find({ runId, 'primarySite.siteId': siteId }).sort({ 'snapshot.employeeCode': 1 }).lean();
  const snapshot = (docs: any[]) => JSON.stringify(docs);
  const workflowStatus = async (runId: string, siteId: string) => {
    const run: any = await GuardPayrollRun.findById(runId).lean();
    return run?.siteWorkflows?.find((w: any) => String(w.siteId) === siteId)?.status;
  };

  try {
    tokens.finance = await login(finance);
    tokens.head = await login(head);

    // ── 1. Readiness follows PRIMARY site scope ─────────────────────────
    const readyA = (await api('GET', `/guard-payroll/readiness?periodKey=${PERIOD}&siteIds=${siteA._id}`, 'finance')).data;
    check('site A readiness includes only primary-site guards', [readyA.guardCount, readyA.readyCount, readyA.scoped], [2, 2, true]);
    const readyB = (await api('GET', `/guard-payroll/readiness?periodKey=${PERIOD}&siteIds=${siteB._id}`, 'finance')).data;
    check('site B readiness excludes the additional-site guard', [readyB.guardCount, readyB.readyCount], [1, 1]);
    check('head cannot calculate', (await api('POST', '/guard-payroll/runs', 'head', { periodKey: PERIOD, siteId: siteA._id }, 403)).body?.success, false);

    // ── 2. Calculate Site A, then Site B, independently ────────────────
    const calcA = (await api('POST', '/guard-payroll/runs', 'finance', { periodKey: PERIOD, siteId: String(siteA._id) }, 201)).data;
    const runId = String(calcA.run._id);
    check('site A calculates only its two primary-site guards', [calcA.run.status, calcA.records.length, calcA.run.totals.guards, calcA.records.map((r: any) => r.snapshot.employeeCode)], ['CALCULATED', 2, 2, ['SW-A1', 'SW-A2']]);
    check('site A scope is recorded', [calcA.partial.scopeSiteId, calcA.partial.scopeSiteName, calcA.partial.partial], [String(siteA._id), 'Site Alpha', false]);
    const fullNameRecord = calcA.records.find((r: any) => r.snapshot.employeeCode === 'SW-A1');
    check('payroll snapshot includes the guard middle name', fullNameRecord.snapshot.fullName, 'Alpha One Middle Fixture');
    await GuardPayrollRecord.updateOne({ _id: fullNameRecord._id }, { $set: { 'snapshot.fullName': 'Alpha One Fixture' } }).orFail();
    const refreshedA = (await api('GET', `/guard-payroll/runs/${runId}?siteId=${siteA._id}`, 'finance')).data;
    check('older saved snapshot still displays the live full name', refreshedA.records.find((r: any) => r.snapshot.employeeCode === 'SW-A1').snapshot.fullName, 'Alpha One Middle Fixture');
    await GuardPayrollRecord.updateOne({ _id: fullNameRecord._id }, { $set: { 'snapshot.fullName': 'Alpha One Middle Fixture' } }).orFail();
    const aTotals = calcA.run.totals;
    const aRecordsBeforeB = snapshot(await recordsForSite(runId, String(siteA._id)));

    const calcB = (await api('POST', '/guard-payroll/runs', 'finance', { periodKey: PERIOD, siteId: String(siteB._id) }, 201)).data;
    check('site B reuses the monthly container but has its own status and records', [String(calcB.run._id), calcB.run.status, calcB.records.length, calcB.run.totals.guards, calcB.records.map((r: any) => r.snapshot.employeeCode)], [runId, 'CALCULATED', 1, 1, ['SW-B1']]);
    check('calculating site B did not change site A records', snapshot(await recordsForSite(runId, String(siteA._id))), aRecordsBeforeB);
    check('site A still reports its own totals after site B calculation', (await api('GET', `/guard-payroll/runs/${runId}?siteId=${siteA._id}`, 'finance')).data.run.totals, aTotals);
    const containerAfterBoth = await GuardPayrollRun.findById(runId).lean();
    check('monthly container totals equal both sites combined', [containerAfterBoth?.totals.guards, containerAfterBoth?.siteWorkflows?.length], [3, 2]);

    // ── 3. Recalculate Site A; Site B must stay byte-for-byte identical ─
    await GuardMonthlyHours.updateOne({ _id: a2Hours._id }, { $set: { normalHours: 200 } }).orFail();
    const bBeforeARecalc = snapshot(await recordsForSite(runId, String(siteB._id)));
    const recalcA = (await api('POST', `/guard-payroll/runs/${runId}/recalculate`, 'finance', { siteId: String(siteA._id) })).data;
    check('site A recalculates with changed hours', [recalcA.run.status, recalcA.records.length, recalcA.run.totals.netPay !== aTotals.netPay], ['CALCULATED', 2, true]);
    check('recalculating site A leaves site B records untouched', snapshot(await recordsForSite(runId, String(siteB._id))), bBeforeARecalc);
    check('site B workflow remains CALCULATED after site A recalculation', await workflowStatus(runId, String(siteB._id)), 'CALCULATED');
    const aBeforeStale = snapshot(await recordsForSite(runId, String(siteA._id)));

    // ── 4. Site B input changes must not block Site A submission ───────
    await GuardMonthlyHours.updateOne({ _id: b1Hours._id }, { $set: { normalHours: 216 } }).orFail();
    const submittedA = (await api('POST', `/guard-payroll/runs/${runId}/submit`, 'finance', { siteId: String(siteA._id) })).data;
    check('site A submits while site B inputs are stale', [submittedA.run.status, submittedA.records.length, submittedA.records.every((r: any) => r.primarySite.siteCode === siteA.siteCode)], ['SUBMITTED', 2, true]);
    check('site B stays CALCULATED after site A submit', await workflowStatus(runId, String(siteB._id)), 'CALCULATED');

    const staleB = await api('POST', `/guard-payroll/runs/${runId}/submit`, 'finance', { siteId: String(siteB._id) }, 409);
    checkTrue('stale site B is refused with a recalculation message', /recalculate this site/i.test(staleB.body?.message || ''), staleB.body?.message);
    check('site B records did not change when its stale submit was refused', snapshot(await recordsForSite(runId, String(siteB._id))), bBeforeARecalc);

    // ── 5. Exports are blocked until approval ──────────────────────────
    for (const [label, route] of [
      ['bank', `/guard-payroll/runs/${runId}/export/bank?siteId=${siteA._id}`],
      ['tax', `/guard-payroll/runs/${runId}/export/tax?siteId=${siteA._id}`],
      ['pension', `/guard-payroll/runs/${runId}/export/pension?siteId=${siteA._id}`],
    ] as const) {
      const blocked = await api('GET', route, 'finance', undefined, 409);
      checkTrue(`${label} export blocked before approval with status explanation`, /must be APPROVED or PAID|is SUBMITTED|is CALCULATED/.test(blocked.body?.message || ''), blocked.body?.message);
    }

    // ── 6. Site A check + approval; permissions stay separate ──────────
    const checkedA = (await api('POST', `/guard-payroll/runs/${runId}/check`, 'finance', { siteId: String(siteA._id) })).data;
    check('site A moves to CHECKED', checkedA.run.status, 'CHECKED');
    check('finance cannot approve', (await api('POST', `/guard-payroll/runs/${runId}/approve`, 'finance', { siteId: String(siteA._id) }, 403)).body?.success, false);
    const approvedA = (await api('POST', `/guard-payroll/runs/${runId}/approve`, 'head', { siteId: String(siteA._id) })).data;
    check('site A moves to APPROVED by HEAD', approvedA.run.status, 'APPROVED');
    check('site B remains CALCULATED after site A approval', await workflowStatus(runId, String(siteB._id)), 'CALCULATED');
    const aApprovedRecords = snapshot(await recordsForSite(runId, String(siteA._id)));
    check('finalized site A cannot recalculate', (await api('POST', `/guard-payroll/runs/${runId}/recalculate`, 'finance', { siteId: String(siteA._id) }, 409)).body?.success, false);
    check('refused finalized recalculation leaves site A records unchanged', snapshot(await recordsForSite(runId, String(siteA._id))), aApprovedRecords);

    // ── 7. Site A exports use only Site A approved data ────────────────
    const bankA = await csv(`/guard-payroll/runs/${runId}/export/bank?siteId=${siteA._id}`);
    const bankALines = bankA.trim().split('\n').map(parseCsvLine);
    const bankARows = bankALines.slice(1);
    check('site A bank CSV has only site A guards', bankARows.map((r) => r[0]), ['SW-A1', 'SW-A2']);
    check('site A bank CSV excludes site B and includes site B extra work in A1 pay', [bankA.includes('SW-B1'), bankARows.some((r) => Number(r[4]) > 0)], [false, true]);
    check('site A bank total equals approved site A net pay', r2(bankARows.reduce((sum, r) => sum + Number(r[4]), 0)), r2(approvedA.run.totals.netPay));
    const bankARepeat = await csv(`/guard-payroll/runs/${runId}/export/bank?siteId=${siteA._id}`);
    check('repeat bank export is deterministic', bankARepeat, bankA);

    const taxA = await csv(`/guard-payroll/runs/${runId}/export/tax?siteId=${siteA._id}`);
    const taxARows = taxA.trim().split('\n').map(parseCsvLine).slice(1);
    check('site A tax CSV has only site A guards', taxARows.map((r) => r[1]), ['SW-A1', 'SW-A2']);
    check('site A tax CSV uses site A tax center and period', [taxARows.every((r) => r[0] === 'TAX-A' && r[7] === PERIOD), taxA.includes('SW-B1')], [true, false]);
    check('site A tax total equals approved site A tax', r2(taxARows.reduce((sum, r) => sum + Number(r[6]), 0)), r2(approvedA.run.totals.incomeTax));
    await csv(`/guard-payroll/runs/${runId}/export/tax?siteId=${siteA._id}&taxBranch=${encodeURIComponent('TAX-A')}`);
    await csv(`/guard-payroll/runs/${runId}/export/tax?siteId=${siteA._id}&taxBranch=${encodeURIComponent('TAX-B')}`, 400);

    const pensionA = await csv(`/guard-payroll/runs/${runId}/export/pension?siteId=${siteA._id}`);
    const pensionARows = pensionA.trim().split('\n').map(parseCsvLine).slice(1);
    check('site A pension CSV has only site A guards', pensionARows.map((r) => r[1]), ['SW-A1', 'SW-A2']);
    check('site A pension CSV uses site A pension center and period', [pensionARows.every((r) => r[0] === 'PEN-A' && r[8] === PERIOD), pensionA.includes('SW-B1')], [true, false]);
    check('site A pension employee total equals approved site A employee pension', r2(pensionARows.reduce((sum, r) => sum + Number(r[5]), 0)), r2(approvedA.run.totals.employeePension));
    check('site A pension employer total equals approved site A employer pension', r2(pensionARows.reduce((sum, r) => sum + Number(r[6]), 0)), r2(approvedA.run.totals.employerPension));

    // Site B is still unapproved, so all three B exports stay blocked.
    for (const route of ['bank', 'tax', 'pension']) {
      const blocked = await api('GET', `/guard-payroll/runs/${runId}/export/${route}?siteId=${siteB._id}`, 'finance', undefined, 409);
      checkTrue(`unapproved site B ${route} export explains current status`, /site B|Site Beta|CALCULATED/i.test(blocked.body?.message || ''), blocked.body?.message);
    }

    // ── 8. Finish Site B after recalculation; Site A stays untouched ───
    const recalcB = (await api('POST', `/guard-payroll/runs/${runId}/recalculate`, 'finance', { siteId: String(siteB._id) })).data;
    check('site B recalculates its changed hours', [recalcB.run.status, recalcB.records.length, recalcB.records[0].primarySite.normalHours], ['CALCULATED', 1, 216]);
    check('recalculating site B leaves approved site A records untouched', snapshot(await recordsForSite(runId, String(siteA._id))), aApprovedRecords);
    check('approved site A status unchanged after site B recalculation', await workflowStatus(runId, String(siteA._id)), 'APPROVED');
    await api('POST', `/guard-payroll/runs/${runId}/submit`, 'finance', { siteId: String(siteB._id) });
    await api('POST', `/guard-payroll/runs/${runId}/check`, 'finance', { siteId: String(siteB._id) });
    const approvedB = (await api('POST', `/guard-payroll/runs/${runId}/approve`, 'head', { siteId: String(siteB._id) })).data;
    check('site B moves to APPROVED independently', approvedB.run.status, 'APPROVED');
    check('approved site A records still untouched after site B approval', snapshot(await recordsForSite(runId, String(siteA._id))), aApprovedRecords);

    const bankB = await csv(`/guard-payroll/runs/${runId}/export/bank?siteId=${siteB._id}`);
    const bankBRows = bankB.trim().split('\n').map(parseCsvLine).slice(1);
    check('site B bank CSV has only site B guard', bankBRows.map((r) => r[0]), ['SW-B1']);
    check('site B bank total equals approved site B net pay', r2(bankBRows.reduce((sum, r) => sum + Number(r[4]), 0)), r2(approvedB.run.totals.netPay));
    const taxB = await csv(`/guard-payroll/runs/${runId}/export/tax?siteId=${siteB._id}`);
    const taxBRows = taxB.trim().split('\n').map(parseCsvLine).slice(1);
    check('site B tax CSV has only site B guard and center', [taxBRows.map((r) => r[1]), taxBRows.every((r) => r[0] === 'TAX-B')], [['SW-B1'], true]);
    check('site B tax total equals approved site B tax', r2(taxBRows.reduce((sum, r) => sum + Number(r[6]), 0)), r2(approvedB.run.totals.incomeTax));
    const pensionB = await csv(`/guard-payroll/runs/${runId}/export/pension?siteId=${siteB._id}`);
    const pensionBRows = pensionB.trim().split('\n').map(parseCsvLine).slice(1);
    check('site B pension CSV has only site B guard and center', [pensionBRows.map((r) => r[1]), pensionBRows.every((r) => r[0] === 'PEN-B')], [['SW-B1'], true]);
    check('site B pension employee total equals approved site B employee pension', r2(pensionBRows.reduce((sum, r) => sum + Number(r[5]), 0)), r2(approvedB.run.totals.employeePension));
    check('site B pension employer total equals approved site B employer pension', r2(pensionBRows.reduce((sum, r) => sum + Number(r[6]), 0)), r2(approvedB.run.totals.employerPension));

    // Whole-run export after both sites are approved includes both sites and totals reconcile.
    const bankAll = await csv(`/guard-payroll/runs/${runId}/export/bank`);
    const bankAllRows = bankAll.trim().split('\n').map(parseCsvLine).slice(1);
    check('whole-run bank CSV has all three guards', bankAllRows.map((r) => r[0]).sort(), ['SW-A1', 'SW-A2', 'SW-B1']);
    check('whole-run bank total equals both approved sites combined', r2(bankAllRows.reduce((sum, r) => sum + Number(r[4]), 0)), r2(approvedA.run.totals.netPay + approvedB.run.totals.netPay));

    // ── 9. Legacy whole-period (no site selected) workflow still works ──
    const LEGACY = '2026-11';
    const legacyHours = async (guardId: any, siteId: any, normalHours: number, sundayHours: number, otHours: number) =>
      GuardMonthlyHours.create({ guardId, siteId, periodKey: LEGACY, normalHours, sundayHours, otHours, recordedBy: setupUser._id });
    await legacyHours(guardA1._id, siteA._id, 200, 16, 0);
    await legacyHours(guardA1._id, siteB._id, 0, 0, 10);
    await legacyHours(guardA2._id, siteA._id, 200, 8, 4);
    await legacyHours(guardB1._id, siteB._id, 216, 16, 8);
    const legacy = (await api('POST', '/guard-payroll/runs', 'finance', { periodKey: LEGACY }, 201)).data;
    check('legacy whole-period calculate has no site workflows and all guards', [legacy.run.status, legacy.run.siteWorkflows?.length || 0, legacy.records.length], ['CALCULATED', 0, 3]);
    const legacyId = String(legacy.run._id);
    await api('POST', `/guard-payroll/runs/${legacyId}/submit`, 'finance');
    const legacyChecked = (await api('POST', `/guard-payroll/runs/${legacyId}/check`, 'finance')).data;
    check('legacy whole-period workflow reaches CHECKED', legacyChecked.run.status, 'CHECKED');
    const legacyApproved = (await api('POST', `/guard-payroll/runs/${legacyId}/approve`, 'head')).data;
    check('legacy whole-period workflow reaches APPROVED', legacyApproved.run.status, 'APPROVED');
    const legacyBank = await csv(`/guard-payroll/runs/${legacyId}/export/bank`);
    const legacyBankRows = legacyBank.trim().split('\n').map(parseCsvLine).slice(1);
    check('legacy bank export has all three guards and reconciles', [legacyBankRows.length, r2(legacyBankRows.reduce((sum, r) => sum + Number(r[4]), 0))], [3, r2(legacyApproved.run.totals.netPay)]);
    for (const report of ['tax', 'pension']) {
      const legacyCsv = await csv(`/guard-payroll/runs/${legacyId}/export/${report}`);
      check(`legacy ${report} export returns CSV rows`, [legacyCsv.includes('Employee Code'), legacyCsv.trim().split('\n').length], [true, 4]);
    }
    check('legacy finalized recalculation is refused', (await api('POST', `/guard-payroll/runs/${legacyId}/recalculate`, 'finance', undefined, 409)).body?.success, false);

    console.log(`\n${checks} individual-site + legacy workflow checks passed`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    await mongoose.disconnect();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
