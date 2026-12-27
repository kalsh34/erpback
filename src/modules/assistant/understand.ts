import { sameSoundAmharic } from '../../common/amharic';
import { ethiopianMonthLength, ethiopicToGregorianDate } from '../hr/import/ethiopianDate';

/**
 * UNDERSTANDING A QUESTION without an AI provider.
 *
 * Pure functions: text in, concepts + period + leftover words out. English and
 * Amharic, spelling mistakes included. Nothing here reads the database.
 */

// ── Concepts ───────────────────────────────────────────────────────────────
/** English words (typos of these are corrected) and Amharic word stems. */
const WORDS = {
  guard: ['guard guards watchman watchmen', 'ጠባቂ ጥበቃ ዘበኛ ጋርድ'],
  staff: ['staff office', 'የቢሮ ስታፍ'],
  employee: ['employee employees worker workers people person personnel headcount workforce', 'ሰራተኛ ሰራተኞ ሰዎች'],
  site: ['site sites post posts location locations', 'ሳይት ጣቢያ የስራ ቦታ'],
  company: ['company companies client clients customer customers', 'ድርጅት ኩባንያ ደንበኛ ደንበኞ'],
  payroll: ['payroll salary salaries wage wages pay paid earn earns earned paying payslip payment', 'ደመወዝ ደሞዝ ደመዎዝ ፔይሮል ክፍያ ተከፈለ ይከፈላ'],
  net: ['net', 'የተጣራ'], gross: ['gross', 'ጠቅላላ ደመወዝ ያልተጣራ'], tax: ['tax taxes', 'ግብር ታክስ'], pension: ['pension', 'ጡረታ'],
  deduction: ['deduction deductions loan loans advance advances penalty penalties', 'ተቀናሽ ብድር ቅጣት'],
  bonus: ['bonus bonuses', 'ቦነስ ጉርሻ'], overtime: ['overtime ot', 'ትርፍ ሰአት ኦቨርታይም'],
  attendance: ['attendance attended worked hours present shift shifts', 'ተገኝ መገኘት =ሰሩ =ሰርተዋል =ሰራ =ሰርቷል =ሰርታለች ፈረቃ ሰአታት ስንት ሰአት ክትትል'],
  absent: ['absent absence absentees absentee', '=ቀሪ =ቀሪዎች ያልተገኙ ያልመጡ =ቀሩ'],
  contract: ['contract contracts', 'ኮንትራት የስራ ውል =ውል =ውሎች =ውሎቹ'], agreement: ['agreement agreements', 'ስምምነት'],
  expiry: ['expire expires expired expiring expiry ending ends end renew renewal renewals', 'ያልቅ ያበቃ ያለፈበት ያለቀ እድሳት'],
  vehicle: ['vehicle vehicles car cars fleet truck trucks motorcycle motorcycles', 'መኪና ተሽከርካሪ'],
  driver: ['driver drivers', 'ሹፌር ሾፌር'], licence: ['license licenses licence licences', 'መንጃ ፈቃድ'],
  fuel: ['fuel petrol diesel gas liter liters litre litres', 'ነዳጅ ሊትር'], maintenance: ['maintenance repair repairs', 'ጥገና'],
  document: ['document documents insurance', 'ሰነድ ኢንሹራንስ'],
  supplier: ['supplier suppliers vendor vendors', 'አቅራቢ'], order: ['purchase purchases purchasing order orders procurement', 'የግዢ ግዢ ግዥ'],
  bill: ['bill bills invoice invoices owe owed unpaid payable', '=ቢል =ቢሎች ደረሰኝ =እዳ ያልተከፈለ'],
  stock: ['stock product products inventory materials reorder', '=እቃ =እቃዎች ክምችት ምርት'],
  proforma: ['proforma proformas quotation quotations quote quotes', 'ፕሮፎርማ'],
  user: ['user users account accounts login logins', 'ተጠቃሚ'], sos: ['sos emergency emergencies alert alerts', 'የአደጋ ድንገተኛ ኤስኦኤስ'],
  candidate: ['candidate candidates applicant applicants recruitment', '=እጩ =እጩዎች አመልካች'], rotation: ['rotation rotations', 'ሮቴሽን'],
  guarantor: ['guarantor guarantors', '=ዋስ =ዋሶች =ዋስትና'], birthday: ['birthday birthdays', '=ልደት'],
  audit: ['audit changed changes edited log logs', 'የቀየረ ለውጦች ማን ቀየረ'], sales: ['deal deals pipeline crm leads', 'ሽያጭ'],
  active: ['active', '=ንቁ በስራ ላይ'], inactive: ['inactive deactivated', 'ንቁ ያልሆ'], terminated: ['terminated fired resigned left quit leaver leavers', '=ለቀቁ =ለቀቀ =ለቀዋል ተሰናበቱ'],
  leave: ['leave vacation', 'እረፍት ፈቃድ ላይ'], suspended: ['suspended', 'የታገደ'], joined: ['joined hired new hire hires started recruited', 'ተቀጠሩ =አዲስ'],
  female: ['female females women woman', '=ሴት =ሴቶች'], male: ['male males men man', '=ወንድ =ወንዶች'],
  assigned: ['assigned assignment assignments placed deployed', 'የተመደቡ ተመድበ ተመደቡ'],
  missing: ['missing without lack lacks lacking incomplete', 'የሌላቸው የሌለ የሌላት ያልተመደበ'],
  short: ['understaffed shortage shortages short vacancy vacancies vacant gap gaps', 'እጥረት የጎደለ የሚጎድላቸው ጎደለ'],
  bank: ['bank', 'ባንክ'], phone: ['phone telephone mobile number', 'ስልክ'], tin: ['tin', '=ቲን'],
  overdue: ['overdue late', 'ጊዜው ያለፈ'], open: ['open pending waiting unresolved', 'ክፍት በመጠባበቅ'],
  count: ['many count total much sum', 'ስንት ብዛት ድምር'], list: ['list show which who whose names display give', 'ዝርዝር አሳይ የትኞቹ የትኛው እነማን =ማን ዘርዝር'],
  top: ['top highest most biggest largest best expensive', 'ከፍተኛ =ብዙ በጣም'], low: ['lowest least fewest smallest cheapest', 'ዝቅተኛ ጥቂት አነስተኛ'],
  compare: ['compare comparison difference versus vs trend increase increased decrease decreased history', 'አወዳድር አነጻጽር ልዩነት ጨመረ ቀነሰ'],
  summary: ['summary overview dashboard status situation', 'ማጠቃለያ አጠቃላይ'],
  help: ['help hello hi hey', '=ሰላም =እርዳታ =እገዛ'],
  gender: ['gender sex', 'ጾታ'], department: ['department departments', 'ክፍል'], position: ['position positions title job role roles', 'የስራ መደብ'], city: ['city cities', 'ከተማ'],
} as const;
export type Concept = keyof typeof WORDS;
/** What a question is about. A follow-up that names one of these replaces the earlier one. */
export const SUBJECTS: Concept[] = ['guard', 'staff', 'employee', 'site', 'company', 'vehicle', 'driver', 'user', 'supplier', 'stock', 'proforma', 'bill', 'order', 'sos', 'candidate', 'rotation', 'guarantor', 'contract', 'agreement', 'fuel'];

