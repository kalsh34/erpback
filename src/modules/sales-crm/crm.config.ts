import { CrmSettings } from '../../models/Crm';
import { DOC_STATES } from '../../models/CrmSales';
import { ApiError } from '../../common/ApiError';

/**
 * EVERYTHING AN ADMINISTRATOR CAN CHANGE about how the CRM works. Only what was
 * changed is stored; the rest comes from DEFAULTS, so a new option never needs a
 * migration. Lists keep a stable `key`: renaming a choice does not touch records,
 * and a choice that is switched off stays readable on the records that use it.
 */
export interface Choice { key: string; en: string; am: string; off?: boolean }
export const LISTS = ['sources', 'orgTypes', 'industries', 'services', 'lostReasons', 'winReasons', 'statuses', 'units'] as const;
export type ListKey = (typeof LISTS)[number];
export interface CrmConfig {
  lists: Record<ListKey, Choice[]>;
  /** What must be true before a deal can be marked won. */
  closing: { offer: boolean; contract: boolean; duration: boolean };
  value: { includeOneTime: boolean; defaultMonths: number };
  proforma: { validityDays: number; prefix: string; approval: 'NEVER' | 'DISCOUNT' | 'AMOUNT' | 'ALWAYS'; approvalAmount: number; expiryWarnDays: number; followUpDays: number; paymentTerms: string; terms: string };
  tender: { reminderDays: number[]; eligibility: boolean; checklist: { name: string; required: boolean }[] };
  contract: { reminderDays: number[]; prefix: string };
  followUp: { clientQuietDays: number };
  campaign: { batchSize: number; dailyLimit: number; maxRecipients: number };
  targets: Record<string, number>;
  notify: Record<NotifyKey, boolean>;
}
export const NOTIFY = ['newLeads', 'tasks', 'noNextStep', 'quietClients', 'proformas', 'tenders', 'contracts', 'approvals', 'handovers', 'issues', 'campaigns'] as const;
export type NotifyKey = (typeof NOTIFY)[number];
const c = (key: string, en: string, am: string): Choice => ({ key, en, am });

