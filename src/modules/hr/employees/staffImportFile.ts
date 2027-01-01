import * as xlsx from 'xlsx';
import { ApiError } from '../../../common/ApiError';
import { ethiopicToGregorianDate } from '../import/ethiopianDate';
import { plain, text } from '../guards/guardBankAccounts.service';

/**
 * Reading a staff list: which heading stands for what, and what a cell means.
 * Nothing here looks at the database.
 */
export type StaffColumn =
  | 'code' | 'name' | 'first' | 'middle' | 'last' | 'gender' | 'phone' | 'email' | 'birth' | 'age' | 'education'
  | 'address' | 'subCity' | 'woreda' | 'house' | 'department' | 'position' | 'start' | 'site'
  | 'basic' | 'responsibility' | 'telephone' | 'taxable' | 'nonTaxable' | 'transport' | 'pension'
  | 'bank' | 'account' | 'guarantorName' | 'guarantorPhone';

/** The order matters: "Telephone allowance" is pay, "Telephone" is a number to call. */
const HEADINGS: [StaffColumn | null, RegExp, RegExp?][] = [
  ['guarantorPhone', /(guarantor|ዋስ).*(phone|tel|mobile|ስልክ)|(phone|tel|ስልክ).*(guarantor|ዋስ)/],
  ['guarantorName', /guarantor|ዋስ/],
  [null, /mother|እናት|holder|branch|ቅርንጫፍ|company|ድርጅት/],
  ['account', /account|accno|acctno|ሂሳብ|ሒሳብ|የባንክቁጥር/],
  ['bank', /bank|ባንክ/],
  ['nonTaxable', /(transport|ትራንስፖርት|allowance|አበል).*(non|not|untax|free|exempt|የማይ|ያልሆነ|ነፃ|ነጻ)|(non|not|untax|free|exempt|የማይ|ያልሆነ|ነፃ|ነጻ).*(transport|ትራንስፖርት|allowance|አበል)/],
  ['taxable', /(transport|ትራንስፖርት).*(tax|ግብር)|(tax|ግብር).*(transport|ትራንስፖርት)/],
  ['transport', /transport|ትራንስፖርት/],
  ['responsibility', /responsib|[ኃሀሃኅ]ላፊነት/],
  ['telephone', /(tele|phone|mobile|ስልክ).*(allow|አበል)/],
  ['basic', /basic|salary|wage|ደመወዝ|ደሞዝ|ደመዝ/, /gross|net|total|grade|tax|overtime|ጠቅላላ|የተጣራ|ድምር/],
  ['pension', /^pension(enrolled|member|yesno)?(ጡረታ)?$|^(የ)?ጡረታ(አባል)?$/],
  ['email', /email|ኢሜ[ይ]?ል/],
  ['phone', /phone|mobile|^tel(no)?$|ስልክ|^ስቁጥር$/],
  ['birth', /birth|^dob$|ትውልድ|የተወለደ/],
  ['age', /^age$|^[ዕእ]ድሜ$/],
  ['start', /hire|joined|joindate|joiningdate|employedon|dateemployed|dateof(joining|employment)|startdate|dateofstart|employmentdate|የተቀጠረ|ቅጥር|የጀመረ/],
  ['subCity', /subcity|ክከተማ|ክፍለከተማ/],
  ['woreda', /w[eo]reda|ወረዳ/],
  ['house', /house|የ?ቤት?ቁጥር/],
  ['address', /address|አድራሻ/],
  ['education', /educat|qualif|ትደረጃ|ትምህርት/],
  ['department', /depart|^dept|ክፍል/],
  ['position', /position|jobtitle|^title$|designation|መደብ/],
  ['gender', /gender|^sex|[ፆጾ]ታ/],
  ['site', /site|ሳይት/],
  ['code', /^(employee|emp|staff)?(code|id|idno|idnumber)(ኮድ)?$|^(employee|emp|staff)(no|number)$|^(የሰራተኛ|የሠራተኛ)?(ኮድ|መለያ|መለያቁጥር)$/],
  ['last', /grandfather|lastname|surname|አያት/],
  ['middle', /father|middlename|አባት/],
  ['first', /firstname|givenname|የመጀመሪያስም/],
  ['name', /name|ስም/],
];