/** Ordinary words in questions. They are never read as a name. */
const PLAIN = new Set(('a an the and or of for in on at to from by per each with is are was were be been being do does did has have had having can could will would should i me my we us our you your he him his she her hers it its they them their this that these those there here what when where why how all any some every only just also too than then not no none now currently current please want know tell get find see need about between over under more less last latest past previous next coming upcoming recent soon day date dates days week weeks month months monthly year years yearly today yesterday tomorrow date time times still yet up down out off if so as but such same other another go went come came make made take took use used using run runs ran cost costs costing amount amounts money birr etb average expected registered register system company\'s whats what\'s who\'s there\'s don doesn didn isn aren t s re ve ll per cent percent full first second third one two three four five six seven eight nine ten twenty spent spend spending bought buy sent calculated approved submitted never logged work works working job roughly exactly income basic fixed normal sunday holiday night morning age old new newest oldest young youngest whose which better worse best worst different difference kind kinds type types sort sorted ordered order using based regarding related specific check verify confirm explain breakdown split figures figure numbers business operation operations financial finances doing going well many several few enough extra additional real actual present needed require required requires left still remain remains remaining balance outstanding due value worth price prices spendings expense expenses bigger smaller higher lower greater least equal than above below own long since until before after during within near around main primary home id code details detail info information profile named called name report reports data record records everyone anybody anyone somebody someone vital security ask question expired approve approval lowest agreed manpower actual needs doing happen happened happening total totals entire whole overall altogether live placed area areas addis ababa plc hour rate rates big small good bad ok okay thanks thank january february march april may june july august september october november december jan feb mar apr jun jul aug sep sept oct nov dec meskerem tikimt hidar tahsas tir yekatit megabit miyazya ginbot sene hamle nehase').split(' '));

