import { createHash } from 'node:crypto';
import * as xlsx from 'xlsx';
import { ApiError } from '../../../common/ApiError';
import { bankValue } from '../../../common/ethiopianBanks';
import { AuditService } from '../../../core/audit/AuditService';
import { eventBus } from '../../../core/events/EventBus';
import { Employee } from '../../../models/Employee';
import { PrimarySiteAssignment } from '../../../models/PrimarySiteAssignment';
import { EmployeeCategory, EmployeeStatus } from '../../../types';

/**
 * GUARD BANK ACCOUNTS FROM A SPREADSHEET
 *
 * A person uploads a list (guard code, bank, account number), checks what would
 * change, ticks the rows and confirms. Nothing is saved by the first step.
 *
 *   NEW     the guard has no account yet
 *   CHECK   like NEW, but something looks unusual: a person must tick it
 *   CHANGE  the guard already has another bank or account: a person must tick it
 *   SAME    already saved exactly like this
 *   EMPTY   the row has no account number (a list that is only partly filled in)
 *   INVALID cannot be saved
 *
 * Confirming sends the same file again. It is read and compared afresh, and is
 * refused when the outcome is no longer the one the person looked at.
 */
export type BankRowStatus = 'NEW' | 'CHECK' | 'CHANGE' | 'SAME' | 'EMPTY' | 'INVALID';

export type BankNoteCode =
  // cannot be saved
  | 'NO_CODE' | 'UNKNOWN_GUARD' | 'GUARD_TWICE' | 'NO_BANK' | 'UNKNOWN_BANK' | 'BAD_ACCOUNT' | 'NUMBER_CUT' | 'ACCOUNT_TWICE' | 'ACCOUNT_OWNED'
  // a person must look at it
  | 'LENGTH' | 'START' | 'STORED_AS_NUMBER' | 'NAME' | 'NOT_WORKING';

export interface BankNote { code: BankNoteCode; params?: Record<string, string> }

export interface BankRow {
  row: number;
  employeeCode: string;
  guardName: string;
  nameInFile: string;
  bankName: string;
  accountNumber: string;
  current: { bankName: string; accountNumber: string } | null;
  status: BankRowStatus;
  notes: BankNote[];
}

export interface BankPreview {
  sheetName: string;
  /** Identifies this exact outcome; confirming must send it back. */
  digest: string;
  counts: Record<BankRowStatus, number>;
  rows: BankRow[];
}

interface AuditCtx { userId: string; ip?: string; ua?: string }

const MAX_ROWS = 5000;
export const MIN_DIGITS = 6;
export const MAX_DIGITS = 24;
/** An unusual length or beginning is only pointed out next to enough rows of the same bank. */
const ENOUGH_TO_COMPARE = 5;

export const plain = (value: unknown) => String(value ?? '').toLowerCase().replace(/[^\p{L}\p{N}]/gu, '');
export const text = (value: unknown) => String(value ?? '').replace(/\s+/g, ' ').trim();
export const masked = (account?: string | null) => (account ? `•••${account.slice(-4)}` : '');
const guardFullName = (g: { firstName?: string; middleName?: string; lastName?: string }) => [g.firstName, g.middleName, g.lastName].filter(Boolean).join(' ').trim();
/** Same account whatever the zeros in front; '' when there is nothing to compare. */
export const accountKey = (account: unknown) => String(account ?? '').replace(/\D/g, '').replace(/^0+/, '');
const ethiopic = (value: string) => /[\u1200-\u137F]/.test(value);

/** An account number as it stands in the sheet, and whether Excel kept it as a number. */
export function readAccount(cell?: xlsx.CellObject): { account: string; storedAsNumber: boolean; cut: boolean } {
  const storedAsNumber = cell?.t === 'n';
  const number = storedAsNumber ? Number(cell!.v) : 0;
  // Excel keeps 15 digits of a number; whatever came after them is gone.
  const cut = storedAsNumber && (!Number.isInteger(number) || number < 0 || number >= 1e15);
  const account = storedAsNumber ? (cut ? text(cell!.w ?? cell!.v) : String(number)) : text(cell?.v).replace(/[\s\u00a0-]/g, '');
  return { account, storedAsNumber, cut };
}