export function staffColumn(heading: unknown): StaffColumn | null {
  const h = plain(heading);
  return (h && HEADINGS.find(([, yes, no]) => yes.test(h) && !no?.test(h))?.[0]) || null;
}

const COUNTER = /^(no|sno|sn|srno|serial|serialno|number|ተቁ|ተራቁጥር|ቁጥር)$/;
const TOTAL = /^(grand|sub)?total|^ድምር|^ጠቅላላ/;
const MAX_ROWS = 2000;
const PAY: StaffColumn[] = ['basic', 'responsibility', 'telephone', 'taxable', 'nonTaxable', 'transport'];

export interface FileRow {
  row: number;
  text: (column: StaffColumn) => string;
  cell: (column: StaffColumn) => xlsx.CellObject | undefined;
  /** Nothing but a name: possibly a title between the rows. */
  onlyName: boolean;
}
export interface StaffFile {
  sheetName: string;
  otherSheets: string[];
  columns: Set<StaffColumn>;
  /** Headings with something below them that the import does not use. */
  unused: string[];
  date1904: boolean;
  rows: FileRow[];
}

/** An error such as #N/A is kept as words, so it is refused instead of read as a number. */
const words = (cell?: xlsx.CellObject) => (cell?.t === 'e' ? text(cell.w || '#N/A') : text(cell?.v));

export function readStaffFile(buffer: Buffer): StaffFile {
  let workbook: xlsx.WorkBook;
  // raw: a .csv keeps its text, so an account does not lose the zeros in front.
  try { workbook = xlsx.read(buffer, { type: 'buffer', raw: true, codepage: 65001, cellNF: true }); }
  catch { throw ApiError.badRequest('This file could not be read. Save it as .xlsx, .xls or .csv and try again.'); }

  const found: { sheetName: string; head: number; at: Map<StaffColumn, number> }[] = [];
  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName];
    if (!sheet?.['!ref']) continue;
    const range = xlsx.utils.decode_range(sheet['!ref']);
    let best: (typeof found)[number] | null = null;
    for (let head = range.s.r; head <= Math.min(range.e.r, range.s.r + 20); head += 1) {
      const at = new Map<StaffColumn, number>();
      for (let c = range.s.c; c <= Math.min(range.e.c, range.s.c + 80); c += 1) {
        const column = staffColumn(words(sheet[xlsx.utils.encode_cell({ r: head, c })]));
        if (column && !at.has(column)) at.set(column, c);
      }
      if ((at.has('name') || at.has('first')) && at.size >= 2 && at.size > (best?.at.size ?? 0)) best = { sheetName, head, at };
    }
    if (best) found.push(best);
  }
  const list = [...found].sort((a, b) => b.at.size - a.at.size)[0];
  if (!list) throw ApiError.badRequest('No staff list was found. The sheet needs a heading "Full name" and at least one more, such as "Position" or "Basic salary". Download the empty list to see the layout.');

  const sheet = workbook.Sheets[list.sheetName];
  const range = xlsx.utils.decode_range(sheet['!ref']!);
  const cellAt = (r: number, c: number) => sheet[xlsx.utils.encode_cell({ r, c })] as xlsx.CellObject | undefined;
  const { at, head } = list;
  const has = (r: number, column: StaffColumn) => at.has(column) && !!words(cellAt(r, at.get(column)!));

  const numbers: number[] = [];
  for (let r = head + 1; r <= range.e.r; r += 1) {
    const filled = [...at.keys()].filter((column) => has(r, column));
    const named = (['name', 'first', 'middle', 'last'] as const).filter((c) => filled.includes(c));
    const name = plain(named.map((c) => words(cellAt(r, at.get(c)!))).join(' '));
    // A total under the list, or amounts without any person, is not somebody.
    if (TOTAL.test(name) || (!named.length && !filled.some((c) => ['code', 'phone', 'account', 'email'].includes(c)))) continue;
    numbers.push(r);
  }
  if (!numbers.length) throw ApiError.badRequest('The list has headings but no people below them.');
  if (numbers.length > MAX_ROWS) throw ApiError.badRequest(`The list is too long. Upload at most ${MAX_ROWS} people at a time.`);

  const below = (column: StaffColumn) => numbers.map((r) => cellAt(r, at.get(column)!)).filter((c) => words(c));
  // A plain counter under "ID" is not a staff code, and amounts under "Pension" are not a yes or no.
  if (at.has('code') && below('code').every((c) => /^\d+$/.test(words(c)))) at.delete('code');
  if (at.has('pension') && below('pension').some((c) => Number(words(c)) > 1)) at.delete('pension');

  const used = new Set(at.values());
  const unused: string[] = [];
  for (let c = range.s.c; c <= Math.min(range.e.c, range.s.c + 80); c += 1) {
    const heading = words(cellAt(head, c));
    if (heading && !used.has(c) && !COUNTER.test(plain(heading)) && numbers.some((r) => words(cellAt(r, c)))) unused.push(heading.slice(0, 60));
  }

  return {
    sheetName: list.sheetName,
    otherSheets: found.filter((f) => f !== list && f.at.size >= 4).map((f) => f.sheetName),
    columns: new Set(at.keys()),
    unused,
    date1904: !!workbook.Workbook?.WBProps?.date1904,
    rows: numbers.map((r) => ({
      row: r + 1,
      text: (column) => (at.has(column) ? words(cellAt(r, at.get(column)!)) : ''),
      cell: (column) => (at.has(column) ? cellAt(r, at.get(column)!) : undefined),
      onlyName: ![...at.keys()].some((column) => !['name', 'first', 'middle', 'last'].includes(column) && has(r, column)),
    })),
  };
}

