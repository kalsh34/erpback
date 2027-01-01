import { createHash } from 'node:crypto';
import type { Model } from 'mongoose';
import { ApiError } from '../../../common/ApiError';
import { bankValue } from '../../../common/ethiopianBanks';
import { AuditService } from '../../../core/audit/AuditService';
import { eventBus } from '../../../core/events/EventBus';
import { Contract } from '../../../models/Contract';
import { Department } from '../../../models/Department';
import { Employee } from '../../../models/Employee';
import { Guarantor, GuarantorType } from '../../../models/Guarantor';
import { Position } from '../../../models/Position';
import { SalaryHistory } from '../../../models/SalaryHistory';
import { EmployeeCategory, EmployeeStatus, Gender } from '../../../types';
import { payrollTransaction } from '../../guardPayroll/payrollTransaction';
import { accountKey, masked, MAX_DIGITS, MIN_DIGITS, readAccount, text } from '../guards/guardBankAccounts.service';
import { cleanGender } from '../import/cleaning';
import { employeeNameKey, normalizeEmail, normalizeName, normalizePhone, normalizeText } from './duplicate.service';
import { Calendar, dateReader, hasPay, readAmount, readStaffFile, readYes, StaffColumn } from './staffImportFile';

/**
 * OFFICE STAFF FROM A SPREADSHEET
 *
 * A person uploads a staff list, checks what would be added, ticks the rows and
 * confirms. Nothing is saved by the first step.
 *
 *   NEW      can be added
 *   CHECK    can be added, but something looks unusual: a person must tick it
 *   EXISTS   already in the system; the import never changes somebody
 *   INVALID  cannot be added
 *
 * A person with a salary gets a contract, which is what staff payroll pays
 * from. A guarantor in the list still has to be verified by hand.
 *
 * Confirming sends the same file again. It is read and compared afresh, and is
 * refused when the outcome is no longer the one the person looked at.
 */
export type StaffRowStatus = 'NEW' | 'CHECK' | 'EXISTS' | 'INVALID';
export type StaffNoteCode =
  // cannot be added
  | 'NO_NAME' | 'SHORT_NAME' | 'BAD_CODE' | 'CODE_TWICE' | 'CODE_USED' | 'ROW_TWICE' | 'BAD_AMOUNT' | 'NO_BASIC' | 'BAD_PENSION'
  | 'BAD_DATE' | 'NO_START' | 'TRANSPORT_KIND' | 'UNKNOWN_BANK' | 'NO_BANK' | 'BAD_ACCOUNT' | 'NUMBER_CUT' | 'ACCOUNT_TWICE' | 'ACCOUNT_OWNED'
  // already here
  | 'EXISTS'
  // a person must look at it
  | 'ONLY_NAME' | 'SAME_NAME' | 'SAME_PHONE' | 'PHONE_TWICE' | 'SAME_EMAIL' | 'PHONE' | 'EMAIL' | 'GENDER' | 'BIRTH' | 'NO_SALARY' | 'FUTURE_START'
  | 'DATE_TURNED' | 'DATE_UNSURE' | 'STORED_AS_NUMBER' | 'GUARANTOR_PHONE';
export interface StaffNote { code: StaffNoteCode; params?: Record<string, string> }

export interface StaffPay { basic: number; responsibility: number; telephone: number; taxable: number; nonTaxable: number }
export interface StaffRow {
  row: number;
  status: StaffRowStatus;
  notes: StaffNote[];
  /** Empty: the system gives the next free code when the person is added. */
  employeeCode: string;
  firstName: string;
  middleName: string;
  lastName: string;
  gender: '' | 'MALE' | 'FEMALE';
  phone: string;
  email: string;
  birth: string;
  education: string;
  address: string;
  department: string;
  position: string;
  start: string;
  pay: StaffPay | null;
  pension: boolean;
  bankName: string;
  accountNumber: string;
  guarantor: { name: string; phone: string } | null;
}

