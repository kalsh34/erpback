import { ApiError } from '../../common/ApiError';
import { sameSoundAmharic, soundKey } from '../../common/amharic';
import { UserRole } from '../../types';
import { QUERY_LIMITS, allowedCollectionsFor, isCollectionAllowed, readNames, runReadOnlyQuery } from './queryGuard';
import { Concept, Parsed, Period, amharicForms, followUp, lastDay, looksLikeFollowUp, monthName, shiftDays, shiftMonth, understand } from './understand';

/**
 * ASK VITAL'S OWN ANSWERS — no AI provider, no API key, nothing leaves the server.
 *
 * `understand` reads the question; the first matching topic below builds a
 * fixed, checked query. Every query goes through the read-only guard, so role
 * scope and denied modules apply. When a question is not understood the
 * assistant says so: it never guesses a number.
 */

export interface Trace { collection: string; label?: string; purpose?: string; pipeline: unknown; rowCount: number; truncated: boolean; error?: string; columns?: string[]; rows?: Record<string, unknown>[]; /** Kept as evidence, not drawn as a table. */ hidden?: boolean }
export interface BuiltIn { understood: boolean; answer: string; followUps: string[]; traces: Trace[] }
interface Named { id: any; name: string; code?: string; tokens: string[] }
type Row = Record<string, any>;
interface Ctx { q: Parsed; role: UserRole; permissions?: readonly string[]; am: boolean; today: string; onStep?: (s: string) => void; traces: Trace[]; site?: Named; company?: Named; person?: Named; several?: Named[]; near?: boolean; /** Conditions in the question that the answer does apply. */ applied: string[]; unknown: string[]; department?: string; city?: string }
interface Reply { text: string; next?: string[] }

const ACTIVE = { $in: ['ACTIVE', 'CONTRACTED'] };
const TZ = 'Africa/Addis_Ababa';
const SOON_DAYS = 60;
const day = (f: string) => ({ $dateToString: { date: f, format: '%Y-%m-%d', timezone: TZ, onNull: '' } });
const orEmpty = (f: string) => ({ $ifNull: [f, ''] });
const fullName = (at = '') => ({ $trim: { input: { $concat: [orEmpty(`$${at}firstName`), ' ', { $cond: [{ $eq: [orEmpty(`$${at}middleName`), ''] }, '', { $concat: [`$${at}middleName`, ' '] }] }, orEmpty(`$${at}lastName`)] } } });
/** Date fields hold UTC or local midnight; both fall inside the Addis Ababa day. */
const between = (from: string, to: string) => ({ $gte: new Date(`${from}T00:00:00+03:00`), $lt: new Date(`${shiftDays(to, 1)}T00:00:00+03:00`) });
const inPeriod = (p: Period) => between(p.from, p.to);
const blank = (f: string) => ({ $or: [{ [f]: { $exists: false } }, { [f]: null }, { [f]: '' }] });