export const hasPay = (columns: Set<StaffColumn>) => PAY.some((c) => columns.has(c));

/** Money in a cell: a number, null when empty, 'BAD' when it is neither. */
export function readAmount(cell?: xlsx.CellObject): number | null | 'BAD' {
  const written = words(cell).replace(/etb|birr|ብር|[,\s]/gi, '');
  if (!written || /^[-–—.]+$/.test(written)) return null;
  const value = /^\d+(\.\d+)?$/.test(written) ? Number(written) : NaN;
  return value < 10_000_000 ? Math.round(value * 100) / 100 : 'BAD';
}

const YES = ['yes', 'y', 'true', '1', 'አዎ', 'አዎን'];
const NO = ['no', 'n', 'false', '0', 'አይ', 'የለም', 'አይደለም'];
/** Empty means yes: pension is taken unless the list says otherwise. */
export function readYes(written: string): boolean | 'BAD' {
  const w = plain(written);
  if (!written || YES.includes(w) || /^[✓✔√]$/.test(written)) return true;
  return NO.includes(w) || /^[✗✘×x]$/i.test(written) ? false : 'BAD';
}

// ── Dates ───────────────────────────────────────────────────────────────

export type Calendar = 'GREGORIAN' | 'ETHIOPIAN';
export interface ReadDate { iso: string; note?: 'DATE_TURNED' | 'DATE_UNSURE' }

const MONTHS_EN = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const MONTHS_AM = [/^መስከረም/, /^ጥቅምት/, /^[ህኅሕ]ዳር/, /^ታ[ህኅሕ][ሳሣ][ስሥ]/, /^ጥር/, /^የካቲት/, /^መጋቢት/, /^ሚያ[ዝዚ]ያ/, /^ግንቦት/, /^ሰኔ/, /^[ሐሀሃ]ምሌ/, /^ነ[ሐሀሃ]ሴ/, /^ጳጉሜ/];

/** What a cell says before deciding which of two small numbers is the month. */
type Parts =
  | { kind: 'fixed'; y: number; m: number; d: number; calendar?: Calendar }
  | { kind: 'text'; a: number; b: number; y: number; calendar?: Calendar }
  | { kind: 'cell'; y: number; m: number; d: number };