/** What only the person uploading can know about the list. */
export interface StaffImportOptions {
  calendar?: string;
  /** Start date for rows without one (yyyy-mm-dd). */
  startForEmpty?: string;
  bankForEmpty?: string;
  /** What a column that only says "Transport" is. */
  transport?: string;
}
type Question = 'START' | 'BANK' | 'TRANSPORT';

export interface StaffPreview {
  sheetName: string;
  otherSheets: string[];
  /** Identifies this exact outcome; confirming must send it back. */
  digest: string;
  counts: Record<StaffRowStatus, number>;
  rows: StaffRow[];
  questions: Question[];
  unused: string[];
  /** Parts of the list this account may not enter. */
  leftOut: ('PAY' | 'BANK' | 'GUARANTOR')[];
  hasPay: boolean;
  newDepartments: string[];
  newPositions: string[];
  /** The list has a site column, as a guard list does. */
  looksLikeGuards: boolean;
}

/** What the account may enter besides the person; decided by the controller. */
export interface StaffImportRights { pay: boolean; bank: boolean; guarantor: boolean; lists: boolean }
interface AuditCtx { userId: string; ip?: string; ua?: string }

const TITLE = /^(አቶ|ወ\/ሮ|ወ\/ሪት|ወ\/ር|ኮ\/ር|ዶ\/ር|ኢ\/ር|ato|w\/ro|w\/rt|mr|mrs|ms|miss|dr|eng)[.\s]+/i;
const CODE = /^[A-Z]{1,6}[-/]?\d{1,6}$/;
/** VS-28 and VS-028 are the same person. */
const codeKey = (code: string) => code.toUpperCase().replace(/[\s/-]/g, '').replace(/^([A-Z]+)0+(?=\d)/, '$1');
const nameOf = (p: { firstName?: string; middleName?: string; lastName?: string }) => [p.firstName, p.middleName, p.lastName].filter(Boolean).join(' ').trim();
const firstTwo = (p: { firstName?: string; middleName?: string; lastName?: string }) => normalizeName(nameOf(p)).split(' ').slice(0, 2).join(' ');
const wordCount = (p: { firstName?: string; middleName?: string; lastName?: string }) => normalizeName(nameOf(p)).split(' ').length;

const PAY_COLUMNS: [keyof StaffPay, StaffColumn][] = [
  ['basic', 'basic'], ['responsibility', 'responsibility'], ['telephone', 'telephone'], ['taxable', 'taxable'], ['nonTaxable', 'nonTaxable'],
];

/** The first real mobile number of a cell, written 09… or 07…; whatever else is written stays as it is. */
function readPhone(written: string): { phone: string; odd: boolean } {
  for (const run of written.replace(/(\d)[\s-]+(?=\d)/g, '$1').match(/\d+/g) ?? []) {
    const digits = run.replace(/^251(?=\d{9}$)/, '').replace(/^0(?=\d{9}$)/, '');
    if (/^[79]\d{8}$/.test(digits)) return { phone: `0${digits}`, odd: false };
  }
  return { phone: written, odd: !!written };
}

const groupRows = (entries: [string, number][]) => {
  const map = new Map<string, number[]>();
  for (const [key, row] of entries) if (key) map.set(key, [...(map.get(key) ?? []), row]);
  return map;
};
const today = () => new Date().toISOString().slice(0, 10);

let queue: Promise<unknown> = Promise.resolve();
/** One import at a time: a second click waits, and then finds the people already there. */
function oneAtATime<T>(run: () => Promise<T>): Promise<T> {
  const next = queue.then(run, run);
  queue = next.catch(() => undefined);
  return next;
}