type Column = 'code' | 'account' | 'bank' | 'name';

/** What a heading stands for. An account heading may contain the word bank, so it is tested first. */
function columnOf(heading: unknown): Column | null {
  const h = plain(heading);
  if (!h) return null;
  if (/account|accno|acctno|ሂሳብ|ሒሳብ|የባንክቁጥር/.test(h)) return 'account';
  if (/^bank|bankname|ባንክ/.test(h)) return 'bank';
  if (/^(guard|employee|staff)?(code|id)$|^(የጠባቂ|የሰራተኛ|የሠራተኛ)?ኮድ$/.test(h)) return 'code';
  if (/name|ስም/.test(h)) return 'name';
  return null;
}

interface FileRow { row: number; code: string; name: string; bank: string; account: string; storedAsNumber: boolean; cut: boolean }

/** The first sheet with a guard code heading and an account heading. */
function readFile(buffer: Buffer): { sheetName: string; rows: FileRow[] } {
  let workbook: xlsx.WorkBook;
  // raw: a .csv keeps its text, so an account does not lose the zeros in front.
  try { workbook = xlsx.read(buffer, { type: 'buffer', raw: true, codepage: 65001 }); }
  catch { throw ApiError.badRequest('This file could not be read. Save it as .xlsx, .xls or .csv and try again.'); }

  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet?.['!ref']) continue;
    const range = xlsx.utils.decode_range(sheet['!ref']);
    const cell = (r: number, c: number) => sheet[xlsx.utils.encode_cell({ r, c })] as xlsx.CellObject | undefined;
    const lastColumn = Math.min(range.e.c, range.s.c + 60);

    for (let head = range.s.r; head <= Math.min(range.e.r, range.s.r + 15); head += 1) {
      const at = new Map<Column, number>();
      for (let c = range.s.c; c <= lastColumn; c += 1) {
        const column = columnOf(cell(head, c)?.v);
        // With two name columns, the one that repeats the name in the system is compared.
        if (column && (!at.has(column) || (column === 'name' && /system|ሲስተም/.test(plain(cell(head, c)?.v))))) at.set(column, c);
      }
      if (!at.has('code') || !at.has('account')) continue;
      if (range.e.r - head > MAX_ROWS) throw ApiError.badRequest(`The list is too long. Upload at most ${MAX_ROWS} rows at a time.`);

      const value = (r: number, column: Column) => (at.has(column) ? text(cell(r, at.get(column)!)?.v) : '');
      const rows: FileRow[] = [];
      for (let r = head + 1; r <= range.e.r; r += 1) {
        const entry = { row: r + 1, code: value(r, 'code').toUpperCase().replace(/\s/g, ''), name: value(r, 'name'), bank: value(r, 'bank'), ...readAccount(cell(r, at.get('account')!)) };
        if (entry.code || entry.account) rows.push(entry);
      }
      if (!rows.length) throw ApiError.badRequest('The list has headings but no guards below them.');
      return { sheetName, rows };
    }
  }
  throw ApiError.badRequest('No list of accounts was found. The sheet needs the headings "Guard code", "Bank" and "Account number". Download the empty list to see the layout.');
}

/** The value most rows share, when nearly all of them do. */
function usual(values: string[], share: number): string | null {
  if (values.length < ENOUGH_TO_COMPARE) return null;
  const counts = new Map<string, number>();
  for (const v of values) counts.set(v, (counts.get(v) ?? 0) + 1);
  const [value, count] = [...counts].sort((a, b) => b[1] - a[1])[0];
  return count / values.length >= share ? value : null;
}