export const DEFAULTS: CrmConfig = {
  lists: {
    // The keys of the first eight sources and six reasons are the texts already stored on older deals.
    sources: [c('Website', 'Website', 'ድረ-ገጽ'), c('Referral', 'Referral', 'በጥቆማ'), c('Phone call', 'Phone call', 'የስልክ ጥሪ'), c('Walk-in', 'Walk-in', 'በአካል የመጣ'), c('Tender', 'Tender notice', 'የጨረታ ማስታወቂያ'), c('Social media', 'Social media', 'ማህበራዊ ሚዲያ'), c('Existing client', 'Existing client', 'ነባር ደንበኛ'), c('Cold call', 'Cold call', 'ያልተጠየቀ ጥሪ'), c('Direct visit', 'Direct visit', 'ቀጥታ ጉብኝት'), c('Email campaign', 'Email campaign', 'የኢሜይል ዘመቻ'), c('RFQ', 'Request for quotation', 'የዋጋ ጥያቄ'), c('Recommendation', 'Client recommendation', 'የደንበኛ ምክር')],
    orgTypes: [c('GOVERNMENT', 'Government', 'መንግስታዊ'), c('EMBASSY', 'Embassy', 'ኤምባሲ'), c('PRIVATE', 'Private company (PLC, S.C.)', 'የግል ድርጅት'), c('NGO', 'NGO or institution', 'መንግስታዊ ያልሆነ / ተቋም'), c('OTHER', 'Other', 'ሌላ')],
    industries: [c('Banking', 'Banking and finance', 'ባንክ እና ፋይናንስ'), c('Hotel', 'Hotel and tourism', 'ሆቴል እና ቱሪዝም'), c('Industry', 'Factory and industry', 'ፋብሪካ እና ኢንዱስትሪ'), c('Construction', 'Construction and real estate', 'ኮንስትራክሽን እና ሪል እስቴት'), c('Health', 'Health', 'ጤና'), c('Education', 'Education', 'ትምህርት'), c('Trade', 'Trade and retail', 'ንግድ'), c('Logistics', 'Transport and storage', 'ትራንስፖርት እና መጋዘን'), c('Diplomatic', 'Diplomatic mission', 'ዲፕሎማቲክ'), c('Public', 'Public service', 'የመንግስት አገልግሎት'), c('Residential', 'Residential', 'መኖሪያ'), c('Other', 'Other', 'ሌላ')],
    services: [c('GUARDS', 'Guard service', 'የጥበቃ አገልግሎት'), c('EVENT', 'Event security', 'የዝግጅት ጥበቃ'), c('ESCORT', 'Escort and VIP protection', 'አጀብ እና የግል ጥበቃ'), c('K9', 'Dog unit (K9)', 'የውሻ ቡድን (K9)'), c('ELECTRONIC', 'Cameras and alarms', 'ካሜራ እና ማስጠንቀቂያ'), c('CONSULTING', 'Security assessment', 'የደህንነት ግምገማ')],
    lostReasons: [c('Price', 'Price', 'ዋጋ'), c('Chose a competitor', 'Chose a competitor', 'ሌላ ድርጅት መረጠ'), c('No budget', 'No budget', 'በጀት የለም'), c('Could not staff it', 'Could not staff it', 'ጥበቃ ማቅረብ አልተቻለም'), c('No answer', 'No answer', 'ምላሽ የለም'), c('Project cancelled', 'Project cancelled', 'ፕሮጀክቱ ተሰርዟል'), c('Not eligible', 'We did not qualify', 'መስፈርቱን አላሟላንም')],
    winReasons: [c('Price', 'Price', 'ዋጋ'), c('Quality', 'Quality and reputation', 'ጥራት እና ዝና'), c('Relationship', 'Relationship', 'ግንኙነት'), c('Speed', 'Fast answer', 'ፈጣን ምላሽ'), c('Tender', 'Best bid', 'የተሻለ የጨረታ ሰነድ'), c('Renewal', 'Satisfied client', 'የረካ ደንበኛ')],
    statuses: [c('PROSPECT', 'Prospect', 'ዕጩ ደንበኛ'), c('QUALIFIED', 'Qualified prospect', 'የተረጋገጠ ዕጩ'), c('CUSTOMER', 'Active client', 'ንቁ ደንበኛ'), c('FORMER', 'Former client', 'የቀድሞ ደንበኛ'), c('INACTIVE', 'Inactive or not suitable', 'የማይንቀሳቀስ / የማይመጥን'), c('DO_NOT_CONTACT', 'Do not contact', 'እንዳይገናኙ')],
    units: [c('security', 'Vital Security', 'ቫይታል ሴኩሪቲ')],
  },
  closing: { offer: true, contract: false, duration: true },
  value: { includeOneTime: true, defaultMonths: 12 },
  proforma: { validityDays: 15, prefix: 'PF/VGT', approval: 'DISCOUNT', approvalAmount: 0, expiryWarnDays: 5, followUpDays: 5, paymentTerms: '', terms: '' },
  tender: { reminderDays: [14, 7, 3, 1], eligibility: true, checklist: [
    { name: 'Tender document bought', required: true }, { name: 'Business licence', required: true }, { name: 'TIN certificate', required: true }, { name: 'VAT certificate', required: true }, { name: 'Tax clearance', required: true }, { name: 'Security service licence', required: true },
    { name: 'Bid security (CPO or bank guarantee)', required: true }, { name: 'Technical proposal', required: true }, { name: 'Financial proposal', required: true }, { name: 'Company profile', required: false }, { name: 'Good performance letters', required: false },
  ] },
  contract: { reminderDays: [90, 60, 30], prefix: 'AG/VGT' },
  followUp: { clientQuietDays: 45 },
  campaign: { batchSize: 20, dailyLimit: 300, maxRecipients: 1000 },
  targets: {},
  notify: Object.fromEntries(NOTIFY.map((k) => [k, true])) as Record<NotifyKey, boolean>,
};

