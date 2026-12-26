import type { BiText, ICrmStage } from '../../models/Crm';

/**
 * CRM ENGINE: pure functions (no database, no clock of their own) for matching,
 * win chance, risk, forecast, relationship strength, note reading and the
 * command bar. Everything a user sees as a score is explained here.
 */
export const DAY = 86_400_000;
export const bi = (en: string, am: string): BiText => ({ en, am });
export const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export const daysBetween = (a: Date, b: Date) => Math.floor((b.getTime() - a.getTime()) / DAY);
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

// ── Matching ───────────────────────────────────────────────────────────────
/** Amharic letters that sound the same are written interchangeably (ሐ/ኀ/ሀ, ሠ/ሰ, ዐ/አ, ፀ/ጸ). */
function sameSoundAmharic(s: string): string {
  const rows: [number, number][] = [[0x1210, 0x1200], [0x1280, 0x1200], [0x1220, 0x1230], [0x12d0, 0x12a0], [0x1340, 0x1338]];
  return [...s].map((ch) => {
    const code = ch.codePointAt(0)!;
    for (const [from, to] of rows) if (code >= from && code < from + 7) return String.fromCodePoint(to + (code - from));
    return ch;
  }).join('').replace(/ሃ/g, 'ሀ').replace(/ኣ/g, 'አ');
}
const LEGAL = /\b(p\.?\s?l\.?\s?c\.?|s\.?\s?c\.?|pvt|private|limited|ltd|share\s+company|company|co|inc|trading|ethiopia)\b\.?/gi;
/** "Alpha Trading P.L.C." and "ALPHA" give the same key. */
export function nameKey(name: string): string {
  const base = sameSoundAmharic(String(name || '').normalize('NFKC').toLowerCase());
  const squash = (s: string) => s.replace(/[^\p{L}\p{N}]+/gu, '');
  return squash(base.replace(LEGAL, ' ').replace(/ኃ\.?\s?የ\.?\s?የ?\.?\s?ግ\.?\s?ማ\.?/g, ' ').replace(/ሀ\.?\s?የ\.?\s?የ?\.?\s?ግ\.?\s?ማ\.?/g, ' ')) || squash(base);
}
/** +251 911 22 33 44, 0911-223344 and 911223344 give the same key. */
export function phoneKey(phone: string): string {
  const d = String(phone || '').replace(/\D/g, '').replace(/^00/, '');
  const local = d.startsWith('251') ? d.slice(3) : d.replace(/^0/, '');
  return local.length >= 8 ? local : '';
}

// ── Win chance ─────────────────────────────────────────────────────────────
export interface History {
  /** For each stage: how many closed deals reached it and how many of those were won. */
  reached: Record<string, { closed: number; won: number }>;
  bySource: Record<string, { closed: number; won: number }>;
  byIndustry: Record<string, { closed: number; won: number }>;
  closed: number; won: number;
}
export const EMPTY_HISTORY: History = { reached: {}, bySource: {}, byIndustry: {}, closed: 0, won: 0 };

export interface DealFacts {
  stageIndex: number; daysInStage: number; daysSinceContact: number | null; ageDays: number;
  nextStep: 'NONE' | 'PLANNED' | 'OVERDUE'; closeDate: 'NONE' | 'FUTURE' | 'PAST'; daysToClose: number | null;
  contacts: number; roles: string[]; proforma: 'NONE' | 'DRAFT' | 'ISSUED' | 'ACCEPTED' | 'EXPIRED';
  value: number; competitor: string; source: string; industry: string;
}
export interface Factor { key: string; points: number; text: BiText }
export interface Risk { key: string; level: 'HIGH' | 'MEDIUM'; text: BiText }

const logit = (p: number) => Math.log(p / (1 - p));
const sigmoid = (x: number) => 1 / (1 + Math.exp(-x));