export class GuardBankAccountService {
  /** How many guards can be paid through the bank today. */
  static async overview() {
    const guards = await Employee.find({ category: EmployeeCategory.GUARD, status: { $ne: EmployeeStatus.TERMINATED } }).select('accountNumber bankName').lean();
    const ready = guards.filter((g) => g.accountNumber?.trim() && g.bankName?.trim()).length;
    return { guards: guards.length, withAccount: ready, withoutAccount: guards.length - ready };
  }

  /** The guards who still need an account, as a list to fill in and upload again. */
  static async emptyList(): Promise<Buffer> {
    const guards = await Employee.find({
      category: EmployeeCategory.GUARD, status: { $ne: EmployeeStatus.TERMINATED },
      $or: [{ accountNumber: { $in: [null, ''] } }, { bankName: { $in: [null, ''] } }],
    }).select('employeeCode firstName middleName lastName bankName accountNumber').sort({ employeeCode: 1 }).lean();
    const today = new Date();
    const assignments = await PrimarySiteAssignment.find({
      guardId: { $in: guards.map((g) => g._id) }, isPrimary: true, effectiveFrom: { $lte: today },
      $or: [{ effectiveTo: null }, { effectiveTo: { $gte: today } }],
    }).select('guardId siteId').populate('siteId', 'siteName').lean();
    const siteOf = new Map(assignments.map((a) => [String(a.guardId), (a.siteId as any)?.siteName || '']));

    const sheet = xlsx.utils.aoa_to_sheet([
      ['Guard code', 'Name in the system', 'Site', 'Bank', 'Account number'],
      // The account cells are text, so Excel keeps the zeros in front of what is typed.
      ...guards.map((g) => [g.employeeCode, guardFullName(g), siteOf.get(String(g._id)) || '', g.bankName || '', { t: 's', v: g.accountNumber || '', z: '@' }]),
    ]);
    sheet['!cols'] = [12, 34, 28, 18, 24].map((wch) => ({ wch }));
    const workbook = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(workbook, sheet, 'Bank accounts');
    return xlsx.write(workbook, { type: 'buffer', bookType: 'xlsx' });
  }