const am = (s: string) => sameSoundAmharic(s);
/** A stem's last letter changes with its ending (ሳይት, ሳይቶች, ሳይቱ), so any vowel of that letter counts. */
const flexible = (stem: string) => { const last = stem.codePointAt(stem.length - 1)!; const row = last - ((last - 0x1200) % 8); return new RegExp(`${stem.slice(0, -1)}[${String.fromCodePoint(row)}-${String.fromCodePoint(row + 7)}]`); };
const EN = new Map<string, Concept[]>(); const AM: [RegExp, Concept][] = [];
/** Amharic words of time, asking and counting. Like PLAIN, they are never read as a name. */
const PLAIN_AM = 'መጨረሻ =ወር =ወሩ =ወራት አመት ሳምንት =ቀን =ቀናት ዛሬ ትናንት ትላንት =ነገ ቅርብ ያለፈ ባለፈ አለፈ ሚቀጥል ቀጣይ =ዚህ =ይህ =ይሄ =አለ =አሉ =አሉን =አለን =አላቸው ያላቸው ያለው ያለባቸው ናቸው =ነው =ናት =ነበር =ምን ምንድን =የት =መቼ እንዴት =ለምን =ስለ =እና =ወይም =ጋር =ሁሉ ሁሉም ጠቅላላ መጠን =ገቢ =ወጪ ገንዘብ =ብር ያህል እስከ እባክ ንገረኝ ስጠኝ =ስም =ስሞች ቪታል =እኛ =አሁን =ገና ብቻ ደግሞ አጠቃላይ መረጃ ዘንድሮ =አምና አዲስ =አበባ ሰራው አውቁ አያውቅ ማያውቅ =ገብተው ሚሰሩ ሚሰራ =ላይ ውስጥ =ስራ =ከ =በ =ለ =የሆኑ =ነበሩ =ሆነ ተብሎ ለእያንዳንዱ'.split(' ');
for (const [concept, [en, stems]] of Object.entries(WORDS) as [Concept, readonly [string, string]][]) {
  for (const w of en.split(' ')) EN.set(w, [...(EN.get(w) ?? []), concept]);
  AM_STEMS(stems).forEach((s) => AM.push([s.startsWith('=') ? new RegExp(`(?:^| )[የበለከ]?${am(s.slice(1))}[ንናም]?(?= |$)`) : flexible(am(s)), concept]));
}
/** Two-word stems are written with a space in the table above only when both words must be present together. */
function AM_STEMS(text: string): string[] {
  const pairs = ['የስራ ቦታ', 'ጠቅላላ ደመወዝ', 'ትርፍ ሰአት', 'ስንት ሰአት', 'የስራ ውል', 'መንጃ ፈቃድ', 'ማን ቀየረ', 'በስራ ላይ', 'ንቁ ያልሆ', 'ፈቃድ ላይ', 'ጊዜው ያለፈ', 'የስራ መደብ'];
  const out: string[] = []; let rest = text;
  for (const p of pairs) if (rest.includes(p)) { out.push(p); rest = rest.replace(p, ' '); }
  return [...out, ...rest.split(/\s+/).filter(Boolean)];
}

