/**
 * OFFICE STAFF FROM A SPREADSHEET CHECK
 *
 * Checking a list must never save by itself. Confirming must add exactly the
 * ticked people, as office staff with the contract staff payroll pays from, and
 * must never add somebody twice, change somebody, or enter pay or bank details
 * for an account that may not enter them by hand.
 *
 * All people, phones and account numbers are made up.
 * Requires an isolated local replica set, like guardBankAccounts.check.ts.
 * Default: mongodb://127.0.0.1:27039/staff_import_<timestamp>?replicaSet=guardSiteRs
 * Override with STAFF_IMPORT_TEST_URI. The database is dropped at the end.
 */
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import * as xlsx from 'xlsx';
import app from '../src/app';
import { AccessPolicy } from '../src/models/AccessPolicy';
import { AuditLog } from '../src/models/AuditLog';
import { Contract } from '../src/models/Contract';
import { Department } from '../src/models/Department';
import { Employee } from '../src/models/Employee';
import { Guarantor } from '../src/models/Guarantor';
import { PensionRule } from '../src/models/PensionRule';
import { Position } from '../src/models/Position';
import { SalaryHistory } from '../src/models/SalaryHistory';
import { StaffPayrollRecord } from '../src/models/StaffPayrollRecord';
import { TaxBracket } from '../src/models/TaxBracket';
import { User } from '../src/models/User';
import { registerCorePermissions } from '../src/core/permissions/core.permissions';
import { registerHRPermissions } from '../src/modules/hr/permissions/hr.permissions';
import { registerPayrollPermissions } from '../src/modules/hr/permissions/payroll.permissions';
import { dateReader, readStaffFile, staffColumn, staffTemplate } from '../src/modules/hr/employees/staffImportFile';

let checks = 0;
function check(name: string, actual: unknown, expected: unknown) {
  assert.deepEqual(actual, expected, name);
  checks++;
  console.log(`PASS ${name}`);
}

type Cell = string | number | xlsx.CellObject | null;
function book(rows: Cell[][], sheets: Record<string, Cell[][]> = {}): Buffer {
  const workbook = xlsx.utils.book_new();
  for (const [name, content] of Object.entries({ ...sheets, List: rows })) {
    const sheet = xlsx.utils.aoa_to_sheet(content.map((row) => row.map((c) => (c && typeof c === 'object' ? null : c))));
    content.forEach((row, r) => row.forEach((c, i) => { if (c && typeof c === 'object') sheet[xlsx.utils.encode_cell({ r, c: i })] = c; }));
    xlsx.utils.book_append_sheet(workbook, sheet, name);
  }
  return xlsx.write(workbook, { type: 'buffer', bookType: 'xlsx' });
}
/** A real Excel date, as Excel stores one that was typed. */
const excelDate = (iso: string): xlsx.CellObject => ({ t: 'n', v: Math.round(Date.parse(iso) / 86400000) + 25569, z: 'm/d/yyyy' });