function partsOf(cell: xlsx.CellObject | undefined, date1904: boolean): Parts | null | 'BAD' {
  if (!words(cell)) return null;
  if (cell!.t === 'n') {
    const serial = Number(cell!.v);
    if (!xlsx.SSF.is_date(String(cell!.z ?? '')) && !(serial > 15000 && serial < 60000)) return 'BAD';
    const p = xlsx.SSF.parse_date_code(serial, { date1904 });
    return p?.y ? { kind: 'cell', y: p.y, m: p.m, d: p.d } : 'BAD';
  }
  let written = words(cell);
  const ethiopian = /ዓ\.?\s?ም|\be\.?\s?c\b/i.test(written) && !/እ\.?ኤ\.?አ/.test(written);
  const gregorian = /\bg\.?\s?c\b|እ\.?ኤ\.?አ/i.test(written);
  const calendar: Calendar | undefined = ethiopian ? 'ETHIOPIAN' : gregorian ? 'GREGORIAN' : undefined;
  written = written.replace(/እ\.?ኤ\.?አ\.?|ዓ\.?\s?ም\.?|\b[eg]\.?\s?c\b\.?/gi, ' ').replace(/\s+/g, ' ').trim();

  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})(?:[ T]\d.*)?$/.exec(written);
  if (m) return { kind: 'fixed', y: +m[1], m: +m[2], d: +m[3], calendar };
  m = /^(\d{1,2})[-/. ]+(\d{1,2})[-/. ]+(\d{4}|\d{2})$/.exec(written);
  if (m) return { kind: 'text', a: +m[1], b: +m[2], y: +m[3], calendar };
  const named = /^(\d{1,2})[-/. ]+(\p{L}+)[-/.,፣ ]+(\d{4}|\d{2})$/u.exec(written);
  const first = /^(\p{L}+)[-/. ]+(\d{1,2})[-/.,፣ ]+(\d{4}|\d{2})$/u.exec(written);
  const [day, month, year] = named ? [named[1], named[2], named[3]] : first ? [first[2], first[1], first[3]] : ['', '', ''];
  if (!month) return 'BAD';
  const en = MONTHS_EN.indexOf(month.slice(0, 3).toLowerCase()), am = MONTHS_AM.findIndex((x) => x.test(month));
  if (en < 0 && am < 0) return 'BAD';
  return { kind: 'fixed', y: +year, m: (am >= 0 ? am : en) + 1, d: +day, calendar: am >= 0 ? 'ETHIOPIAN' : 'GREGORIAN' };
}

/**
 * Reads every date of the list the same way.
 *
 * "12/3/2016" is day first, unless the list itself shows it is written month
 * first. Excel set to American dates silently turns what was typed day first:
 * 12/3 becomes 3 December, while 25/3 stays as text. When a list shows that
 * mixture, the turned dates are turned back and a person must look at them.
 */
export function dateReader(file: StaffFile, calendar: Calendar) {
  const all = file.rows.flatMap((r) => (['start', 'birth'] as const).map((c) => partsOf(r.cell(c), file.date1904)));
  const lastMonth = calendar === 'ETHIOPIAN' ? 13 : 12;
  const texts = all.flatMap((p) => (p && p !== 'BAD' && p.kind === 'text' ? [p] : []));
  const cells = all.flatMap((p) => (p && p !== 'BAD' && p.kind === 'cell' ? [p] : []));
  const dayFirst = texts.some((p) => p.a > lastMonth && p.b <= lastMonth);
  const monthFirst = !dayFirst && texts.some((p) => p.b > lastMonth && p.a <= lastMonth);
  const allSmall = cells.length > 0 && cells.every((p) => p.d <= 12);
  const turned = allSmall && dayFirst;
  const unsure = allSmall && !turned && (calendar === 'ETHIOPIAN' || cells.length >= 4);

  return (cell?: xlsx.CellObject): ReadDate | null | 'BAD' => {
    const p = partsOf(cell, file.date1904);
    if (!p || p === 'BAD') return p;
    const used: Calendar = ('calendar' in p && p.calendar) || calendar;
    const months = used === 'ETHIOPIAN' ? 13 : 12;
    let { y } = p, m: number, d: number;
    if (p.kind === 'text') [d, m] = (monthFirst && p.a <= months) || p.b > months ? [p.b, p.a] : [p.a, p.b];
    else [d, m] = p.kind === 'cell' && turned ? [p.m, p.d] : [p.d, p.m];

    const now = new Date();
    const thisYear = now.getUTCFullYear() - (used === 'ETHIOPIAN' ? 7 : 0);
    if (y < 100) y += 2000 + y > thisYear + 1 ? 1900 : 2000;
    const date = used === 'ETHIOPIAN' ? ethiopicToGregorianDate(y, m, d) : new Date(Date.UTC(y, m - 1, d));
    if (!date || Number.isNaN(date.getTime()) || (used === 'GREGORIAN' && (date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d))) return 'BAD';
    const note = p.kind !== 'cell' || p.m === p.d ? undefined : turned ? 'DATE_TURNED' as const : unsure ? 'DATE_UNSURE' as const : undefined;
    return { iso: date.toISOString().slice(0, 10), ...(note ? { note } : {}) };
  };
}