const t = (c: Ctx, en: string, am: string) => (c.am ? am : en);
const n = (v: unknown) => Number(v ?? 0).toLocaleString('en-US');
const money = (c: Ctx, v: unknown) => `${t(c, 'ETB', 'ብር')} ${Number(v ?? 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const many = (v: number, one: string, more = `${one}s`) => `${n(v)} ${v === 1 ? one : more}`;
const when = (c: Ctx, p: Period) => (c.am ? (/^(ዛሬ|ትናንት|ነገ|በ|ባ)/.test(p.am) ? p.am : `በ${p.am}`) : /^(today|yesterday|tomorrow|this|last|next)/.test(p.en) ? p.en : p.kind === 'DAY' ? `on ${p.en}` : `in ${p.en}`);
const upper = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);
const has = (c: Ctx, ...x: Concept[]) => x.some((k) => c.q.concepts.has(k));
const may = (c: Ctx, ...collections: string[]) => collections.every((x) => isCollectionAllowed(c.role, x, c.permissions));
const need = (c: Ctx, ...collections: string[]) => { if (!may(c, ...collections)) throw ApiError.forbidden(t(c, 'Your account cannot see that information, so I cannot answer this. Ask an administrator if you need it.', 'ይህን መረጃ ለማየት ፈቃድ የለዎትም፤ ስለዚህ መመለስ አልችልም። ካስፈለገዎት አስተዳዳሪውን ይጠይቁ።')); };
const limitOf = (c: Ctx, fallback: number) => Math.min(c.q.limit || fallback, QUERY_LIMITS.maxRows);

async function run(c: Ctx, collection: string, label: [string, string], pipeline: Row[], show = true): Promise<{ rows: Row[]; total: number }> {
  need(c, collection); const name = t(c, label[0], label[1]);
  c.onStep?.(t(c, `Reading ${label[0].toLowerCase()}…`, `${label[1]} በማንበብ ላይ…`));
  const r = await runReadOnlyQuery(c.role, collection, pipeline, { permissions: c.permissions, maxResultChars: 60_000 });
  c.traces.push({ collection: r.collection, label: name, pipeline, rowCount: r.rowCount, truncated: r.truncated, columns: r.rows.length ? Object.keys(r.rows[0]).slice(0, 8) : [], rows: r.rows, hidden: !show || !r.rows.length });
  return { rows: r.rows, total: r.rowCount };
}
const count = async (c: Ctx, collection: string, label: [string, string], match: Row, before: Row[] = []) => (await run(c, collection, label, [...before, { $match: match }, { $count: 'total' }], false)).rows[0]?.total ?? 0;
/** A table worked out from the queries before it. */
function table(c: Ctx, label: [string, string], rows: Row[]) { if (rows.length) c.traces.push({ collection: [...new Set(c.traces.map((x) => x.collection))].join(' + '), label: t(c, label[0], label[1]), pipeline: [], rowCount: rows.length, truncated: false, columns: Object.keys(rows[0]).slice(0, 8), rows }); }
const cut = (c: Ctx, total: number) => (total > QUERY_LIMITS.maxRows ? t(c, ` The first ${QUERY_LIMITS.maxRows} are listed.`, ` የመጀመሪያዎቹ ${QUERY_LIMITS.maxRows} ተዘርዝረዋል።`) : '');

const STATUS: Record<string, [string, string]> = {
  DRAFT: ['draft', 'ረቂቅ'], CALCULATED: ['calculated, not submitted yet', 'ተሰልቷል፣ ገና አልቀረበም'], SUBMITTED: ['submitted, waiting for checking', 'ቀርቧል፣ ማጣራት ይጠብቃል'], CHECKED: ['checked, waiting for approval', 'ተጣርቷል፣ ማጽደቅ ይጠብቃል'],
  APPROVED: ['approved, not paid yet', 'ጸድቋል፣ ገና አልተከፈለም'], PAYMENT_PROCESSING: ['payment in progress', 'ክፍያ በሂደት ላይ'], PAID: ['paid', 'ተከፍሏል'], RETURNED: ['returned for correction', 'ለማስተካከያ ተመልሷል'],
  ACTIVE: ['active', 'ንቁ'], CONTRACTED: ['active', 'ንቁ'], INACTIVE: ['inactive', 'ንቁ ያልሆነ'], TERMINATED: ['terminated', 'የለቀቀ'], ON_LEAVE: ['on leave', 'በእረፍት ላይ'], SUSPENDED: ['suspended', 'የታገደ'],
};
const status = (c: Ctx, s: string) => { const x = STATUS[s]; return x ? t(c, x[0], x[1]) : String(s ?? '').toLowerCase().replace(/_/g, ' '); };
const H = { // table headings
  name: ['Name', 'ስም'], code: ['Code', 'ኮድ'], site: ['Site', 'ሳይት'], phone: ['Phone', 'ስልክ'], status: ['Status', 'ሁኔታ'], company: ['Client', 'ደንበኛ'], assigned: ['Assigned', 'የተመደቡ'], agreed: ['Agreed', 'የተስማሙበት'], missing: ['Missing', 'የጎደለ'],
  ends: ['Ends on', 'የሚያበቃበት'], total: ['Total', 'ድምር'], net: ['Net pay', 'የተጣራ'], gross: ['Gross', 'ጠቅላላ'], tax: ['Income tax', 'የገቢ ግብር'], pension: ['Pension', 'ጡረታ'], month: ['Month', 'ወር'], people: ['People', 'ሰዎች'], hours: ['Hours', 'ሰዓት'], days: ['Days', 'ቀናት'], date: ['Date', 'ቀን'],
  position: ['Position', 'የስራ መደብ'], department: ['Department', 'ክፍል'], role: ['Role', 'ኃላፊነት'], group: ['Group', 'ምድብ'], what: ['What', 'ምን'], who: ['Who', 'ማን'], plate: ['Plate', 'ታርጋ'], litres: ['Litres', 'ሊትር'], cost: ['Cost', 'ወጪ'], supplier: ['Supplier', 'አቅራቢ'], number: ['Number', 'ቁጥር'], left: ['Remaining', 'ቀሪ'], stock: ['In stock', 'ያለ'], min: ['Reorder at', 'ማዘዣ ደረጃ'], type: ['Type', 'ዓይነት'], guards: ['Guard payroll', 'የጠባቂ ደመወዝ'], staff: ['Staff payroll', 'የቢሮ ደመወዝ'], joined: ['Joined', 'የተቀጠረበት'],
} as const;
const h = (c: Ctx, k: keyof typeof H) => H[k][c.am ? 1 : 0];

// ── People ─────────────────────────────────────────────────────────────────
const kindWord = (c: Ctx, plural = true) => { const f = has(c, 'female') ? t(c, 'female ', 'ሴት ') : has(c, 'male') ? t(c, 'male ', 'ወንድ ') : ''; const g = has(c, 'guard') && !has(c, 'staff'); const s = has(c, 'staff') && !has(c, 'guard'); return f + (g ? t(c, plural ? 'guards' : 'guard', 'ጠባቂዎች') : s ? t(c, plural ? 'office staff' : 'office staff member', 'የቢሮ ሰራተኞች') : t(c, plural ? 'employees' : 'employee', 'ሰራተኞች')); };
function peopleMatch(c: Ctx, withStatus = true): Row {
  const m: Row = {};
  if (has(c, 'guard') && !has(c, 'staff')) m.category = 'GUARD'; if (has(c, 'staff') && !has(c, 'guard')) m.category = 'OFFICE_STAFF';
  if (has(c, 'female') !== has(c, 'male')) m.gender = has(c, 'female') ? 'FEMALE' : 'MALE';
  if (c.department) m.department = c.department;
  const age = c.q.text.match(/\b(over|above|older than|more than|under|below|younger than|less than) (\d{2})\b/); if (age && /\b(years? old|age|aged|older|younger)\b/.test(c.q.text)) { const old = /over|above|older|more/.test(age[1]); const line = `${Number(c.today.slice(0, 4)) - Number(age[2])}${c.today.slice(4)}`; m.dateOfBirth = old ? { $lt: new Date(`${line}T00:00:00+03:00`), $ne: null } : { $gt: new Date(`${line}T00:00:00+03:00`) }; c.applied.push(age[0]); }
  if (withStatus) m.status = has(c, 'terminated') ? 'TERMINATED' : has(c, 'leave') ? 'ON_LEAVE' : has(c, 'inactive') ? { $nin: ['ACTIVE', 'CONTRACTED'] } : ACTIVE;
  return m;
}
const personColumns = (c: Ctx, at = '') => ({ _id: 0, [h(c, 'code')]: `$${at}employeeCode`, [h(c, 'name')]: fullName(at), [h(c, 'phone')]: orEmpty(`$${at}phone`) });

async function people(c: Ctx): Promise<Reply> {
  const match = peopleMatch(c); const who = kindWord(c); const label: [string, string] = ['Employees', 'ሰራተኞች'];
  if (has(c, 'joined') || (has(c, 'terminated') && c.q.period)) {
    const p = c.q.period ?? monthOf(c, c.today.slice(0, 7)); const field = has(c, 'terminated') ? 'terminationDate' : 'hireDate'; delete match.status; if (has(c, 'terminated')) match.status = 'TERMINATED'; match[field] = inPeriod(p);
    const total = await count(c, 'employees', label, match);
    if (total) await run(c, 'employees', label, [{ $match: match }, { $sort: { [field]: 1 } }, { $limit: 50 }, { $project: { ...personColumns(c), [h(c, 'date')]: day(`$${field}`) } }]);
    return field === 'hireDate' ? { text: t(c, `${upper(many(total, 'new person', 'new people'))} joined ${when(c, p)} (by hire date).${cut(c, total)}`, `${when(c, p)}፣ ${n(total)} አዲስ ሰዎች ተቀጥረዋል (በቅጥር ቀን)።`), next: [t(c, 'Who left this year?', 'በዚህ ዓመት የለቀቁ እነማን ናቸው?')] }
      : { text: t(c, `${upper(many(total, 'person', 'people'))} left ${when(c, p)} (by termination date).${cut(c, total)}`, `${when(c, p)}፣ ${n(total)} ሰዎች ለቀዋል (በመልቀቂያ ቀን)።`), next: [t(c, 'Who joined this year?', 'በዚህ ዓመት የተቀጠሩ እነማን ናቸው?')] };
  }
  const total = await count(c, 'employees', label, match); const all = await count(c, 'employees', label, peopleMatch(c, false)); const aged = c.applied.length ? t(c, ` ${c.applied[0]} years old`, ` (ዕድሜ ${/over|above|older|more/.test(c.applied[0]) ? 'ከ' : 'ከ'}${c.applied[0].replace(/\D/g, '')} ${/over|above|older|more/.test(c.applied[0]) ? 'በላይ' : 'በታች'})`) : '';
  const group = c.q.perGroup || has(c, 'gender') || !has(c, 'count') ? (has(c, 'gender') ? 'gender' : has(c, 'department') && !c.department ? 'department' : has(c, 'position') ? 'position' : '') : '';
  if (group) {
    const { rows } = await run(c, 'employees', label, [{ $match: match }, { $group: { _id: { $ifNull: [`$${group}`, ''] }, total: { $sum: 1 } } }, { $sort: { total: -1 } }, { $project: { _id: 0, [h(c, group === 'gender' ? 'group' : (group as 'department' | 'position'))]: { $cond: [{ $eq: ['$_id', ''] }, t(c, 'Not filled in', 'አልተሞላም'), '$_id'] }, [h(c, 'total')]: '$total' } }]);
    return { text: t(c, `${n(total)} active ${who}, by ${group}: ${rows.slice(0, 4).map((r) => Object.values(r).join(' ')).join(', ')}${rows.length > 4 ? ', and more below' : ''}.`, `${n(total)} ንቁ ${who}፦ ${rows.slice(0, 4).map((r) => Object.values(r).join(' ')).join('፣ ')}።`), next: peopleNext(c) };
  }
  const listing = has(c, 'list') || !has(c, 'count');
  if (!aged && total && (listing || total <= 10)) await run(c, 'employees', label, [{ $match: match }, { $sort: { employeeCode: 1 } }, { $limit: 50 }, { $project: { ...personColumns(c), [h(c, 'status')]: '$status' } }]);
  const state = has(c, 'terminated') ? [`${who} who left`, `የለቀቁ ${who}`] : has(c, 'leave') ? [`${who} on leave`, `በእረፍት ላይ ያሉ ${who}`] : has(c, 'inactive') ? [`${who} who are not active`, `ንቁ ያልሆኑ ${who}`] : [`active ${who}`, `ንቁ ${who}`];
  const where = c.department ? t(c, ` in ${c.department}`, ` በ${c.department}`) : '';
  if (aged) { const unknown = await count(c, 'employees', label, { ...peopleMatch(c), dateOfBirth: null }); if (total) await run(c, 'employees', label, [{ $match: match }, { $sort: { dateOfBirth: 1 } }, { $limit: 50 }, { $project: { ...personColumns(c), [t(c, 'Born', 'የተወለዱበት')]: day('$dateOfBirth') } }]); return { text: t(c, `There ${total === 1 ? 'is' : 'are'} ${n(total)} ${total === 1 ? state[0].replace(who, kindWord(c, false)) : state[0]}${where}${aged}.${unknown ? ` ${n(unknown)} more have no birth date registered.` : ''}`, `${n(total)} ${state[1]}${where}${aged} አሉ።${unknown ? ` ${n(unknown)} የልደት ቀን አልተመዘገበላቸውም።` : ''}`) }; }
  return { text: t(c, `There ${total === 1 ? 'is' : 'are'} ${n(total)} ${total === 1 ? state[0].replace(who, kindWord(c, false)) : state[0]}${where}. ${n(all)} are registered in total.${listing ? cut(c, total) : ''}`, `${n(total)} ${state[1]}${where} አሉ። በጠቅላላ ${n(all)} ተመዝግበዋል።`), next: peopleNext(c) };
}
const peopleNext = (c: Ctx) => (has(c, 'staff') ? [t(c, 'Staff by department', 'የቢሮ ሰራተኞች በየክፍል'), t(c, 'Who joined this year?', 'በዚህ ዓመት የተቀጠሩ እነማን ናቸው?')] : [t(c, 'Which guards have no site?', 'ሳይት የሌላቸው ጠባቂዎች እነማን ናቸው?'), t(c, 'Guards per site', 'ጠባቂዎች በየሳይቱ'), t(c, 'Guards by gender', 'ጠባቂዎች በየጾታ')]);
const monthOf = (c: Ctx, key: string): Period => ({ kind: 'MONTH', from: `${key}-01`, to: lastDay(key), month: key, en: monthName(key), am: monthName(key, 'am'), explicit: true });

async function profile(c: Ctx): Promise<Reply> {
  const { rows } = await run(c, 'employees', ['Employee', 'ሰራተኛ'], [{ $match: { _id: c.person!.id } }, { $limit: 1 }, { $project: { _id: 0, code: '$employeeCode', name: fullName(), category: 1, status: 1, position: 1, department: 1, phone: 1, hired: day('$hireDate'), left: day('$terminationDate') } }], false);
  const e = rows[0]; if (!e) return { text: t(c, 'That person is no longer registered.', 'ይህ ሰው አልተመዘገበም።') };
  let sites = '';
  if (e.category === 'GUARD' && may(c, 'primarysiteassignments', 'sites')) {
    const s = await run(c, 'primarysiteassignments', ['Site assignments', 'የሳይት ምደባ'], [{ $match: { guardId: c.person!.id, isCurrent: true } }, { $lookup: { from: 'sites', localField: 'siteId', foreignField: '_id', as: 's' } }, { $unwind: '$s' }, { $sort: { isPrimary: -1 } }, { $project: { _id: 0, [h(c, 'site')]: '$s.siteName', [h(c, 'code')]: '$s.siteCode', [h(c, 'role')]: '$role' } }]);
    sites = s.rows.length ? t(c, ` Works at ${s.rows.map((r) => r[h(c, 'site')]).slice(0, 3).join(', ')}${s.rows.length > 3 ? ` and ${s.rows.length - 3} more` : ''}.`, ` የሚሰራበት፦ ${s.rows.map((r) => r[h(c, 'site')]).slice(0, 3).join('፣ ')}።`) : t(c, ' Not assigned to any site.', ' ሳይት አልተመደበም።');
  }
  let contract = '';
  if (may(c, 'contracts')) { const k = (await run(c, 'contracts', ['Contract', 'ውል'], [{ $match: { employeeId: c.person!.id, status: 'ACTIVE' } }, { $sort: { contractStartDate: -1 } }, { $limit: 1 }, { $project: { _id: 0, from: day('$contractStartDate'), to: day('$contractEndDate') } }], false)).rows[0]; contract = k ? t(c, ` Active contract${k.from ? ` since ${k.from}` : ''}${k.to ? `, until ${k.to}` : ''}.`, ` ንቁ ውል አለው${k.to ? `፣ እስከ ${k.to}` : ''}።`) : t(c, ' No active contract.', ' ንቁ ውል የለውም።'); }
  const job = e.category === 'GUARD' ? t(c, 'guard', 'ጠባቂ') : e.position || t(c, 'office staff', 'የቢሮ ሰራተኛ');
  return { text: t(c, `${e.name} (${e.code}) is ${/^[aeiou]/.test(status(c, e.status)) ? 'an' : 'a'} ${status(c, e.status)} ${job}${e.department ? ` in ${e.department}` : ''}.${sites}${e.phone ? ` Phone: ${e.phone}.` : ' No phone number is registered.'}${e.hired ? ` Hired on ${e.hired}.` : ''}${contract}${e.left ? ` Left on ${e.left}.` : ''}`, `${e.name} (${e.code})፦ ${status(c, e.status)} ${job}${e.department ? `፣ ${e.department}` : ''}።${sites}${e.phone ? ` ስልክ፦ ${e.phone}።` : ' ስልክ አልተመዘገበም።'}${e.hired ? ` የተቀጠረበት፦ ${e.hired}።` : ''}${contract}${e.left ? ` የለቀቀበት፦ ${e.left}።` : ''}`),
    next: [t(c, `Net pay of ${e.name}`, `የ${e.name} ደመወዝ`), t(c, `Attendance of ${e.name} this month`, `የ${e.name} ክትትል በዚህ ወር`)] };
}

// ── Sites and clients ──────────────────────────────────────────────────────
/** Guards now assigned to each site: real assignments of active guards, not the number typed on the site. */
/** Guards placed at each site. Without the right to read people, placements are counted as they stand. */
const withAssigned = (c: Ctx): Row[] => [{ $lookup: { from: 'primarysiteassignments', localField: '_id', foreignField: 'siteId', pipeline: [{ $match: { isCurrent: true } }, ...(may(c, 'employees') ? [{ $lookup: { from: 'employees', localField: 'guardId', foreignField: '_id', pipeline: [{ $match: { status: ACTIVE } }, { $project: { _id: 1 } }], as: 'e' } }, { $match: { 'e.0': { $exists: true } } }] : []), { $group: { _id: '$guardId' } }], as: 'g' } }, { $addFields: { assigned: { $size: '$g' }, agreed: { $ifNull: ['$agreedManpower', 0] } } }];
const siteColumns = (c: Ctx) => ({ _id: 0, [h(c, 'site')]: '$siteName', [h(c, 'code')]: '$siteCode', [h(c, 'assigned')]: '$assigned', [h(c, 'agreed')]: '$agreed' });

async function guardsPerSite(c: Ctx): Promise<Reply> {
  const match: Row = { status: 'ACTIVE', ...(c.company ? { companyId: c.company.id } : {}), ...(c.city ? { city: c.city } : {}) };
  const { rows, total } = await run(c, 'sites', ['Guards per site', 'ጠባቂዎች በየሳይቱ'], [{ $match: match }, ...withAssigned(c), { $sort: { assigned: has(c, 'low') ? 1 : -1, siteName: 1 } }, { $limit: c.q.limit || 200 }, { $project: siteColumns(c) }]);
  if (!rows.length) return { text: t(c, 'There are no active sites.', 'ንቁ ሳይት የለም።') };
  const first = rows[0]; const best = rows.filter((r) => r[h(c, 'assigned')] === first[h(c, 'assigned')]);
  const names = best.slice(0, 3).map((r) => r[h(c, 'site')]).join(', ') + (best.length > 3 ? t(c, ` and ${best.length - 3} more`, ` እና ሌሎች ${best.length - 3}`) : '');
  return { text: t(c, `${names} ${best.length > 1 ? 'have' : 'has'} the ${has(c, 'low') ? 'fewest' : 'most'} guards: ${n(first[h(c, 'assigned')])}${best.length > 1 ? ' each' : ''}. ${upper(many(total, 'active site'))} ${total === 1 ? 'is' : 'are'} listed.`, `${has(c, 'low') ? 'ጥቂት' : 'ብዙ'} ጠባቂ ያለው፦ ${names} (${n(first[h(c, 'assigned')])})። ${n(total)} ንቁ ሳይቶች ተዘርዝረዋል።`), next: [t(c, 'Which sites are short of guards?', 'የጠባቂ እጥረት ያለባቸው ሳይቶች የትኞቹ ናቸው?'), t(c, 'Which guards have no site?', 'ሳይት የሌላቸው ጠባቂዎች እነማን ናቸው?')] };
}
async function emptySites(c: Ctx): Promise<Reply> {
  const { total } = await run(c, 'sites', ['Sites with no guards', 'ጠባቂ የሌላቸው ሳይቶች'], [{ $match: { status: 'ACTIVE' } }, ...withAssigned(c), { $match: { assigned: 0 } }, { $sort: { siteName: 1 } }, { $project: siteColumns(c) }]);
  return { text: total ? t(c, `${upper(many(total, 'active site'))} ${total === 1 ? 'has' : 'have'} no guard assigned.`, `${n(total)} ንቁ ሳይቶች ጠባቂ አልተመደበላቸውም።`) : t(c, 'Every active site has at least one guard assigned.', 'ሁሉም ንቁ ሳይቶች ቢያንስ አንድ ጠባቂ አላቸው።'), next: sitesNext(c).slice(0, 2) };
}
async function shortSites(c: Ctx): Promise<Reply> {
  const { rows, total } = await run(c, 'sites', ['Sites short of guards', 'እጥረት ያለባቸው ሳይቶች'], [{ $match: { status: 'ACTIVE', ...(c.company ? { companyId: c.company.id } : {}), ...(c.site ? { _id: c.site.id } : {}) } }, ...withAssigned(c), { $addFields: { gap: { $subtract: ['$agreed', '$assigned'] } } }, { $match: { gap: { $gt: 0 } } }, { $sort: { gap: -1, siteName: 1 } }, { $project: { ...siteColumns(c), [h(c, 'missing')]: '$gap' } }]);
  const gap = rows.reduce((s, r) => s + r[h(c, 'missing')], 0);
  return { text: rows.length ? t(c, `${upper(many(total, 'site'))} ${total === 1 ? 'has' : 'have'} fewer guards assigned than agreed: ${many(gap, 'guard')} missing in total. The biggest gap is ${rows[0][h(c, 'site')]} (${rows[0][h(c, 'missing')]}).`, `${n(total)} ሳይቶች ከስምምነቱ ያነሰ ጠባቂ አላቸው፤ በድምሩ ${n(gap)} ጠባቂ ይጎድላል። ትልቁ እጥረት፦ ${rows[0][h(c, 'site')]} (${rows[0][h(c, 'missing')]})።`) : t(c, `${c.site ? c.site.name : 'Every active site'} has at least the agreed number of guards assigned.`, `${c.site ? c.site.name : 'ሁሉም ንቁ ሳይቶች'} የተስማሙበት የጠባቂ ብዛት ተመድቦላቸዋል።`), next: [t(c, 'Which guards have no site?', 'ሳይት የሌላቸው ጠባቂዎች እነማን ናቸው?'), t(c, 'Guards per site', 'ጠባቂዎች በየሳይቱ')] };
}
async function siteDetail(c: Ctx): Promise<Reply> {
  const { rows } = await run(c, 'sites', ['Site', 'ሳይት'], [{ $match: { _id: c.site!.id } }, ...withAssigned(c), { $project: { _id: 0, siteName: 1, siteCode: 1, status: 1, assigned: 1, agreed: 1, client: 1, location: 1, ends: day('$agreementEndDate') } }], false);
  const s = rows[0]; if (!s) return { text: t(c, 'That site no longer exists.', 'ይህ ሳይት የለም።') };
  const e: Row = { status: ACTIVE }; if (has(c, 'female') !== has(c, 'male')) e.gender = has(c, 'female') ? 'FEMALE' : 'MALE';
  const g = !may(c, 'primarysiteassignments', 'employees') ? { total: 0 } : await run(c, 'primarysiteassignments', ['Guards at this site', 'በዚህ ሳይት ያሉ ጠባቂዎች'], [{ $match: { siteId: c.site!.id, isCurrent: true } }, { $sort: { isPrimary: -1 } }, { $group: { _id: '$guardId', role: { $first: '$role' } } }, { $lookup: { from: 'employees', localField: '_id', foreignField: '_id', pipeline: [{ $match: e }], as: 'e' } }, { $unwind: '$e' }, { $sort: { role: -1, 'e.firstName': 1 } }, { $project: { ...personColumns(c, 'e.'), [h(c, 'role')]: '$role' } }]);
  const some = e.gender ? t(c, ` ${n(g.total)} of them ${g.total === 1 ? 'is' : 'are'} ${e.gender === 'FEMALE' ? 'female' : 'male'}.`, ` ከእነሱ ${n(g.total)} ${e.gender === 'FEMALE' ? 'ሴት' : 'ወንድ'} ናቸው።`) : '';
  return { text: t(c, `${s.siteName} (${s.siteCode}, ${status(c, s.status)}) has ${many(s.assigned, 'guard')} assigned, ${n(s.agreed)} agreed${s.agreed > s.assigned ? `, so ${n(s.agreed - s.assigned)} missing` : ''}.${some}${s.client ? ` Client: ${s.client}.` : ''}${s.location ? ` Location: ${s.location}.` : ''}${s.ends ? ` Agreement ends on ${s.ends}.` : has(c, 'expiry', 'agreement') ? ' No agreement end date is registered.' : ''}`, `${s.siteName} (${s.siteCode}፣ ${status(c, s.status)})፦ ${n(s.assigned)} ጠባቂዎች ተመድበዋል፣ ስምምነቱ ${n(s.agreed)} ነው${s.agreed > s.assigned ? `፤ ${n(s.agreed - s.assigned)} ይጎድላል` : ''}።${some}${s.client ? ` ደንበኛ፦ ${s.client}።` : ''}${s.ends ? ` ስምምነቱ የሚያበቃው፦ ${s.ends}።` : ''}`),
    next: [t(c, `Attendance at ${s.siteName} this month`, `የ${s.siteName} ክትትል በዚህ ወር`), t(c, 'Which sites are short of guards?', 'የጠባቂ እጥረት ያለባቸው ሳይቶች የትኞቹ ናቸው?')] };
}
async function companyDetail(c: Ctx): Promise<Reply> {
  const { rows } = await run(c, 'companies', ['Client', 'ደንበኛ'], [{ $match: { _id: c.company!.id } }, { $project: { _id: 0, name: 1, status: 1, phone: 1, contactPerson: 1, ends: day('$agreementEndDate') } }], false); const co = rows[0];
  const s = await run(c, 'sites', ['Sites of this client', 'የዚህ ደንበኛ ሳይቶች'], [{ $match: { companyId: c.company!.id } }, ...withAssigned(c), { $sort: { siteName: 1 } }, { $project: siteColumns(c) }]); const guards = s.rows.reduce((x, r) => x + r[h(c, 'assigned')], 0);
  return { text: t(c, `${co.name} is ${status(c, co.status)}, with ${many(s.total, 'site')} and ${many(guards, 'guard place')} filled.${co.contactPerson ? ` Contact: ${co.contactPerson}${co.phone ? `, ${co.phone}` : ''}.` : ''}${co.ends ? ` Agreement ends on ${co.ends}.` : has(c, 'expiry', 'agreement') ? ' No agreement end date is registered.' : ''}`, `${co.name}፦ ${status(c, co.status)}፣ ${n(s.total)} ሳይቶች እና ${n(guards)} የተመደቡ ጠባቂዎች።${co.ends ? ` ስምምነቱ የሚያበቃው፦ ${co.ends}።` : ''}`), next: [t(c, 'Which agreements end soon?', 'በቅርቡ የሚያበቁ ስምምነቶች የትኞቹ ናቸው?')] };
}
async function sites(c: Ctx): Promise<Reply> {
  const st = has(c, 'suspended') ? 'SUSPENDED' : has(c, 'inactive') ? 'INACTIVE' : 'ACTIVE'; const match: Row = { status: st, ...(c.city ? { city: c.city } : {}) }; const label: [string, string] = ['Sites', 'ሳይቶች'];
  if (has(c, 'city') && !c.city) { const { rows } = await run(c, 'sites', label, [{ $match: match }, { $group: { _id: orEmpty('$city'), total: { $sum: 1 } } }, { $sort: { total: -1 } }, { $project: { _id: 0, [H.group[c.am ? 1 : 0]]: '$_id', [h(c, 'total')]: '$total' } }]); return { text: t(c, `Active sites are in ${many(rows.length, 'city', 'cities')}.`, `ንቁ ሳይቶች በ${n(rows.length)} ከተሞች አሉ።`), next: sitesNext(c) }; }
  const total = await count(c, 'sites', label, match); const all = await count(c, 'sites', label, {});
  if (total && (has(c, 'list') || !has(c, 'count') || total <= 10)) await run(c, 'sites', label, [{ $match: match }, ...withAssigned(c), { $sort: { siteName: 1 } }, { $limit: 50 }, { $project: siteColumns(c) }]);
  return { text: t(c, `There ${total === 1 ? 'is' : 'are'} ${n(total)} ${status(c, st)} ${total === 1 ? 'site' : 'sites'}${c.city ? ` in ${c.city}` : ''}. ${n(all)} are registered in total.`, `${n(total)} ${status(c, st)} ሳይቶች${c.city ? ` በ${c.city}` : ''} አሉ። በጠቅላላ ${n(all)} ተመዝግበዋል።`), next: sitesNext(c) };
}
const sitesNext = (c: Ctx) => [t(c, 'Which sites are short of guards?', 'የጠባቂ እጥረት ያለባቸው ሳይቶች የትኞቹ ናቸው?'), t(c, 'Which sites have the most guards?', 'ብዙ ጠባቂ ያላቸው ሳይቶች የትኞቹ ናቸው?'), t(c, 'Which agreements end soon?', 'በቅርቡ የሚያበቁ ስምምነቶች የትኞቹ ናቸው?')];
async function companies(c: Ctx): Promise<Reply> {
  const st = has(c, 'inactive') ? 'INACTIVE' : 'ACTIVE'; const label: [string, string] = ['Clients', 'ደንበኞች']; const total = await count(c, 'companies', label, { status: st });
  if (total) await run(c, 'companies', label, [{ $match: { status: st } }, { $lookup: { from: 'sites', localField: '_id', foreignField: 'companyId', pipeline: [{ $match: { status: 'ACTIVE' } }, { $project: { _id: 1 } }], as: 's' } }, { $addFields: { k: { $size: '$s' } } }, { $sort: { k: -1, name: 1 } }, { $limit: limitOf(c, 50) }, { $project: { _id: 0, [h(c, 'company')]: '$name', [t(c, 'Active sites', 'ንቁ ሳይቶች')]: '$k', [h(c, 'phone')]: orEmpty('$phone'), [h(c, 'ends')]: day('$agreementEndDate') } }]);
  return { text: t(c, `There ${total === 1 ? 'is' : 'are'} ${n(total)} ${status(c, st)} ${total === 1 ? 'client company' : 'client companies'}${total > 1 ? ', the ones with most sites first' : ''}.`, `${n(total)} ${status(c, st)} ደንበኞች አሉ${total > 1 ? '፤ ብዙ ሳይት ያላቸው ይቀድማሉ' : ''}።`), next: sitesNext(c) };
}

// ── Payroll ────────────────────────────────────────────────────────────────
type Kind = 'guard' | 'staff';
const RUNS = { guard: 'guardpayrollruns', staff: 'staffpayrollruns' } as const; const RECORDS = { guard: 'guardpayrollrecords', staff: 'staffpayrollrecords' } as const;
const kindLabel = (k: Kind): [string, string] => (k === 'guard' ? ['Guard payroll', 'የጠባቂ ደመወዝ'] : ['Office staff payroll', 'የቢሮ ሰራተኞች ደመወዝ']);
function kinds(c: Ctx): Kind[] {
  const wanted: Kind[] = has(c, 'guard') && !has(c, 'staff') ? ['guard'] : has(c, 'staff') && !has(c, 'guard') ? ['staff'] : ['guard', 'staff'];
  const open = wanted.filter((k) => may(c, RUNS[k], RECORDS[k])); if (!open.length) need(c, RUNS[wanted[0]], RECORDS[wanted[0]]); return open;
}
const LIVE = { status: { $ne: 'CANCELLED' } };
/** All runs of one month together: a month can have separate runs for separate sites. */
const byMonth = [{ $group: { _id: '$periodKey', statuses: { $addToSet: '$status' }, people: { $sum: { $ifNull: ['$totals.guards', { $ifNull: ['$totals.employees', 0] }] } }, gross: { $sum: '$totals.grossEarnings' }, tax: { $sum: '$totals.incomeTax' }, pension: { $sum: '$totals.employeePension' }, employer: { $sum: '$totals.employerPension' }, deductions: { $sum: '$totals.totalDeductions' }, net: { $sum: '$totals.netPay' }, bonus: { $sum: '$totals.bonus' } } }, { $sort: { _id: -1 } }];
async function payrollTotal(c: Ctx): Promise<Reply> {
  const lines: string[] = []; let sum = 0; let found = 0; const asked = c.q.period; const year = asked && asked.kind === 'RANGE';
  const metric = has(c, 'tax') ? 'tax' : has(c, 'pension') ? 'pension' : has(c, 'gross') ? 'gross' : has(c, 'deduction') ? 'deductions' : has(c, 'bonus') ? 'bonus' : 'net';
  const METRIC: Record<string, [string, string]> = { tax: ['income tax', 'የገቢ ግብር'], pension: ['employee pension', 'የሰራተኛ ጡረታ'], gross: ['gross pay', 'ጠቅላላ ደመወዝ'], deductions: ['deductions', 'ተቀናሽ'], bonus: ['bonus', 'ቦነስ'], net: ['net pay', 'የተጣራ ደመወዝ'] };
  const ks = kinds(c); const summary: Row[] = [];
  for (const k of ks) {
    const [en, am] = kindLabel(k); const match: Row = { ...LIVE, ...(asked ? { periodKey: year ? { $gte: asked.from.slice(0, 7), $lte: asked.to.slice(0, 7) } : asked.month } : {}) };
    const { rows } = await run(c, RUNS[k], [en, am], [{ $match: match }, ...byMonth, { $limit: year ? 24 : 1 }], false);
    if (!rows.length) { const last = asked ? (await run(c, RUNS[k], [en, am], [{ $match: LIVE }, { $sort: { periodKey: -1 } }, { $limit: 1 }, { $project: { _id: 0, periodKey: 1 } }], false)).rows[0] : null; lines.push(t(c, `${en}: nothing calculated ${asked ? `for ${asked.kind === 'MONTH' ? monthName(asked.month) : asked.en}` : 'yet'}.${last ? ` The latest is ${monthName(last.periodKey)}.` : ''}`, `${am}፦ ${asked ? `ለ${asked.kind === 'MONTH' ? monthName(asked.month, 'am') : asked.am} ` : ''}ገና አልተሰላም።${last ? ` የመጨረሻው ${monthName(last.periodKey, 'am')} ነው።` : ''}`)); continue; }
    found += 1; const total = (f: string) => rows.reduce((s, r) => s + (Number(r[f]) || 0), 0); sum += total(metric); const r = rows[0];
    for (const x of rows) summary.push({ [h(c, 'month')]: monthName(x._id, c.am ? 'am' : 'en'), [h(c, 'group')]: t(c, en, am), [h(c, 'people')]: x.people, [h(c, 'gross')]: x.gross, [h(c, 'tax')]: x.tax, [h(c, 'pension')]: x.pension, [h(c, 'net')]: x.net, [h(c, 'status')]: x.statuses.map((s: string) => status(c, s)).join(', ') });
    const extra = metric === 'pension' ? t(c, ` (plus ${money(c, total('employer'))} paid by the company)`, ` (በድርጅቱ የሚከፈል ${money(c, total('employer'))} ሲደመር)`) : '';
    lines.push(year ? t(c, `${en} ${asked!.en}: ${METRIC[metric][0]} ${money(c, total(metric))}${extra} over ${many(rows.length, 'month')}.`, `${am} ${asked!.am}፦ ${METRIC[metric][1]} ${money(c, total(metric))}${extra} በ${rows.length} ወራት።`)
      : t(c, `${en}, ${monthName(r._id)}: ${METRIC[metric][0]} ${money(c, r[metric])}${extra} for ${many(r.people, k === 'guard' ? 'guard' : 'person', k === 'guard' ? 'guards' : 'people')}. Status: ${r.statuses.map((s: string) => status(c, s)).join(' / ')}.`, `${am}፣ ${monthName(r._id, 'am')}፦ ${METRIC[metric][1]} ${money(c, r[metric])}${extra} ለ${n(r.people)} ሰዎች። ሁኔታ፦ ${r.statuses.map((s: string) => status(c, s)).join(' / ')}።`));
  }
  table(c, ['Payroll', 'ደመወዝ'], summary);
  if (/\b(average|mean)\b|አማካይ/.test(c.q.text) && summary.length) { c.applied.push('average', 'mean'); for (const k of ks) { const own = summary.filter((r) => r[h(c, 'group')] === t(c, ...kindLabel(k))); const heads = own.reduce((s, r) => s + r[h(c, 'people')], 0); if (heads) lines.push(t(c, `Average net pay, ${kindLabel(k)[0].toLowerCase()}: ${money(c, own.reduce((s, r) => s + r[h(c, 'net')], 0) / heads)} per person per month.`, `አማካይ የተጣራ ደመወዝ፣ ${kindLabel(k)[1]}፦ በሰው በወር ${money(c, own.reduce((s, r) => s + r[h(c, 'net')], 0) / heads)}።`)); } }
  const months = new Set(summary.map((r) => r[h(c, 'month')])); if (found > 1 && (year || months.size === 1)) lines.push(t(c, `Together: ${money(c, sum)}.`, `በድምሩ፦ ${money(c, sum)}።`));
  return { text: lines.join('\n'), next: [t(c, 'Compare payroll with last month', 'ደመወዝን ካለፈው ወር ጋር አወዳድር'), t(c, 'Top 5 highest paid guards', 'ከፍተኛ ደመወዝ ያላቸው 5 ጠባቂዎች'), t(c, 'Which site costs the most payroll?', 'ከፍተኛ ደመወዝ የሚወስደው ሳይት የትኛው ነው?')] };
}
const STEPS: [RegExp, string, string, string][] = [[/approv|ያጸደቀ|ያጸደቁ/, 'approved', 'approved', 'አጽድቋል'], [/check|ያጣራ/, 'checked', 'checked', 'አጣርቷል'], [/submit|ያቀረበ/, 'submitted', 'submitted', 'አቅርቧል'], [/calculat|ያሰላ/, 'calculated', 'calculated', 'አስልቷል'], [/paid|pay\b|የከፈለ/, 'paid', 'paid', 'ከፍሏል']];
/** "Who approved the November payroll?" */
async function payrollWho(c: Ctx, step: (typeof STEPS)[number]): Promise<Reply> {
  need(c, 'users'); const lines: string[] = [];
  for (const k of kinds(c)) {
    const month = await latestMonth(c, k); const [en, am] = kindLabel(k); const r = month ? (await run(c, RUNS[k], kindLabel(k), [{ $match: { ...LIVE, periodKey: month } }, { $limit: 1 }, { $lookup: { from: 'users', localField: `${step[1]}By`, foreignField: '_id', as: 'u' } }, { $unwind: { path: '$u', preserveNullAndEmptyArrays: true } }, { $project: { _id: 0, who: fullName('u.'), at: day(`$${step[1]}At`), status: 1 } }], false)).rows[0] : null;
    lines.push(!r ? t(c, `${en}: nothing calculated${month ? ` for ${monthName(month)}` : ' yet'}.`, `${am}፦ አልተሰላም።`) : r.who || r.at ? t(c, `${en}, ${monthName(month!)}: ${step[2]} by ${r.who || 'an account that no longer exists'}${r.at ? ` on ${r.at}` : ''}.`, `${am}፣ ${monthName(month!, 'am')}፦ ${r.who} ${r.at ? `በ${r.at} ` : ''}${step[3]}።`) : t(c, `${en}, ${monthName(month!)}: not ${step[2]} yet. Status: ${status(c, r.status)}.`, `${am}፣ ${monthName(month!, 'am')}፦ ገና አይደለም። ሁኔታ፦ ${status(c, r.status)}።`));
  }
  return { text: lines.join('\n') };
}
async function payrollTrend(c: Ctx): Promise<Reply> {
  const ks = kinds(c); const all = new Map<string, Record<Kind, number | null>>();
  for (const k of ks) for (const r of (await run(c, RUNS[k], kindLabel(k), [{ $match: LIVE }, ...byMonth, { $limit: 12 }], false)).rows) all.set(r._id, { ...(all.get(r._id) ?? { guard: null, staff: null }), [k]: r.net });
  const keys = [...all.keys()].sort().reverse(); if (!keys.length) return { text: t(c, 'No payroll has been calculated yet.', 'ገና ምንም ደመወዝ አልተሰላም።') };
  const wanted = c.q.period?.kind === 'MONTH' && !/last month|ያለፈው|ባለፈው/.test(c.q.text) && all.has(c.q.period.month) ? c.q.period.month : keys[0]; const before = shiftMonth(wanted, -1); const sum = (k: string) => ks.reduce((s, x) => s + (all.get(k)?.[x] ?? 0), 0);
  table(c, ['Net pay by month', 'የተጣራ ደመወዝ በወር'], keys.map((k) => ({ [h(c, 'month')]: monthName(k, c.am ? 'am' : 'en'), ...(ks.includes('guard') ? { [h(c, 'guards')]: all.get(k)!.guard } : {}), ...(ks.includes('staff') ? { [h(c, 'staff')]: all.get(k)!.staff } : {}), [h(c, 'total')]: sum(k) })));
  if (!all.has(before)) return { text: t(c, `Net pay in ${monthName(wanted)} was ${money(c, sum(wanted))}. There is no payroll for ${monthName(before)} to compare with.`, `የ${monthName(wanted, 'am')} የተጣራ ደመወዝ ${money(c, sum(wanted))} ነው። ለማወዳደር የ${monthName(before, 'am')} ደመወዝ የለም።`) };
  const gone = ks.filter((k) => (all.get(wanted)![k] === null) !== (all.get(before)![k] === null)); const diff = sum(wanted) - sum(before); const pct = sum(before) ? Math.abs((diff / sum(before)) * 100).toFixed(1) : '0';
  const warn = gone.length ? t(c, ` Careful: the ${gone.map((k) => kindLabel(k)[0].toLowerCase()).join(' and ')} exists for only one of the two months, so the totals are not like for like.`, ` ማሳሰቢያ፦ ${gone.map((k) => kindLabel(k)[1]).join('፣ ')} ያለው ለአንዱ ወር ብቻ ነው።`) : '';
  return { text: (diff === 0 ? t(c, `Net pay in ${monthName(wanted)} is the same as in ${monthName(before)}: ${money(c, sum(wanted))}.`, `የ${monthName(wanted, 'am')} ደመወዝ ከ${monthName(before, 'am')} ጋር እኩል ነው፦ ${money(c, sum(wanted))}።`) : t(c, `Net pay in ${monthName(wanted)} is ${money(c, sum(wanted))}, ${diff > 0 ? 'up' : 'down'} ${money(c, Math.abs(diff))} (${pct}%) from ${monthName(before)}.`, `የ${monthName(wanted, 'am')} የተጣራ ደመወዝ ${money(c, sum(wanted))} ነው፤ ከ${monthName(before, 'am')} በ${money(c, Math.abs(diff))} (${pct}%) ${diff > 0 ? 'ጨምሯል' : 'ቀንሷል'}።`)) + warn, next: [t(c, 'Total income tax this year', 'የዚህ ዓመት ጠቅላላ የገቢ ግብር'), t(c, 'Top 5 highest paid guards', 'ከፍተኛ ደመወዝ ያላቸው 5 ጠባቂዎች')] };
}
const latestMonth = async (c: Ctx, k: Kind): Promise<string | null> => c.q.period?.month ?? (await run(c, RUNS[k], kindLabel(k), [{ $match: LIVE }, { $sort: { periodKey: -1 } }, { $limit: 1 }, { $project: { _id: 0, periodKey: 1 } }], false)).rows[0]?.periodKey ?? null;
async function payrollRank(c: Ctx): Promise<Reply> {
  const low = has(c, 'low'); const top = limitOf(c, 10);
  if (has(c, 'site') || c.site) {
    need(c, 'guardpayrollrecords'); const month = await latestMonth(c, 'guard'); if (!month) return { text: t(c, 'No guard payroll has been calculated yet.', 'ገና የጠባቂ ደመወዝ አልተሰላም።') };
    const { rows } = await run(c, 'guardpayrollrecords', ['Payroll cost by main site', 'የደመወዝ ወጪ በዋና ሳይት'], [{ $match: { periodKey: month, ...(c.site ? { 'primarySite.siteId': c.site.id } : {}) } }, { $group: { _id: '$primarySite.siteName', people: { $sum: 1 }, gross: { $sum: '$grossEarnings' }, net: { $sum: '$netPay' } } }, { $sort: { gross: low ? 1 : -1 } }, { $limit: c.q.limit || 50 }, { $project: { _id: 0, [h(c, 'site')]: '$_id', [h(c, 'people')]: '$people', [h(c, 'gross')]: { $round: ['$gross', 2] }, [h(c, 'net')]: { $round: ['$net', 2] } } }]);
    if (!rows.length) return { text: t(c, `There is no guard payroll for ${c.site ? `${c.site.name} in ` : ''}${monthName(month)}.`, `ለ${monthName(month, 'am')} የጠባቂ ደመወዝ የለም።`) };
    const r = rows[0]; return { text: t(c, `${c.site ? `${r[h(c, 'site')]} cost` : `${r[h(c, 'site')]} has the ${low ? 'lowest' : 'highest'} payroll cost:`} ${money(c, r[h(c, 'gross')])} gross for ${many(r[h(c, 'people')], 'guard')} in ${monthName(month)}. Each guard is counted at their main site.`, `${r[h(c, 'site')]}${c.site ? '' : ` ${low ? 'ዝቅተኛ' : 'ከፍተኛ'} የደመወዝ ወጪ አለው`}፦ ${money(c, r[h(c, 'gross')])} (ጠቅላላ) ለ${n(r[h(c, 'people')])} ጠባቂዎች፣ ${monthName(month, 'am')}። እያንዳንዱ ጠባቂ በዋና ሳይቱ ይቆጠራል።`), next: [t(c, 'Guards per site', 'ጠባቂዎች በየሳይቱ')] };
  }
  let rows: Row[] = []; const said: string[] = [];
  for (const k of kinds(c)) { const month = await latestMonth(c, k); if (!month) continue; const got = await run(c, RECORDS[k], kindLabel(k), [{ $match: { periodKey: month } }, { $sort: { netPay: low ? 1 : -1 } }, { $limit: top }, { $project: { _id: 0, [h(c, 'code')]: '$snapshot.employeeCode', [h(c, 'name')]: '$snapshot.fullName', [h(c, 'gross')]: '$grossEarnings', [h(c, 'net')]: '$netPay' } }], false); if (got.rows.length) said.push(monthName(month, c.am ? 'am' : 'en')); rows.push(...got.rows); }
  rows = rows.sort((a, b) => (low ? 1 : -1) * (a[h(c, 'net')] - b[h(c, 'net')])).slice(0, top); if (!rows.length) return { text: t(c, `No payroll was calculated${c.q.period ? ` for ${monthName(c.q.period.month)}` : ' yet'}.`, 'ደመወዝ አልተሰላም።') }; table(c, ['Net pay', 'የተጣራ ደመወዝ'], rows);
  return { text: t(c, `The ${low ? 'lowest' : 'highest'} net pay in ${[...new Set(said)].join(' / ')} is ${money(c, rows[0][h(c, 'net')])}: ${rows[0][h(c, 'name')]}.${rows.length > 1 ? ` The ${low ? 'lowest' : 'top'} ${rows.length} are below.` : ''}`, `በ${[...new Set(said)].join(' / ')} ${low ? 'ዝቅተኛው' : 'ከፍተኛው'} የተጣራ ደመወዝ ${money(c, rows[0][h(c, 'net')])} ነው፦ ${rows[0][h(c, 'name')]}።`), next: [t(c, 'Which site costs the most payroll?', 'ከፍተኛ ደመወዝ የሚወስደው ሳይት የትኛው ነው?')] };
}
async function personPay(c: Ctx): Promise<Reply> {
  const id = c.person!.id; const who = c.person!.name; const p = c.q.period; const parts: string[] = []; let paid = false;
  for (const k of ['guard', 'staff'] as Kind[]) {
    if (!may(c, RECORDS[k])) continue;
    const { rows } = await run(c, RECORDS[k], [`Pay of ${who}`, `የ${who} ደመወዝ`], [{ $match: { employeeId: id, ...(p ? { periodKey: p.kind === 'RANGE' ? { $gte: p.from.slice(0, 7), $lte: p.to.slice(0, 7) } : p.month } : {}) } }, { $sort: { periodKey: -1 } }, { $limit: 12 }, { $project: { _id: 0, [h(c, 'month')]: '$periodKey', [h(c, 'gross')]: '$grossEarnings', [h(c, 'tax')]: '$incomeTax', [h(c, 'pension')]: '$employeePension', [t(c, 'Deductions', 'ተቀናሽ')]: '$totalDeductions', [h(c, 'net')]: '$netPay' } }]);
    if (rows.length) { paid = true; const r = rows[0]; parts.push(t(c, `${who}'s net pay for ${monthName(r[h(c, 'month')])} is ${money(c, r[h(c, 'net')])} (gross ${money(c, r[h(c, 'gross')])}, income tax ${money(c, r[h(c, 'tax')])}, pension ${money(c, r[h(c, 'pension')])}).`, `የ${who} የ${monthName(r[h(c, 'month')], 'am')} የተጣራ ደመወዝ ${money(c, r[h(c, 'net')])} ነው (ጠቅላላ ${money(c, r[h(c, 'gross')])}፣ ግብር ${money(c, r[h(c, 'tax')])}፣ ጡረታ ${money(c, r[h(c, 'pension')])})።`)); }
  }
  if (!paid && (may(c, 'guardpayrollrecords') || may(c, 'staffpayrollrecords'))) parts.push(t(c, `${who} has no payroll record${p ? ` for ${p.kind === 'MONTH' ? monthName(p.month) : p.en}` : ''}.`, `${who} የ${p ? (p.kind === 'MONTH' ? monthName(p.month, 'am') : p.am) : ''} የደመወዝ መዝገብ የለውም።`));
  if (may(c, 'contracts')) { const w = (await run(c, 'contracts', ['Contract', 'ውል'], [{ $match: { employeeId: id, status: 'ACTIVE' } }, { $sort: { contractStartDate: -1 } }, { $limit: 1 }, { $project: { _id: 0, wage: 1 } }], false)).rows[0]; if (w?.wage) parts.push(t(c, `Contract wage: ${money(c, w.wage)} a month.`, `የውል ደመወዝ፦ በወር ${money(c, w.wage)}።`)); }
  if (!parts.length) need(c, 'guardpayrollrecords');
  return { text: parts.join(' '), next: [t(c, `Who is ${who}?`, `${who} ማን ነው?`), t(c, `Attendance of ${who} this month`, `የ${who} ክትትል በዚህ ወር`)] };
}