export function winChance(stage: ICrmStage, f: DealFacts, h: History = EMPTY_HISTORY): { chance: number; base: number; factors: Factor[] } {
  const prior = clamp(stage.probability / 100, 0.02, 0.95);
  const seen = h.reached[stage.key];
  // Learn from outcomes: the stage's own setting counts like 10 past deals.
  const learned = seen ? (seen.won + prior * 10) / (seen.closed + 10) : prior;
  let x = logit(clamp(learned, 0.02, 0.97));
  const factors: Factor[] = [];
  const add = (key: string, weight: number, text: BiText) => {
    const before = sigmoid(x); x += weight;
    factors.push({ key, points: Math.round((sigmoid(x) - before) * 100), text });
  };
  if (seen && Math.abs(learned - prior) >= 0.01) {
    factors.push({ key: 'learned', points: Math.round((learned - prior) * 100), text: bi(`${seen.won} of ${seen.closed} past deals that reached this stage were won`, `እዚህ ደረጃ ከደረሱ ${seen.closed} ያለፉ ስምምነቶች ${seen.won} ተሳክተዋል`) });
  }

  const d = f.daysSinceContact;
  if (d === null) add('contact', -0.4, bi('No contact logged yet', 'እስካሁን የተመዘገበ ግንኙነት የለም'));
  else if (d <= 7) add('contact', 0.3, bi(d <= 0 ? 'In touch today' : `In touch ${d} day${d === 1 ? '' : 's'} ago`, d <= 0 ? 'ዛሬ ግንኙነት ተደርጓል' : `ከ${d} ቀን በፊት ግንኙነት ተደርጓል`));
  else if (d > 30) add('contact', -1.1, bi(`No contact for ${d} days`, `ለ${d} ቀናት ግንኙነት የለም`));
  else if (d > 14) add('contact', -0.5, bi(`No contact for ${d} days`, `ለ${d} ቀናት ግንኙነት የለም`));

  if (f.nextStep === 'PLANNED') add('next', 0.3, bi('Next step is planned', 'ቀጣይ እርምጃ ታቅዷል'));
  else if (f.nextStep === 'OVERDUE') add('next', -0.35, bi('Next step is overdue', 'የቀጣይ እርምጃ ጊዜ አልፏል'));
  else add('next', -0.3, bi('No next step planned', 'ቀጣይ እርምጃ አልታቀደም'));

  if (f.roles.includes('DECISION_MAKER')) add('decision', 0.4, bi('Decision maker is known', 'ውሳኔ ሰጪው ይታወቃል'));
  else if (f.stageIndex >= 1) add('decision', -0.3, bi('Decision maker not known', 'ውሳኔ ሰጪው አይታወቅም'));
  if (f.roles.includes('CHAMPION')) add('champion', 0.35, bi('Someone inside supports us', 'ከውስጥ የሚደግፈን ሰው አለ'));
  if (f.roles.includes('BLOCKER')) add('blocker', -0.5, bi('Someone inside is against it', 'ከውስጥ የሚቃወም ሰው አለ'));
  if (f.contacts >= 3) add('contacts', 0.25, bi(`${f.contacts} people involved`, `${f.contacts} ሰዎች ይሳተፋሉ`));
  else if (f.contacts <= 1 && f.stageIndex >= 1) add('contacts', -0.15, bi('Only one person involved', 'የሚሳተፈው አንድ ሰው ብቻ ነው'));

  if (f.daysInStage > stage.slaDays * 2) add('stuck', -0.7, bi(`${f.daysInStage} days in this stage (target ${stage.slaDays})`, `በዚህ ደረጃ ${f.daysInStage} ቀናት (ግብ ${stage.slaDays})`));
  else if (f.daysInStage > stage.slaDays) add('stuck', -0.3, bi(`${f.daysInStage} days in this stage (target ${stage.slaDays})`, `በዚህ ደረጃ ${f.daysInStage} ቀናት (ግብ ${stage.slaDays})`));
  if (f.closeDate === 'PAST') add('close', -0.5, bi('Expected close date has passed', 'የሚጠበቀው የመዝጊያ ቀን አልፏል'));

  if (f.proforma === 'ACCEPTED') add('proforma', 2, bi('Proforma accepted', 'ፕሮፎርማው ተቀባይነት አግኝቷል'));
  else if (f.proforma === 'ISSUED') add('proforma', 0.3, bi('Proforma is with the client', 'ፕሮፎርማው ደንበኛው ጋር ነው'));
  else if (f.proforma === 'EXPIRED') add('proforma', -0.4, bi('Proforma has expired', 'የፕሮፎርማው ጊዜ አልፏል'));
  if (f.competitor) add('competitor', -0.2, bi(`Competing with ${f.competitor}`, `ከ${f.competitor} ጋር ውድድር አለ`));

  const overall = h.closed ? (h.won + 1) / (h.closed + 2) : 0;
  const segment = (key: string, name: string, row?: { closed: number; won: number }) => {
    if (!row || row.closed < 5 || h.closed < 10) return;
    const rate = (row.won + overall * 5) / (row.closed + 5);
    const w = clamp(logit(clamp(rate, 0.03, 0.97)) - logit(clamp(overall, 0.03, 0.97)), -0.6, 0.6);
    if (Math.abs(w) >= 0.1) add(key, w, bi(`${name}: ${row.won} of ${row.closed} past deals won`, `${name}፦ ከ${row.closed} ያለፉ ስምምነቶች ${row.won} ተሳክተዋል`));
  };
  segment('source', f.source, f.source ? h.bySource[f.source] : undefined);
  segment('industry', f.industry, f.industry ? h.byIndustry[f.industry] : undefined);

  return { chance: clamp(Math.round(sigmoid(x) * 100), 1, 97), base: Math.round(prior * 100), factors: factors.sort((a, b) => Math.abs(b.points) - Math.abs(a.points)) };
}