// ── The empty list to fill in ───────────────────────────────────────────

/** Heading, width, whether Excel must keep what is typed as text, explanation, example. */
const TEMPLATE: [string, number, boolean, string, string][] = [
  ['Employee code (ኮድ)', 18, true, 'Leave empty and the system gives the next free code. Fill it in only when the person already has one.', 'VS-040'],
  ['Full name (ሙሉ ስም)', 32, false, 'Required. Name, father’s name and grandfather’s name.', 'Abebe Kebede Alemu'],
  ['Gender (ፆታ)', 12, false, 'M or F, or ወ or ሴ.', 'M'],
  ['Phone (ስልክ)', 16, true, 'Mobile number.', '0911000000'],
  ['Email (ኢሜይል)', 24, false, 'If the person has one.', 'abebe@example.com'],
  ['Date of birth (የትውልድ ቀን)', 18, true, 'Day/month/year.', '25/03/1990'],
  ['Education (የትምህርት ደረጃ)', 20, false, 'Highest level.', 'Degree'],
  ['Address (አድራሻ)', 26, false, 'Sub city, woreda, house number.', 'Bole, woreda 3'],
  ['Department (ክፍል)', 20, false, 'As on the Departments & Positions page. A new name is added there.', 'Finance'],
  ['Position (የሥራ መደብ)', 20, false, 'Job title.', 'Accountant'],
  ['Start date (የተቀጠረበት ቀን)', 20, true, 'Day/month/year. Needed for everybody who has a salary.', '01/10/2026'],
  ['Basic salary (መሠረታዊ ደመወዝ)', 20, false, 'Monthly, before tax. Without it no contract is made and the person is not in the payroll.', '15000'],
  ['Responsibility allowance (የኃላፊነት አበል)', 22, false, 'Monthly amount, if any.', '1000'],
  ['Telephone allowance (የስልክ አበል)', 20, false, 'Monthly amount, if any.', '500'],
  ['Transport, taxed (ግብር የሚከፈልበት ትራንስፖርት)', 22, false, 'The part of the transport allowance on which tax is paid.', '1000'],
  ['Transport, not taxed (ግብር የማይከፈልበት ትራንስፖርት)', 22, false, 'The part of the transport allowance without tax.', '600'],
  ['Pension yes/no (ጡረታ)', 16, false, 'Empty means yes.', 'Yes'],
  ['Bank (ባንክ)', 16, false, 'Needed when there is an account number.', 'CBE'],
  ['Account number (የሂሳብ ቁጥር)', 24, true, 'Digits only. Keep the column as Text, so zeros in front are not lost.', ''],
  ['Guarantor name (የዋስ ስም)', 26, false, 'If there is one. The guarantor still has to be verified afterwards.', ''],
  ['Guarantor phone (የዋስ ስልክ)', 18, true, 'Needed when there is a guarantor.', ''],
];

export function staffTemplate(): Buffer {
  const sheet = xlsx.utils.aoa_to_sheet([TEMPLATE.map(([heading]) => heading)]);
  sheet['!cols'] = TEMPLATE.map(([, wch]) => ({ wch }));
  // Typed as text, Excel cannot turn a date or drop the zeros of an account.
  TEMPLATE.forEach(([, , asText], c) => {
    if (asText) for (let r = 1; r <= 300; r += 1) sheet[xlsx.utils.encode_cell({ r, c })] = { t: 's', v: '', z: '@' };
  });
  sheet['!ref'] = xlsx.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: 300, c: TEMPLATE.length - 1 } });
  const help = xlsx.utils.aoa_to_sheet([
    ['Fill in the sheet "Staff", one person on each row. Only the name is required.'],
    [],
    ['Column', 'What to write', 'Example'],
    ...TEMPLATE.map(([heading, , , explain, example]) => [heading, explain, example]),
  ]);
  help['!cols'] = [44, 84, 24].map((wch) => ({ wch }));
  const workbook = xlsx.utils.book_new();
  xlsx.utils.book_append_sheet(workbook, sheet, 'Staff');
  xlsx.utils.book_append_sheet(workbook, help, 'How to fill');
  return xlsx.write(workbook, { type: 'buffer', bookType: 'xlsx' });
}