// ── Attendance ─────────────────────────────────────────────────────────────
async function attendance(c: Ctx): Promise<Reply> {
  const day1 = c.q.period ?? (has(c, 'absent') ? { ...monthOf(c, c.today.slice(0, 7)), kind: 'DAY' as const, from: c.today, to: c.today, en: 'today', am: 'ዛሬ' } : monthOf(c, c.today.slice(0, 7)));
  const p = day1.to > c.today && day1.from <= c.today ? { ...day1, to: c.today } : day1; const label: [string, string] = ['Guard attendance', 'የጠባቂ ክትትል'];
  if (has(c, 'staff') && !has(c, 'guard')) {
    const { rows } = await run(c, 'staff_attendance_v2', ['Staff attendance', 'የቢሮ ሰራተኞች ክትትል'], [{ $match: { date: { $gte: p.from, $lte: p.to }, ...(c.person ? { employeeId: c.person.id } : {}) } }, { $group: { _id: '$status', days: { $sum: 1 }, people: { $addToSet: '$employeeId' } } }, { $sort: { days: -1 } }, { $project: { _id: 0, [h(c, 'status')]: '$_id', [h(c, 'days')]: '$days', [h(c, 'people')]: { $size: '$people' } } }]);
    if (!rows.length) return { text: t(c, `No staff attendance has been entered ${when(c, p)}.`, `${when(c, p)} የቢሮ ሰራተኞች ክትትል አልተመዘገበም።`) };
    const pick = rows.filter((r) => (has(c, 'absent') ? r[h(c, 'status')] === 'ABSENT' : r[h(c, 'status')] === 'PRESENT'))[0]; const w = has(c, 'absent') ? ['absent', 'ቀሪ'] : ['present', 'የተገኙ'];
    return { text: t(c, `Staff attendance ${when(c, p)}: ${many(pick?.[h(c, 'people')] ?? 0, 'person', 'people')} ${w[0]}, ${many(pick?.[h(c, 'days')] ?? 0, 'day')} in all.`, `የቢሮ ሰራተኞች ክትትል ${when(c, p)}፦ ${w[1]} ${n(pick?.[h(c, 'people')])} ሰዎች፣ ${n(pick?.[h(c, 'days')])} ቀናት።`) };
  }
  const match: Row = { status: { $ne: 'VOID' }, date: { $gte: p.from, $lte: p.to }, ...(c.site ? { siteId: c.site.id } : {}), ...(c.person ? { guardId: c.person.id } : {}) }; const where = c.person ? c.person.name : c.site ? c.site.name : '';
  if (has(c, 'absent') && !c.person) {
    const from = [{ $match: { isCurrent: true, ...(c.site ? { siteId: c.site.id } : {}) } }, { $group: { _id: '$guardId' } }, { $lookup: { from: 'employees', localField: '_id', foreignField: '_id', pipeline: [{ $match: { status: ACTIVE } }], as: 'e' } }, { $unwind: '$e' }, { $lookup: { from: 'guardattendancerecords', localField: '_id', foreignField: 'guardId', pipeline: [{ $match: { status: { $ne: 'VOID' }, date: { $gte: p.from, $lte: p.to }, hoursWorked: { $gt: 0 } } }, { $limit: 1 }], as: 'a' } }];
    const total = await count(c, 'primarysiteassignments', label, { 'a.0': { $exists: false } }, from); const of = await count(c, 'primarysiteassignments', label, {}, from.slice(0, 4));
    if (total) await run(c, 'primarysiteassignments', ['No hours recorded', 'ሰዓት ያልተመዘገበላቸው'], [...from, { $match: { 'a.0': { $exists: false } } }, { $sort: { 'e.employeeCode': 1 } }, { $limit: 50 }, { $project: personColumns(c, 'e.') }]);
    return { text: t(c, `${n(total)} of ${many(of, 'assigned guard')}${where ? ` at ${where}` : ''} ${total === 1 ? 'has' : 'have'} no hours recorded ${when(c, p)}. This can mean absent, resting, or attendance not entered yet.${cut(c, total)}`, `ከ${n(of)} የተመደቡ ጠባቂዎች ${n(total)} ${when(c, p)} ሰዓት አልተመዘገበላቸውም። ይህ ቀሪ፣ እረፍት ላይ ወይም ክትትሉ ገና ያልገባ ሊሆን ይችላል።${cut(c, total)}`), next: [t(c, 'How many guards worked this month?', 'በዚህ ወር ስንት ጠባቂዎች ሰሩ?')] };
  }
  const a = (await run(c, 'guardattendancerecords', label, [{ $match: match }, { $group: { _id: null, guards: { $addToSet: '$guardId' }, hours: { $sum: '$hoursWorked' }, records: { $sum: 1 }, days: { $addToSet: '$date' } } }, { $project: { _id: 0, guards: { $size: '$guards' }, hours: 1, records: 1, days: { $size: '$days' } } }], false)).rows[0];
  // Many sites enter one total per month instead of daily hours.
  const m = p.from.slice(0, 7) === p.to.slice(0, 7) && day1.kind === 'MONTH' ? (await run(c, 'guardmonthlyhours', ['Monthly hours', 'ወርሃዊ ሰዓት'], [{ $match: { periodKey: day1.month, ...(c.site ? { siteId: c.site.id } : {}), ...(c.person ? { guardId: c.person.id } : {}) } }, { $group: { _id: null, guards: { $addToSet: '$guardId' }, normal: { $sum: '$normalHours' }, sunday: { $sum: '$sundayHours' }, ot: { $sum: '$otHours' } } }, { $project: { _id: 0, guards: { $size: '$guards' }, normal: 1, sunday: 1, ot: 1 } }], false)).rows[0] : undefined;
  if (!a && !m) return { text: t(c, `No guard attendance has been entered${where ? ` for ${where}` : ''} ${when(c, p)}.`, `${when(c, p)}${where ? ` ለ${where}` : ''} የጠባቂ ክትትል አልተመዘገበም።`), next: [t(c, 'How many guards worked last month?', 'ባለፈው ወር ስንት ጠባቂዎች ሰሩ?')] };
  if (a && !c.person) await run(c, 'guardattendancerecords', ['Most hours', 'ብዙ ሰዓት የሰሩ'], [{ $match: match }, { $group: { _id: '$guardId', hours: { $sum: '$hoursWorked' }, days: { $addToSet: '$date' } } }, { $sort: { hours: has(c, 'low') ? 1 : -1 } }, { $limit: limitOf(c, 10) }, { $lookup: { from: 'employees', localField: '_id', foreignField: '_id', as: 'e' } }, { $unwind: '$e' }, { $project: { _id: 0, [h(c, 'code')]: '$e.employeeCode', [h(c, 'name')]: fullName('e.'), [h(c, 'days')]: { $size: '$days' }, [h(c, 'hours')]: '$hours' } }]);
  const lines: string[] = [];
  if (a) lines.push(c.person ? t(c, `${where} worked ${many(a.days, 'day')} and ${n(a.hours)} hours ${when(c, p)}.`, `${where} ${when(c, p)}፣ ${n(a.days)} ቀናት እና ${n(a.hours)} ሰዓት ሰርቷል/ሰርታለች።`) : t(c, `${upper(many(a.guards, 'guard'))} worked${where ? ` at ${where}` : ''} ${when(c, p)}: ${n(a.hours)} hours over ${many(a.days, 'day')} of daily attendance.`, `${when(c, p)}${where ? ` በ${where}` : ''}፣ ${n(a.guards)} ጠባቂዎች ሰርተዋል፦ በዕለታዊ ክትትል ${n(a.hours)} ሰዓት፣ ${n(a.days)} ቀናት።`));
  if (m) lines.push(t(c, `${c.person ? 'Monthly totals entered' : `Monthly totals are entered for ${many(m.guards, 'guard')}`}: ${n(m.normal)} normal, ${n(m.sunday)} Sunday and ${n(m.ot)} overtime hours.`, `የገባ ወርሃዊ ድምር${c.person ? '' : ` (${n(m.guards)} ጠባቂዎች)`}፦ መደበኛ ${n(m.normal)}፣ እሁድ ${n(m.sunday)}፣ ትርፍ ሰዓት ${n(m.ot)}።`));
  return { text: lines.join('\n'), next: [t(c, 'Which guards have no attendance yesterday?', 'ትናንት ቀሪ ጠባቂዎች እነማን ናቸው?'), t(c, 'How many guards worked last month?', 'ባለፈው ወር ስንት ጠባቂዎች ሰሩ?')] };
}
async function overtime(c: Ctx): Promise<Reply> {
  const p = c.q.period ?? monthOf(c, c.today.slice(0, 7)); const months = { $gte: p.kind === 'RANGE' ? p.from.slice(0, 7) : p.month, $lte: p.kind === 'RANGE' ? p.to.slice(0, 7) : p.month }; const name = p.kind === 'RANGE' ? when(c, p) : t(c, `in ${monthName(p.month)}`, monthName(p.month, 'am')); const lines: string[] = [];
  if (!has(c, 'staff') || has(c, 'guard')) if (may(c, 'guardmonthlyhours', 'sites')) { const { rows } = await run(c, 'guardmonthlyhours', ['Guard overtime by site', 'የጠባቂ ትርፍ ሰዓት በሳይት'], [{ $match: { periodKey: months, otHours: { $gt: 0 }, ...(c.site ? { siteId: c.site.id } : {}), ...(c.person ? { guardId: c.person.id } : {}) } }, { $group: { _id: '$siteId', hours: { $sum: '$otHours' }, g: { $addToSet: '$guardId' } } }, { $lookup: { from: 'sites', localField: '_id', foreignField: '_id', as: 's' } }, { $unwind: '$s' }, { $sort: { hours: -1 } }, { $project: { _id: 0, [h(c, 'site')]: '$s.siteName', [h(c, 'people')]: { $size: '$g' }, [h(c, 'hours')]: '$hours' } }]); const sum = rows.reduce((s, r) => s + r[h(c, 'hours')], 0); lines.push(t(c, `Guard overtime ${name}: ${n(sum)} hours${rows.length ? `, most at ${rows[0][h(c, 'site')]}` : ''}.`, `የጠባቂ ትርፍ ሰዓት ${name}፦ ${n(sum)} ሰዓት።`)); }
  if (!has(c, 'guard') || has(c, 'staff')) if (may(c, 'staffovertimeentries')) { const r = (await run(c, 'staffovertimeentries', ['Staff overtime', 'የቢሮ ሰራተኞች ትርፍ ሰዓት'], [{ $match: { periodKey: months, status: { $ne: 'CANCELLED' }, ...(c.person ? { employeeId: c.person.id } : {}) } }, { $group: { _id: null, hours: { $sum: '$hours' }, amount: { $sum: '$amount' }, people: { $addToSet: '$employeeId' } } }, { $project: { _id: 0, hours: 1, amount: 1, people: { $size: '$people' } } }], false)).rows[0]; lines.push(t(c, `Staff overtime ${name}: ${n(r?.hours)} hours, ${money(c, r?.amount)} for ${many(r?.people ?? 0, 'person', 'people')}.`, `የቢሮ ሰራተኞች ትርፍ ሰዓት ${name}፦ ${n(r?.hours)} ሰዓት፣ ${money(c, r?.amount)}።`)); }
  if (!lines.length) need(c, 'guardmonthlyhours', 'staffovertimeentries'); return { text: lines.join('\n') };
}