  /** Reads the file and says what each row would do. Saves nothing. */
  static async preview(buffer: Buffer, bankForEmpty?: string): Promise<BankPreview> {
    const fallbackBank = text(bankForEmpty) ? bankValue(bankForEmpty) : null;
    if (text(bankForEmpty) && !fallbackBank) throw ApiError.badRequest('Choose the bank from the list.');
    const { sheetName, rows: fileRows } = readFile(buffer);

    const [guards, owners] = await Promise.all([
      Employee.find({ category: EmployeeCategory.GUARD, employeeCode: { $in: [...new Set(fileRows.map((r) => r.code).filter(Boolean))] } })
        .select('employeeCode firstName middleName lastName status bankName accountNumber').lean(),
      Employee.find({ accountNumber: { $nin: [null, ''] } }).select('employeeCode accountNumber').lean(),
    ]);
    const guardByCode = new Map(guards.map((g) => [g.employeeCode.toUpperCase(), g]));
    const ownersOf = new Map<string, string[]>();
    for (const o of owners) {
      const key = accountKey(o.accountNumber);
      if (key) ownersOf.set(key, [...(ownersOf.get(key) ?? []), o.employeeCode]);
    }
    const rowsOfGuard = new Map<string, number[]>();
    const guardsOfAccount = new Map<string, Set<string>>();
    for (const r of fileRows) {
      if (!r.account) continue;
      if (r.code) rowsOfGuard.set(r.code, [...(rowsOfGuard.get(r.code) ?? []), r.row]);
      const key = accountKey(r.account);
      if (key) guardsOfAccount.set(key, (guardsOfAccount.get(key) ?? new Set()).add(r.code || `row ${r.row}`));
    }

    const rows: BankRow[] = fileRows.map((r) => {
      const guard = guardByCode.get(r.code);
      const bank = r.bank ? bankValue(r.bank) : fallbackBank;
      const stops: BankNote[] = [];
      const stop = (code: BankNoteCode, params?: Record<string, string>) => stops.push({ code, ...(params ? { params } : {}) });

      if (!r.code) stop('NO_CODE');
      else if (!guard) stop('UNKNOWN_GUARD');
      if (r.account) {
        const twice = rowsOfGuard.get(r.code) ?? [];
        if (r.code && twice.length > 1) stop('GUARD_TWICE', { rows: twice.join(', ') });
        if (r.cut) stop('NUMBER_CUT');
        else if (!/^\d+$/.test(r.account) || r.account.length < MIN_DIGITS || r.account.length > MAX_DIGITS || !accountKey(r.account)) stop('BAD_ACCOUNT', { min: String(MIN_DIGITS), max: String(MAX_DIGITS) });
        else {
          const others = [...(guardsOfAccount.get(accountKey(r.account)) ?? [])].filter((who) => who !== (r.code || `row ${r.row}`));
          if (others.length) stop('ACCOUNT_TWICE', { codes: others.join(', ') });
          const owner = (ownersOf.get(accountKey(r.account)) ?? []).filter((code) => code.toUpperCase() !== r.code);
          if (owner.length) stop('ACCOUNT_OWNED', { code: owner.join(', ') });
        }
        if (r.bank && !bank) stop('UNKNOWN_BANK', { bank: r.bank.slice(0, 60) });
        else if (!bank) stop('NO_BANK');
      }

      const currentAccount = guard?.accountNumber?.trim() || '';
      const currentBank = guard?.bankName?.trim() || '';
      return {
        row: r.row, employeeCode: r.code, guardName: guard ? guardFullName(guard) : '', nameInFile: r.name,
        bankName: bank ?? r.bank, accountNumber: r.account,
        current: currentAccount || currentBank ? { bankName: currentBank, accountNumber: masked(currentAccount) } : null,
        status: stops.length ? 'INVALID' as const
          : !r.account ? 'EMPTY' as const
          : currentAccount === r.account && currentBank === bank ? 'SAME' as const
          // Naming the bank of an account that had none replaces nothing.
          : currentAccount && !(currentAccount === r.account && !currentBank) ? 'CHANGE' as const : 'NEW' as const,
        notes: stops,
      };
    });

    // What looks unusual next to the other accounts of the same bank.
    const good = rows.filter((r) => r.status !== 'INVALID' && r.status !== 'EMPTY');
    const usualOf = new Map([...new Set(good.map((r) => r.bankName))].map((bank) => {
      const accounts = good.filter((r) => r.bankName === bank).map((r) => r.accountNumber);
      return [bank, { length: usual(accounts.map((a) => String(a.length)), 0.6), start: usual(accounts.map((a) => a.slice(0, 3)), 0.8) }];
    }));
    rows.forEach((r, i) => {
      if (r.status !== 'NEW' && r.status !== 'CHANGE') return;
      const guard = guardByCode.get(r.employeeCode)!;
      const { length, start } = usualOf.get(r.bankName)!;
      if (length && String(r.accountNumber.length) !== length) r.notes.push({ code: 'LENGTH', params: { digits: String(r.accountNumber.length), usual: length } });
      if (start && !r.accountNumber.startsWith(start)) r.notes.push({ code: 'START', params: { usual: start } });
      if (fileRows[i].storedAsNumber) r.notes.push({ code: 'STORED_AS_NUMBER' });
      // Names in two alphabets cannot be compared letter by letter.
      if (r.nameInFile && ethiopic(r.nameInFile) === ethiopic(r.guardName) && plain(r.nameInFile) !== plain(r.guardName)) r.notes.push({ code: 'NAME' });
      if (![EmployeeStatus.ACTIVE, EmployeeStatus.CONTRACTED, EmployeeStatus.ON_LEAVE].includes(guard.status)) r.notes.push({ code: 'NOT_WORKING', params: { status: guard.status } });
      if (r.status === 'NEW' && r.notes.length) r.status = 'CHECK';
    });

    const counts: Record<BankRowStatus, number> = { NEW: 0, CHECK: 0, CHANGE: 0, SAME: 0, EMPTY: 0, INVALID: 0 };
    for (const r of rows) counts[r.status] += 1;
    const stored = rows.map((r) => guardByCode.get(r.employeeCode)?.accountNumber ?? '');
    const digest = createHash('sha256').update(JSON.stringify([rows, stored])).digest('hex');
    return { sheetName, digest, counts, rows };
  }