export class StaffImportService {
  /** Reads the file and says what each row would do. Saves nothing. */
  static async preview(buffer: Buffer, options: StaffImportOptions, may: StaffImportRights): Promise<StaffPreview> {
    const calendar: Calendar = options.calendar === 'ETHIOPIAN' ? 'ETHIOPIAN' : 'GREGORIAN';
    const bankForEmpty = text(options.bankForEmpty) ? bankValue(options.bankForEmpty) : null;
    if (text(options.bankForEmpty) && !bankForEmpty) throw ApiError.badRequest('Choose the bank from the list.');
    const startForEmpty = text(options.startForEmpty);
    if (startForEmpty && (!/^\d{4}-\d{2}-\d{2}$/.test(startForEmpty) || Number.isNaN(Date.parse(startForEmpty)))) throw ApiError.badRequest('Choose a valid start date.');
    const transportKind = options.transport === 'TAXABLE' ? 'taxable' : options.transport === 'NON_TAXABLE' ? 'nonTaxable' : null;

    const file = readStaffFile(buffer);
    const readDate = dateReader(file, calendar);
    const { columns } = file;
    const payHere = hasPay(columns) && may.pay, bankHere = columns.has('account') && may.bank;
    const guarantorHere = columns.has('guarantorName') && may.guarantor;

    const [people, departments, positions] = await Promise.all([
      Employee.find({}).select('employeeCode firstName middleName lastName phone email accountNumber category status').lean(),
      Department.find({}).select('name').lean(),
      Position.find({}).select('name').lean(),
    ]);
    // Written like the name already in use, whatever the capitals and spaces.
    const spelling = (known: { name: string }[]) => {
      const used = new Map(known.map((k) => [normalizeText(k.name), k.name]));
      const count = used.size;
      return {
        of: (written: string) => { const key = normalizeText(written); if (key && !used.has(key)) used.set(key, written); return key ? used.get(key)! : ''; },
        isNew: (name: string) => [...used.keys()].indexOf(normalizeText(name)) >= count,
      };
    };
    const departmentNames = spelling(departments), positionNames = spelling(positions);
    const questions = new Set<Question>();

    const rows: StaffRow[] = file.rows.map((r) => {
      const notes: StaffNote[] = [];
      const note = (code: StaffNoteCode, params?: Record<string, string>) => notes.push({ code, ...(params ? { params } : {}) });

      const full = [r.text('first') || r.text('name'), r.text('middle'), r.text('last')].filter(Boolean).join(' ').replace(TITLE, '');
      const parts = full.split(/\s+/).filter(Boolean);
      if (!parts.length) note('NO_NAME');
      else if (parts.length === 1) note('SHORT_NAME');

      const code = r.text('code').toUpperCase().replace(/\s/g, '');
      if (code && !CODE.test(code)) note('BAD_CODE', { value: code.slice(0, 40) });

      // Pay
      const pay: StaffPay = { basic: 0, responsibility: 0, telephone: 0, taxable: 0, nonTaxable: 0 };
      if (payHere) {
        for (const [field, column] of PAY_COLUMNS) {
          const value = readAmount(r.cell(column));
          if (value === 'BAD') note('BAD_AMOUNT', { column, value: r.text(column).slice(0, 40) });
          else pay[field] = value ?? 0;
        }
        const transport = readAmount(r.cell('transport'));
        if (transport === 'BAD') note('BAD_AMOUNT', { column: 'transport', value: r.text('transport').slice(0, 40) });
        else if (transport) {
          questions.add('TRANSPORT');
          if (transportKind) pay[transportKind] = Math.round((pay[transportKind] + transport) * 100) / 100;
          else note('TRANSPORT_KIND');
        }
        if (!pay.basic && !notes.some((n) => n.code === 'BAD_AMOUNT')) {
          if (pay.responsibility + pay.telephone + pay.taxable + pay.nonTaxable > 0) note('NO_BASIC');
          else note('NO_SALARY');
        }
      }
      const pension = readYes(payHere ? r.text('pension') : '');
      if (pension === 'BAD') note('BAD_PENSION', { value: r.text('pension').slice(0, 40) });

      // Dates
      const start = readDate(r.cell('start'));
      if (start === 'BAD' || (start && (start.iso < '1950-01-01' || start.iso > `${new Date().getUTCFullYear() + 1}-12-31`))) note('BAD_DATE', { value: r.text('start').slice(0, 40) });
      else if (start?.note) note(start.note);
      if (!start && pay.basic) {
        questions.add('START');
        if (!startForEmpty) note('NO_START');
      }
      const startIso = start && start !== 'BAD' ? start.iso : !start && pay.basic ? startForEmpty : '';
      if (startIso > today()) note('FUTURE_START');

      const born = readDate(r.cell('birth'));
      const age = Number(r.text('age'));
      const thisYear = new Date().getUTCFullYear();
      // An age gives the year only; the edit form fills it in the same way.
      let birth = born && born !== 'BAD' ? born.iso : !born && Number.isInteger(age) && age > 0 ? `${thisYear - age}-01-01` : '';
      if (birth && (thisYear - Number(birth.slice(0, 4)) < 14 || thisYear - Number(birth.slice(0, 4)) > 90)) birth = '';
      if (!birth && (r.text('birth') || r.text('age'))) note('BIRTH', { value: (r.text('birth') || r.text('age')).slice(0, 40) });
      else if (born && born !== 'BAD' && born.note && !notes.some((n) => n.code === born.note)) note(born.note);

      // Bank
      const { account, storedAsNumber, cut } = bankHere ? readAccount(r.cell('account')) : { account: '', storedAsNumber: false, cut: false };
      let bank = '';
      if (account) {
        if (cut) note('NUMBER_CUT');
        else if (!/^\d+$/.test(account) || account.length < MIN_DIGITS || account.length > MAX_DIGITS || !accountKey(account)) note('BAD_ACCOUNT', { min: String(MIN_DIGITS), max: String(MAX_DIGITS) });
        else if (storedAsNumber) note('STORED_AS_NUMBER');
        const written = r.text('bank');
        if (!written) questions.add('BANK');
        bank = (written ? bankValue(written) : bankForEmpty) ?? '';
        if (!bank) note(written ? 'UNKNOWN_BANK' : 'NO_BANK', written ? { bank: written.slice(0, 60) } : undefined);
      }

      // Contact
      const { phone, odd } = readPhone(r.text('phone'));
      if (odd) note('PHONE', { value: phone.slice(0, 40) });
      const email = r.text('email').toLowerCase();
      const emailOk = /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
      if (email && !emailOk) note('EMAIL', { value: email.slice(0, 60) });
      const gender = cleanGender(r.text('gender'));
      if (gender.warning) note('GENDER', { value: r.text('gender').slice(0, 40) });
      const place = ([['subCity', 'ክ/ከተማ'], ['woreda', 'ወረዳ'], ['house', 'የቤ.ቁጥር']] as const).filter(([c]) => r.text(c)).map(([c, label]) => `${label}: ${r.text(c)}`);

      let guarantor: StaffRow['guarantor'] = null;
      if (guarantorHere && r.text('guarantorName')) {
        const g = readPhone(r.text('guarantorPhone'));
        guarantor = { name: r.text('guarantorName'), phone: g.phone };
        if (!g.phone || g.odd) note('GUARANTOR_PHONE');
      }
      if (r.onlyName) note('ONLY_NAME');

      return {
        row: r.row, status: 'NEW', notes, employeeCode: code,
        firstName: parts[0] ?? '', middleName: parts.length > 2 ? parts[1] : '', lastName: parts.length > 2 ? parts.slice(2).join(' ') : parts[1] ?? '',
        gender: gender.value ?? '', phone, email: emailOk ? email : '', birth, education: r.text('education'),
        address: [r.text('address'), ...place].filter(Boolean).join(', '),
        department: departmentNames.of(r.text('department')), position: positionNames.of(r.text('position')),
        start: startIso, pay: pay.basic ? pay : null, pension: pension !== false,
        bankName: bank, accountNumber: account, guarantor,
      };
    });

    // ── Next to the other rows, and to everybody already in the system ──
    const rowsOfCode = groupRows(rows.map((r) => [r.employeeCode && codeKey(r.employeeCode), r.row]));
    const rowsOfAccount = groupRows(rows.map((r) => [accountKey(r.accountNumber), r.row]));
    const rowsOfPhone = groupRows(rows.map((r) => [normalizePhone(r.phone), r.row]));
    const rowsOfName = groupRows(rows.map((r) => [employeeNameKey(r), r.row]));
    const known = people.map((p) => ({ ...p, key: employeeNameKey(p), two: firstTwo(p), words: wordCount(p), tel: normalizePhone(p.phone), mail: normalizeEmail(p.email), account: accountKey(p.accountNumber), idKey: codeKey(p.employeeCode) }));

    for (const r of rows) {
      const note = (code: StaffNoteCode, params?: Record<string, string>) => r.notes.push({ code, ...(params ? { params } : {}) });
      const key = employeeNameKey(r), tel = normalizePhone(r.phone), two = firstTwo(r), count = wordCount(r);
      // The same name, or the same first two names where one side has no more.
      const namesakes = key ? known.filter((p) => p.key === key || (p.two === two && (p.words === 2 || count === 2))) : [];
      const byCode = r.employeeCode ? known.find((p) => p.idKey === codeKey(r.employeeCode)) : undefined;
      const same = (byCode && namesakes.includes(byCode) ? byCode : undefined)
        ?? namesakes.find((p) => (tel && p.tel === tel) || (p.key === key && (!tel || !p.tel)));
      if (same) {
        r.status = 'EXISTS';
        r.notes = [{ code: 'EXISTS', params: { code: same.employeeCode, name: nameOf(same), status: same.status, category: same.category } }];
        continue;
      }

      const blocked: StaffNoteCode[] = ['NO_NAME', 'SHORT_NAME', 'BAD_CODE', 'BAD_AMOUNT', 'NO_BASIC', 'BAD_PENSION', 'BAD_DATE', 'NO_START', 'TRANSPORT_KIND', 'UNKNOWN_BANK', 'NO_BANK', 'BAD_ACCOUNT', 'NUMBER_CUT'];
      let invalid = r.notes.some((n) => blocked.includes(n.code));
      const stop = (code: StaffNoteCode, params?: Record<string, string>) => { invalid = true; note(code, params); };
      const others = (map: Map<string, number[]>, k: string) => (k ? (map.get(k) ?? []).filter((row) => row !== r.row) : []);

      if (byCode) stop('CODE_USED', { code: byCode.employeeCode, name: nameOf(byCode) });
      const codeTwice = others(rowsOfCode, r.employeeCode && codeKey(r.employeeCode));
      if (codeTwice.length) stop('CODE_TWICE', { rows: codeTwice.join(', ') });
      const accountTwice = others(rowsOfAccount, accountKey(r.accountNumber));
      if (accountTwice.length) stop('ACCOUNT_TWICE', { rows: accountTwice.join(', ') });
      const owner = r.accountNumber ? known.find((p) => p.account && p.account === accountKey(r.accountNumber)) : undefined;
      if (owner) stop('ACCOUNT_OWNED', { code: owner.employeeCode });

      const phoneTwice = others(rowsOfPhone, tel);
      const earlier = others(rowsOfName, key).filter((row) => row < r.row && (!tel || phoneTwice.includes(row) || !normalizePhone(rows.find((x) => x.row === row)!.phone)));
      if (earlier.length) stop('ROW_TWICE', { row: String(earlier[0]) });
      // The second row of the same person is refused above; the first one is fine.
      const shared = phoneTwice.filter((row) => !others(rowsOfName, key).includes(row));
      if (shared.length) note('PHONE_TWICE', { rows: shared.join(', ') });

      if (namesakes.length) note('SAME_NAME', { code: namesakes.map((p) => p.employeeCode).slice(0, 3).join(', '), name: nameOf(namesakes[0]) });
      const sameTel = tel ? known.filter((p) => p.tel === tel && !namesakes.includes(p)) : [];
      if (sameTel.length) note('SAME_PHONE', { code: sameTel[0].employeeCode, name: nameOf(sameTel[0]) });
      const sameMail = r.email ? known.find((p) => p.mail === r.email) : undefined;
      if (sameMail) note('SAME_EMAIL', { code: sameMail.employeeCode, name: nameOf(sameMail) });

      r.status = invalid ? 'INVALID' : r.notes.length ? 'CHECK' : 'NEW';
    }

    const counts: Record<StaffRowStatus, number> = { NEW: 0, CHECK: 0, EXISTS: 0, INVALID: 0 };
    for (const r of rows) counts[r.status] += 1;
    const usable = rows.filter((r) => r.status === 'NEW' || r.status === 'CHECK');
    const fresh = (names: string[], list: typeof departmentNames) => [...new Set(names.filter((n) => n && list.isNew(n)))];
    const outcome = {
      sheetName: file.sheetName, otherSheets: file.otherSheets, counts, rows,
      questions: [...questions], unused: file.unused,
      leftOut: [
        ...(hasPay(columns) && !may.pay ? ['PAY' as const] : []),
        ...(columns.has('account') && !may.bank ? ['BANK' as const] : []),
        ...(columns.has('guarantorName') && !may.guarantor ? ['GUARANTOR' as const] : []),
      ],
      hasPay: payHere,
      newDepartments: fresh(usable.map((r) => r.department), departmentNames), newPositions: fresh(usable.map((r) => r.position), positionNames),
      looksLikeGuards: columns.has('site'),
    };
    return { ...outcome, digest: createHash('sha256').update(JSON.stringify(outcome)).digest('hex') };
  }