function readingRules() {
  const headings: Record<string, string | null> = {
    'Full Name': 'name', 'ሙሉ ስም': 'name', 'First name': 'first', "Father's Name": 'middle', "Grandfather's name": 'last', 'የአያት ስም': 'last',
    'Basic Salary': 'basic', 'መሠረታዊ ደመወዝ': 'basic', 'Gross salary': null, 'Net salary': null, 'Income tax': null,
    'Telephone': 'phone', 'ስ. ቁጥር': 'phone', 'Telephone allowance': 'telephone', 'የስልክ አበል': 'telephone', 'Responsibility Allow.': 'responsibility', 'የኃላፊነት አበል': 'responsibility',
    'Taxable Transport': 'taxable', 'Non-Taxable Transport': 'nonTaxable', 'Non taxable allowance': 'nonTaxable', 'Transport Allowance': 'transport',
    'Bank': 'bank', 'Bank Account No.': 'account', 'የባንክ ሂሳብ ቁጥር': 'account', 'Account holder': null,
    'የዋስ ስም': 'guarantorName', 'የዋስ ስልክ': 'guarantorPhone', "Guarantor's phone": 'guarantorPhone',
    'Email address': 'email', 'Address': 'address', 'ክ/ከተማ': 'subCity', 'የት/ደረጃ': 'education', 'የሥራ ክፍል': 'department', 'የሥራ መደብ': 'position',
    'Date of birth': 'birth', 'ዕድሜ': 'age', 'የተቀጠረበት ቀን': 'start', 'Hire date': 'start', 'ፆታ': 'gender', 'Staff ID': 'code', 'No': null, 'የተመደበበት ሳይት': 'site',
  };
  check('headings in English and Amharic are understood', Object.fromEntries(Object.keys(headings).map((h) => [h, staffColumn(h)])), headings);

  const template = xlsx.read(staffTemplate(), { type: 'buffer' });
  const titles = (xlsx.utils.sheet_to_json(template.Sheets.Staff, { header: 1 }) as string[][])[0];
  check('every heading of the empty list is one the import understands, each only once', [titles.every((t) => staffColumn(t)), new Set(titles.map(staffColumn)).size], [true, titles.length]);
  check('the empty list keeps dates, phones and accounts as text', ['A2', 'D2', 'F2', 'K2', 'S2', 'U2'].map((c) => template.Sheets.Staff[c]?.t), Array(6).fill('s'));

  const dates = (cells: Cell[], calendar: 'GREGORIAN' | 'ETHIOPIAN' = 'GREGORIAN') => {
    const file = readStaffFile(book([['Full name', 'Start date', 'Position'], ...cells.map((c, i) => [`Person Number${i}`, c, 'x'])]));
    const read = dateReader(file, calendar);
    return file.rows.map((r) => { const d = read(r.cell('start')); return d && d !== 'BAD' ? d.iso + (d.note ? ` ${d.note}` : '') : d; });
  };
  check('a written date is day first', dates(['12/3/2024', '2024-03-12', '12 March 2024', 'Mar 12, 2024', '31/2/2024', 'soon', '']), ['2024-03-12', '2024-03-12', '2024-03-12', '2024-03-12', 'BAD', 'BAD', null]);
  check('unless the list itself is month first', dates(['3/25/2024', '3/12/2024']), ['2024-03-25', '2024-03-12']);
  check('an Excel date is taken as it is', dates([excelDate('2024-03-12'), excelDate('2024-03-25')]), ['2024-03-12', '2024-03-25']);
  check('dates Excel turned around are turned back and pointed out', dates(['25/3/2024', excelDate('2024-12-03')]), ['2024-03-25', '2024-03-12 DATE_TURNED']);
  check('the Ethiopian calendar', dates(['1/1/2013', '20/4/2019', '5/13/2018', 'ታህሳስ 20 2019'], 'ETHIOPIAN'), ['2020-09-11', '2026-12-29', '2026-09-10', '2026-12-29']);
  check('a date that names its calendar follows it', dates(['20/4/2019 ዓ.ም', '29/12/2026 G.C', 'ታህሳስ 20 2019']), ['2026-12-29', '2026-12-29', '2026-12-29']);
  check('an Excel date in an Ethiopian list must be looked at', dates([excelDate('2019-04-02')], 'ETHIOPIAN').map((d) => String(d).split(' ')[1]), ['DATE_UNSURE']);
}