  /** Saves the ticked guards, after making sure the outcome is still the one that was checked. */
  static async save(buffer: Buffer, input: { bankForEmpty?: string; digest: string; codes: string[]; fileName?: string }, ctx: AuditCtx) {
    const codes = [...new Set((Array.isArray(input.codes) ? input.codes : []).map((c) => String(c).toUpperCase()))];
    if (!codes.length) throw ApiError.badRequest('Tick at least one guard to save.');
    const preview = await this.preview(buffer, input.bankForEmpty);
    if (!input.digest || preview.digest !== input.digest) {
      throw ApiError.conflict('The file or a guard was changed after you checked the list. Nothing was saved. Check the list again.');
    }
    const rowOf = new Map(preview.rows.filter((r) => ['NEW', 'CHECK', 'CHANGE'].includes(r.status)).map((r) => [r.employeeCode, r]));
    const wrong = codes.filter((code) => !rowOf.has(code));
    if (wrong.length) throw ApiError.badRequest(`Nothing was saved. These rows cannot be saved: ${wrong.slice(0, 20).join(', ')}`);

    const guards = await Employee.find({ category: EmployeeCategory.GUARD, employeeCode: { $in: codes } }).select('employeeCode bankName accountNumber').lean();
    const saved: string[] = [];
    const failed: { employeeCode: string; message: string }[] = [];
    const source = text(input.fileName).slice(0, 120) || 'uploaded list';
    for (const guard of guards) {
      const row = rowOf.get(guard.employeeCode.toUpperCase())!;
      try {
        // Only while the guard still has the account that was shown.
        const done = await Employee.updateOne(
          { _id: guard._id, accountNumber: guard.accountNumber ? guard.accountNumber : { $in: [null, ''] } },
          {
            $set: { bankName: row.bankName, accountNumber: row.accountNumber },
            // A branch belongs to the bank it was entered for.
            ...(guard.bankName && guard.bankName !== row.bankName ? { $unset: { bankBranch: 1 } } : {}),
          },
          { runValidators: true },
        );
        if (!done.matchedCount) throw new Error('This guard was changed by someone else at the same moment.');
        saved.push(guard.employeeCode);
        // The history shows who changed whose account, never the whole number.
        await AuditService.log({
          userId: ctx.userId, action: 'EMPLOYEE_BANK_ACCOUNT_UPDATE', entity: 'Employee', entityId: String(guard._id),
          oldValues: { employeeCode: guard.employeeCode, bankName: guard.bankName || '', accountNumber: masked(guard.accountNumber) },
          newValues: { employeeCode: guard.employeeCode, bankName: row.bankName, accountNumber: masked(row.accountNumber) },
          reason: `Uploaded from ${source}, row ${row.row}`, ipAddress: ctx.ip, userAgent: ctx.ua,
        });
        eventBus.emit('hr.employee.updated', { employeeId: String(guard._id) });
      } catch (error) {
        failed.push({ employeeCode: guard.employeeCode, message: (error as Error).message });
      }
    }
    return { saved: saved.length, failed, overview: await this.overview() };
  }
}