  /** Adds the ticked people, after making sure the outcome is still the one that was checked. */
  static save(buffer: Buffer, input: { options: StaffImportOptions; digest: string; rows: number[]; fileName?: string }, may: StaffImportRights, ctx: AuditCtx) {
    return oneAtATime(async () => {
      const ticked = new Set((Array.isArray(input.rows) ? input.rows : []).map(Number));
      if (!ticked.size) throw ApiError.badRequest('Tick at least one person to add.');
      const preview = await this.preview(buffer, input.options, may);
      if (!input.digest || preview.digest !== input.digest) {
        throw ApiError.conflict('The file or the staff register was changed after you checked the list. Nothing was added. Check the list again.');
      }
      const chosen = preview.rows.filter((r) => ticked.has(r.row) && (r.status === 'NEW' || r.status === 'CHECK'));
      if (chosen.length !== ticked.size) throw ApiError.badRequest('Nothing was added. One of the ticked rows cannot be added.');

      if (may.lists) await this.addToLists(chosen, preview);
      const source = text(input.fileName).slice(0, 120) || 'uploaded list';
      const added: { employeeCode: string; name: string; contract: boolean }[] = [];
      const failed: { row: number; name: string; message: string }[] = [];
      for (const r of chosen) {
        try {
          const employeeCode = await this.add(r, `Imported from ${source}, row ${r.row}`, ctx);
          added.push({ employeeCode, name: nameOf(r), contract: !!r.pay });
        } catch (error) {
          failed.push({ row: r.row, name: nameOf(r), message: (error as { code?: number }).code === 11000 ? 'Somebody else was given this code at the same moment.' : (error as Error).message });
        }
      }
      return { added, failed };
    });
  }