const merge = (base: any, over: any): any => {
  if (Array.isArray(base) || Array.isArray(over) || typeof base !== 'object' || base === null) return over ?? base;
  const out: any = { ...base };
  for (const k of Object.keys(over ?? {})) out[k] = k in base ? merge(base[k], over[k]) : over[k];
  return out;
};
export async function getConfig(): Promise<CrmConfig> {
  const s = await CrmSettings.findOne({ key: 'main' }).select('config').lean();
  return merge(DEFAULTS, (s as any)?.config ?? {});
}

/** The built-in client statuses carry meaning in the code, so they can be renamed or hidden, not removed. */
const FIXED: Partial<Record<ListKey, string[]>> = { statuses: DEFAULTS.lists.statuses.map((x) => x.key), units: ['security'] };
const NEVER_OFF = ['PROSPECT', 'CUSTOMER', 'FORMER', 'DO_NOT_CONTACT', 'security'];
const int = (v: unknown, lo: number, hi: number, label: string) => { const n = Number(v); if (v === '' || v === null || !Number.isInteger(n) || n < lo || n > hi) throw ApiError.badRequest(`${label} must be a whole number between ${lo} and ${hi}`); return n; };
const txt = (v: unknown, max: number, label: string) => { const s = typeof v === 'string' ? v.trim() : ''; if (s.length > max) throw ApiError.badRequest(`${label} is too long (at most ${max} characters)`); return s; };
const days = (v: unknown, label: string) => {
  if (!Array.isArray(v) || !v.length || v.length > 6) throw ApiError.badRequest(`${label}: enter between 1 and 6 numbers of days`);
  return [...new Set(v.map((x) => int(x, 0, 365, label)))].sort((a, b) => b - a);
};
const list = (key: ListKey, v: unknown): Choice[] => {
  if (!Array.isArray(v) || !v.length || v.length > 60) throw ApiError.badRequest('A list needs between 1 and 60 choices');
  const seen = new Set<string>();
  const rows = v.map((x: any) => {
    const en = txt(x?.en, 80, 'A choice'); if (!en) throw ApiError.badRequest('Every choice needs an English name');
    const k = txt(x?.key, 80, 'A choice') || en; if (seen.has(k.toLowerCase())) throw ApiError.badRequest(`"${en}" is in the list twice`); seen.add(k.toLowerCase());
    return { key: k, en, am: txt(x?.am, 80, 'A choice') || en, ...(x?.off === true && !NEVER_OFF.includes(k) ? { off: true } : {}) };
  });
  const gone = (FIXED[key] ?? []).filter((k) => !rows.some((r) => r.key === k));
  if (gone.length) throw ApiError.badRequest('A built-in choice can be renamed or switched off, not removed');
  if (key === 'statuses' && rows.length !== FIXED.statuses!.length) throw ApiError.badRequest('Client statuses can be renamed, not added');
  if (rows.every((r) => r.off)) throw ApiError.badRequest('At least one choice must stay on');
  return rows;
};