async function main() {
  readingRules();

  const uri = process.env.STAFF_IMPORT_TEST_URI || `mongodb://127.0.0.1:27039/staff_import_${Date.now()}?replicaSet=guardSiteRs`;
  const parsed = new URL(uri);
  assert.ok(['127.0.0.1', 'localhost'].includes(parsed.hostname), 'Test database must be local');
  assert.ok(parsed.pathname.slice(1).startsWith('staff_import_'), 'Test database must be isolated');
  await mongoose.connect(uri, { serverSelectionTimeoutMS: 8000 });
  registerCorePermissions(); registerHRPermissions(); registerPayrollPermissions();
  await Promise.all(Object.values(mongoose.models).map((model) => model.init()));
  await AccessPolicy.create({ twoPersonRule: false });

  const password = 'StaffList-Test-2026!';
  const hash = await bcrypt.hash(password, 4);
  const account = (name: string, extra: object) => User.create({ email: `${name}@vital-test.invalid`, password: hash, firstName: name, lastName: 'Test', isActive: true, ...extra } as any);
  const admin = await account('staff-admin', { role: 'SUPER_ADMIN' });
  await account('staff-viewer', { role: 'HR_ADMIN', accessSet: true, accessModules: ['hr'], accessActions: ['employee.read', 'employee.create', 'contract.read', 'contract.create'] });
  await account('staff-importer', { role: 'HR_ADMIN', accessSet: true, accessModules: ['hr'], accessActions: ['employee.read', 'employee.import'] });
  await account('guard-registrar', { role: 'HR_ADMIN', accessSet: true, accessModules: ['hr'], accessActions: ['employee.read', 'guard.register'] });

  const person = (employeeCode: string, name: string, extra: object = {}) => {
    const [firstName, middleName, lastName] = name.split(' ');
    return Employee.create({ employeeCode, firstName, middleName, lastName, category: 'OFFICE_STAFF', status: 'CONTRACTED', ...extra } as any);
  };
  await person('VS-007', 'Sara Hailu Bekele', { phone: '0911000007', accountNumber: '1000000000007', bankName: 'CBE', email: 'sara@vital-test.invalid' });
  await person('VS-028', 'Dawit Lemma Tesfaye');
  await person('VSP-300', 'Guard Tolosa Abdi', { category: 'GUARD', phone: '0911000300' });
  await Department.create({ name: 'Finance' });
  await Position.create({ name: 'Accountant' });
  const from = new Date('2025-01-01T00:00:00.000Z');
  await TaxBracket.create({ name: 'Staff test tax', kind: 'STAFF', effectiveFrom: from, brackets: [{ min: 0, max: 2000, rate: 0 }, { min: 2000, max: null, rate: 10 }] });
  await PensionRule.create({ name: 'Staff test pension', kind: 'STAFF', effectiveFrom: from, employeePercent: 7, employerPercent: 11, createdBy: admin._id });

  const server = await new Promise<ReturnType<typeof app.listen>>((resolve, reject) => {
    const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
    listener.on('error', reject);
  });
  const origin = `http://127.0.0.1:${(server.address() as any).port}/api`;
  let token = '';
  const headers = (): Record<string, string> => (token ? { Authorization: `Bearer ${token}` } : {});
  const signIn = async (name: string) => {
    const r = await fetch(`${origin}/auth/login`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ email: `${name}@vital-test.invalid`, password }) });
    token = ((await r.json()) as any).data.token;
  };
  async function upload(step: 'preview' | 'save', file: Buffer | null, fields: Record<string, string> = {}) {
    const form = new FormData();
    if (file) form.append('file', new Blob([new Uint8Array(file)]), 'staff.xlsx');
    for (const [k, v] of Object.entries(fields)) form.append(k, v);
    const response = await fetch(`${origin}/employees/import/${step}`, { method: 'POST', headers: headers(), body: form, signal: AbortSignal.timeout(20000) });
    const json: any = await response.json();
    return { status: response.status, data: json?.data, message: String(json?.message || '') };
  }
  const save = (file: Buffer, digest: string, rows: number[], extra: Record<string, string> = {}) => upload('save', file, { digest, rows: JSON.stringify(rows), fileName: 'test staff.xlsx', ...extra });
  const look = (data: any) => Object.fromEntries(data.rows.map((r: any) => [r.row, `${r.status} ${r.notes.map((n: any) => n.code).join(' ')}`.trim()]));
  const count = async () => [await Employee.countDocuments(), await Contract.countDocuments(), await Guarantor.countDocuments(), await SalaryHistory.countDocuments(), await Department.countDocuments()];

  const HEAD = ['No', 'Full Name', 'Gender', 'Phone', 'Department', 'Position', 'Start date', 'Basic Salary', 'Responsibility allowance', 'Tele allowance', 'Taxable transport', 'Non-taxable transport', 'Pension', 'Bank', 'Account number', 'Guarantor name', 'Guarantor phone'];
  const row = (n: number, name: string, extra: Partial<Record<string, Cell>> = {}): Cell[] => HEAD.map((h) => (h === 'No' ? n : h === 'Full Name' ? name : extra[h] ?? ''));
  const good = { Gender: 'F', Phone: 911223344, Department: ' finance', Position: 'Accountant', 'Start date': '1/11/2026', 'Basic Salary': '15,000.00', 'Responsibility allowance': 1000, 'Tele allowance': 500, 'Taxable transport': 1000, 'Non-taxable transport': 600, Pension: 'Yes', Bank: 'Commercial Bank of Ethiopia', 'Account number': '1000000000101', 'Guarantor name': 'Kind Neighbour', 'Guarantor phone': '0922000001' };

  try {
    // ── Who may use it ──────────────────────────────────────────────────
    const main = book([['VITAL STAFF LIST'], [], HEAD,
      row(1, 'W/ro Hana Girma Tadesse', good),                                                                  // row 4
      row(2, 'Meron Alemu', { Department: 'Legal Office', Position: 'Lawyer', 'Start date': '15/11/2026', 'Basic Salary': 20000, Pension: 'No' }), // 5
      row(3, 'Sara Hailu Bekele', { Phone: '0911 00 00 07', 'Basic Salary': 9000, 'Start date': '1/1/2026' }),  // 6 already there
      row(4, 'Guard Tolosa', { Phone: '0911000300', 'Basic Salary': 9000, 'Start date': '1/1/2026' }),          // 7 a guard, shorter name
      row(5, 'Dawit Lemma Tesfaye', { Phone: '0911999999', 'Basic Salary': 9000, 'Start date': '1/1/2026' }),   // 8 same name, no phone in the system
      row(6, 'Sara Hailu Bekele', { Phone: '0933000000', 'Basic Salary': 9000, 'Start date': '1/1/2026' }),     // 9 same name, other phone
      row(7, 'Selam Brook Haile', { 'Start date': '1/1/2026' }),                                                // 10 no salary
      row(8, 'Abel', { 'Basic Salary': 5000, 'Start date': '1/1/2026' }),                                       // 11 one word
      row(9, 'Bad Money Man', { 'Basic Salary': 'about 5000', 'Start date': '1/1/2026' }),                      // 12
      row(10, 'Without Start Date', { 'Basic Salary': 5000 }),                                                  // 13
      row(11, 'Wrong Account Owner', { 'Basic Salary': 5000, 'Start date': '1/1/2026', Bank: 'CBE', 'Account number': '1000000000007' }), // 14
      row(12, 'Cut Account Number', { 'Basic Salary': 5000, 'Start date': '1/1/2026', Bank: 'CBE', 'Account number': 1234567890123456 }), // 15
      row(13, 'Hana Girma Tadesse', { ...good, 'Account number': '' }),                                         // 16 twice in the list
      row(14, 'Only Allowance Person', { 'Tele allowance': 500, 'Start date': '1/1/2026' }),                    // 17
      row(15, 'Total', { 'Basic Salary': 99999 }),                                                              // left out
    ], { Notes: [['This workbook'], ['has a first sheet without people']] });

    check('signed out: refused', (await upload('preview', main)).status, 401);
    for (const name of ['staff-viewer', 'guard-registrar']) {
      await signIn(name);
      check(`${name} has not been given the import: refused`, [(await upload('preview', main)).status, (await upload('save', main)).status, (await fetch(`${origin}/employees/import/template`, { headers: headers() })).status], [403, 403, 403]);
    }

    // ── Checking saves nothing and points at every problem ──────────────
    await signIn('staff-admin');
    const before = await count();
    const p = (await upload('preview', main)).data;
    check('what each row would do', look(p), {
      4: 'NEW', 5: 'NEW', 6: 'EXISTS EXISTS', 7: 'EXISTS EXISTS', 8: 'EXISTS EXISTS', 9: 'CHECK SAME_NAME', 10: 'CHECK NO_SALARY', 11: 'INVALID SHORT_NAME',
      12: 'INVALID BAD_AMOUNT', 13: 'INVALID NO_START', 14: 'INVALID ACCOUNT_OWNED', 15: 'INVALID NUMBER_CUT', 16: 'INVALID ROW_TWICE', 17: 'INVALID NO_BASIC',
    });
    check('the system says who is there already', p.rows[3].notes[0].params, { code: 'VSP-300', name: 'Guard Tolosa Abdi', status: 'CONTRACTED', category: 'GUARD' });
    check('the unused column is named, the counter is not', p.unused, []);
    check('the start date is asked for, nothing else', p.questions, ['START']);
    check('new departments and positions', [p.newDepartments, p.newPositions], [['Legal Office'], ['Lawyer']]);
    const hana = p.rows[0];
    check('the first person is read in full', [hana.firstName, hana.middleName, hana.lastName, hana.gender, hana.phone, hana.department, hana.start, hana.pay, hana.bankName, hana.pension], ['Hana', 'Girma', 'Tadesse', 'FEMALE', '0911223344', 'Finance', '2026-11-01', { basic: 15000, responsibility: 1000, telephone: 500, taxable: 1000, nonTaxable: 600 }, 'CBE', true]);
    check('checking saved nothing', await count(), before);
    const answered = (await upload('preview', main, { startForEmpty: '2026-12-01' })).data;
    check('a start date for the rest makes the row usable', [look(answered)[13], answered.rows[9].start, answered.questions], ['NEW', '2026-12-01', ['START']]);

    // ── Confirming adds exactly what was ticked ─────────────────────────
    check('no ticks: refused', (await save(main, p.digest, [])).status, 400);
    check('a row that cannot be added: refused', (await save(main, p.digest, [4, 12])).status, 400);
    check('somebody who exists: refused', (await save(main, p.digest, [4, 6])).status, 400);
    check('another answer than the one checked: refused', (await save(main, p.digest, [4], { startForEmpty: '2026-12-01' })).status, 409);
    check('refusals saved nothing', await count(), before);

    const done = await save(main, p.digest, [4, 5, 10]);
    check('three people added with the next codes', [done.status, done.data.added, done.data.failed], [201, [
      { employeeCode: 'VS-029', name: 'Hana Girma Tadesse', contract: true }, { employeeCode: 'VS-030', name: 'Meron Alemu', contract: true }, { employeeCode: 'VS-031', name: 'Selam Brook Haile', contract: false },
    ], []]);
    const h = (await Employee.findOne({ employeeCode: 'VS-029' }).lean())!;
    check('as office staff, with a contract but not active before the guarantor is verified', [h.category, h.status, h.phone, h.bankName, h.accountNumber, h.hireDate?.toISOString()], ['OFFICE_STAFF', 'CONTRACTED', '0911223344', 'CBE', '1000000000101', '2026-11-01T00:00:00.000Z']);
    const c = (await Contract.findOne({ employeeId: h._id }).lean())!;
    check('the contract holds the whole pay package', [c.status, c.contractStartDate.toISOString(), c.wage, c.responsibilityAllowance, c.teleAllowance, c.taxableTransport, c.nonTaxableAllowance, c.transportAllowance, c.pensionEnrolled, c.department, c.jobPosition], ['ACTIVE', '2026-11-01T00:00:00.000Z', 15000, 1000, 500, 1000, 600, 0, true, 'Finance', 'Accountant']);
    check('and starts the salary history', (await SalaryHistory.findOne({ employeeId: h._id }).lean())?.current.wage, 15000);
    const g = (await Guarantor.findOne({ employeeId: h._id }).lean())!;
    check('the guarantor still has to be verified', [g.fullName, g.phone, g.verificationStatus], ['Kind Neighbour', '0922000001', 'PENDING']);
    check('no pension where the list says no', (await Contract.findOne({ employeeId: (await Employee.findOne({ employeeCode: 'VS-030' }))!._id }).lean())?.pensionEnrolled, false);
    check('without a salary there is no contract', [(await Employee.findOne({ employeeCode: 'VS-031' }).lean())?.status, await Contract.countDocuments({ employeeId: (await Employee.findOne({ employeeCode: 'VS-031' }))!._id })], ['INACTIVE', 0]);
    const legal = (await Department.findOne({ name: 'Legal Office' }).lean())!;
    check('the new department and position are in the lists', [String((await Position.findOne({ name: 'Lawyer' }).lean())?.departmentId), await Department.countDocuments(), await Position.countDocuments()], [String(legal._id), 2, 2]);
    const logs = await AuditLog.find({ action: 'STAFF_IMPORT' }).lean();
    check('the history names every person, never the whole account', [logs.length, logs.every((l) => l.reason?.startsWith('Imported from test staff.xlsx, row')), JSON.stringify(logs).includes('1000000000101'), (logs[0].newValues as any).accountNumber], [3, true, false, '•••0101']);

    // ── The same file again ─────────────────────────────────────────────
    const after = await count();
    check('a second click with the old answer: refused', (await save(main, p.digest, [4, 5, 10])).status, 409);
    const again = (await upload('preview', main)).data;
    check('the same file again finds them already there', [4, 5, 10].map((r) => look(again)[r]), ['EXISTS EXISTS', 'EXISTS EXISTS', 'EXISTS EXISTS']);
    check('and adds nobody', await count(), after);

    // ── Two clicks at the same moment ───────────────────────────────────
    const pair = book([HEAD, row(1, 'Twin Click Person', { 'Basic Salary': 7000, 'Start date': '1/12/2026' })]);
    const pairDigest = (await upload('preview', pair)).data.digest;
    const both = await Promise.all([save(pair, pairDigest, [2]), save(pair, pairDigest, [2])]);
    check('two clicks at once add one person', [both.map((r) => r.status).sort(), await Employee.countDocuments({ firstName: 'Twin' })], [[201, 409], 1]);

    // ── One person is everything or nothing ─────────────────────────────
    const halfway = book([HEAD, row(1, 'Half Way Person', { 'Basic Salary': 7000, 'Start date': '1/12/2026' }), row(2, 'Whole Way Person', { 'Basic Salary': 7000, 'Start date': '1/12/2026' })]);
    const halfDigest = (await upload('preview', halfway)).data.digest;
    const create = SalaryHistory.create;
    let calls = 0;
    (SalaryHistory as any).create = function (...args: unknown[]) { calls += 1; if (calls === 1) throw new Error('made to fail'); return (create as any).apply(this, args); };
    const half = await save(halfway, halfDigest, [2, 3]);
    (SalaryHistory as any).create = create;
    check('one person fails, the next is still added', [half.data.failed, half.data.added.map((x: any) => x.name)], [[{ row: 2, name: 'Half Way Person', message: 'made to fail' }], ['Whole Way Person']]);
    check('nothing is left of the one that failed', [await Employee.countDocuments({ firstName: 'Half' }), await Contract.countDocuments(), await SalaryHistory.countDocuments()], [0, 4, 4]);

    // ── Codes ───────────────────────────────────────────────────────────
    const codes = (await upload('preview', book([['Staff ID', 'Name', 'Position'],
      ['vs-040', 'New Code Person', 'x'], ['VS-28', 'Somebody Else Entirely', 'x'], ['VS-7', 'Sara Hailu Bekele', 'x'], ['VS-041', 'First With Code', 'x'], ['VS-41', 'Second With Code', 'x'], ['??', 'Odd Code Person', 'x']]))).data;
    check('codes', look(codes), { 2: 'NEW', 3: 'INVALID CODE_USED', 4: 'EXISTS EXISTS', 5: 'INVALID CODE_TWICE', 6: 'INVALID CODE_TWICE', 7: 'INVALID BAD_CODE' });
    const counter = (await upload('preview', book([['ID', 'Name', 'Position'], [1, 'Counter One Person', 'x'], [2, 'Counter Two Person', 'x']]))).data;
    check('a counter under ID is not a code', [look(counter), counter.rows[0].employeeCode, counter.unused], [{ 2: 'NEW', 3: 'NEW' }, '', ['ID']]);

    // ── Questions only the person can answer ────────────────────────────
    const ask = book([['Name', 'Salary', 'Transport', 'Account', 'Hire date', 'Net pay'], ['Ask One Person', 5000, 800, '013200000001', '1/1/2026', 4000], ['Ask Two Person', 5000, '', '', '1/1/2026', 4000]]);
    const open = (await upload('preview', ask)).data;
    check('a plain transport column and a missing bank are asked about', [look(open), open.questions.sort(), open.unused], [{ 2: 'INVALID TRANSPORT_KIND NO_BANK', 3: 'NEW' }, ['BANK', 'TRANSPORT'], ['Net pay']]);
    const closed = (await upload('preview', ask, { transport: 'NON_TAXABLE', bankForEmpty: 'Awash' })).data;
    check('and the answers are used', [look(closed), closed.rows[0].pay.nonTaxable, closed.rows[0].bankName], [{ 2: 'NEW', 3: 'NEW' }, 800, 'Awash']);

    // ── What the account may not enter is left out ──────────────────────
    await signIn('staff-importer');
    const limited = (await upload('preview', main)).data;
    check('pay, bank and guarantor are left out and named', [limited.leftOut, limited.rows[0].pay, limited.rows[0].accountNumber, limited.rows[0].guarantor], [['PAY', 'BANK', 'GUARANTOR'], null, '', null]);
    const plainFile = book([HEAD, row(1, 'Limited Rights Person', { ...good, Phone: '0944000000', Department: 'Brand New', 'Account number': '1000000000555' })]);
    const limitedDigest = (await upload('preview', plainFile)).data.digest;
    const limitedDone = await save(plainFile, limitedDigest, [2]);
    const l = (await Employee.findOne({ firstName: 'Limited' }).lean())!;
    check('the person is added without them', [limitedDone.status, l.status, l.accountNumber ?? null, await Contract.countDocuments({ employeeId: l._id }), await Guarantor.countDocuments({ employeeId: l._id }), l.department, await Department.countDocuments({ name: 'Brand New' })], [201, 'INACTIVE', null, 0, 0, 'Brand New', 0]);

    // ── Other files ─────────────────────────────────────────────────────
    await signIn('staff-admin');
    check('a guard list is recognised', (await upload('preview', book([['ሙሉ ስም', 'ስ. ቁጥር', 'የተመደበበት ሳይት'], ['ሀ ለ ሐ', '0911888888', 'Site A']]))).data.looksLikeGuards, true);
    check('a file without people says so', [(await upload('preview', book([['Hello'], ['World']]))).status, (await upload('preview', Buffer.from('%PDF-1.4 not a sheet'))).status, (await upload('preview', null)).status], [400, 400, 400]);
    check('the empty list itself has nobody in it', (await upload('preview', staffTemplate())).message, 'The list has headings but no people below them.');
    const filled = xlsx.read(staffTemplate(), { type: 'buffer', cellNF: true });
    filled.Sheets.Staff.B2 = { t: 's', v: 'Template Filled Person' }; filled.Sheets.Staff.K2 = { t: 's', v: '05/12/2026', z: '@' }; filled.Sheets.Staff.L2 = { t: 'n', v: 8000 };
    const t = (await upload('preview', xlsx.write(filled, { type: 'buffer', bookType: 'xlsx' }))).data;
    check('a filled empty list is read', [look(t), t.rows[0].start, t.rows[0].pay.basic, t.otherSheets], [{ 2: 'NEW' }, '2026-12-05', 8000, []]);

    // ── Staff payroll pays them ─────────────────────────────────────────
    const response = await fetch(`${origin}/staff-payroll/runs`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers() }, body: JSON.stringify({ periodKey: '2026-12' }) });
    const paid = (await StaffPayrollRecord.findOne({ employeeId: h._id }).lean())?.snapshot;
    check('staff payroll pays an imported person from the contract', [response.status, paid?.basic, paid?.teleAllowance, paid?.nonTaxableTransport, paid?.accountNumber], [201, 15000, 500, 600, '1000000000101']);
  } finally {
    await new Promise((resolve) => server.close(resolve));
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  }
  console.log(`\nAll ${checks} checks passed.`);
}

main().catch((error) => { console.error(error); process.exit(1); });