// ── Things that end, and things that are missing ───────────────────────────
async function expiring(c: Ctx): Promise<Reply> {
  const every = !c.q.period && (/\b(all|every|each)\b/.test(c.q.text) && !/\bsoon\b/.test(c.q.text) || /ሁሉ/.test(c.q.text));
  const p: Period = every ? { kind: 'RANGE', from: '2000-01-01', to: '2099-12-31', month: c.today.slice(0, 7), en: 'all', am: 'ሁሉም', explicit: true } : c.q.period ?? { kind: 'RANGE', from: c.today, to: shiftDays(c.today, SOON_DAYS), month: c.today.slice(0, 7), en: `the next ${SOON_DAYS} days`, am: `በሚቀጥሉት ${SOON_DAYS} ቀናት`, explicit: true }; const lines: string[] = [];
  type Source = { on: boolean; col: string; also?: string; label: [string, string]; field: string; match: Row; join?: Row[]; name: any }; const contract = has(c, 'contract') && !has(c, 'company', 'site', 'agreement'); const fleet = has(c, 'vehicle', 'document', 'driver', 'licence'); const agreement = has(c, 'agreement', 'company', 'site'); const any = !contract && !fleet && !agreement;
  const all: Source[] = [
    { on: agreement && !has(c, 'site') || any, col: 'companies', label: ['Client agreements', 'የደንበኛ ስምምነቶች'], field: 'agreementEndDate', match: { status: 'ACTIVE' }, name: '$name' },
    { on: agreement && !has(c, 'company') || any, col: 'sites', label: ['Site agreements', 'የሳይት ስምምነቶች'], field: 'agreementEndDate', match: { status: 'ACTIVE' }, name: '$siteName' },
    { on: contract || any, col: 'contracts', also: 'employees', label: ['Employment contracts', 'የስራ ውሎች'], field: 'contractEndDate', match: { status: 'ACTIVE' }, join: [{ $lookup: { from: 'employees', localField: 'employeeId', foreignField: '_id', pipeline: [{ $match: { status: ACTIVE, ...(has(c, 'guard') !== has(c, 'staff') ? { category: has(c, 'guard') ? 'GUARD' : 'OFFICE_STAFF' } : {}) } }], as: 'e' } }, { $unwind: '$e' }], name: fullName('e.') },
    { on: has(c, 'vehicle', 'document') || any, col: 'vehicledocuments', also: 'vehicles', label: ['Vehicle documents', 'የተሽከርካሪ ሰነዶች'], field: 'expiryDate', match: {}, join: [{ $lookup: { from: 'vehicles', localField: 'vehicleId', foreignField: '_id', as: 'v' } }, { $unwind: '$v' }], name: { $concat: [orEmpty('$v.plateNumber'), ', ', orEmpty('$documentType')] } },
    { on: has(c, 'driver', 'licence') || any, col: 'drivers', also: 'employees', label: ['Driving licences', 'የመንጃ ፈቃዶች'], field: 'licenseExpiry', match: {}, join: [{ $lookup: { from: 'employees', localField: 'employeeId', foreignField: '_id', as: 'e' } }, { $unwind: '$e' }], name: fullName('e.') },
  ];
  const chosen = all.filter((s) => s.on); if (!chosen.some((s) => may(c, s.col, ...(s.also ? [s.also] : [])))) need(c, chosen[0].col, ...(chosen[0].also ? [chosen[0].also] : []));
  for (const s of chosen) {
    if (!may(c, s.col, ...(s.also ? [s.also] : []))) continue;
    const { total } = await run(c, s.col, s.label, [{ $match: { ...s.match, [s.field]: inPeriod(p) } }, ...(s.join ?? []), { $sort: { [s.field]: 1 } }, { $project: { _id: 0, [h(c, 'name')]: s.name, [h(c, 'ends')]: day(`$${s.field}`) } }]);
    const past = c.q.period ? 0 : await count(c, s.col, s.label, { ...s.match, [s.field]: { $lt: between(c.today, c.today).$gte } });
    if (every) { lines.push(t(c, `${s.label[0]}: ${total || 'none'} with an end date, the earliest first${past ? `; ${n(past)} already past it` : ''}.`, `${s.label[1]}፦ ${n(total)} የሚያበቃበት ቀን አላቸው${past ? `፤ ${n(past)} ጊዜያቸው አልፏል` : ''}።`)); continue; }
    lines.push(t(c, `${s.label[0]}: ${total || 'none'} ending ${/^(the|this|last|next|today|tomorrow|yesterday)/.test(p.en) ? (/^the/.test(p.en) ? `in ${p.en}` : p.en) : `in ${p.en}`}${past ? `, and ${n(past)} already past the end date` : ''}.`, `${s.label[1]}፦ ${p.am} የሚያበቁ ${n(total)}${past ? `፣ ጊዜያቸው ያለፈ ${n(past)}` : ''}።`));
  }
  return { text: lines.join('\n'), next: [t(c, 'Which sites are short of guards?', 'የጠባቂ እጥረት ያለባቸው ሳይቶች የትኞቹ ናቸው?')] };
}
async function missing(c: Ctx): Promise<Reply | null> {
  const who = kindWord(c); const label: [string, string] = ['Employees', 'ሰራተኞች']; const base = peopleMatch(c); let after: Row[] = []; let match: Row; let what: [string, string];
  if (has(c, 'company') && has(c, 'tin')) { const m = { status: 'ACTIVE', ...blank('tin') }; const total = await count(c, 'companies', ['Clients', 'ደንበኞች'], m); if (total) await run(c, 'companies', ['Clients', 'ደንበኞች'], [{ $match: m }, { $project: { _id: 0, [h(c, 'company')]: '$name', [h(c, 'phone')]: orEmpty('$phone') } }]); return { text: t(c, `${upper(many(total, 'active client'))} ${total === 1 ? 'has' : 'have'} no TIN.`, `${n(total)} ንቁ ደንበኞች ቲን የላቸውም።`) }; }
  const none = (from: string, extra: Row = {}) => { need(c, from); after = [{ $lookup: { from, localField: '_id', foreignField: from === 'primarysiteassignments' ? 'guardId' : 'employeeId', pipeline: [{ $match: extra }, { $limit: 1 }], as: 'x' } }]; return { 'x.0': { $exists: false } }; };
  if (has(c, 'bank')) { match = blank('accountNumber'); what = ['no bank account number', 'የባንክ ሂሳብ ቁጥር']; } else if (has(c, 'phone')) { match = blank('phone'); what = ['no phone number', 'ስልክ ቁጥር']; } else if (has(c, 'guarantor')) { match = none('guarantors'); what = ['no guarantor', 'ዋስ']; } else if (has(c, 'contract')) { match = none('contracts', { status: 'ACTIVE' }); what = ['no active contract', 'ንቁ ውል']; }
  else if (has(c, 'site', 'assigned') || /ያልተመደ/.test(c.q.text)) { base.category = 'GUARD'; match = none('primarysiteassignments', { isCurrent: true }); what = ['no site assigned', 'የተመደበ ሳይት']; } else if (has(c, 'department')) { match = blank('department'); what = ['no department', 'ክፍል']; } else if (has(c, 'gender')) { match = blank('gender'); what = ['no gender filled in', 'ጾታ']; } else return null;
  const total = await count(c, 'employees', label, match, [{ $match: base }, ...after]); const all = await count(c, 'employees', label, base); const name = base.category === 'GUARD' ? t(c, 'guards', 'ጠባቂዎች') : who;
  if (total) await run(c, 'employees', [`People with ${what[0]}`, `${what[1]} የሌላቸው`], [{ $match: base }, ...after, { $match: match }, { $sort: { employeeCode: 1 } }, { $limit: 50 }, { $project: personColumns(c) }]);
  return { text: t(c, total ? `${n(total)} of ${n(all)} active ${name} ${total === 1 ? 'has' : 'have'} ${what[0]}.${cut(c, total)}` : `None: all ${n(all)} active ${name} have one.`, total ? `ከ${n(all)} ንቁ ${name} ${n(total)} ${what[1]} የላቸውም።${cut(c, total)}` : `የለም፦ ሁሉም ${n(all)} ንቁ ${name} አላቸው።`), next: [t(c, 'Which guards have no bank account?', 'የባንክ ሂሳብ የሌላቸው ጠባቂዎች እነማን ናቸው?'), t(c, 'Which guards have no guarantor?', 'ዋስ የሌላቸው ጠባቂዎች እነማን ናቸው?')] };
}

