/**
 * REMOVING SAVED MONTHLY HOURS
 *
 * Hours saved for the wrong guard must be removable: the sheet goes, payroll no
 * longer counts it, and the history keeps what was removed and by whom.
 *
 * Needs a local replica set. Set MONTHLY_REMOVE_TEST_URI to
 * mongodb://127.0.0.1:<port>/monthly_remove_<anything>?replicaSet=<name>.
 * The database is dropped at the end.
 */
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import app from '../src/app';
import { Site } from '../src/models/Site';
import { Employee } from '../src/models/Employee';
import { PrimarySiteAssignment } from '../src/models/PrimarySiteAssignment';
import { GuardMonthlyHours } from '../src/models/GuardMonthlyHours';
import { GuardAttendanceRecord } from '../src/models/GuardAttendanceRecord';
import { AuditLog } from '../src/models/AuditLog';
import { User } from '../src/models/User';
import { registerCorePermissions } from '../src/core/permissions/core.permissions';
import { registerHRPermissions } from '../src/modules/hr/permissions/hr.permissions';
import { registerPayrollPermissions } from '../src/modules/hr/permissions/payroll.permissions';

let passed = 0, failed = 0;
function check(name: string, actual: unknown, expected: unknown) {
  try { assert.deepEqual(actual, expected); passed++; console.log(`PASS ${name}`); }
  catch { failed++; console.log(`FAIL: ${name}\n  got  ${JSON.stringify(actual)}\n  want ${JSON.stringify(expected)}`); }
}

const FROM = new Date('2025-01-01T00:00:00.000Z');