export function dealRisks(stage: ICrmStage, f: DealFacts): Risk[] {
  const out: Risk[] = [];
  const quiet = f.daysSinceContact ?? f.ageDays;
  if (quiet > 21) out.push({ key: 'quiet', level: 'HIGH', text: bi(`Quiet for ${quiet} days`, `ለ${quiet} ቀናት ዝምታ`) });
  else if (quiet > 10) out.push({ key: 'quiet', level: 'MEDIUM', text: bi(`Quiet for ${quiet} days`, `ለ${quiet} ቀናት ዝምታ`) });
  if (f.closeDate === 'PAST') out.push({ key: 'close', level: 'HIGH', text: bi('Close date has passed', 'የመዝጊያ ቀኑ አልፏል') });
  if (f.daysInStage > stage.slaDays * 2) out.push({ key: 'stuck', level: 'HIGH', text: bi(`Stuck in ${stage.name.en} for ${f.daysInStage} days`, `በ${stage.name.am} ለ${f.daysInStage} ቀናት ቆሟል`) });
  else if (f.daysInStage > stage.slaDays) out.push({ key: 'stuck', level: 'MEDIUM', text: bi(`Slow: ${f.daysInStage} days in ${stage.name.en}`, `ዘግይቷል፦ በ${stage.name.am} ${f.daysInStage} ቀናት`) });
  if (f.roles.includes('BLOCKER')) out.push({ key: 'blocker', level: 'HIGH', text: bi('Someone inside is against it', 'ከውስጥ የሚቃወም ሰው አለ') });
  if (f.proforma === 'EXPIRED') out.push({ key: 'expired', level: 'HIGH', text: bi('Proforma has expired', 'የፕሮፎርማው ጊዜ አልፏል') });
  if (f.nextStep !== 'PLANNED') out.push({ key: 'next', level: 'MEDIUM', text: f.nextStep === 'OVERDUE' ? bi('Next step overdue', 'የቀጣይ እርምጃ ጊዜ አልፏል') : bi('No next step', 'ቀጣይ እርምጃ የለም') });
  if (f.stageIndex >= 2 && !f.roles.includes('DECISION_MAKER')) out.push({ key: 'decision', level: 'MEDIUM', text: bi('Decision maker unknown', 'ውሳኔ ሰጪው አይታወቅም') });
  return out;
}
export const isAtRisk = (risks: Risk[]) => risks.some((r) => r.level === 'HIGH') || risks.length >= 2;

// ── Forecast ───────────────────────────────────────────────────────────────
/** Expected value of independent deals, with a range that holds about 8 times in 10. */
export function forecast(deals: { value: number; chance: number }[], won = 0) {
  const p = (d: { chance: number }) => clamp(d.chance / 100, 0, 1);
  const expected = deals.reduce((s, d) => s + d.value * p(d), 0);
  const best = deals.reduce((s, d) => s + d.value, 0);
  const spread = 1.2816 * Math.sqrt(deals.reduce((s, d) => s + d.value * d.value * p(d) * (1 - p(d)), 0));
  return { won: round2(won), expected: round2(won + expected), low: round2(won + Math.max(0, expected - spread)), high: round2(won + Math.min(best, expected + spread)), best: round2(won + best) };
}