const PLAIN_STEMS = [...PLAIN_AM, ...MONTH_WORDS()].map((s) => (s.startsWith('=') ? new RegExp(`^[የበለከ]?${am(s.slice(1))}[ንናም]?$`) : flexible(am(s))));
function MONTH_WORDS(): string[] { return ['ጃንዋሪ', 'ፌብሩዋሪ', 'ማርች', 'ኤፕሪል', '=ሜይ', '=ጁን', 'ጁላይ', 'ኦገስት', 'ሴፕቴምበር', 'ኦክቶበር', 'ኖቬምበር', 'ዲሴምበር', 'መስከረም', 'ጥቅምት', '=ህዳር', 'ታህሳስ', '=ጥር', 'የካቲት', 'መጋቢት', 'ሚያዝያ', 'ግንቦት', '=ሰኔ', '=ሀምሌ', '=ነሀሴ']; }

/** Edits between two words; a swap of neighbours counts as one. */
function distance(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
  for (let j = 0; j <= b.length; j += 1) d[0][j] = j;
  for (let i = 1; i <= a.length; i += 1) for (let j = 1; j <= b.length; j += 1) {
    d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
  }
  return d[a.length][b.length];
}
const VOCABULARY = [...EN.keys()].filter((w) => w.length >= 4);
/** "gaurds" → "guards". A word that is a correct word already, or too short, is left alone. */
export function correct(word: string): string {
  if (word.length < 4 || EN.has(word) || PLAIN.has(word) || !/^[a-z]+$/.test(word)) return word;
  const limit = word.length >= 8 ? 2 : 1; let best = word; let bestD = limit + 1;
  for (const v of VOCABULARY) { if (v[0] !== word[0] || Math.abs(v.length - word.length) > limit) continue; const d = distance(word, v); if (d < bestD) { best = v; bestD = d; } }
  return best;
}

// ── Periods ────────────────────────────────────────────────────────────────
export interface Period { kind: 'DAY' | 'MONTH' | 'RANGE'; from: string; to: string; /** Payroll month, YYYY-MM. */ month: string; en: string; am: string; /** The question named one single month, day or range. */ explicit: true }
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
const MONTHS_AM = ['ጃንዋሪ', 'ፌብሩዋሪ', 'ማርች', 'ኤፕሪል', 'ሜይ', 'ጁን', 'ጁላይ', 'ኦገስት', 'ሴፕቴምበር', 'ኦክቶበር', 'ኖቬምበር', 'ዲሴምበር'];
const ET = ['Meskerem', 'Tikimt', 'Hidar', 'Tahsas', 'Tir', 'Yekatit', 'Megabit', 'Miyazya', 'Ginbot', 'Sene', 'Hamle', 'Nehase'];
const ET_AM = ['መስከረም', 'ጥቅምት', 'ህዳር', 'ታህሳስ', 'ጥር', 'የካቲት', 'መጋቢት', 'ሚያዝያ', 'ግንቦት', 'ሰኔ', 'ሀምሌ', 'ነሀሴ'];
const p2 = (n: number) => String(n).padStart(2, '0');
const utc = (ymd: string) => new Date(`${ymd}T00:00:00Z`);
export const shiftDays = (ymd: string, n: number) => new Date(utc(ymd).getTime() + n * 86_400_000).toISOString().slice(0, 10);
export const shiftMonth = (key: string, n: number) => { const [y, m] = key.split('-').map(Number); const t = y * 12 + m - 1 + n; return `${Math.floor(t / 12)}-${p2((t % 12) + 1)}`; };
export const monthName = (key: string, lang: 'en' | 'am' = 'en') => `${(lang === 'am' ? MONTHS_AM : MONTHS)[Number(key.slice(5, 7)) - 1]} ${key.slice(0, 4)}`;
export const lastDay = (key: string) => shiftDays(`${shiftMonth(key, 1)}-01`, -1);
const monthPeriod = (key: string): Period => ({ kind: 'MONTH', from: `${key}-01`, to: lastDay(key), month: key, en: monthName(key), am: monthName(key, 'am'), explicit: true });
const range = (from: string, to: string, en: string, amh: string): Period => ({ kind: from === to ? 'DAY' : 'RANGE', from, to, month: to.slice(0, 7), en, am: amh, explicit: true });

