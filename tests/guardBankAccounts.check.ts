/**
 * GUARD BANK ACCOUNTS FROM A SPREADSHEET CHECK
 *
 * Uploading a list must never save by itself, must point out what looks wrong,
 * must save exactly what was checked and ticked, and must let the bank file of
 * an already submitted payroll use an account that was missing at calculation,
 * without ever replacing an account the payroll already holds.
 *
 * All guards and account numbers are made up.
 * Requires an isolated local replica set, like guardSiteLock.check.ts.
 * Default: mongodb://127.0.0.1:27039/guard_bank_accounts_<timestamp>?replicaSet=guardSiteRs
 * Override with GUARD_BANK_TEST_URI. The database is dropped at the end.
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import * as xlsx from 'xlsx';
import app from '../src/app';
import { ETHIOPIAN_BANKS, bankValue } from '../src/common/ethiopianBanks';
import { Site } from '../src/models/Site';
import { Employee } from '../src/models/Employee';
import { Contract } from '../src/models/Contract';
import { PrimarySiteAssignment } from '../src/models/PrimarySiteAssignment';
import { GuardMonthlyHours } from '../src/models/GuardMonthlyHours';
import { GuardPayrollRecord } from '../src/models/GuardPayrollRecord';
import { GuardSiteCompensation } from '../src/models/GuardSiteCompensation';
import { TaxBracket } from '../src/models/TaxBracket';
import { PensionRule } from '../src/models/PensionRule';
import { AccessPolicy } from '../src/models/AccessPolicy';
import { AuditLog } from '../src/models/AuditLog';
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

const now = new Date();
const PERIOD = `${now.getUTCFullYear()}-${String(now.getUTCMonth() + 1).padStart(2, '0')}`;
const FROM = new Date('2025-01-01T00:00:00.000Z');
const HEAD = ['Guard code', 'Name in the system', 'Site', 'Bank', 'Account number'];

type Cell = string | number;
function book(rows: Cell[][], type: 'xlsx' | 'csv' = 'xlsx', before: Cell[][] = []): Buffer {
  const workbook = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(workbook, xlsx.utils.aoa_to_sheet([['Read me first']]), 'About');
  xlsx.utils.book_append_sheet(workbook, xlsx.utils.aoa_to_sheet([...before, ...rows]), 'List');
  if (type === 'csv') return Buffer.from(xlsx.utils.sheet_to_csv(workbook.Sheets.List), 'utf8');
  return xlsx.write(workbook, { type: 'buffer', bookType: type });
}

async function main() {
  // The page and the server must offer the same banks.
  const pageBanks = [...fs.readFileSync(path.resolve(__dirname, '../../erpfront/src/lib/ethiopianBanks.ts'), 'utf8').matchAll(/value: '([^']+)', fullName: '([^']+)'/g)].map((m) => [m[1], m[2]]);
  check('the server knows every bank the page offers', pageBanks.map(([value]) => value), ETHIOPIAN_BANKS.map((b) => b.value));
  check('and understands its full name', pageBanks.filter(([value, name]) => bankValue(name) !== value), []);

  const uri = process.env.GUARD_BANK_TEST_URI || `mongodb://127.0.0.1:27039/guard_bank_accounts_${Date.now()}?replicaSet=guardSiteRs`;
  const parsed = new URL(uri);
  assert.ok(['127.0.0.1', 'localhost'].includes(parsed.hostname), 'Test database must be local');
  assert.ok(parsed.pathname.slice(1).startsWith('guard_bank_accounts_'), 'Test database must be isolated');
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 8000 });
  registerCorePermissions(); registerHRPermissions(); registerPayrollPermissions();
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
  await AccessPolicy.create({ twoPersonRule: false });

  const password = 'BankList-Test-2026!';
  const hash = await bcrypt.hash(password, 4);
  const person = (name: string, extra: object) => User.create({ email: `${name}@vital-test.invalid`, password: hash, firstName: name, lastName: 'Test', isActive: true, ...extra } as any);
  const admin = await person('bank-admin', { role: 'SUPER_ADMIN' });
  await person('bank-editor', { role: 'HR_ADMIN', accessSet: true, accessModules: ['hr', 'operations'], accessActions: ['employee.read', 'employee.update', 'guard.read'] });
  await person('bank-reader', { role: 'HR_ADMIN', accessSet: true, accessModules: ['hr', 'operations'], accessActions: ['employee.read', 'contract.read', 'guard.read'] });
  await person('bank-both', { role: 'HR_ADMIN', accessSet: true, accessModules: ['hr'], accessActions: ['employee.read', 'employee.update', 'contract.read'] });

  const site = await Site.create({ siteName: 'Bank Alpha', siteCode: `BKA-${Date.now()}`, location: 'Test only', siteType: 'COMMERCIAL', agreedManpower: 2, actualManpower: 2 } as any);
  await GuardSiteCompensation.create({ siteId: site._id, compensationAmount: 12000, effectiveFrom: FROM, isCurrent: true, createdBy: admin._id });
  await TaxBracket.create({ name: 'Bank test tax', kind: 'GUARD', effectiveFrom: FROM, brackets: [{ min: 0, max: 2000, rate: 0 }, { min: 2000, max: null, rate: 10 }] });
  await PensionRule.create({ name: 'Bank test pension', kind: 'GUARD', effectiveFrom: FROM, employeePercent: 7, employerPercent: 11, createdBy: admin._id });

  const guard = (code: string, extra: object = {}) => Employee.create({ employeeCode: code, firstName: 'Guard', middleName: code.slice(-2), lastName: 'Fixture', gender: 'MALE', category: 'GUARD', status: 'CONTRACTED', ...extra } as any);
  const many = await Promise.all(['01', '02', '03', '04', '05', '06', '07', '08'].map((n) => guard(`BK-${n}`)));
  const paid = many[0], kept = await guard('BK-20', { bankName: 'Dashen', accountNumber: '55500001111122', bankBranch: 'Old branch' });
  await guard('BK-21', { bankName: 'Awash', accountNumber: '013200000000021' });
  await guard('BK-22', { status: 'INACTIVE' });
  await guard('BK-23', { accountNumber: '013200000000023' });
  await Employee.create({ employeeCode: 'ST-01', firstName: 'Office', lastName: 'Person', gender: 'FEMALE', category: 'OFFICE_STAFF', status: 'ACTIVE', bankName: 'CBE', accountNumber: '1000999988887' } as any);
  for (const g of [paid, kept]) {
    await Contract.create({ employeeId: g._id, contractStartDate: FROM, contractType: 'Full-Time', wage: 12000, pensionEnrolled: true, status: 'ACTIVE' });
    await PrimarySiteAssignment.create({ guardId: g._id, siteId: site._id, role: 'GUARD', isPrimary: true, effectiveFrom: FROM, standardMonthlyHours: 240, hourlyRate: 0, isCurrent: true });
    await GuardMonthlyHours.create({ guardId: g._id, siteId: site._id, periodKey: PERIOD, normalHours: 192, sundayHours: 32, otHours: 0, recordedBy: admin._id });
  }

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve, reject) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    listener.on('error', reject);
  });
  const origin = `http://127.0.0.1:${(server.address() as any).port}/api`;
  let token = '';
  const headers = (): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {});
  async function api(method: string, route: string, body?: unknown) {
    const response = await fetch(`${origin}${route}`, { method, headers: { 'Content-Type': 'application/json', ...headers() }, ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(20000) });
    const text = await response.text();
    let json: any = {};
    try { json = JSON.parse(text); } catch { /* a file */ }
    return { status: response.status, data: json?.data, message: String(json?.message || ''), text };
  }
  async function upload(step: 'preview' | 'save', file: Buffer | null, fields: Record<string, string> = {}) {
    const form = new FormData();
    if (file) form.append('file', new Blob([new Uint8Array(file)]), 'list.xlsx');
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    const response = await fetch(`${origin}/guards/bank-accounts/${step}`, { method: 'POST', headers: headers(), body: form, signal: AbortSignal.timeout(20000) });
    const json: any = await response.json();
    return { status: response.status, data: json?.data, message: String(json?.message || '') };
  }
  const signIn = async (name: string) => { token = ''; token = (await api('POST', '/auth/login', { email: `${name}@vital-test.invalid`, password })).data.token; };
  const account = async (code: string) => { const e = await Employee.findOne({ employeeCode: code }).lean(); return [e?.bankName ?? null, e?.accountNumber ?? null]; };
  const statuses = (data: any) => Object.fromEntries(data.rows.map((r: any) => [r.employeeCode || `row ${r.row}`, r.status]));
  const notes = (data: any, code: string) => data.rows.find((r: any) => r.employeeCode === code)?.notes.map((n: any) => n.code);
  const save = (file: Buffer, digest: string, codes: string[], extra: Record<string, string> = {}) => upload('save', file, { digest, codes: JSON.stringify(codes), fileName: 'test list.xlsx', ...extra });

  try {
    // ── Who may use it ──────────────────────────────────────────────────
    const simple = book([HEAD, ['BK-02', '', '', 'Awash', '013200000000002']]);
    check('signed out: refused', (await upload('preview', simple)).status, 401);
    for (const [name, why] of [['bank-editor', 'may edit people but not see their pay'], ['bank-reader', 'may see pay but not edit people']]) {
      await signIn(name);
      check(`an account that ${why} is refused everywhere`, [(await upload('preview', simple)).status, (await upload('save', simple)).status, (await api('GET', '/guards/bank-accounts')).status, (await api('GET', '/guards/bank-accounts/empty-list')).status], [403, 403, 403, 403]);
    }
    await signIn('bank-both');
    check('an account with both rights may check a list', (await upload('preview', simple)).status, 200);
    await signIn('bank-admin');

    // ── Files that are not a list ───────────────────────────────────────
    check('no file', (await upload('preview', null)).status, 400);
    const noHeadings = await upload('preview', book([['Name', 'Phone'], ['A', '1']]));
    check('a sheet without the headings is explained', [noHeadings.status, /Guard code.*Account number/.test(noHeadings.message)], [400, true]);
    check('headings only', (await upload('preview', book([HEAD]))).status, 400);
    check('an unknown bank choice', (await upload('preview', simple, { bankForEmpty: 'My bank' })).status, 400);

    // ── What each row would do ──────────────────────────────────────────
    const list = book([
      ['No', ...HEAD, 'Name in dec.xlsx'],
      ...['01', '02', '03', '04', '05'].map((n, i) => [i + 1, `BK-${n}`, `Guard ${n} Fixture`, '', 'Awash Bank', `0132000000000${n}`, 'Latin Name'] as Cell[]),
      [6, 'BK-06', 'Guard 06 Fixture', '', 'አዋሽ ባንክ', '01320000000006', ''],
      [7, ' bk-07 ', 'Somebody Else Entirely', '', 'awash', '0142-0000 0000007', ''],
      [8, 'BK-08', 'ጠባቂ ስምንት', '', 'Awash', 13200000000008, ''],
      [9, 'BK-20', 'Guard 20 Fixture', '', 'Awash', '013200000000020', ''],
      [10, 'BK-21', 'Guard 21 Fixture', '', 'Awash', '013200000000021', ''],
      [11, 'BK-22', '', '', 'Awash', '013200000000022', ''],
      [12, 'BK-23', '', '', 'Awash', '013200000000023', ''],
      ['', '', '', '', '', '', ''],
    ], 'xlsx', [['Guard bank accounts'], []]);
    const first = await upload('preview', list);
    check('the list is read under its title, whatever the bank is called', [first.status, first.data.rows.length, first.data.counts.INVALID], [200, 12, 0]);
    check('each row says what it would do', statuses(first.data), {
      'BK-01': 'NEW', 'BK-02': 'NEW', 'BK-03': 'NEW', 'BK-04': 'NEW', 'BK-05': 'NEW',
      'BK-06': 'CHECK', 'BK-07': 'CHECK', 'BK-08': 'CHECK', 'BK-20': 'CHANGE', 'BK-21': 'SAME', 'BK-22': 'CHECK', 'BK-23': 'NEW',
    });
    check('a shorter number is pointed out', notes(first.data, 'BK-06'), ['LENGTH']);
    check('so are a different beginning and a different name', notes(first.data, 'BK-07'), ['START', 'NAME']);
    check('so is an account Excel kept as a number; names in two alphabets are not compared', notes(first.data, 'BK-08'), ['LENGTH', 'START', 'STORED_AS_NUMBER']);
    check('so is a guard who is not working', notes(first.data, 'BK-22'), ['NOT_WORKING']);
    check('the row number is the one in the sheet', first.data.rows[0].row, 4);
    check('the account saved now is shown by its last digits only', first.data.rows.find((r: any) => r.employeeCode === 'BK-20').current, { bankName: 'Dashen', accountNumber: '•••1122' });
    check('spaces and dashes are taken out', first.data.rows.find((r: any) => r.employeeCode === 'BK-07').accountNumber, '014200000000007');
    check('checking a list saves nothing', [await account('BK-01'), await account('BK-20'), await AuditLog.countDocuments({ action: 'EMPLOYEE_BANK_ACCOUNT_UPDATE' })], [[null, null], ['Dashen', '55500001111122'], 0]);

    const bad = await upload('preview', book([HEAD,
      ['BK-99', '', '', 'Awash', '013200000000099'], ['ST-01', '', '', 'Awash', '013200000000098'], ['', 'No code', '', 'Awash', '013200000000097'],
      ['BK-01', '', '', 'Awash', '013200000000096'], ['BK-01', '', '', 'Awash', '013200000000095'],
      ['BK-02', '', '', 'Awash', '013200000000094'], ['BK-03', '', '', 'Awash', '13200000000094'],
      ['BK-04', '', '', 'CBE', '1000999988887'], ['BK-05', '', '', '', '013200000000093'], ['BK-06', '', '', 'Piggy bank', '013200000000092'],
      ['BK-07', '', '', 'Awash', '0132ABC0000091'], ['BK-08', '', '', 'Awash', 1.32e17], ['BK-22', '', '', 'Awash', ''],
    ]));
    check('rows that cannot be saved say why', bad.data.rows.map((r: any) => [r.status, ...r.notes.map((n: any) => n.code)]), [
      ['INVALID', 'UNKNOWN_GUARD'], ['INVALID', 'UNKNOWN_GUARD'], ['INVALID', 'NO_CODE'], ['INVALID', 'GUARD_TWICE'], ['INVALID', 'GUARD_TWICE'],
      ['INVALID', 'ACCOUNT_TWICE'], ['INVALID', 'ACCOUNT_TWICE'], ['INVALID', 'ACCOUNT_OWNED'], ['INVALID', 'NO_BANK'], ['INVALID', 'UNKNOWN_BANK'],
      ['INVALID', 'BAD_ACCOUNT'], ['INVALID', 'NUMBER_CUT'], ['EMPTY'],
    ]);

    // ── Payroll calculated and approved while BK-01 has no account ──────
    const runId = String((await api('POST', '/guard-payroll/runs', { periodKey: PERIOD, siteId: String(site._id) })).data.run._id);
    const act = (action: string, body: object = {}) => api('POST', `/guard-payroll/runs/${runId}/${action}`, { siteId: String(site._id), ...body });
    for (const step of ['submit', 'check', 'approve']) check(`payroll: ${step}`, (await act(step)).status, 200);
    const bankFile = () => api('GET', `/guard-payroll/runs/${runId}/export/bank?siteId=${site._id}`);
    const blocked = await bankFile();
    check('the bank file is refused and names the guard and the page', [blocked.status, /Bank accounts/.test(blocked.message), /BK-01/.test(blocked.message), /BK-20/.test(blocked.message)], [400, true, true, false]);
    check('a guard without a bank is not counted under another bank', (await api('GET', `/guard-payroll/banks?periodKey=${PERIOD}`)).data, [{ bank: 'Dashen', count: 1 }]);

    // ── Saving ──────────────────────────────────────────────────────────
    const digest = first.data.digest;
    check('nothing ticked', (await save(list, digest, [])).status, 400);
    check('a list that was not checked', (await save(list, '', ['BK-01'])).status, 409);
    check('another file than the one checked', (await save(simple, digest, ['BK-02'])).status, 409);
    check('another bank choice than the one checked', (await save(book([HEAD, ['BK-02', '', '', '', '013200000000002']]), (await upload('preview', book([HEAD, ['BK-02', '', '', '', '013200000000002']]), { bankForEmpty: 'Awash' })).data.digest, ['BK-02'], { bankForEmpty: 'Dashen' })).status, 409);
    const ticked = await save(list, digest, ['BK-01', 'BK-21']);
    check('a row that cannot be saved stops the whole save', [ticked.status, /BK-21/.test(ticked.message), await account('BK-01')], [400, true, [null, null]]);
    await Employee.updateOne({ employeeCode: 'BK-03' }, { $set: { bankName: 'CBE', accountNumber: '1000111122223' } });
    check('a guard changed after the check stops the save', [(await save(list, digest, ['BK-01'])).status, await account('BK-01')], [409, [null, null]]);
    await Employee.updateOne({ employeeCode: 'BK-03' }, { $unset: { bankName: 1, accountNumber: 1 } });

    const again = await upload('preview', list);
    const done = await save(list, again.data.digest, ['BK-01', 'BK-02', 'BK-20', 'BK-23']);
    check('the ticked accounts are saved', [done.status, done.data.saved, done.data.failed], [200, 4, []]);
    check('exactly as in the file, zeros included', [await account('BK-01'), await account('BK-02'), await account('BK-20'), await account('BK-23')],
      [['Awash', '013200000000001'], ['Awash', '013200000000002'], ['Awash', '013200000000020'], ['Awash', '013200000000023']]);
    check('rows that were not ticked are left alone', [await account('BK-04'), await account('BK-06')], [[null, null], [null, null]]);
    check('the branch of the old bank is dropped', (await Employee.findOne({ employeeCode: 'BK-20' }).lean())?.bankBranch ?? null, null);
    check('the overview counts them', done.data.overview, { guards: 12, withAccount: 5, withoutAccount: 7 });
    const log = await AuditLog.find({ action: 'EMPLOYEE_BANK_ACCOUNT_UPDATE' }).lean();
    const entry: any = log.find((l: any) => l.newValues?.employeeCode === 'BK-20');
    check('the history says who, from which file, old and new', [log.length, String(entry.userId), entry.reason, entry.oldValues.accountNumber, entry.newValues.accountNumber], [4, String(admin._id), 'Uploaded from test list.xlsx, row 12', '•••1122', '•••0020']);
    checkTrue('and never the whole number', !/\d{6,}/.test(JSON.stringify(log.map((l) => [l.oldValues, l.newValues]))));
    check('saving the same list again finds them already saved', [statuses((await upload('preview', list)).data)['BK-01'], statuses((await upload('preview', list)).data)['BK-20']], ['SAME', 'SAME']);

    // ── The approved payroll ────────────────────────────────────────────
    const file = await bankFile();
    const line = (code: string, text = file.text) => text.split('\n').find((l) => l.startsWith(`"${code}"`)) ?? '';
    check('the bank file now works without calculating again', file.status, 200);
    checkTrue('it pays the guard who had no account to the new one', line('BK-01').includes('"Awash","013200000000001"'), line('BK-01'));
    checkTrue('and keeps the account the payroll already held', line('BK-20').includes('"Dashen","55500001111122"'), line('BK-20'));
    check('the bank menu shows both', (await api('GET', `/guard-payroll/banks?periodKey=${PERIOD}`)).data, [{ bank: 'Awash', count: 1 }, { bank: 'Dashen', count: 1 }]);
    const onlyAwash = await api('GET', `/guard-payroll/runs/${runId}/export/bank?siteId=${site._id}&bank=Awash`);
    check('a file for one bank holds only its guards', [!!line('BK-01', onlyAwash.text), !!line('BK-20', onlyAwash.text)], [true, false]);
    const record = await GuardPayrollRecord.findOne({ employeeId: paid._id }).lean();
    check('the payslip shows the same account', (await api('GET', `/guard-payroll/records/${record!._id}/payslip`)).data.employee.accountNumber, '013200000000001');
    check('the payroll record itself is unchanged until payment', record!.snapshot.accountNumber ?? null, null);

    check('payment is recorded', (await act('pay', { paymentRef: 'TEST-REF' })).data?.run.status, 'PAID');
    await Employee.updateOne({ _id: paid._id }, { $set: { bankName: 'CBE', accountNumber: '1000123412341' } });
    checkTrue('a paid payroll keeps the account it was paid to', line('BK-01', (await bankFile()).text).includes('"Awash","013200000000001"'));

    // ── The list to fill in ─────────────────────────────────────────────
    const response = await fetch(`${origin}/guards/bank-accounts/empty-list`, { headers: headers() });
    const empty = xlsx.read(Buffer.from(await response.arrayBuffer()), { type: 'buffer' });
    const lines = xlsx.utils.sheet_to_json<string[]>(empty.Sheets[empty.SheetNames[0]], { header: 1, defval: '' });
    check('the empty list holds only guards without an account', [lines[0], lines.slice(1).map((l) => l[0])], [HEAD, ['BK-03', 'BK-04', 'BK-05', 'BK-06', 'BK-07', 'BK-08', 'BK-22']]);
    const filled = await upload('preview', book([lines[0], ...lines.slice(1).map((l) => (l[0] === 'BK-04' ? [l[0], l[1], l[2], '', '013200000000004'] : l))]), { bankForEmpty: 'Awash' });
    check('partly filled in, it can be uploaded as it is', [filled.data.counts.NEW, filled.data.counts.EMPTY, filled.data.counts.INVALID], [1, 6, 0]);
    const csv = await upload('preview', book([HEAD, ['BK-05', '', '', 'Awash', '013200000000005']], 'csv'));
    check('a .csv keeps the zeros in front', [csv.data.rows[0].status, csv.data.rows[0].accountNumber], ['NEW', '013200000000005']);

    console.log(`\n${checks} guard bank account checks passed`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    if (mongoose.connection.db!.databaseName.startsWith('guard_bank_accounts_')) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
}

main().catch((error) => { console.error(error); process.exitCode = 1; });