// ── Relationship strength (0–100) ──────────────────────────────────────────
export function relationship(touches: { at: Date; direction: string }[], now: Date): number {
  if (!touches.length) return 0;
  const last = Math.max(0, Math.min(...touches.map((t) => daysBetween(t.at, now))));
  const recent = touches.filter((t) => daysBetween(t.at, now) <= 90);
  const inbound = recent.filter((t) => t.direction === 'IN').length;
  return Math.round(45 * Math.exp(-last / 30) + 35 * Math.min(1, recent.length / 6) + 20 * Math.min(1, inbound / 2));
}

// ── Note reading (works without AI) ────────────────────────────────────────
export interface Captured {
  company: string; contact: string; phone: string; email: string; guards: number; city: string; amount: number;
  nextStep: string; nextStepAt: string; type: 'CALL' | 'EMAIL' | 'MEETING' | 'SITE_VISIT' | 'MESSAGE' | 'NOTE'; language: 'en' | 'am';
}
const CITIES: [RegExp, string][] = [
  [/addis\s*ababa|አዲስ\s*አበባ/i, 'Addis Ababa'], [/\bbole\b|ቦሌ/i, 'Addis Ababa'], [/adama|nazret|አዳማ/i, 'Adama'], [/hawass?a|ሀዋሳ|ሐዋሳ/i, 'Hawassa'],
  [/bahir\s*dar|ባህር\s*ዳር/i, 'Bahir Dar'], [/dire\s*dawa|ድሬ\s*ዳዋ/i, 'Dire Dawa'], [/mekelle|መቀሌ/i, 'Mekelle'], [/jimma|ጅማ/i, 'Jimma'], [/gondar|ጎንደር/i, 'Gondar'],
  [/dukem|ዱከም/i, 'Dukem'], [/bishoftu|debre\s*zeit|ቢሾፍቱ/i, 'Bishoftu'],
];
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const WEEKDAYS_AM = ['እሁድ', 'ሰኞ', 'ማክሰኞ', 'ረቡዕ', 'ሐሙስ', 'አርብ', 'ቅዳሜ'];

export function readDate(text: string, now: Date): Date | null {
  const t = text.toLowerCase();
  const at = (days: number) => { const d = new Date(now); d.setDate(d.getDate() + days); d.setHours(9, 0, 0, 0); return d; };
  const iso = t.match(/\b(20\d\d)-(\d{1,2})-(\d{1,2})\b/);
  if (iso) { const d = new Date(+iso[1], +iso[2] - 1, +iso[3], 9); if (d.getMonth() === +iso[2] - 1) return d; }
  if (/\btoday\b|ዛሬ/.test(t)) return at(0);
  if (/day after tomorrow|ከነገ ወዲያ/.test(t)) return at(2);
  if (/\btomorrow\b|ነገ/.test(t)) return at(1);
  const inDays = t.match(/\bin (\d{1,2}) (day|week)s?\b/);
  if (inDays) return at(+inDays[1] * (inDays[2] === 'week' ? 7 : 1));
  // ማክሰኞ contains ሰኞ, so Amharic days are matched as whole words.
  const words = new Set(t.split(/[^\p{L}]+/u).map((w) => w.replace(/^በ/, '')));
  for (let i = 0; i < 7; i++) if (words.has(WEEKDAYS[i]) || words.has(WEEKDAYS_AM[i])) return at(((i - now.getDay() + 7) % 7) || 7);
  if (/next week|በሚቀጥለው ሳምንት|ሚቀጥለው ሳምንት/.test(t)) return at(7);
  if (/next month|በሚቀጥለው ወር/.test(t)) return at(30);
  return null;
}
const amount = (n: string, unit?: string) => Number(n.replace(/,/g, '')) * (/^m/i.test(unit || '') || unit === 'ሚሊዮን' ? 1e6 : /^k|^thou/i.test(unit || '') || unit === 'ሺ' ? 1e3 : 1);