// ── Fleet, purchasing, proforma and the rest ───────────────────────────────
async function fleet(c: Ctx): Promise<Reply> {
  if (has(c, 'fuel')) {
    const p = c.q.period ?? monthOf(c, c.today.slice(0, 7));
    const { rows } = await run(c, 'fuellogs', ['Fuel by vehicle', 'ነዳጅ በተሽከርካሪ'], [{ $match: { isDeleted: { $ne: true }, status: { $ne: 'REJECTED' }, date: inPeriod(p) } }, { $group: { _id: '$vehicleId', litres: { $sum: '$liters' }, cost: { $sum: '$total' } } }, { $lookup: { from: 'vehicles', localField: '_id', foreignField: '_id', as: 'v' } }, { $unwind: '$v' }, { $sort: { cost: has(c, 'low') ? 1 : -1 } }, { $project: { _id: 0, [h(c, 'plate')]: '$v.plateNumber', [h(c, 'litres')]: { $round: ['$litres', 2] }, [h(c, 'cost')]: { $round: ['$cost', 2] } } }]); const sum = (k: 'litres' | 'cost') => rows.reduce((s, r) => s + r[h(c, k)], 0);
    return { text: rows.length ? t(c, `Fuel ${when(c, p)}: ${n(Math.round(sum('litres') * 100) / 100)} litres for ${money(c, sum('cost'))}, ${many(rows.length, 'vehicle')}. Rejected entries are not counted.`, `ነዳጅ ${when(c, p)}፦ ${n(Math.round(sum('litres') * 100) / 100)} ሊትር፣ ${money(c, sum('cost'))}፣ ${n(rows.length)} ተሽከርካሪዎች። ውድቅ የተደረጉ አልተካተቱም።`) : t(c, `No fuel has been recorded ${when(c, p)}.`, `${when(c, p)} ነዳጅ አልተመዘገበም።`), next: [t(c, 'Fuel cost last month', 'ያለፈው ወር የነዳጅ ወጪ')] };
  }
  if (has(c, 'maintenance')) { const m = { status: { $in: ['SCHEDULED', 'IN_PROGRESS'] } }; const { total } = await run(c, 'vehiclemaintenances', ['Open maintenance', 'ያልተጠናቀቀ ጥገና'], [{ $match: m }, { $lookup: { from: 'vehicles', localField: 'vehicleId', foreignField: '_id', as: 'v' } }, { $unwind: '$v' }, { $sort: { scheduledDate: 1 } }, { $project: { _id: 0, [h(c, 'plate')]: '$v.plateNumber', [h(c, 'type')]: '$maintenanceType', [h(c, 'status')]: '$status', [h(c, 'date')]: day('$scheduledDate') } }]); return { text: t(c, `${upper(many(total, 'maintenance job'))} ${total === 1 ? 'is' : 'are'} planned or in progress.`, `${n(total)} ጥገናዎች ታቅደዋል ወይም በሂደት ላይ ናቸው።`) }; }
  if (has(c, 'driver')) { const { total } = await run(c, 'drivers', ['Drivers', 'ሹፌሮች'], [{ $lookup: { from: 'employees', localField: 'employeeId', foreignField: '_id', as: 'e' } }, { $unwind: '$e' }, { $sort: { 'e.firstName': 1 } }, { $project: { _id: 0, [h(c, 'name')]: fullName('e.'), [h(c, 'phone')]: orEmpty('$e.phone'), [t(c, 'Licence ends', 'ፈቃድ የሚያበቃበት')]: day('$licenseExpiry') } }]); return { text: t(c, `There ${total === 1 ? 'is' : 'are'} ${many(total, 'registered driver')}.`, `${n(total)} የተመዘገቡ ሹፌሮች አሉ።`), next: [t(c, 'Which driving licences expire soon?', 'በቅርቡ የሚያልቁ የመንጃ ፈቃዶች የትኞቹ ናቸው?')] }; }
  const st = has(c, 'inactive') ? 'INACTIVE' : has(c, 'active') ? 'ACTIVE' : null; const { rows, total } = await run(c, 'vehicles', ['Vehicles', 'ተሽከርካሪዎች'], [{ $match: st ? { status: st } : { status: { $ne: 'DISPOSED' } } }, { $sort: { plateNumber: 1 } }, { $project: { _id: 0, [h(c, 'plate')]: '$plateNumber', [h(c, 'type')]: { $concat: [orEmpty('$make'), ' ', orEmpty('$modelName')] }, [h(c, 'status')]: '$status' } }]); const on = rows.filter((r) => r[h(c, 'status')] === 'ACTIVE').length;
  return { text: t(c, `There ${total === 1 ? 'is' : 'are'} ${many(total, `${st ? `${status(c, st)} ` : ''}vehicle`)}${st || total > rows.length ? '' : `, ${n(on)} active`}.`, `${n(total)} ${st ? `${status(c, st)} ` : ''}ተሽከርካሪዎች አሉ${st ? '' : `፣ ${n(on)} ንቁ`}።`), next: [t(c, 'Fuel cost this month', 'የዚህ ወር የነዳጅ ወጪ'), t(c, 'Which vehicle documents expire soon?', 'በቅርቡ የሚያልቁ የተሽከርካሪ ሰነዶች የትኞቹ ናቸው?')] };
}
async function purchasing(c: Ctx): Promise<Reply> {
  const supplier = [{ $lookup: { from: 'contacts', localField: 'supplierId', foreignField: '_id', as: 's' } }, { $addFields: { supplier: { $ifNull: [{ $first: '$s.name' }, ''] } } }];
  if (has(c, 'bill')) {
    need(c, 'supplierinvoices', 'contacts'); const m: Row = { status: { $in: ['POSTED', 'PARTIALLY_PAID'] }, ...(has(c, 'overdue') ? { dueDate: { $lt: between(c.today, c.today).$gte } } : {}) }; const s = (await run(c, 'supplierinvoices', ['Supplier bills', 'የአቅራቢ ቢሎች'], [{ $match: m }, { $group: { _id: null, bills: { $sum: 1 }, left: { $sum: { $subtract: ['$totalAmount', { $ifNull: ['$paidAmount', 0] }] } } } }], false)).rows[0];
    if (s) await run(c, 'supplierinvoices', ['Unpaid supplier bills', 'ያልተከፈሉ ቢሎች'], [{ $match: m }, ...supplier, { $sort: { dueDate: 1 } }, { $limit: 50 }, { $project: { _id: 0, [h(c, 'number')]: '$billNumber', [h(c, 'supplier')]: '$supplier', [h(c, 'ends')]: day('$dueDate'), [h(c, 'left')]: { $subtract: ['$totalAmount', { $ifNull: ['$paidAmount', 0] }] } } }]);
    const w = has(c, 'overdue') ? ['overdue', 'ጊዜያቸው ያለፈ'] : ['unpaid', 'ያልተከፈሉ']; return { text: s ? t(c, `${upper(many(s.bills, `${w[0]} supplier bill`))}: ${money(c, s.left)} still to pay.`, `${n(s.bills)} ${w[1]} ቢሎች፦ ${money(c, s.left)} ይቀራል።`) : t(c, `There are no ${w[0]} supplier bills.`, `${w[1]} ቢሎች የሉም።`), next: [t(c, 'Which bills are overdue?', 'ጊዜያቸው ያለፈ ቢሎች የትኞቹ ናቸው?')] };
  }
  if (has(c, 'stock')) { const low = { isActive: { $ne: false }, type: 'STOCKABLE', reorderLevel: { $gt: 0 }, $expr: { $lte: ['$currentStock', '$reorderLevel'] } }; const all = await count(c, 'products', ['Products', 'ዕቃዎች'], { isActive: { $ne: false } }); const { total } = await run(c, 'products', ['At or below reorder level', 'ማዘዣ ደረጃ ላይ የደረሱ'], [{ $match: low }, { $sort: { currentStock: 1 } }, { $project: { _id: 0, [h(c, 'name')]: '$name', [h(c, 'stock')]: '$currentStock', [h(c, 'min')]: '$reorderLevel' } }]); return { text: t(c, `${upper(many(all, 'active product'))}; ${total || 'none'} at or below the reorder level.`, `${n(all)} ንቁ ዕቃዎች፤ ${n(total)} ማዘዣ ደረጃ ላይ ደርሰዋል።`) }; }
  if (has(c, 'supplier') && !has(c, 'order')) { const { total } = await run(c, 'contacts', ['Suppliers', 'አቅራቢዎች'], [{ $match: { isSupplier: true, isActive: { $ne: false } } }, { $sort: { totalPurchaseSpend: -1, name: 1 } }, { $project: { _id: 0, [h(c, 'supplier')]: '$name', [h(c, 'phone')]: orEmpty('$phone') } }]); return { text: t(c, `There ${total === 1 ? 'is' : 'are'} ${many(total, 'active supplier')}.`, `${n(total)} ንቁ አቅራቢዎች አሉ።`) }; }
  const p = c.q.period; const m = { status: has(c, 'open') ? { $in: ['DRAFT', 'SUBMITTED', 'APPROVED', 'SENT_TO_VENDOR', 'PARTIALLY_RECEIVED'] } : { $nin: ['CANCELLED', 'REJECTED'] }, ...(p ? { poDate: inPeriod(p) } : {}) }; const { rows } = await run(c, 'purchaseorders', ['Purchase orders', 'የግዢ ትዕዛዞች'], [{ $match: m }, { $group: { _id: '$status', total: { $sum: 1 }, amount: { $sum: '$grandTotal' } } }, { $sort: { total: -1 } }, { $project: { _id: 0, [h(c, 'status')]: '$_id', [h(c, 'total')]: '$total', [h(c, 'cost')]: '$amount' } }]);
  return { text: t(c, `${upper(many(rows.reduce((s, r) => s + r[h(c, 'total')], 0), `${has(c, 'open') ? 'open ' : ''}purchase order`))}${p ? ` ${when(c, p)}` : ''}, worth ${money(c, rows.reduce((s, r) => s + r[h(c, 'cost')], 0))}. Cancelled and rejected ones are not counted.`, `${p ? `${when(c, p)} ` : ''}${n(rows.reduce((s, r) => s + r[h(c, 'total')], 0))} የግዢ ትዕዛዞች፣ ${money(c, rows.reduce((s, r) => s + r[h(c, 'cost')], 0))}። የተሰረዙ አልተካተቱም።`), next: [t(c, 'Unpaid supplier bills', 'ያልተከፈሉ የአቅራቢ ቢሎች')] };
}
async function proformas(c: Ctx): Promise<Reply> { const p = c.q.period; const { rows } = await run(c, 'proformas', ['Proformas', 'ፕሮፎርማዎች'], [{ $match: { ...(has(c, 'open') ? { status: 'ISSUED' } : {}), ...(p ? { issueDate: inPeriod(p) } : {}) } }, { $group: { _id: '$status', total: { $sum: 1 }, amount: { $sum: '$grandTotal' } } }, { $sort: { total: -1 } }, { $project: { _id: 0, [h(c, 'status')]: '$_id', [h(c, 'total')]: '$total', [h(c, 'cost')]: '$amount' } }]); const sum = rows.reduce((s, r) => s + r[h(c, 'total')], 0); return { text: t(c, `${upper(many(sum, 'proforma'))}${p ? ` ${when(c, p)}` : ''}, worth ${money(c, rows.reduce((s, r) => s + r[h(c, 'cost')], 0))}${rows.length ? `: ${rows.map((r) => `${n(r[h(c, 'total')])} ${status(c, r[h(c, 'status')]).split(',')[0]}`).join(', ')}` : ''}.`, `${p ? `${when(c, p)} ` : ''}${n(sum)} ፕሮፎርማዎች፣ ${money(c, rows.reduce((s, r) => s + r[h(c, 'cost')], 0))}።`) }; }
async function users(c: Ctx): Promise<Reply> {
  const label: [string, string] = ['Login accounts', 'የመግቢያ መለያዎች']; const never = /never|ያውቁ/.test(c.q.text); const m: Row = has(c, 'inactive') ? { isActive: false } : { isActive: true }; if (never) m.lastLogin = null; const total = await count(c, 'users', label, m);
  await run(c, 'users', label, c.q.perGroup || !(has(c, 'list') || never) ? [{ $match: m }, { $group: { _id: '$role', total: { $sum: 1 } } }, { $sort: { total: -1 } }, { $project: { _id: 0, [h(c, 'role')]: '$_id', [h(c, 'total')]: '$total' } }] : [{ $match: m }, { $sort: { lastLogin: -1 } }, { $limit: 50 }, { $project: { _id: 0, [h(c, 'name')]: fullName(), [h(c, 'role')]: '$role', [t(c, 'Last login', 'የመጨረሻ መግቢያ')]: day('$lastLogin') } }]);
  return { text: t(c, `There ${total === 1 ? 'is' : 'are'} ${many(total, `${has(c, 'inactive') ? 'switched-off' : 'active'} user account`)}${never ? ' that never logged in' : ''}.`, `${n(total)} ${has(c, 'inactive') ? 'የተዘጉ' : 'ንቁ'} የተጠቃሚ መለያዎች${never ? ' ገብተው አያውቁም' : ' አሉ'}።`), next: [t(c, 'Which users never logged in?', 'ገብተው የማያውቁ ተጠቃሚዎች ዝርዝር')] };
}
async function sos(c: Ctx): Promise<Reply> { const p = c.q.period; const open = await count(c, 'sosalerts', ['SOS alerts', 'የአደጋ ጥሪዎች'], { status: { $in: ['OPEN', 'ACKNOWLEDGED'] } }); const m = p ? { raisedAt: inPeriod(p) } : has(c, 'open') ? { status: { $in: ['OPEN', 'ACKNOWLEDGED'] } } : {}; const { total } = await run(c, 'sosalerts', ['SOS alerts', 'የአደጋ ጥሪዎች'], [{ $match: m }, { $sort: { raisedAt: -1 } }, { $lookup: { from: 'sites', localField: 'siteId', foreignField: '_id', as: 's' } }, { $project: { _id: 0, [h(c, 'date')]: day('$raisedAt'), [h(c, 'site')]: { $ifNull: [{ $first: '$s.siteName' }, ''] }, [t(c, 'Reason', 'ምክንያት')]: '$reason', [h(c, 'status')]: '$status' } }]); return { text: t(c, `${upper(many(total, 'SOS alert'))}${p ? ` ${when(c, p)}` : has(c, 'open') ? ' open' : ' on record'}. ${open ? `${n(open)} not resolved yet.` : 'All are resolved or closed.'}`, `${p ? `${when(c, p)} ` : ''}${n(total)} የአደጋ ጥሪዎች። ${open ? `${n(open)} ገና አልተፈቱም።` : 'ሁሉም ተፈትተዋል።'}`) }; }
async function loans(c: Ctx): Promise<Reply> { const m = { status: 'ACTIVE', ...(c.person ? { employeeId: c.person.id } : {}) }; const s = (await run(c, 'employeedeductions', ['Loans and deductions', 'ብድር እና ተቀናሽ'], [{ $match: m }, { $group: { _id: null, items: { $sum: 1 }, left: { $sum: '$remainingBalance' }, monthly: { $sum: '$monthlyInstallment' } } }], false)).rows[0]; if (s) await run(c, 'employeedeductions', ['Loans and deductions', 'ብድር እና ተቀናሽ'], [{ $match: m }, { $lookup: { from: 'employees', localField: 'employeeId', foreignField: '_id', as: 'e' } }, { $unwind: '$e' }, { $sort: { remainingBalance: -1 } }, { $limit: 50 }, { $project: { _id: 0, [h(c, 'name')]: fullName('e.'), [h(c, 'type')]: '$type', [h(c, 'left')]: '$remainingBalance', [t(c, 'Per month', 'በወር')]: '$monthlyInstallment' } }]); const of = c.person ? t(c, ` for ${c.person.name}`, ` ለ${c.person.name}`) : ''; return { text: s ? t(c, `${upper(many(s.items, 'active loan or deduction', 'active loans and deductions'))}${of}: ${money(c, s.left)} remaining, ${money(c, s.monthly)} taken each month.`, `${n(s.items)} ንቁ ብድሮች እና ተቀናሾች${of}፦ ቀሪ ${money(c, s.left)}፣ በወር ${money(c, s.monthly)}።`) : t(c, `There are no active loans or deductions${of}.`, `ንቁ ብድር ወይም ተቀናሽ${of} የለም።`) }; }
async function birthdays(c: Ctx): Promise<Reply> { const p = c.q.period ?? monthOf(c, c.today.slice(0, 7)); const m = Number(p.month.slice(5)); const { total } = await run(c, 'employees', ['Birthdays', 'ልደት'], [{ $match: { ...peopleMatch(c), dateOfBirth: { $ne: null } } }, { $addFields: { k: { $dateToString: { date: '$dateOfBirth', format: '%m-%d', timezone: TZ } } } }, { $match: { k: p.kind === 'DAY' ? p.from.slice(5) : { $gte: `${String(m).padStart(2, '0')}-01`, $lte: `${String(m).padStart(2, '0')}-31` } } }, { $sort: { k: 1 } }, { $project: { _id: 0, [h(c, 'name')]: fullName(), [t(c, 'Month-day', 'ወር-ቀን')]: '$k' } }]); return { text: t(c, `${upper(many(total, 'person has', 'people have'))} a birthday ${p.kind === 'DAY' ? when(c, p) : `in ${monthName(p.month).split(' ')[0]}`} (of those with a birth date registered).`, `${n(total)} ሰዎች ልደት አላቸው (የልደት ቀን ከተመዘገበላቸው)።`) }; }
async function changes(c: Ctx): Promise<Reply> { const p = c.q.period; const entity = has(c, 'payroll') ? /payroll/i : has(c, 'site') ? /site/i : has(c, 'guard', 'employee', 'staff') ? /employee|guard/i : has(c, 'contract') ? /contract/i : null; need(c, 'auditlogs', 'users'); const { rows } = await run(c, 'auditlogs', ['Latest changes', 'የቅርብ ለውጦች'], [{ $match: { action: { $nin: ['AI_ASSISTANT_QUERY'] }, ...(entity ? { entity } : {}), ...(p ? { createdAt: inPeriod(p) } : {}) } }, { $sort: { createdAt: -1 } }, { $limit: limitOf(c, 20) }, { $lookup: { from: 'users', localField: 'userId', foreignField: '_id', as: 'u' } }, { $unwind: { path: '$u', preserveNullAndEmptyArrays: true } }, { $project: { _id: 0, [h(c, 'date')]: { $dateToString: { date: '$createdAt', format: '%Y-%m-%d %H:%M', timezone: TZ } }, [h(c, 'who')]: fullName('u.'), [h(c, 'what')]: '$action', [t(c, 'Record', 'መዝገብ')]: '$entity' } }]); return { text: rows.length ? t(c, `The latest ${many(rows.length, 'recorded change')}${p ? ` ${when(c, p)}` : ''} ${rows.length === 1 ? 'is' : 'are'} below. The most recent is by ${rows[0][h(c, 'who')] || 'the system'}.`, `የቅርብ ${n(rows.length)} ለውጦች ከታች አሉ።`) : t(c, `No changes are recorded${p ? ` ${when(c, p)}` : ''}.`, 'የተመዘገበ ለውጥ የለም።') }; }
async function byStatus(c: Ctx, collection: string, field: string, label: [string, string], match: Row = {}): Promise<Reply> { const { rows } = await run(c, collection, label, [{ $match: match }, { $group: { _id: `$${field}`, total: { $sum: 1 } } }, { $sort: { total: -1 } }, { $project: { _id: 0, [h(c, 'status')]: '$_id', [h(c, 'total')]: '$total' } }]); const sum = rows.reduce((s, r) => s + r[h(c, 'total')], 0); return { text: t(c, `${label[0]}: ${n(sum)}${rows.length ? ` (${rows.map((r) => `${n(r[h(c, 'total')])} ${status(c, r[h(c, 'status')]).split(',')[0]}`).join(', ')})` : ''}.`, `${label[1]}፦ ${n(sum)}።`) }; }