async function main() {
  const uri = process.env.MONTHLY_REMOVE_TEST_URI || '';
  assert.ok(uri, 'Set MONTHLY_REMOVE_TEST_URI');
  const parsed = new URL(uri);
  assert.ok(['127.0.0.1', 'localhost'].includes(parsed.hostname), 'Test database must be local');
  assert.ok(parsed.pathname.slice(1).startsWith('monthly_remove_'), 'Test database must be isolated');
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 8000 });
  registerCorePermissions(); registerHRPermissions(); registerPayrollPermissions();
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));

  const password = 'MonthlyRemove-Test-2026!';
  const hash = await bcrypt.hash(password, 4);
  const admin = await User.create({ email: 'remove-admin@vital-test.invalid', password: hash, firstName: 'Admin', lastName: 'Test', role: 'SUPER_ADMIN', isActive: true });
  const reader = await User.create({ email: 'remove-reader@vital-test.invalid', password: hash, firstName: 'Reader', lastName: 'Test', role: 'HR_ADMIN', isActive: true, accessSet: true, accessModules: ['operations', 'hr'], accessActions: ['guard-attendance.read'] } as any);
  const site = (siteName: string, siteCode: string) => Site.create({ siteName, siteCode, location: 'Test only', siteType: 'COMMERCIAL', agreedManpower: 2, actualManpower: 2 } as any);
  const [alpha, beta] = [await site('Remove Alpha', 'RMA'), await site('Remove Beta', 'RMB')];
  const guard = async (code: string) => Employee.create({ employeeCode: code, firstName: code, lastName: 'Fixture', gender: 'MALE', category: 'GUARD', status: 'CONTRACTED' } as any);
  const post = (g: any, s: any, isPrimary: boolean) => PrimarySiteAssignment.create({ guardId: g._id, siteId: s._id, role: 'GUARD', isPrimary, effectiveFrom: FROM, standardMonthlyHours: 240, hourlyRate: 0, isCurrent: true });
  const [right, wrong, gone] = [await guard('RM-1'), await guard('RM-2'), await guard('RM-3')];
  await post(right, alpha, true); await post(wrong, alpha, true); await post(wrong, beta, false);

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve, reject) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    listener.on('error', reject);
  });
  const origin = `http://127.0.0.1:${(server.address() as any).port}/api`;
  const signIn = async (email: string) => {
    const login: any = await (await fetch(`${origin}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email, password }) })).json();
    return async (method: string, route: string, body?: unknown) => {
      const res = await fetch(`${origin}${route}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${login.data.token}` }, ...(body ? { body: JSON.stringify(body) } : {}) });
      const json: any = await res.json();
      return { status: res.status, data: json?.data, message: String(json?.message || '') };
    };
  };
  const entry = (g: any, s: any, normalHours = 0, sundayHours = 0, otHours = 0, more: object = {}) => ({ guardId: String(g._id ?? g), siteId: String(s._id ?? s), normalHours, sundayHours, otHours, ...more });
  const stored = async () => (await GuardMonthlyHours.find({ periodKey: '2026-12' }).lean()).map((h) => [[right, wrong, gone].find((g) => String(g._id) === String(h.guardId))!.employeeCode, String(h.siteId) === String(alpha._id) ? 'A' : 'B', h.normalHours, h.sundayHours, h.otHours]).sort();

  try {
    const boss = await signIn(admin.email), viewer = await signIn(reader.email);
    const save = (...entries: object[]) => boss('POST', '/attendance/monthly-sheet', { year: 2026, month: 12, entries });
    const outcome = (r: any) => [r.status, r.data?.saved?.length, r.data?.removed?.length, r.data?.failed?.length];
    const paidHours = async (g: any) => { const r = (await boss('GET', '/attendance/monthly-sheet/payroll-hours?year=2026&month=12')).data; const list = Array.isArray(r) ? r : r.rows ?? r.guards ?? Object.values(r); return list.find((x: any) => String(x?.guardId) === String(g._id))?.totals ?? null; };

    check('hours are saved for two guards', outcome(await save(entry(right, alpha, 208, 32), entry(wrong, alpha, 208, 32, 12, { notes: 'typed by mistake' }), entry(wrong, beta, 0, 0, 7))).slice(0, 2), [201, 3]);
    check('payroll counts the wrong ones', (await paidHours(wrong))?.otHours, 19);

    // ── What went wrong before: an empty row could not be saved ─────────
    const empty = await save(entry(wrong, alpha));
    check('an empty row alone still removes nothing', [outcome(empty)[3], (await stored()).length], [1, 3]);

    const off = await save(entry(wrong, alpha, 0, 0, 0, { remove: true }));
    check('saved hours can be removed', [outcome(off), await stored()], [[201, 0, 1, 0], [['RM-1', 'A', 208, 32, 0], ['RM-2', 'B', 0, 0, 7]]]);
    check('payroll no longer counts them', (await paidHours(wrong)), { normalHours: 0, sundayHours: 0, otHours: 7 });
    const row = (await boss('GET', '/attendance/monthly-sheet?year=2026&month=12')).data.rows.find((r: any) => r.guard.employeeCode === 'RM-2' && r.site.siteName === 'Remove Alpha');
    check('the row is empty again', row?.sheet, null);

    const log: any = await AuditLog.findOne({ action: 'GUARD_MONTHLY_HOURS_DELETE' }).lean();
    check('the history keeps what was removed and by whom', [String(log?.userId), log?.oldValues && { ...log.oldValues, recordedBy: String(log.oldValues.recordedBy) }], [String(admin._id), {
      normalHours: 208, sundayHours: 32, otHours: 12, notes: 'typed by mistake', periodKey: '2026-12', guardId: String(wrong._id), siteId: String(alpha._id), recordedBy: String(admin._id),
    }]);

    check('removing again changes nothing', [outcome(await save(entry(wrong, alpha, 0, 0, 0, { remove: true }))), (await stored()).length, await AuditLog.countDocuments({ action: 'GUARD_MONTHLY_HOURS_DELETE' })], [[201, 0, 1, 0], 2, 1]);
    check('the right hours can be entered again', [outcome(await save(entry(wrong, alpha, 104, 16))), (await stored()).length], [[201, 1, 0, 0], 3]);

    const both = await save(entry(right, alpha, 208, 32, 4), entry(wrong, beta, 0, 0, 0, { remove: true }));
    check('one save can change one row and remove another', [outcome(both), await stored()], [[201, 1, 1, 0], [['RM-1', 'A', 208, 32, 4], ['RM-2', 'A', 104, 16, 0]]]);

    // ── Refusals ────────────────────────────────────────────────────────
    check('hours and remove together are refused', [outcome(await save(entry(right, alpha, 5, 0, 0, { remove: true })))[3], (await stored()).length], [1, 2]);
    check('an id that is not one guard removes nothing', [outcome(await save({ guardId: { $ne: null }, siteId: { $ne: null }, normalHours: 0, sundayHours: 0, otHours: 0, remove: true }))[3], (await stored()).length], [1, 2]);
    check('another month is not touched', [outcome(await boss('POST', '/attendance/monthly-sheet', { year: 2026, month: 11, entries: [entry(right, alpha, 0, 0, 0, { remove: true })] })), (await stored()).length], [[201, 0, 1, 0], 2]);
    check('an account that may only read is refused', [(await viewer('POST', '/attendance/monthly-sheet', { year: 2026, month: 12, entries: [entry(right, alpha, 0, 0, 0, { remove: true })] })).status, (await stored()).length], [403, 2]);

    // ── Hours at a site the guard is no longer at, and daily records ────
    await GuardMonthlyHours.create({ guardId: gone._id, siteId: beta._id, periodKey: '2026-12', normalHours: 0, sundayHours: 0, otHours: 30, recordedBy: admin._id });
    check('hours at a site without a posting can be removed', [outcome(await save(entry(gone, beta, 0, 0, 0, { remove: true }))), (await stored()).length], [[201, 0, 1, 0], 2]);
    await GuardAttendanceRecord.create({ guardId: wrong._id, siteId: alpha._id, date: '2026-12-02', dayOfMonth: 2, periodKey: '2026-12', hoursWorked: 8, status: 'ACTIVE', source: 'HR_MANUAL', recordedBy: admin._id } as any);
    await save(entry(wrong, alpha, 0, 0, 0, { remove: true }));
    check('after removing, payroll uses the daily records if there are any', await paidHours(wrong), { normalHours: 8, sundayHours: 0, otHours: 0 });
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (mongoose.connection.db!.databaseName.startsWith('monthly_remove_')) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
  console.log(failed ? `\nFAILED — ${passed} ok, ${failed} failed` : `\nAll ${passed} checks passed.`);
  if (failed) process.exitCode = 1;
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