/** `text` is lower case. `future`: the question is about something still to come, such as an expiry. */
export function readPeriod(text: string, today: string, future = false): Period | null {
  const has = (...xs: string[]) => xs.some((x) => text.includes(am(x))); const month = today.slice(0, 7); const year = Number(today.slice(0, 4));
  let m = text.match(/\b(20\d\d)-(\d\d)-(\d\d)\b/); if (m && !Number.isNaN(utc(m[0]).getTime())) return range(m[0], m[0], m[0], m[0]);
  m = text.match(/\b(20\d\d)[-/](0?[1-9]|1[0-2])\b/); if (m) return monthPeriod(`${m[1]}-${p2(Number(m[2]))}`);
  if (/\btoday\b/.test(text) || has('ዛሬ')) return range(today, today, 'today', 'ዛሬ');
  if (/\byesterday\b/.test(text) || has('ትናንት', 'ትላንት')) return range(shiftDays(today, -1), shiftDays(today, -1), 'yesterday', 'ትናንት');
  if (/\btomorrow\b/.test(text) || /(^|\s)ነገ(\s|$)/.test(text)) return range(shiftDays(today, 1), shiftDays(today, 1), 'tomorrow', 'ነገ');
  if (/\b(last|previous|past) month\b/.test(text) || has('ባለፈው ወር', 'ያለፈው ወር', 'ባለፈ ወር', 'ያለፈ ወር')) return monthPeriod(shiftMonth(month, -1));
  if (/\bnext month\b/.test(text) || has('በሚቀጥለው ወር', 'የሚቀጥለው ወር', 'ቀጣይ ወር')) return monthPeriod(shiftMonth(month, 1));
  if (/\b(this|current) month\b/.test(text) || has('በዚህ ወር', 'የዚህ ወር', 'ይህ ወር', 'የዚህን ወር', 'ይህን ወር')) return monthPeriod(month);
  const monday = shiftDays(today, -((utc(today).getUTCDay() + 6) % 7));
  if (/\b(last|previous|past) week\b/.test(text) || has('ባለፈው ሳምንት', 'ያለፈው ሳምንት')) return range(shiftDays(monday, -7), shiftDays(monday, -1), 'last week', 'ባለፈው ሳምንት');
  if (/\bnext week\b/.test(text) || has('በሚቀጥለው ሳምንት')) return range(shiftDays(monday, 7), shiftDays(monday, 13), 'next week', 'በሚቀጥለው ሳምንት');
  if (/\bthis week\b/.test(text) || has('በዚህ ሳምንት', 'የዚህ ሳምንት')) return range(monday, shiftDays(monday, 6), 'this week', 'በዚህ ሳምንት');
  m = text.match(/\b(last|past|next|coming|within|in)( the)?( next)? (\d{1,3}) (day|week|month)s?\b/);
  if (m) {
    const n = Number(m[4]); const days = m[5] === 'day' ? n : m[5] === 'week' ? n * 7 : 0; const back = /last|past/.test(m[1]);
    const far = days ? shiftDays(today, back ? -days : days) : `${shiftMonth(month, back ? -n : n)}-${p2(Math.min(Number(today.slice(8)), Number(lastDay(shiftMonth(month, back ? -n : n)).slice(8))))}`;
    return back ? range(far, today, `the last ${n} ${m[5]}s`, `ባለፉት ${n} ${m[5] === 'day' ? 'ቀናት' : m[5] === 'week' ? 'ሳምንታት' : 'ወራት'}`) : range(today, far, `the next ${n} ${m[5]}s`, `በሚቀጥሉት ${n} ${m[5] === 'day' ? 'ቀናት' : m[5] === 'week' ? 'ሳምንታት' : 'ወራት'}`);
  }
  const said = text.match(/\b(20\d\d)\b/); const saidYear = said ? Number(said[1]) : 0;
  for (let i = 0; i < 12; i += 1) {
    const full = MONTHS[i].toLowerCase(); const short = full.slice(0, 3);
    // "may" is also an ordinary word: only a month after in/of/for/last, before a year, or at the end.
    const hit = i === 4 ? /\b(in|of|for|last|this|since|until|by|and|vs)\s+may\b|\bmay\s+20\d\d\b|\bmay\W*$/.test(text) : new RegExp(`\\b(${full}|${short}${i === 8 ? '|sept' : ''})\\b`).test(text) && !(i === 2 && /\bmar\b/.test(text) && !/\bmarch\b/.test(text) && !said);
    if (hit || has(MONTHS_AM[i])) {
      const y = saidYear || (future ? (i + 1 < Number(month.slice(5)) ? year + 1 : year) : i + 1 > Number(month.slice(5)) ? year - 1 : year); const key = `${y}-${p2(i + 1)}`;
      const day = text.match(new RegExp(`\\b(${full}|${short})\\s+(\\d{1,2})(st|nd|rd|th)?\\b(?!\\d)|\\b(\\d{1,2})(st|nd|rd|th)?\\s+(of\\s+)?(${full}|${short})\\b`)); const d = day ? Number(day[2] ?? day[4]) : 0;
      if (d >= 1 && d <= Number(lastDay(key).slice(8))) return range(`${key}-${p2(d)}`, `${key}-${p2(d)}`, `${d} ${monthName(key)}`, `${monthName(key, 'am').split(' ')[0]} ${d}፣ ${y}`);
      return monthPeriod(key);
    }
  }
  for (let i = 0; i < 12; i += 1) {
    if (!new RegExp(`\\b${ET[i].toLowerCase()}\\b`).test(text) && !new RegExp(`(^|\\s)(የ|በ|ለ|ከ)?${am(ET_AM[i])}(ን|ና)?(\\s|$)`).test(text)) continue;
    // A year such as 2019 is Ethiopian here. Without a year: the latest one that has started.
    const day = (y: number, d: number) => { const g = ethiopicToGregorianDate(y, i + 1, d); return g ? `${g.getFullYear()}-${p2(g.getMonth() + 1)}-${p2(g.getDate())}` : ''; };
    let y = saidYear && saidYear < year - 3 ? saidYear : year - 7; if (!saidYear || saidYear >= year - 3) while (day(y, 1) > today) y -= 1;
    const from = day(y, 1); const to = day(y, ethiopianMonthLength(y, i + 1)); if (!from || !to) return null;
    const main = Number(lastDay(from.slice(0, 7)).slice(8)) - Number(from.slice(8)) + 1 >= 15 ? from.slice(0, 7) : to.slice(0, 7);
    return { kind: 'MONTH', from, to, month: main, en: `${ET[i]} ${y}`, am: `${ET_AM[i]} ${y}`, explicit: true };
  }
  if (/\b(last|previous) year\b/.test(text) || has('ባለፈው አመት', 'አምና')) return range(`${year - 1}-01-01`, `${year - 1}-12-31`, String(year - 1), String(year - 1));
  if (/\bthis year\b/.test(text) || has('በዚህ አመት', 'ዘንድሮ')) return range(`${year}-01-01`, `${year}-12-31`, String(year), String(year));
  if (saidYear) return range(`${saidYear}-01-01`, `${saidYear}-12-31`, String(saidYear), String(saidYear));
  return null;
}