export function readNote(raw: string, now: Date): Captured {
  const text = String(raw || '').slice(0, 10000);
  const email = text.match(/[\w.+-]+@[\w-]+(\.[\w-]+)+/)?.[0] ?? '';
  const phone = (text.replace(email, ' ').match(/(?:\+?251|\b0)[\s-]?[1-9](?:[\s-]?\d){8}(?!\d)/)?.[0] ?? '').trim();
  const guards = text.match(/(\d{1,4})\s*(?:\p{L}+\s+){0,2}?(?:guards?|security\s+(?:officers?|staff|personnel)|ጥበቃ\p{L}*|ጠባቂ\p{L}*|ዘበኛ\p{L}*)/iu);
  const money = text.match(/(\d[\d,]*(?:\.\d+)?)\s*(k|m|thousand|million|ሺ|ሚሊዮን)?\s*(?:birr|etb|ብር)/i);
  const label = (re: RegExp) => text.match(re)?.[1]?.trim() ?? '';
  const company = label(/(?:^|\n)\s*(?:company|organi[sz]ation|client|ድርጅት|ኩባንያ)\s*[:፦]\s*(.+)/i)
    || label(/\b(?:from|at|with|of)\s+((?:[A-Z][\w&'.-]*\s*){1,5}(?:PLC|P\.L\.C\.?|S\.?C\.?|Hotel|Bank|Hospital|School|University|College|Embassy|Factory|Group|Mall|Center|Centre|Company|Industries|Trading|Construction|Real Estate))/)
    || label(/((?:[A-Z][\w&'-]*\s+){1,4}(?:PLC|P\.L\.C\.?|S\.C\.?|Hotel|Bank|Hospital|School|University|College|Embassy|Factory|Group|Mall|Trading|Construction|Real Estate))/)
    || label(/\b(?:from|at)\s+([A-Z][\w&'-]*(?:\s+[A-Z][\w&'-]*){0,3})/)
    || label(/((?:\p{Script=Ethiopic}+\s+){1,3}(?:ሆቴል|ባንክ|ሆስፒታል|ትምህርት ቤት|ፋብሪካ|ኤምባሲ|ኮንስትራክሽን|ትሬዲንግ))/u);
  const contact = label(/(?:^|\n)\s*(?:name|contact|ስም)\s*[:፦]\s*(.+)/i)
    || label(/\b(?:Ato|W\/ro|W\/rt|Mrs?|Ms|Dr|Eng)\.?\s+([A-Z][\p{L}'-]+(?:\s+[A-Z][\p{L}'-]+)?)/u)
    || label(/(?:አቶ|ወ\/ሮ|ወ\/ሪት|ዶ\/ር|ኢንጂነር)\s+(\p{Script=Ethiopic}+(?:\s+\p{Script=Ethiopic}+)?)/u)
    || label(/\b(?:spoke (?:to|with)|met(?: with)?|called|call with|meeting with)\s+([A-Z][\p{L}'-]+(?:\s+[A-Z][\p{L}'-]+)?)/u);
  const sentences = text.split(/[.\n!?።]+/).map((s) => s.trim()).filter(Boolean);
  const step = sentences.find((s) => /\b(will|next|send|call back|follow[ -]?up|visit on|meet on|schedule|by (?:mon|tues|wednes|thurs|fri|satur|sun)day|tomorrow|next week)\b/i.test(s) || /ነገ|እንልካለን|እንደውላለን|ቀጠሮ|በሚቀጥለው/.test(s)) ?? '';
  const when = step ? readDate(step, now) : null;
  const type = /site visit|visited|survey|ጉብኝት/i.test(text) ? 'SITE_VISIT' : /\b(met|meeting)\b|ስብሰባ/i.test(text) ? 'MEETING'
    : /\b(called|call with|phoned|spoke)\b|ደወል/i.test(text) ? 'CALL' : /^(from|subject|to):/im.test(text) ? 'EMAIL' : /whatsapp|telegram|sms/i.test(text) ? 'MESSAGE' : 'NOTE';
  const ethiopic = (text.match(/\p{Script=Ethiopic}/gu) || []).length;
  return {
    company: company.slice(0, 200), contact: contact.slice(0, 160), phone, email, guards: guards ? Math.min(+guards[1], 5000) : 0,
    city: CITIES.find(([re]) => re.test(text))?.[1] ?? '', amount: money ? amount(money[1], money[2]?.toLowerCase()) : 0,
    nextStep: step.slice(0, 300), nextStepAt: when ? when.toISOString() : '', type, language: ethiopic > text.length / 4 ? 'am' : 'en',
  };
}

// ── Command bar ────────────────────────────────────────────────────────────
export interface CrmQuery {
  intent: 'DEALS' | 'SEARCH' | 'RENEWALS'; status: 'OPEN' | 'WON' | 'LOST'; atRisk: boolean; mine: boolean; minValue: number; maxValue: number;
  quietDays: number; stage: string; closing: '' | 'THIS_MONTH' | 'NEXT_MONTH' | 'OVERDUE'; words: string; draft: boolean;
}
export const EMPTY_QUERY: CrmQuery = { intent: 'DEALS', status: 'OPEN', atRisk: false, mine: false, minValue: 0, maxValue: 0, quietDays: 0, stage: '', closing: '', words: '', draft: false };
const FILLER = new Set('show me list find all my the a an deals deal that are is was were with and over above more than under below less haven hasn t been touched not in days day weeks week for of on to who what which where when said say about discussed discuss mentioned mention last please draft write follow up ups followups them their at risk risky open i have any do we give etb birr value worth stage client clients customer customers month this next closing close'.split(' '));

export function readQuery(raw: string, stages: { key: string; name: BiText }[]): CrmQuery {
  const text = String(raw || '').trim(); const t = text.toLowerCase();
  const q: CrmQuery = { ...EMPTY_QUERY };
  q.draft = /\b(draft|write)\b.*\b(follow|message|email|reply)/.test(t) || /ረቂቅ/.test(t);
  if (/renewal|expir\w* (contract|agreement)|(contract|agreement)s? (that )?(end|expir)|እድሳት|ውል.*(ያልቃ|የሚያልቅ)/.test(t)) return { ...q, intent: 'RENEWALS' };
  const keywords = () => t.split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 1 && !FILLER.has(w)).join(' ');
  if (/^(what|who|when|where)\b.*\b(sa(id|y)|mention|discuss|talk)|^search\b|ምን ተባለ|ፈልግ/.test(t)) return { ...q, intent: 'SEARCH', words: keywords().replace(/\b(search|yesterday|today)\b|ምን|ተባለ|ፈልግ|ስለ/g, ' ').replace(/\s+/g, ' ').trim() };
  if (/\b(won|closed won)\b|ያሸነፍ/.test(t)) q.status = 'WON'; else if (/\blost\b|የተሸነፍ|የጠፉ/.test(t)) q.status = 'LOST';
  q.atRisk = /at[- ]risk|risky|in danger|stuck|stalled|አደጋ/.test(t);
  q.mine = /\b(my|mine)\b|የእኔ|የኔ/.test(t);
  const min = t.match(/(?:over|above|more than|bigger than|at least|>|ከ)\s*(?:etb|birr|\$)?\s*(\d[\d,.]*)\s*(k|m|thousand|million|ሺ|ሚሊዮን)?(?!\s*(?:days?|weeks?|months?|ቀን|ሳምንት))/);
  const max = t.match(/(?:under|below|less than|smaller than|<)\s*(?:etb|birr|\$)?\s*(\d[\d,.]*)\s*(k|m|thousand|million)?(?!\s*(?:days?|weeks?|months?))/);
  if (min) q.minValue = amount(min[1], min[2]); if (max) q.maxValue = amount(max[1], max[2]);
  const quiet = t.match(/(\d{1,3})\s*(day|week|month|ቀን|ሳምንት)/);
  if (quiet && /(touch|contact|quiet|activity|silent|heard|spoken|talked|called|ግንኙነት|ዝም)/.test(t)) q.quietDays = +quiet[1] * (/week|ሳምንት/.test(quiet[2]) ? 7 : /month/.test(quiet[2]) ? 30 : 1);
  if (/clos\w* (this month|in this month)|this month|በዚህ ወር/.test(t)) q.closing = 'THIS_MONTH';
  else if (/next month|በሚቀጥለው ወር/.test(t)) q.closing = 'NEXT_MONTH'; else if (/overdue|past (their )?close/.test(t)) q.closing = 'OVERDUE';
  const stage = stages.find((s) => t.includes(s.name.en.toLowerCase()) || (s.name.am && text.includes(s.name.am)));
  if (stage) q.stage = stage.key;
  const understood = q.atRisk || q.mine || q.minValue || q.maxValue || q.quietDays || q.closing || q.stage || q.status !== 'OPEN';
  if (!understood) q.words = keywords();
  return q;
}

/** Remove phone numbers and emails before any text goes to an outside AI provider. */
export const redact = (s: string) => String(s || '').replace(/[\w.+-]+@[\w-]+(\.[\w-]+)+/g, '[email]').replace(/\+?\d(?:[\s-]?\d){7,}/g, '[phone]');