  /** New departments and positions, so the person's own form offers them too. */
  private static async addToLists(rows: StaffRow[], { newDepartments, newPositions }: StaffPreview) {
    for (const name of newDepartments.filter((n) => rows.some((r) => r.department === n))) {
      await Department.updateOne({ name }, { $setOnInsert: { name, active: true } }, { upsert: true });
    }
    for (const name of newPositions) {
      const first = rows.find((r) => r.position === name);
      if (!first) continue;
      const department = first.department ? await Department.findOne({ name: first.department }).select('_id').lean() : null;
      await Position.updateOne({ name, departmentId: department?._id ?? null }, { $setOnInsert: { name, departmentId: department?._id ?? null, active: true } }, { upsert: true });
    }
  }

  /** The next free code after the highest VS- number, written with the same number of digits. */
  private static async nextCode(): Promise<string> {
    const codes = await Employee.find({ employeeCode: /^VS-\d+$/ }).select('employeeCode').lean();
    const numbers = codes.map((c) => c.employeeCode.slice(3));
    const width = Math.max(3, ...numbers.map((n) => n.length));
    return `VS-${String(Math.max(0, ...numbers.map(Number)) + 1).padStart(width, '0')}`;
  }

  /** One person with contract and guarantor: everything or nothing. */
  private static async add(r: StaffRow, reason: string, ctx: AuditCtx): Promise<string> {
    for (let attempt = 1; ; attempt += 1) {
      const employeeCode = r.employeeCode || await this.nextCode();
      const made: { model: Model<any>; id: unknown }[] = [];
      try {
        const ids = await payrollTransaction(async () => {
          made.length = 0;
          const keep = <T extends { _id: unknown }>(model: Model<any>, doc: T) => { made.push({ model, id: doc._id }); return doc; };
          const start = r.start ? new Date(`${r.start}T00:00:00.000Z`) : undefined;
          const employee = keep(Employee, await Employee.create({
            employeeCode, firstName: r.firstName, middleName: r.middleName || undefined, lastName: r.lastName,
            category: EmployeeCategory.OFFICE_STAFF,
            // The same states as when a person and a contract are entered by hand.
            status: r.pay ? EmployeeStatus.CONTRACTED : EmployeeStatus.INACTIVE,
            gender: r.gender ? Gender[r.gender] : undefined, phone: r.phone || undefined, email: r.email || undefined,
            dateOfBirth: r.birth ? new Date(`${r.birth}T00:00:00.000Z`) : undefined,
            education: r.education || undefined, address: r.address || undefined,
            department: r.department || undefined, position: r.position || undefined, hireDate: start,
            ...(r.accountNumber ? { bankName: r.bankName, accountNumber: r.accountNumber } : {}),
          }));
          let contractId: unknown = null, guarantorId: unknown = null;
          if (r.pay) {
            const package_ = {
              wage: r.pay.basic, responsibilityAllowance: r.pay.responsibility, teleAllowance: r.pay.telephone,
              taxableTransport: r.pay.taxable, nonTaxableAllowance: r.pay.nonTaxable, transportAllowance: 0,
            };
            const contract = keep(Contract, await Contract.create({
              employeeId: employee._id, contractStartDate: start, contractType: 'Full-Time',
              department: r.department || undefined, jobPosition: r.position || undefined, ...package_, pensionEnrolled: r.pension, status: 'ACTIVE',
            }));
            keep(SalaryHistory, await SalaryHistory.create({ employeeId: employee._id, contractId: contract._id, effectiveFrom: start, current: package_, reason: 'Contract created', changedBy: ctx.userId }));
            contractId = contract._id;
          }
          if (r.guarantor) {
            const guarantor = keep(Guarantor, await Guarantor.create({ employeeId: employee._id, guarantorType: GuarantorType.PERSON, fullName: r.guarantor.name, phone: r.guarantor.phone || '—' }));
            guarantorId = guarantor._id;
          }
          return { employeeId: employee._id, contractId, guarantorId };
        });

        // The history shows what was entered, never the whole account number.
        await AuditService.log({
          userId: ctx.userId, action: 'STAFF_IMPORT', entity: 'Employee', entityId: String(ids.employeeId),
          newValues: { employeeCode, name: nameOf(r), department: r.department, position: r.position, start: r.start, ...(r.pay ? { ...r.pay, pension: r.pension } : {}), ...(r.accountNumber ? { bankName: r.bankName, accountNumber: masked(r.accountNumber) } : {}), ...(r.guarantor ? { guarantor: r.guarantor.name } : {}) },
          reason, ipAddress: ctx.ip, userAgent: ctx.ua,
        });
        eventBus.emit('hr.employee.created', { employeeId: ids.employeeId, employeeCode });
        if (ids.contractId) eventBus.emit('hr.contract.created', { contractId: ids.contractId, employeeId: ids.employeeId });
        if (ids.guarantorId) eventBus.emit('hr.guarantor.created', { guarantorId: ids.guarantorId, employeeId: ids.employeeId });
        return employeeCode;
      } catch (error) {
        // Only needed on a database without transactions; otherwise nothing is there.
        for (const { model, id } of made.reverse()) await model.deleteOne({ _id: id }).catch(() => undefined);
        // Somebody took the free code in between: take the next one.
        if ((error as { code?: number }).code === 11000 && !r.employeeCode && attempt < 5) continue;
        throw error;
      }
    }
  }
}