// ── Reading the question ───────────────────────────────────────────────────
export interface Parsed { text: string; concepts: Set<Concept>; period: Period | null; /** "top 5" */ limit: number; /** Words that may be a name, as typed but lower case. */ words: string[]; perGroup: boolean }

/** የአበበ → አበበ: a question puts "of", "at" and "for" in front of the name. */
export const amharicForms = (w: string): string[] => { const out = [w]; if (/^[የበለከ]/.test(w) && w.length > 2) out.push(w.slice(1)); for (const f of [...out]) if (/[ንናም]$/.test(f) && f.length > 3) out.push(f.slice(0, -1)); return out; };

export function understand(question: string, today: string): Parsed {
  const clean = am(question.normalize('NFKC').toLowerCase()).replace(/[’`]/g, "'").replace(/'s\b/g, '').replace(/[^\p{L}\p{N}\-/' ]+/gu, ' ').replace(/\s+/g, ' ').trim();
  const typed = clean.split(' ').filter(Boolean); const fixed = typed.map(correct); const text = fixed.join(' ');
  const concepts = new Set<Concept>();
  for (const w of fixed) for (const c of EN.get(w) ?? []) concepts.add(c);
  const amText = typed.filter((w) => /[\u1200-\u137f]/.test(w)).join(' ');
  if (amText) for (const [stem, c] of AM) if (stem.test(amText.replace('አዲስ አበባ', ' '))) concepts.add(c);
  if (/\b(no|don't have|do not have|not have|has no|have no|with no|hasn't|haven't|not assigned|unassigned)\b/.test(text)) concepts.add('missing');
  if (/\bnot active\b/.test(text)) { concepts.add('inactive'); concepts.delete('active'); }
  if (concepts.has('inactive')) concepts.delete('active');
  if (/\bper|\bby (site|status|gender|department|position|month|type|city|role|company|vehicle)|\beach\b|(^| )በየ(?!ካቲት)/.test(text)) concepts.add('list');
  // "office" alone means staff, "on leave" is a status but "left" is a leaver.
  if (/\bbank account/.test(text)) concepts.delete('user');
  if (/\bid number|phone number|\bnumber of\b/.test(text) && !/phone/.test(text)) concepts.delete('phone');
  if (/\bnumber of\b/.test(text)) concepts.add('count');
  if (concepts.has('phone') && !/phone|telephone|mobile/.test(text) && !amText) concepts.delete('phone');
  if (/\bnew\b/.test(text) && !/employee|guard|staff|worker|people|hire/.test(text) && !amText) concepts.delete('joined');
  // Both named: the question is about the split, not about one of them.
  if (concepts.has('male') && concepts.has('female')) { concepts.add('gender'); concepts.add('list'); concepts.delete('male'); concepts.delete('female'); }
  const period = readPeriod(text, today, concepts.has('expiry'));
  if (/\bneeds? (more |extra |additional )?(guards?|people|staff|manpower)\b/.test(text)) concepts.add('short');
  const n = text.match(/\b(?:top|first|highest|lowest)\s+(\d{1,2})\b/) ?? (concepts.has('top') || concepts.has('low') ? text.match(/(?:^| )(\d{1,2})(?= |$)(?! (?:day|week|month|year|ቀን|ቀና|ሳምን|ወር|ወራ))/) : null);
  // "next 400 days", "more than 10000": an amount, never a code.
  const amounts = new Set([...text.matchAll(/(\d+)(?= (?:days?|weeks?|months?|years?|ቀን|ቀና|ሳምን|ወር|ወራ))|(?:than|over|under|above|below|least|most) (\d+)|ከ(\d+) (?:በላይ|በታች)/g)].map((m) => m[1] ?? m[2] ?? m[3]));
  const words = typed.filter((w, i) => { if (amounts.has(w)) return false; if (/[\u1200-\u137f]/.test(w)) return !AM.some(([stem, k]) => stem.test(w) && !(k === 'help' && w.startsWith('የ'))) && !PLAIN_STEMS.some((x) => x.test(w)); return !/^\d{1,2}$|^20\d\d$/.test(w) && fixed[i] === w && !EN.has(w) && !PLAIN.has(w) && w.length > 1; });
  return { text, concepts, period, limit: n ? Math.max(1, Number(n[1])) : 0, words, perGroup: /\bper\b|\bby\b|\beach\b|(^| )በየ(?!ካቲት)/.test(text) };
}

/** "and last month?" keeps the earlier subject; "what about staff?" replaces it. */
export function followUp(now: Parsed, before: Parsed): Parsed {
  const named = SUBJECTS.some((s) => now.concepts.has(s));
  const kept = [...before.concepts].filter((c) => !(named && SUBJECTS.includes(c)) && !(now.concepts.has('male') && c === 'female') && !(now.concepts.has('female') && c === 'male') && !(now.concepts.has('top') && c === 'low') && !(now.concepts.has('low') && c === 'top'));
  return { ...now, text: `${before.text} ${now.text}`, concepts: new Set([...kept, ...now.concepts]), period: now.period ?? before.period, limit: now.limit || before.limit, words: now.words.length ? now.words : before.words, perGroup: now.perGroup || before.perGroup };
}
export const looksLikeFollowUp = (text: string) => /^(and|what about|how about|only|just|then|also|same|for|in|now|but)\b/.test(text) || /^(እና|ስለ|ለ|በ)?\s*\S+(ስ|ስስ)$/.test(text);