/** "How many guards, sites and vehicles do we have?" */
async function several(c: Ctx): Promise<Reply> {
  const list: [Concept, string, Row, string, string, string][] = [['guard', 'employees', { category: 'GUARD', status: ACTIVE }, 'active guard', 'active guards', 'ንቁ ጠባቂዎች'], ['staff', 'employees', { category: 'OFFICE_STAFF', status: ACTIVE }, 'active office staff member', 'active office staff', 'ንቁ የቢሮ ሰራተኞች'], ['site', 'sites', { status: 'ACTIVE' }, 'active site', 'active sites', 'ንቁ ሳይቶች'], ['company', 'companies', { status: 'ACTIVE' }, 'active client', 'active clients', 'ንቁ ደንበኞች'], ['vehicle', 'vehicles', { status: 'ACTIVE' }, 'active vehicle', 'active vehicles', 'ንቁ ተሽከርካሪዎች'], ['user', 'users', { isActive: true }, 'active user account', 'active user accounts', 'ንቁ ተጠቃሚዎች']];
  const parts: string[] = []; for (const [k, col, m, one, more, amh] of list) if (has(c, k) && may(c, col)) { const v = await count(c, col, [more, amh], m); parts.push(c.am ? `${n(v)} ${amh}` : many(v, one, more)); }
  if (!parts.length) need(c, 'employees', 'users'); return { text: t(c, `There are ${parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}` : parts[0]}.`, `${parts.join('፣ ')} አሉ።`), next: [t(c, 'Guards per site', 'ጠባቂዎች በየሳይቱ'), t(c, 'Which sites are short of guards?', 'የጠባቂ እጥረት ያለባቸው ሳይቶች የትኞቹ ናቸው?')] };
}
async function summary(c: Ctx): Promise<Reply> {
  const lines: string[] = []; const sub = (extra: Concept[]): Ctx => ({ ...c, q: { ...c.q, concepts: new Set(extra), period: null, limit: 0 } });
  const tryIt = async (ok: boolean, f: () => Promise<Reply>) => { if (ok) lines.push((await f()).text); };
  await tryIt(may(c, 'employees') || may(c, 'sites'), () => several(sub(['guard', 'staff', 'site', 'company']))); await tryIt(may(c, 'sites', 'primarysiteassignments', 'employees'), () => shortSites(sub([]))); await tryIt(may(c, 'guardpayrollruns', 'guardpayrollrecords') || may(c, 'staffpayrollruns', 'staffpayrollrecords'), () => payrollTotal(sub([]))); await tryIt(may(c, 'sosalerts'), () => sos(sub(['open'])));
  if (!lines.length) need(c, 'employees'); return { text: lines.join('\n'), next: [t(c, 'Which agreements end soon?', 'በቅርቡ የሚያበቁ ስምምነቶች የትኞቹ ናቸው?')] };
}

// ── Names in the question ──────────────────────────────────────────────────
const tokens = (s: string) => sameSoundAmharic(s.normalize('NFKC').toLowerCase()).split(/[^\p{L}\p{N}-]+/u).filter(Boolean);
const oneEdit = (a: string, b: string) => { if (Math.abs(a.length - b.length) > 1) return false; let i = 0; while (i < a.length && a[i] === b[i]) i += 1; const [x, y] = [a.slice(i), b.slice(i)]; return x.slice(1) === y.slice(1) || x === y.slice(1) || x.slice(1) === y || (x.length > 1 && x[0] === y[1] && x[1] === y[0] && x.slice(2) === y.slice(2)); };
/** Best matches first; several with the same score means the question is ambiguous. */
function find(list: Named[], strong: string[], all: string[], person: boolean): { best: Named[]; used: string[]; close: Named[] } {
  if (!strong.length) return { best: [], used: [], close: [] };
  const latin = (s: string) => /[a-z]/.test(s);
  /** 10 the same, 8 the same sounds in the other alphabet, 7 one letter different. */
  const alike = (word: string, token: string): number => Math.max(...amharicForms(word).map((f) => (f === token ? 10 : latin(f) !== latin(token) && soundKey(f).length >= 2 && soundKey(f) === soundKey(token) ? 8 : person && f.length >= 4 && latin(f) && latin(token) && token.length >= 4 && oneEdit(f, token) ? 7 : f.length >= 6 && latin(f) && latin(token) && oneEdit(f, token) ? 7 : 0)));
  const scored = list.map((item) => {
    const byCode = item.code ? strong.filter((w) => amharicForms(w).includes(item.code!.toLowerCase())) : []; if (byCode.length) return { item, score: 100, used: byCode };
    const points = item.tokens.map((x) => Math.max(0, ...all.map((w) => alike(w, x)))); const used = strong.filter((w) => item.tokens.some((x) => alike(w, x) > 0)); const hits = points.filter((x) => x > 0).length;
    // Across alphabets a short consonant pattern fits many names, so one word alone is not enough.
    if (!used.length || (hits === 1 && Math.max(...points) === 8 && soundKey(used[0]).length < 3)) return { item, score: 0, used };
    // "Abebe Tesfaye" is not "Tesfaye Abebe".
    const places = item.tokens.map((x) => all.findIndex((w) => alike(w, x) > 0)).filter((i) => i >= 0); const inOrder = places.length > 1 && places.every((x, i) => !i || x > places[i - 1]);
    return { item, score: points.reduce((x, y) => x + y, 0) + (person && points[0] ? 5 : 0) + (inOrder ? 2 : 0) + hits / item.tokens.length, used };
  }).filter((x) => x.score > 0).sort((x, y) => y.score - x.score);
  const top = scored.filter((x) => x.score >= scored[0].score - (person ? 0.9 : 0.001)); return { best: top.map((x) => x.item), used: scored[0]?.used ?? [], close: scored.slice(0, 5).map((x) => x.item) };
}
async function names(c: Ctx): Promise<void> {
  const read = (col: string, fields: string[]) => readNames(c.role, c.permissions, col, fields); const q = c.q; if (!q.words.length && !/department|staff|team|ክፍል/.test(q.text)) return;
  const [siteRows, companyRows, peopleRows] = await Promise.all([read('sites', ['siteName', 'siteCode', 'city']), read('companies', ['name', 'code']), read('employees', ['firstName', 'middleName', 'lastName', 'employeeCode', 'department'])]); const typed = tokens(q.text); let left = [...q.words];
  const place = [...new Set(siteRows.map((r) => String(r.city || '')).filter(Boolean))].find((x) => tokens(x).every((w) => typed.some((y) => amharicForms(y).includes(w))) && tokens(x).some((w) => left.some((y) => amharicForms(y).includes(w)))); if (place && has(c, 'site')) { c.city = place; left = left.filter((w) => !tokens(place).some((x) => amharicForms(w).includes(x))); }
  const dep = [...new Set(peopleRows.map((r) => String(r.department || '').trim()).filter(Boolean))].find((d) => { const x = tokens(d); return x.length > 0 && x.every((w) => typed.includes(w)) && (d.length > 2 || new RegExp(`\\b${x[0]} (department|staff|team|employees)\\b`).test(q.text)); }); if (dep && !has(c, 'site', 'payroll')) { c.department = dep; left = left.filter((w) => !tokens(dep).includes(w)); }
  if (!left.length) return;
  const site = find(siteRows.map((r) => ({ id: r._id, name: r.siteName, code: r.siteCode, tokens: tokens(r.siteName || '') })), left, typed, false); const firm = find(companyRows.map((r) => ({ id: r._id, name: r.name, code: r.code, tokens: tokens(r.name || '') })), left, typed, false);
  const person = find(peopleRows.map((r) => { const name = [r.firstName, r.middleName, r.lastName].filter(Boolean).join(' '); return { id: r._id, name, code: r.employeeCode, tokens: tokens(name) }; }), left, left, true);
  // The reading that explains most of the words wins. A tie goes to the place, unless the question is about a person.
  const personal = /\b(who is|salary of|pay of|paid|earn|phone|attendance of|wage of)\b|ማን ነው|ማን ናት/.test(q.text); const [s, f, p] = [site.used.length + 0.2, firm.used.length + 0.1 + (has(c, 'company') ? 0.5 : 0), person.used.length + (personal ? 0.5 : 0)].map((x, i) => ([site, firm, person][i].best.length ? x : 0)); const best = Math.max(s, f, p); if (!best) { c.unknown = left; return; }
  const won = best === s ? site : best === f ? firm : person; if (won.best.length === 1) { if (won === site) c.site = won.best[0]; else if (won === firm) c.company = won.best[0]; else c.person = won.best[0]; } else c.several = won.best;
  c.unknown = left.filter((w) => !won.used.includes(w));
  // "Hana Tesfaye" when only another Hana exists: ask, never answer for the wrong person.
  const beside = c.unknown.some((w) => won.used.some((u) => Math.abs(typed.indexOf(w) - typed.indexOf(u)) === 1)); if (won === person && beside) { c.several = person.close; c.person = undefined; c.near = true; }
}

// ── Choosing the topic ─────────────────────────────────────────────────────
const examples = (c: Ctx): string[] => suggestionsFor(c.role, c.am ? 'am' : 'en', c.permissions);
export function suggestionsFor(role: UserRole, lang: 'en' | 'am', permissions?: readonly string[]): string[] {
  const all: [string[], string, string][] = [
    [['employees', 'sites'], 'How many active guards and active sites do we have?', 'ስንት ንቁ ጠባቂዎች እና ንቁ ሳይቶች አሉን?'], [['guardpayrollruns', 'guardpayrollrecords'], 'Total net pay of the latest guard payroll', 'የመጨረሻው የጠባቂ ደመወዝ የተጣራ ድምር ስንት ነው?'],
    [['sites', 'primarysiteassignments', 'employees'], 'Which sites are short of guards?', 'የጠባቂ እጥረት ያለባቸው ሳይቶች የትኞቹ ናቸው?'], [['employees', 'primarysiteassignments'], 'Which guards have no site?', 'ሳይት የሌላቸው ጠባቂዎች እነማን ናቸው?'],
    [['guardattendancerecords', 'guardmonthlyhours', 'employees'], 'How many guards worked last month?', 'ባለፈው ወር ስንት ጠባቂዎች ሰሩ?'], [['sites', 'companies'], 'Which agreements end soon?', 'በቅርቡ የሚያበቁ ስምምነቶች የትኞቹ ናቸው?'], [['guardpayrollruns', 'staffpayrollruns', 'guardpayrollrecords', 'staffpayrollrecords'], 'Compare payroll with last month', 'ደመወዝን ካለፈው ወር ጋር አወዳድር'],
    [['fuellogs', 'vehicles'], 'Fuel cost this month', 'የዚህ ወር የነዳጅ ወጪ'], [['users'], 'How many active users are there?', 'ስንት ንቁ ተጠቃሚዎች አሉ?'],
  ];
  return all.filter(([need1]) => need1.every((x) => isCollectionAllowed(role, x, permissions))).slice(0, 7).map(([, en, am]) => (lang === 'am' ? am : en));
}
/** Conditions that change what is asked. When a topic does not apply one, the answer says so. */
const LIMITS = /\b(?:average|mean|median|percent(?:age)?|ratio|except|excluding|between|(?:more|less|older|younger|greater|higher|lower) than \d[\d,]*|(?:over|under|above|below|at least|at most) \d[\d,]*)\b|አማካይ|በመቶ|ከ\d+ በላይ|ከ\d+ በታች/g;
const NOT_THIS = /\b(how (do|can|should|to)|where (do|can) i|steps to)\b|እንዴት/;
const ORDER = /^(please )?(add|create|delete|remove|update|change|edit|approve|pay|register|terminate|assign|transfer|submit|send|calculate|recalculate|run|fix|print|cancel)\b/;

async function route(c: Ctx): Promise<Reply | null> {
  const q = c.q; const h1 = (...x: Concept[]) => has(c, ...x);
  if (NOT_THIS.test(q.text)) return { text: t(c, 'I answer questions about your data. For how to do something, open Help (the ? button on the page) or the SOP library: both explain the steps for each page.', 'እኔ ስለ መረጃዎ ጥያቄዎች እመልሳለሁ። አንድን ነገር እንዴት እንደሚሰሩ ለማወቅ በገጹ ላይ ያለውን የእገዛ (?) ቁልፍ ወይም የSOP ማውጫን ይክፈቱ።'), next: examples(c).slice(0, 3) };
  if (ORDER.test(q.text)) return { text: t(c, 'I can only read information, never change it. Please do that on its own page. I can show you the data first if that helps.', 'እኔ መረጃ ማንበብ ብቻ እንጂ መለወጥ አልችልም። እባክዎ ይህን በራሱ ገጽ ላይ ያድርጉ።'), next: examples(c).slice(0, 3) };
  const plain = [...q.concepts].filter((x) => !['count', 'list', 'help', 'active', 'top', 'low', 'open', 'assigned', 'joined'].includes(x));
  if (h1('help') && !plain.length || /what can you|ምን ማድረግ/.test(q.text)) return { text: t(c, 'Hello. Ask me about guards, staff, sites, clients, attendance, payroll, contracts, fleet, purchases or proformas, in English or Amharic. You can name a person, a site or a month. For example:', 'ሰላም። ስለ ጠባቂዎች፣ ሰራተኞች፣ ሳይቶች፣ ደንበኞች፣ ክትትል፣ ደመወዝ፣ ውሎች፣ ተሽከርካሪዎች፣ ግዢ ወይም ፕሮፎርማ በአማርኛ ወይም በእንግሊዝኛ ይጠይቁኝ። ሰው፣ ሳይት ወይም ወር መጥቀስ ይችላሉ። ለምሳሌ፦'), next: examples(c) };
  if (c.several) { const pay = h1('payroll', 'net', 'gross', 'tax') ? t(c, 'Net pay of ', 'የ') : ''; const tail = pay && c.am ? ' ደመወዝ' : ''; table(c, ['Matches', 'የተገኙ'], c.several.slice(0, 20).map((x) => ({ [h(c, 'name')]: x.name, [h(c, 'code')]: x.code ?? '' }))); if (c.near) return { text: t(c, `I could not find exactly that name. Did you mean ${c.several.length === 1 ? c.several[0].name : 'one of these'}?`, `ይህን ስም በትክክል አላገኘሁም። ${c.several.length === 1 ? c.several[0].name : 'ከእነዚህ አንዱን'} ማለትዎ ነው?`), next: c.several.slice(0, 5).map((x) => `${pay}${x.code || x.name}${tail}`) }; return { text: t(c, `${c.several.length} names match. Which one do you mean? You can also use the code.`, `${c.several.length} ተመሳሳይ ስሞች አሉ። የትኛውን ማለትዎ ነው? ኮዱንም መጠቀም ይችላሉ።`), next: c.several.slice(0, 5).map((x) => `${pay}${x.code || x.name}${tail}`) }; }
  const money1 = h1('payroll', 'net', 'gross', 'tax', 'pension', 'bonus'); const worked = h1('attendance', 'absent') || (/\bwork(ing)?\b/.test(q.text) && q.period?.kind === 'DAY');
  if (c.person) return h1('deduction') ? loans(c) : h1('overtime') && !money1 ? overtime(c) : money1 ? personPay(c) : worked ? attendance(c) : profile(c);
  const lost = c.unknown.filter((w) => w.length > 2);
  if (lost.length && (money1 || /\bwho is\b|\b(phone|details|profile|attendance)\b.*\bof\b|ማን ነው|ማን ናት/.test(q.text) || !plain.length && q.text.split(' ').length <= lost.length + 1) && !h1('top', 'low', 'compare')) return { text: t(c, `I could not find “${lost.join(' ')}” among the employees, sites and clients you can see. Check the spelling, or use the code.`, `“${lost.join(' ')}” የሚል ሰራተኛ፣ ሳይት ወይም ደንበኛ አላገኘሁም። አጻጻፉን ያረጋግጡ ወይም ኮዱን ይጠቀሙ።`), next: examples(c).slice(0, 3) };
  const counted = (['guard', 'staff', 'site', 'company', 'vehicle', 'user'] as Concept[]).filter((k) => q.concepts.has(k));
  if (h1('count') && counted.length > 1 && /\band\b|እና|,/.test(q.text) && !h1('assigned', 'top', 'low', 'missing', 'short', 'expiry') && !money1 && !worked && !c.site && !c.company && !q.perGroup) return several(c);
  if (h1('expiry')) return c.site && !h1('contract') ? siteDetail(c) : c.company ? companyDetail(c) : expiring(c);
  if (h1('site') && (/\b(no|without|not have|don't have|zero|0)( any)?( active| assigned)? (guards?|people)\b/.test(q.text) || /(ጠባቂ|ጥበቃ)\S* (የሌላቸው|የሌለው|የሌለበት) (ሳይ[ተ-ቶ]|ጣቢያ)/.test(q.text))) return emptySites(c);
  if (h1('missing') && !h1('short')) { if (worked) return attendance({ ...c, q: { ...q, concepts: new Set([...q.concepts, 'absent']) } }); const m = await missing(c); if (m) return m; }
  if (h1('audit') && !h1('user')) return changes(c); if (h1('birthday')) return birthdays(c); if (h1('sos')) return sos(c);
  if (h1('sales') && !h1('proforma')) return { text: t(c, 'For deals and sales, use the question bar in Sales & CRM → Today. It knows your pipeline.', 'ስለ ሽያጭ ስምምነቶች በSales & CRM → Today ያለውን የጥያቄ መስክ ይጠቀሙ።') };
  if (h1('candidate')) return byStatus(c, 'candidates', 'stage', ['Candidates', 'እጩዎች']); if (h1('rotation')) return byStatus(c, 'rotations', 'status', ['Rotation plans', 'የሮቴሽን እቅዶች']);
  if (h1('guarantor')) return byStatus(c, 'guarantors', 'verificationStatus', ['Guarantors', 'ዋሶች']);
  if (h1('fuel', 'maintenance', 'driver', 'vehicle')) return fleet(c);
  if (h1('bill', 'stock', 'supplier', 'order')) return purchasing(c); if (h1('proforma')) return proformas(c);
  if (h1('overtime')) return overtime(c); if (h1('deduction') && !money1 && (!q.period || /\b(loan|advance|penalt)|ብድር/.test(q.text))) return loans(c);
  const step = /\bwho\b.*\b(approved|checked|submitted|calculated|paid)\b|\bby whom\b|ማን (ያ|የ|ነው ያ)/.test(q.text) && money1 ? STEPS.find(([re]) => re.test(q.text)) : undefined; if (step && !h1('top', 'low')) return payrollWho(c, step);
  if (c.site && /\b(costs?|spend|spent)\b|ወጪ/.test(q.text)) return payrollRank(c);
  if (money1 || h1('deduction')) return h1('compare') ? payrollTrend(c) : h1('top', 'low') || q.perGroup && h1('site') || c.site ? payrollRank(c) : payrollTotal(c);
  if (worked) return attendance(c);
  if (h1('short')) return shortSites(c);
  if (c.site) return siteDetail(c); if (c.company) return companyDetail(c);
  if (h1('site') && (h1('guard') || h1('assigned') || h1('employee')) && (h1('top', 'low', 'assigned', 'list') || q.perGroup)) return guardsPerSite(c);
  if (h1('contract')) return byStatus(c, 'contracts', 'status', ['Employment contracts', 'የስራ ውሎች']);
  if (h1('user')) return users(c); if (h1('site')) return sites(c); if (h1('company')) return companies(c);
  if (h1('guard', 'staff', 'employee', 'female', 'male', 'joined', 'terminated', 'leave', 'department')) return people(c);
  if (h1('agreement')) return expiring(c); if (h1('summary')) return summary(c);
  return null;
}

export const addisToday = (now = new Date()) => new Date(now.getTime() + 3 * 3_600_000).toISOString().slice(0, 10);

export async function answerBuiltIn(input: { question: string; previous?: string; role: UserRole; permissions?: readonly string[]; language?: string; today?: string; onStep?: (s: string) => void }): Promise<BuiltIn> {
  const today = input.today ?? addisToday(); const am = input.language === 'am' || /[\u1200-\u137f]/.test(input.question); let q = understand(input.question, today);
  const c: Ctx = { q, role: input.role, permissions: input.permissions, am, today, onStep: input.onStep, traces: [], applied: [], unknown: [] };
  if (!allowedCollectionsFor(input.role, input.permissions).length) throw ApiError.forbidden(t(c, 'Your account cannot use the assistant.', 'ይህን አጋዥ ለመጠቀም ፈቃድ የለዎትም።'));
  if (input.previous && (looksLikeFollowUp(q.text) || ![...q.concepts].some((x) => !['count', 'list', 'top', 'low', 'active', 'inactive', 'female', 'male', 'net', 'gross', 'open', 'overdue'].includes(x)) && (q.period || q.words.length || q.concepts.size))) { q = followUp(q, understand(input.previous, today)); c.q = q; }
  try {
    await names(c); const r = await route(c);
    if (r) {
      const ignored = c.traces.length ? (q.text.match(LIMITS) ?? []).filter((x) => !c.applied.some((y) => x.includes(y) || y.includes(x))) : [];
      const limits = ignored.length ? t(c, `\nI cannot work with “${[...new Set(ignored)].join(', ')}” here, so this answer does not take it into account.`, `\n“${[...new Set(ignored)].join('፣ ')}” የሚለውን እዚህ ማስላት አልችልም፤ መልሱ ይህን አያካትትም።`) : '';
      const lost = c.unknown.filter((w) => w.length > 2 && !/[\u1200-\u137f]/.test(w)); const note = lost.length && c.traces.length && !c.several ? t(c, `\nI did not recognise “${lost.join(' ')}”, so it is not part of this answer.`, `\n“${lost.join(' ')}” የሚለውን አላወቅሁትም፤ በመልሱ ውስጥ አልተካተተም።`) : '';
      return { understood: true, answer: r.text + limits + note, followUps: (r.next ?? []).filter((x) => x.toLowerCase() !== input.question.trim().toLowerCase()).slice(0, 7), traces: c.traces };
    }
  } catch (e) {
    if (e instanceof ApiError && e.statusCode === 403) return { understood: true, answer: e.message, followUps: examples(c).slice(0, 3), traces: [] };
    throw e;
  }
  return { understood: false, answer: t(c, 'I did not understand that question, and I will not guess. Try naming what you want to know about, for example guards, a site, payroll or a month. These work:', 'ጥያቄውን አልተረዳሁትም፤ ግምት አልሰጥም። ማወቅ የሚፈልጉትን ይጥቀሱ፦ ለምሳሌ ጠባቂዎች፣ ሳይት፣ ደመወዝ ወይም ወር። እነዚህን ይሞክሩ፦'), followUps: examples(c), traces: c.traces };
}