/** Checks one or more sections and returns what to store. Unknown names are refused, not ignored. */
export function checkConfig(input: Record<string, any>, now: CrmConfig, ownerIds: string[]): Record<string, any> {
  const out: Record<string, any> = {};
  const bool = (sec: string, keys: string[]) => { for (const k of keys) if (input[sec]?.[k] !== undefined) (out[sec] ??= {})[k] = input[sec][k] === true; };
  for (const k of Object.keys(input)) if (!(k in DEFAULTS)) throw ApiError.badRequest(`Unknown setting: ${k.slice(0, 40)}`);
  if (input.lists) { out.lists = {}; for (const [k, v] of Object.entries(input.lists)) { if (!LISTS.includes(k as ListKey)) throw ApiError.badRequest('Unknown list'); out.lists[k] = list(k as ListKey, v); } }
  bool('closing', ['offer', 'contract', 'duration']);
  if (input.value) { bool('value', ['includeOneTime']); if (input.value.defaultMonths !== undefined) (out.value ??= {}).defaultMonths = int(input.value.defaultMonths, 1, 120, 'Usual contract length'); }
  if (input.proforma) {
    const p = input.proforma; const o: any = (out.proforma = {});
    if (p.validityDays !== undefined) o.validityDays = int(p.validityDays, 1, 365, 'Days a proforma is valid');
    if (p.expiryWarnDays !== undefined) o.expiryWarnDays = int(p.expiryWarnDays, 1, 60, 'Warning days');
    if (p.followUpDays !== undefined) o.followUpDays = int(p.followUpDays, 1, 60, 'Follow-up days');
    if (p.prefix !== undefined) { o.prefix = txt(p.prefix, 16, 'Prefix').toUpperCase(); if (!/^[A-Z0-9]+(\/[A-Z0-9]+)*$/.test(o.prefix)) throw ApiError.badRequest('The number prefix may only hold letters, digits and /'); }
    if (p.approval !== undefined) { if (!['NEVER', 'DISCOUNT', 'AMOUNT', 'ALWAYS'].includes(p.approval)) throw ApiError.badRequest('Choose when a proforma needs approval'); o.approval = p.approval; }
    if (p.approvalAmount !== undefined) o.approvalAmount = int(p.approvalAmount, 0, 1e12, 'Approval amount');
    if (p.paymentTerms !== undefined) o.paymentTerms = txt(p.paymentTerms, 500, 'Payment terms'); if (p.terms !== undefined) o.terms = txt(p.terms, 4000, 'Terms');
  }
  if (input.tender) {
    const o: any = (out.tender = {}); if (input.tender.eligibility !== undefined) o.eligibility = input.tender.eligibility === true; if (input.tender.reminderDays !== undefined) o.reminderDays = days(input.tender.reminderDays, 'Tender reminders');
    if (input.tender.checklist !== undefined) { if (!Array.isArray(input.tender.checklist) || input.tender.checklist.length > 40) throw ApiError.badRequest('At most 40 documents'); o.checklist = input.tender.checklist.map((x: any) => ({ name: txt(x?.name, 120, 'Document name'), required: x?.required !== false })).filter((x: any) => x.name); }
  }
  if (input.contract) {
    const o: any = (out.contract = {}); if (input.contract.reminderDays !== undefined) o.reminderDays = days(input.contract.reminderDays, 'Renewal reminders');
    if (input.contract.prefix !== undefined) { o.prefix = txt(input.contract.prefix, 16, 'Prefix').toUpperCase(); if (!/^[A-Z0-9]+(\/[A-Z0-9]+)*$/.test(o.prefix)) throw ApiError.badRequest('The number prefix may only hold letters, digits and /'); }
  }
  if (input.followUp?.clientQuietDays !== undefined) out.followUp = { clientQuietDays: int(input.followUp.clientQuietDays, 7, 365, 'Quiet days') };
  if (input.campaign) { const o: any = (out.campaign = {}); for (const [k, lo, hi, l] of [['batchSize', 1, 100, 'Emails at a time'], ['dailyLimit', 1, 50_000, 'Emails a day'], ['maxRecipients', 1, 50_000, 'People in one campaign']] as const) if (input.campaign[k] !== undefined) o[k] = int(input.campaign[k], lo, hi, l); }
  if (input.targets) { out.targets = { ...now.targets }; for (const [id, v] of Object.entries(input.targets)) { if (!ownerIds.includes(id)) throw ApiError.badRequest('A target can only be set for somebody who owns deals'); const n = int(v, 0, 1e12, 'Target'); if (n) out.targets[id] = n; else delete out.targets[id]; } }
  bool('notify', [...NOTIFY]);
  return out;
}
/** Sections are replaced key by key, so saving one page never undoes another. */
export const mergeStored = (stored: any, next: any) => { const out = { ...(stored ?? {}) }; for (const [k, v] of Object.entries(next)) out[k] = k === 'targets' ? v : { ...(out[k] ?? {}), ...(v as object) }; return out; };
export const inList = (cfg: CrmConfig, key: ListKey, v: string) => cfg.lists[key].some((x) => x.key === v && !x.off);
export const listName = (cfg: CrmConfig, key: ListKey, v?: string | null): { en: string; am: string } => { const x = cfg.lists[key].find((r) => r.key === v); return x ? { en: x.en, am: x.am } : { en: v ?? '', am: v ?? '' }; };
export { DOC_STATES };
