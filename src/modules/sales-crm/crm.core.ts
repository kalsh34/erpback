import { Types } from 'mongoose';
import {
  CrmAccount, CrmActivity, CrmAgentAction, CrmContact, CrmDeal, CrmPipeline, CrmSettings, ICrmAccount, ICrmDeal, ICrmNeed, ICrmPipeline, ICrmSettings, ICrmStage,
  ACCOUNT_STATUSES, ACTIVITY_TYPES, CONSENTS, CONTACT_ROLES, DEAL_KINDS, DEAL_PATHS, ICrmActivity, ICrmClosing, PREFERRED,
} from '../../models/Crm';
import { CrmContract, CrmEmail, CrmIssue, CrmSurvey, CrmTender } from '../../models/CrmSales';
import { getConfig, inList } from './crm.config';
import { Proforma, ProformaStatus } from '../../models/Proforma';
import { ServiceRole, RoleCategory } from '../../models/ServiceRole';
import { User } from '../../models/User';
import { ApiError } from '../../common/ApiError';
import { AuditService } from '../../core/audit/AuditService';
import { computeEffectivePermissions } from '../../middleware/rbac';
import { PERMISSIONS } from '../../types';
import { DealFacts, EMPTY_HISTORY, History, bi, daysBetween, dealRisks, isAtRisk, nameKey, phoneKey, round2, winChance } from './crm.engine';
import { fire } from './crm.automation';
import { tell } from './crm.notify';

export interface Ctx { userId?: string; permissions: string[]; ip?: string; ua?: string; by?: string }
export const has = (ctx: Ctx, ...perms: string[]) => perms.some((p) => ctx.permissions.includes(p));
export const need = (ctx: Ctx, what: string, ...perms: string[]) => { if (!has(ctx, ...perms)) throw ApiError.forbidden(`You do not have permission to ${what}`); };
export const CONTACT_TYPES = ['CALL', 'EMAIL', 'MEETING', 'SITE_VISIT', 'MESSAGE'];

export function oid(value: unknown, label = 'id'): Types.ObjectId {
  const s = String((value as any)?._id ?? value ?? '');
  if (!/^[a-f\d]{24}$/i.test(s)) throw ApiError.badRequest(`Invalid ${label}`);
  return new Types.ObjectId(s);
}
export const optId = (v: unknown, label: string) => (v ? oid(v, label) : null);
export const str = (v: unknown, max = 300) => {
  if (v === undefined || v === null) return '';
  if (typeof v === 'object') throw ApiError.badRequest('Text expected');
  const s = String(v).trim();
  if (s.length > max) throw ApiError.badRequest(`Text is too long (at most ${max} characters)`);
  return s;
};
export const num = (v: unknown, label: string, min = 0, max = 1e12) => {
  const n = Number(v);
  if (v === '' || v === null || !Number.isFinite(n) || n < min || n > max) throw ApiError.badRequest(`${label} must be a number between ${min} and ${max}`);
  return n;
};
export const date = (v: unknown, label: string) => {
  if (v === null || v === undefined || v === '') return null;
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime()) || d.getFullYear() < 2000 || d.getFullYear() > 2100) throw ApiError.badRequest(`${label} must be a valid date`);
  return d;
};
export const oneOf = <T extends string>(v: unknown, all: readonly T[], label: string): T => {
  if (!all.includes(v as T)) throw ApiError.badRequest(`${label} must be one of: ${all.join(', ')}`);
  return v as T;
};
export const rx = (s: unknown) => new RegExp(String(s ?? '').slice(0, 100).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');

export function audit(ctx: Ctx, action: string, entity: string, id: unknown, newValues?: Record<string, unknown>, oldValues?: Record<string, unknown>) {
  if (ctx.userId) void AuditService.log({ userId: ctx.userId, action, entity, entityId: /^[a-f\d]{24}$/i.test(String(id)) ? String(id) : undefined, newValues, oldValues, ipAddress: ctx.ip, userAgent: ctx.ua });
}

// ── Whose deal is it? ──────────────────────────────────────────────────────
/** Agents, rules and proforma events act for the system; only this server can set `by`. */
const isSystem = (ctx: Ctx) => !ctx.userId || (!!ctx.by && ctx.by !== 'USER');
const same = (a: unknown, b: unknown) => !!a && !!b && String(a) === String(b);
const isMine = (d: Pick<ICrmDeal, 'ownerId' | 'teamIds'>, ctx: Ctx) => !d.ownerId || same(d.ownerId, ctx.userId) || (d.teamIds ?? []).some((t) => same(t, ctx.userId));
/** Everyone sees their own deals and the ones nobody owns yet; the rest needs the team right. */
export const seesAll = (ctx: Ctx) => isSystem(ctx) || has(ctx, PERMISSIONS.CRM_TEAM, PERMISSIONS.CRM_ASSIGN);
export const mayChange = (d: Pick<ICrmDeal, 'ownerId' | 'teamIds'>, ctx: Ctx) => isSystem(ctx) || has(ctx, PERMISSIONS.CRM_ASSIGN) || isMine(d, ctx);
export function visible(ctx: Ctx): Record<string, unknown> {
  if (seesAll(ctx)) return {};
  const me = oid(ctx.userId); return { $or: [{ ownerId: me }, { teamIds: me }, { ownerId: null }] };
}
/** Ids of deals this account may not open, so their notes and drafts stay out of shared lists. */
export async function hiddenDeals(ctx: Ctx, within: Record<string, unknown> = {}): Promise<Types.ObjectId[]> {
  if (seesAll(ctx)) return [];
  const me = oid(ctx.userId); return CrmDeal.distinct('_id', { ...within, ownerId: { $nin: [me, null] }, teamIds: { $ne: me } }) as any;
}
export function assertSee(d: ICrmDeal, ctx: Ctx) { if (!seesAll(ctx) && !isMine(d, ctx)) throw ApiError.forbidden('This deal belongs to somebody else. Ask for the right to see the deals of the whole team.'); }
export function assertChange(d: ICrmDeal, ctx: Ctx) { assertSee(d, ctx); if (!mayChange(d, ctx)) throw ApiError.forbidden('This deal belongs to somebody else. Its owner, or a sales manager, can change it.'); }
/** Costs and margins only leave the server for people with that right. */
export function withoutCosts<T extends Record<string, any>>(d: T, ctx: Ctx): T { if (has(ctx, PERMISSIONS.CRM_MARGIN)) return d; const { monthlyCost: _c, ...rest } = d; return rest as unknown as T; }

// ── Settings, pipeline, owners ─────────────────────────────────────────────
export async function getSettings(): Promise<ICrmSettings> {
  const found = await CrmSettings.findOne({ key: 'main' });
  return found ?? (await CrmSettings.findOneAndUpdate({ key: 'main' }, { $setOnInsert: { key: 'main' } }, { new: true, upsert: true, setDefaultsOnInsert: true }))!;
}

const DEFAULT_STAGES: ICrmStage[] = [
  { key: 'new', name: bi('New lead', 'አዲስ ጥያቄ'), probability: 10, slaDays: 3, color: '#64748b', requires: [], track: 'ALL', hold: false },
  { key: 'contact', name: bi('First contact', 'የመጀመሪያ ግንኙነት'), probability: 15, slaDays: 5, color: '#0891b2', requires: [], track: 'ALL', hold: false },
  { key: 'qualified', name: bi('Qualified', 'የተረጋገጠ'), probability: 25, slaDays: 7, color: '#0ea5e9', requires: [], track: 'ALL', hold: false },
  { key: 'survey', name: bi('Site survey', 'የቦታ ጥናት'), probability: 40, slaDays: 10, color: '#6366f1', requires: [], track: 'ALL', hold: false },
  { key: 'preparing', name: bi('Preparing the offer', 'ዋጋ በማዘጋጀት ላይ'), probability: 45, slaDays: 7, color: '#8b5cf6', requires: [], track: 'DIRECT', hold: false },
  { key: 'proposal', name: bi('Proforma sent', 'ፕሮፎርማ ተልኳል'), probability: 55, slaDays: 15, color: '#f59e0b', requires: ['amount'], track: 'DIRECT', hold: false },
  { key: 'negotiation', name: bi('Negotiation', 'ድርድር'), probability: 75, slaDays: 14, color: '#10b981', requires: ['amount'], track: 'DIRECT', hold: false },
  { key: 'tender', name: bi('Preparing the tender', 'ጨረታ በማዘጋጀት ላይ'), probability: 30, slaDays: 21, color: '#d946ef', requires: ['tender'], track: 'TENDER', hold: false },
  { key: 'submitted', name: bi('Submitted, waiting', 'ቀርቧል፣ ውጤት በመጠበቅ ላይ'), probability: 40, slaDays: 45, color: '#14b8a6', requires: ['amount', 'tender'], track: 'TENDER', hold: false },
  { key: 'hold', name: bi('On hold', 'ለጊዜው የቆመ'), probability: 5, slaDays: 60, color: '#94a3b8', requires: [], track: 'ALL', hold: true },
];
const FIRST_FIVE = ['new', 'qualified', 'survey', 'proposal', 'negotiation'];
/**
 * The first version of the CRM had five stages. If nobody changed them, the full
 * list is put in their place. The five keep their keys, so no deal moves, and a
 * pipeline that was edited by hand is left exactly as it is.
 */
export async function upgradePipeline(): Promise<boolean> {
  const p = await CrmPipeline.findOne({ isDefault: true });
  if (!p || p.stages.map((s) => s.key).join() !== FIRST_FIVE.join()) return false;
  const kept = new Map(p.stages.map((s) => [s.key, s]));
  const stages = DEFAULT_STAGES.map((s) => { const old = kept.get(s.key); return old ? { ...s, name: old.name, probability: old.probability, slaDays: old.slaDays, color: old.color, requires: old.requires } : s; });
  return (await CrmPipeline.updateOne({ _id: p._id, 'stages.key': { $ne: 'hold' }, updatedAt: p.get('updatedAt') }, { stages })).modifiedCount === 1;
}
export async function getPipeline(id?: unknown): Promise<ICrmPipeline> {
  if (id) {
    const p = await CrmPipeline.findById(oid(id, 'pipeline'));
    if (!p) throw ApiError.notFound('Pipeline not found');
    return p;
  }
  const found = await CrmPipeline.findOne({ isDefault: true });
  if (found) return found;
  try {
    return await CrmPipeline.create({ name: bi('Guard services', 'የጥበቃ አገልግሎት'), isDefault: true, stages: DEFAULT_STAGES, proposalStage: 'proposal' });
  } catch (e: any) {
    if (e?.code === 11000) return (await CrmPipeline.findOne({ isDefault: true }))!;
    throw e;
  }
}

/** People who can own a deal: active users whose effective permissions include crm.deal. */
export async function owners() {
  const users = await User.find({ isActive: true }).select('firstName lastName role moduleGrants moduleDenies accessSet accessModules accessActions').lean();
  return users.filter((u) => computeEffectivePermissions(u as any).includes(PERMISSIONS.CRM_DEAL)).map((u) => ({ _id: String(u._id), name: `${u.firstName} ${u.lastName}`.trim() }));
}
export async function ownerOrNull(v: unknown) {
  if (!v) return null;
  const id = oid(v, 'owner');
  if (!(await owners()).some((o) => o._id === String(id))) throw ApiError.badRequest('That user cannot own deals. Give them "Create, edit and move deals" in Sales & CRM first.');
  return id;
}

async function customFields(entity: 'deal' | 'account', input: unknown, current: Record<string, unknown> = {}) {
  if (input === undefined) return current;
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw ApiError.badRequest('Custom fields must be an object');
  const out = { ...current };
  const defs = (await getSettings()).fields.filter((f) => f.entity === entity);
  for (const f of defs) {
    if (!(f.key in (input as object))) continue;
    const v = (input as Record<string, unknown>)[f.key];
    if (v === '' || v === null) { delete out[f.key]; continue; }
    if (f.type === 'number') out[f.key] = num(v, f.label, -1e12);
    else if (f.type === 'yesno') out[f.key] = v === true || v === 'true';
    else if (f.type === 'date') out[f.key] = date(v, f.label)!.toISOString().slice(0, 10);
    else if (f.type === 'select') out[f.key] = oneOf(v, f.options, f.label);
    else out[f.key] = str(v, 500);
  }
  return out;
}

// ── Accounts ───────────────────────────────────────────────────────────────
export const tinKey = (tin: unknown) => String(tin ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');
export async function findDuplicates(a: { name?: string; tradingName?: string; phone?: string; email?: string; tin?: string }, exceptId?: unknown) {
  const or: Record<string, unknown>[] = [];
  const nk = nameKey(a.name || ''); const pk = phoneKey(a.phone || '');
  if (nk) or.push({ nameKey: nk });
  const tk = nameKey(a.tradingName || ''); if (tk) or.push({ nameKey: tk });
  if (pk) or.push({ phoneKey: pk });
  if (a.email) or.push({ email: a.email.toLowerCase() });
  if (tinKey(a.tin)) or.push({ tin: { $in: [...new Set([tinKey(a.tin), String(a.tin).toUpperCase().trim()])] } });
  if (!or.length) return [];
  return CrmAccount.find({ archivedAt: null, ...(exceptId ? { _id: { $ne: oid(exceptId) } } : {}), $or: or }).limit(5);
}

/** Written by the program itself, so they stay valid even when they are taken off the list. */
const OWN_SOURCES = ['ERP', 'Website', 'Tender', 'Existing client', 'Email campaign'];
/** A choice must be on the list in Settings. What an older record already holds stays as it is. */
async function onList(key: 'sources' | 'industries' | 'services', value: unknown, had: unknown, message: string) {
  if (value && value !== had && !(key === 'sources' && OWN_SOURCES.includes(String(value))) && !inList(await getConfig(), key, String(value))) throw ApiError.badRequest(message);
}
async function accountData(input: Record<string, unknown>, current?: ICrmAccount) {
  const out: Record<string, unknown> = {};
  for (const [k, max] of Object.entries({ name: 200, nameAm: 200, tradingName: 200, industry: 120, city: 120, region: 120, country: 80, address: 400, phone: 40, email: 200, website: 200, tin: 40, registrationNo: 60, source: 80, notes: 4000 })) {
    if (input[k] !== undefined) out[k] = str(input[k], max);
  }
  if (out.tin) out.tin = tinKey(out.tin);
  if (input.orgType !== undefined) {
    const t = str(input.orgType, 40); if (t && t !== current?.orgType && !inList(await getConfig(), 'orgTypes', t)) throw ApiError.badRequest('Choose an organization type from the list');
    out.orgType = t;
  }
  await onList('sources', out.source, current?.source, 'Choose a source from the list'); await onList('industries', out.industry, current?.industry, 'Choose a sector from the list');
  if (!current && !out.name) throw ApiError.badRequest('Name is required');
  if (current && input.name !== undefined && !out.name) throw ApiError.badRequest('Name is required');
  if (out.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(String(out.email))) throw ApiError.badRequest('Email is not valid');
  if (out.website && !/^(https?:\/\/)?[\w-]+(\.[\w-]+)+(\/\S*)?$/i.test(String(out.website))) throw ApiError.badRequest('Website is not valid');
  if (out.name !== undefined) out.nameKey = nameKey(String(out.name));
  if (out.phone !== undefined) out.phoneKey = phoneKey(String(out.phone));
  if (input.status !== undefined) out.status = oneOf(input.status, ACCOUNT_STATUSES, 'Status');
  if (input.language !== undefined) out.language = oneOf(input.language, ['en', 'am'] as const, 'Language');
  if (input.tags !== undefined) out.tags = (Array.isArray(input.tags) ? input.tags : []).map((t) => str(t, 40)).filter(Boolean).slice(0, 20);
  if (input.ownerId !== undefined) out.ownerId = await ownerOrNull(input.ownerId);
  if (input.custom !== undefined) out.custom = await customFields('account', input.custom, current?.custom);
  return out;
}

/**
 * The same TIN is the same organization: always refused. A similar name or phone
 * may be somebody else, so a person can save it, and it then waits for somebody
 * with the right to merge. Nothing is ever merged by itself.
 */
export async function createAccount(input: Record<string, unknown>, ctx: Ctx) {
  const data = await accountData(input);
  const dups = await findDuplicates(data as any);
  const sameTin = data.tin ? dups.find((d) => tinKey(d.tin) === data.tin) : undefined;
  if (sameTin) throw ApiError.conflict(`${sameTin.name} already has this TIN. Open that client instead.`);
  if (dups[0] && input.allowDuplicate !== true) throw ApiError.conflict(`This looks like ${dups[0].name}, which is already in the CRM`);
  if (dups[0]) data.possibleDuplicateOf = dups[0]._id;
  if (data.ownerId === undefined && ctx.userId && has(ctx, PERMISSIONS.CRM_DEAL)) data.ownerId = oid(ctx.userId);
  const account = await CrmAccount.create(data);
  audit(ctx, 'CRM_ACCOUNT_CREATE', 'CrmAccount', account._id, { name: account.name });
  return account;
}
export async function liveAccount(id: unknown) {
  const a = await CrmAccount.findOne({ _id: oid(id, 'account'), archivedAt: null });
  if (!a) throw ApiError.notFound('Client not found');
  return a;
}
export async function updateAccount(id: unknown, input: Record<string, unknown>, ctx: Ctx) {
  const a = await liveAccount(id);
  const data = await accountData(input, a);
  if (data.tin && data.tin !== tinKey(a.tin)) {
    const taken = (await findDuplicates({ tin: String(data.tin) }, a._id))[0];
    if (taken) throw ApiError.conflict(`${taken.name} already has this TIN. Merge the two clients instead.`);
  }
  if (data.ownerId !== undefined && a.ownerId && !same(data.ownerId, a.ownerId) && !same(a.ownerId, ctx.userId) && !isSystem(ctx)) need(ctx, 'give a client of somebody else to another person', PERMISSIONS.CRM_ASSIGN);
  const old = Object.fromEntries(Object.keys(data).map((k) => [k, a.get(k)]));
  a.set(data); if (data.custom) a.markModified('custom');
  await a.save();
  audit(ctx, 'CRM_ACCOUNT_UPDATE', 'CrmAccount', a._id, data, old);
  return a;
}
export async function archiveAccount(id: unknown, ctx: Ctx) {
  const a = await liveAccount(id);
  if (await CrmDeal.exists({ accountId: a._id, status: 'OPEN', archivedAt: null })) throw ApiError.badRequest('This client has open deals. Close them first.');
  if (await CrmContract.exists({ accountId: a._id, status: 'ACTIVE' })) throw ApiError.badRequest('This client has an active agreement, so it cannot be archived.');
  if (await CrmTender.exists({ accountId: a._id, archivedAt: null, status: { $nin: ['WON', 'LOST', 'CANCELLED', 'NO_GO'] } })) throw ApiError.badRequest('This client has an open tender. Finish or cancel it first.');
  a.archivedAt = new Date(); await a.save();
  await CrmAgentAction.updateMany({ accountId: a._id, status: 'PROPOSED' }, { status: 'EXPIRED' });
  audit(ctx, 'CRM_ACCOUNT_ARCHIVE', 'CrmAccount', a._id);
}
/** Somebody with the right to merge looked at both and says they are two different organizations. */
export async function notDuplicate(id: unknown, ctx: Ctx) {
  const a = await liveAccount(id); const of = a.possibleDuplicateOf; a.possibleDuplicateOf = null; await a.save();
  await CrmAgentAction.updateMany({ kind: 'MERGE_ACCOUNTS', status: 'PROPOSED', $or: [{ 'payload.from': String(a._id) }, { 'payload.into': String(a._id) }] }, { status: 'DISMISSED', decidedBy: ctx.userId || null, decidedAt: new Date() });
  audit(ctx, 'CRM_ACCOUNT_NOT_DUPLICATE', 'CrmAccount', a._id, { of: String(of ?? '') }); return a;
}

/** Moves everything from `fromId` to `intoId`. The old record is archived, never deleted. */
export async function mergeAccounts(intoId: unknown, fromId: unknown, ctx: Ctx) {
  need(ctx, 'merge clients', PERMISSIONS.CRM_ARCHIVE);
  const [into, from] = [await liveAccount(intoId), await liveAccount(fromId)];
  if (String(into._id) === String(from._id)) throw ApiError.badRequest('Choose two different clients');
  for (const link of ['proformaCompanyId', 'companyId'] as const) {
    if (into[link] && from[link] && String(into[link]) !== String(from[link])) throw ApiError.conflict('Both clients are linked to different ERP records, so they cannot be merged');
  }
  if (tinKey(into.tin) && tinKey(from.tin) && tinKey(into.tin) !== tinKey(from.tin)) throw ApiError.conflict('The two clients have different TINs, so they are two organizations');
  const fill = ['nameAm', 'tradingName', 'orgType', 'registrationNo', 'region', 'industry', 'city', 'address', 'phone', 'phoneKey', 'email', 'website', 'tin', 'source', 'ownerId', 'proformaCompanyId', 'companyId'] as const;
  const before = into.toObject();
  // Archive first: the ERP link is unique among live accounts.
  from.archivedAt = new Date(); from.mergedInto = into._id as Types.ObjectId; await from.save();
  for (const k of fill) if (!into[k] && from[k]) into.set(k, from[k]);
  if (from.status === 'CUSTOMER') into.status = 'CUSTOMER';
  if (from.notes) into.notes = [into.notes, from.notes].filter(Boolean).join('\n').slice(0, 4000);
  if (same(into.possibleDuplicateOf, from._id)) into.possibleDuplicateOf = null;
  into.tags = [...new Set([...into.tags, ...from.tags])];
  if (from.lastActivityAt && (!into.lastActivityAt || from.lastActivityAt > into.lastActivityAt)) into.lastActivityAt = from.lastActivityAt;
  await into.save();
  await Promise.all([CrmContact, CrmDeal, CrmActivity, CrmSurvey, CrmTender, CrmContract, CrmIssue, CrmEmail].map((M: any) => M.updateMany({ accountId: from._id }, { accountId: into._id })));
  await CrmAccount.updateMany({ possibleDuplicateOf: from._id }, { possibleDuplicateOf: into._id });
  await CrmAgentAction.updateMany({ accountId: from._id, status: 'PROPOSED' }, { status: 'EXPIRED' });
  await system(into._id, null, `Merged with ${from.name}`, ctx.by || 'USER', ctx);
  audit(ctx, 'CRM_ACCOUNT_MERGE', 'CrmAccount', into._id, { merged: String(from._id) }, before as any);
  return into;
}

// ── Contacts ───────────────────────────────────────────────────────────────
export async function saveContact(id: unknown | null, input: Record<string, unknown>, ctx: Ctx) {
  const c = id ? await CrmContact.findOne({ _id: oid(id, 'contact') }) : new CrmContact({ accountId: (await liveAccount(input.accountId))._id });
  if (!c) throw ApiError.notFound('Contact not found');
  if (c.archivedAt && input.active !== true) throw ApiError.badRequest('This person is switched off. Switch them on again first.');
  const before = id ? { name: c.name, email: c.email, phone: c.phone, role: c.role, doNotContact: c.doNotContact, consent: c.consent } : undefined; const oldEmail = c.email;
  if (input.active === true) c.archivedAt = null;
  for (const [k, max] of Object.entries({ name: 160, position: 160, department: 120, phone: 40, email: 200, notes: 2000 })) if (input[k] !== undefined) c.set(k, str(input[k], max));
  if (!c.name) throw ApiError.badRequest('Name is required');
  if (c.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(c.email)) throw ApiError.badRequest('Email is not valid');
  if (input.role !== undefined) c.role = oneOf(input.role, CONTACT_ROLES, 'Role');
  if (input.doNotContact !== undefined) c.doNotContact = input.doNotContact === true;
  if (input.prefers !== undefined) c.prefers = oneOf(input.prefers, PREFERRED, 'Preferred way');
  if (input.ownerId !== undefined) c.ownerId = await ownerOrNull(input.ownerId);
  if (input.consent !== undefined && input.consent !== c.consent) {
    c.consent = oneOf(input.consent, CONSENTS, 'Marketing consent'); c.consentAt = new Date();
    // Only a person who agreed again may get marketing email after unsubscribing.
    if (c.consent === 'YES') c.unsubscribedAt = null;
  }
  if (c.email !== oldEmail) c.emailState = '';
  c.phoneKey = phoneKey(c.phone);
  await c.save();
  audit(ctx, id ? 'CRM_CONTACT_UPDATE' : 'CRM_CONTACT_CREATE', 'CrmContact', c._id, { name: c.name, email: c.email, phone: c.phone, role: c.role, doNotContact: c.doNotContact, consent: c.consent }, before);
  return c;
}
export async function archiveContact(id: unknown, ctx: Ctx) {
  const c = await CrmContact.findOneAndUpdate({ _id: oid(id, 'contact'), archivedAt: null }, { archivedAt: new Date() });
  if (!c) throw ApiError.notFound('Contact not found');
  audit(ctx, 'CRM_CONTACT_ARCHIVE', 'CrmContact', c._id);
}

// ── Activities ─────────────────────────────────────────────────────────────
export async function system(accountId: unknown, dealId: unknown, subject: string, by: string, ctx?: Ctx, body = '') {
  return CrmActivity.create({ type: 'SYSTEM', accountId, dealId: dealId || null, subject: subject.slice(0, 300), body, by, createdBy: ctx?.userId || null });
}
/** A real conversation moves "last contact" forward, never backward, and never into the future. */
async function touch(accountId: unknown, dealId: unknown, at: Date) {
  const when = at > new Date() ? new Date() : at;
  await CrmAccount.updateOne({ _id: accountId }, { $max: { lastActivityAt: when } });
  if (dealId) await CrmDeal.updateOne({ _id: dealId }, { $max: { lastActivityAt: when } });
}
/** A task somebody else gave you should not wait until you happen to look. */
const tellTask = (a: { type: string; ownerId?: unknown; subject: string; dueAt?: Date | null; doneAt?: Date | null; _id: unknown }, ctx: Ctx) => (a.type === 'TASK' && a.ownerId && !a.doneAt && !same(a.ownerId, ctx.userId) && !isSystem(ctx)
  ? tell('tasks', [a.ownerId], { title: 'A task for you', message: `${a.subject || 'Follow-up'}${a.dueAt ? `, due ${a.dueAt.toISOString().slice(0, 10)}` : ''}`, link: '/crm/activities?tab=TASKS&mine=1' }) : Promise.resolve(0));
export async function addActivity(input: Record<string, unknown>, ctx: Ctx) {
  const deal = input.dealId ? await liveDeal(input.dealId) : null;
  if (deal) assertSee(deal, ctx);
  const account = await liveAccount(deal ? deal.accountId : input.accountId);
  const type = oneOf(input.type, ACTIVITY_TYPES.filter((t) => t !== 'SYSTEM'), 'Type');
  if (input.contactId && !(await CrmContact.exists({ _id: oid(input.contactId), accountId: account._id }))) throw ApiError.badRequest('That contact belongs to another client');
  const subject = str(input.subject, 300); const body = str(input.body, 10000);
  if (!subject && !body) throw ApiError.badRequest('Write something first');
  const at = date(input.at, 'Date') ?? new Date();
  const a = await CrmActivity.create({
    type, accountId: account._id, dealId: deal?._id ?? null, contactId: optId(input.contactId, 'contact'), subject, body, at,
    direction: ['IN', 'OUT'].includes(String(input.direction)) ? input.direction : '', channel: str(input.channel, 20),
    dueAt: type === 'TASK' ? (date(input.dueAt, 'Due date') ?? new Date()) : null,
    ownerId: type === 'TASK' ? ((await ownerOrNull(input.ownerId)) ?? deal?.ownerId ?? (ctx.userId ? oid(ctx.userId) : null)) : optId(ctx.userId, 'user'),
    createdBy: ctx.userId || null, by: ctx.by || 'USER', outcome: str(input.outcome, 300), nextAction: str(input.nextAction, 300),
    tenderId: optId(input.tenderId, 'tender'), surveyId: optId(input.surveyId, 'survey'), contractId: optId(input.contractId, 'agreement'), proformaId: optId(input.proformaId, 'proforma'),
  });
  if (CONTACT_TYPES.includes(type)) await touch(account._id, deal?._id, at);
  await tellTask(a, ctx);
  if (deal && (input.nextStep !== undefined || input.nextStepAt !== undefined)) {
    await updateDeal(deal._id, { nextStep: input.nextStep ?? deal.nextStep, nextStepAt: input.nextStepAt ?? null }, ctx);
  }
  return a;
}
export async function updateActivity(id: unknown, input: Record<string, unknown>, ctx: Ctx) {
  const a = await CrmActivity.findById(oid(id, 'activity'));
  if (!a) throw ApiError.notFound('Activity not found');
  if (a.type === 'SYSTEM') throw ApiError.badRequest('System entries cannot be changed');
  await assertActivity(a, ctx);
  if (a.emailId) throw ApiError.badRequest('This email was sent by the system, so its record cannot be changed');
  if (input.done !== undefined) {
    if (a.type !== 'TASK') throw ApiError.badRequest('Only tasks can be completed');
    a.doneAt = input.done === true ? new Date() : null;
  }
  if (input.outcome !== undefined) a.outcome = str(input.outcome, 300);
  if (input.nextAction !== undefined) a.nextAction = str(input.nextAction, 300);
  const had = a.ownerId;
  if (input.ownerId !== undefined && a.type === 'TASK') a.ownerId = await ownerOrNull(input.ownerId);
  if (input.subject !== undefined) a.subject = str(input.subject, 300);
  if (input.body !== undefined) a.body = str(input.body, 10000);
  if (input.dueAt !== undefined && a.type === 'TASK') a.dueAt = date(input.dueAt, 'Due date');
  if (input.sent === true) {
    // The person sent the draft from their own app; the draft becomes a real message.
    if (a.type !== 'DRAFT') throw ApiError.badRequest('This draft was already sent');
    a.type = a.channel === 'EMAIL' ? 'EMAIL' : 'MESSAGE'; a.direction = 'OUT'; a.at = new Date(); a.createdBy = ctx.userId ? oid(ctx.userId) : null;
  }
  await a.save();
  if (input.sent === true) await touch(a.accountId, a.dealId, a.at);
  if (!same(had, a.ownerId)) await tellTask(a, ctx);
  return a;
}
/** A note on a deal follows the deal; a task can also be handled by the person it was given to. */
async function assertActivity(a: ICrmActivity, ctx: Ctx) {
  if (seesAll(ctx) || !a.dealId || same(a.ownerId, ctx.userId) || same(a.createdBy, ctx.userId)) return;
  const d = await CrmDeal.findById(a.dealId); if (d) assertSee(d, ctx);
}
export async function deleteActivity(id: unknown, ctx: Ctx) {
  const a = await CrmActivity.findById(oid(id, 'activity'));
  if (!a) throw ApiError.notFound('Activity not found');
  if (a.type === 'SYSTEM') throw ApiError.badRequest('System entries cannot be deleted');
  await assertActivity(a, ctx);
  if (a.emailId) throw ApiError.badRequest('This email was sent by the system, so its record cannot be deleted');
  if (String(a.createdBy) !== ctx.userId && !(a.type === 'DRAFT') && !has(ctx, PERMISSIONS.CRM_MANAGE)) throw ApiError.forbidden('Only the person who wrote it can delete it');
  await a.deleteOne();
  audit(ctx, 'CRM_ACTIVITY_DELETE', 'CrmActivity', a._id, undefined, { type: a.type, subject: a.subject, body: a.body });
}

// ── Deals ──────────────────────────────────────────────────────────────────
export async function liveDeal(id: unknown) {
  const d = await CrmDeal.findOne({ _id: oid(id, 'deal'), archivedAt: null });
  if (!d) throw ApiError.notFound('Deal not found');
  return d;
}
/** Posts are priced from the service-role catalogue, with the same rounding as a proforma. */
export async function priceNeeds(raw: unknown): Promise<ICrmNeed[]> {
  if (!Array.isArray(raw) || raw.length > 50) throw ApiError.badRequest('Needs must be a list of at most 50 lines');
  const roles = new Map((await ServiceRole.find({ _id: { $in: raw.filter((r) => r?.roleId).map((r) => oid(r.roleId, 'service role')) } })).map((r) => [String(r._id), r]));
  return raw.map((r) => {
    const posts = num(r?.posts, 'Posts', 1, 1000);
    if (!Number.isInteger(posts)) throw ApiError.badRequest('Posts must be a whole number');
    const role = roles.get(String(r?.roleId));
    if (!role) throw ApiError.badRequest('Choose a service role for every line');
    const multiplier = role.multiplier;
    const rate = r?.monthlyRate === undefined || r?.monthlyRate === '' || r?.monthlyRate === null || !role.allowRateOverride ? role.defaultMonthlyRate : num(r.monthlyRate, 'Rate');
    return { roleId: role._id as Types.ObjectId, roleName: role.roleName, posts, multiplier, monthlyRate: rate, headcount: round2(posts * multiplier), manpower: !role.category || role.category === RoleCategory.MANPOWER };
  });
}
export const needsTotal = (needs: ICrmNeed[]) => round2(needs.reduce((s, n) => s + round2(n.headcount * n.monthlyRate), 0));
/** THE VALUE OF A DEAL: monthly amount × months, plus one-time charges when Settings say so. An estimate until an agreement is signed. */
export const dealValue = (monthly: number, months: number, oneTime: number, includeOneTime: boolean) => round2(round2(monthly * months) + (includeOneTime ? oneTime : 0));

async function dealData(input: Record<string, unknown>, ctx: Ctx, accountId: unknown, current?: ICrmDeal) {
  const out: Record<string, any> = {}; const cfg = await getConfig();
  for (const [k, max] of Object.entries({ title: 200, siteName: 200, siteAddress: 400, nextStep: 300, source: 80, competitor: 160, serviceType: 80 })) if (input[k] !== undefined) out[k] = str(input[k], max);
  await onList('sources', out.source, current?.source, 'Choose a source from the list'); await onList('services', out.serviceType, current?.serviceType, 'Choose a service from the list');
  if (input.unit !== undefined) { if (!inList(cfg, 'units', String(input.unit))) throw ApiError.badRequest('Choose a business unit from the list'); out.unit = String(input.unit); }
  if (input.path !== undefined) out.path = oneOf(input.path, DEAL_PATHS, 'Sales path');
  if (input.contactId !== undefined) { out.contactId = optId(input.contactId, 'contact'); if (out.contactId && !(await CrmContact.exists({ _id: out.contactId, accountId }))) throw ApiError.badRequest('That contact belongs to another client'); }
  if (input.teamIds !== undefined) { if (!Array.isArray(input.teamIds) || input.teamIds.length > 10) throw ApiError.badRequest('At most 10 people in the team'); out.teamIds = (await Promise.all([...new Set(input.teamIds.map(String))].map(ownerOrNull))).filter(Boolean); }
  if (input.oneTimeValue !== undefined) out.oneTimeValue = round2(num(input.oneTimeValue === '' ? 0 : input.oneTimeValue, 'One-time charges'));
  if (input.monthlyCost !== undefined) { need(ctx, 'see or change our costs', PERMISSIONS.CRM_MARGIN); out.monthlyCost = input.monthlyCost === '' || input.monthlyCost === null ? null : round2(num(input.monthlyCost, 'Monthly cost')); }
  if (input.probability !== undefined) out.probability = input.probability === '' || input.probability === null ? null : num(input.probability, 'Chance', 0, 100);
  if (input.kind !== undefined) out.kind = oneOf(input.kind, DEAL_KINDS, 'Kind');
  if (input.expectedCloseDate !== undefined) out.expectedCloseDate = date(input.expectedCloseDate, 'Close date');
  if (input.nextStepAt !== undefined) out.nextStepAt = date(input.nextStepAt, 'Next step date');
  if (input.ownerId !== undefined) out.ownerId = await ownerOrNull(input.ownerId);
  if (input.contractMonths !== undefined && input.contractMonths !== '' && input.contractMonths !== null) { out.contractMonths = num(input.contractMonths, 'Contract months', 1, 120); out.monthsAssumed = false; }
  else if (!current) { out.contractMonths = cfg.value.defaultMonths; out.monthsAssumed = true; }
  if (input.needs !== undefined) out.needs = await priceNeeds(input.needs);
  if (input.custom !== undefined) out.custom = await customFields('deal', input.custom, current?.custom);
  const needs = out.needs ?? current?.needs ?? [];
  if (needs.length) out.monthlyValue = needsTotal(needs);
  else if (input.monthlyValue !== undefined) out.monthlyValue = round2(num(input.monthlyValue, 'Monthly value'));
  out.value = dealValue(out.monthlyValue ?? current?.monthlyValue ?? 0, out.contractMonths ?? current?.contractMonths ?? cfg.value.defaultMonths, out.oneTimeValue ?? current?.oneTimeValue ?? 0, cfg.value.includeOneTime);
  return out;
}
async function nextCode() {
  await getSettings();
  const s = await CrmSettings.findOneAndUpdate({ key: 'main' }, { $inc: { dealSeq: 1 } }, { new: true });
  return `D-${String(s!.dealSeq).padStart(4, '0')}`;
}
export async function createDeal(input: Record<string, unknown>, ctx: Ctx, extra: Partial<ICrmDeal> = {}) {
  const account = await liveAccount(input.accountId);
  const pipeline = await getPipeline(input.pipelineId);
  if (account.status === 'DO_NOT_CONTACT' && !isSystem(ctx)) throw ApiError.badRequest(`${account.name} is marked "do not contact". Change the client's status first.`);
  const data = await dealData(input, ctx, account._id);
  if (!input.kind && account.status === 'FORMER') data.kind = 'WINBACK';
  const stage = input.stage ? stageOf(pipeline, input.stage).key : pipeline.stages[0].key;
  // Whoever adds a deal owns it, unless they chose somebody else.
  if (data.ownerId === undefined) data.ownerId = ctx.userId && !isSystem(ctx) && has(ctx, PERMISSIONS.CRM_DEAL) ? oid(ctx.userId) : account.ownerId ?? null;
  const now = new Date();
  const deal = await CrmDeal.create({
    ...data, title: data.title || account.name, accountId: account._id, pipelineId: pipeline._id, stage, stageEnteredAt: now, code: await nextCode(),
    source: data.source || account.source, siteAddress: data.siteAddress ?? '', stageHistory: [{ stage, at: now, by: ctx.userId || null }], ...extra,
  });
  audit(ctx, 'CRM_DEAL_CREATE', 'CrmDeal', deal._id, { code: deal.code, title: deal.title, value: deal.value });
  await fire('DEAL_CREATED', deal);
  return deal;
}
export function stageOf(p: ICrmPipeline, key: unknown): ICrmStage {
  const s = p.stages.find((x) => x.key === key);
  if (!s) throw ApiError.badRequest('That stage does not exist in this pipeline');
  return s;
}
export async function updateDeal(id: unknown, input: Record<string, unknown>, ctx: Ctx) {
  const d = await liveDeal(id);
  assertChange(d, ctx);
  if (d.status !== 'OPEN' && ['needs', 'monthlyValue', 'contractMonths', 'oneTimeValue'].some((k) => input[k] !== undefined)) throw ApiError.badRequest('Reopen the deal before changing its value');
  if (input.title !== undefined && !str(input.title)) throw ApiError.badRequest('Title is required');
  // Taking a deal nobody owns is fine; taking or giving away somebody's deal is a manager's decision.
  if (input.ownerId !== undefined && d.ownerId && String(input.ownerId || '') !== String(d.ownerId) && !isSystem(ctx)) need(ctx, 'give a deal to somebody else', PERMISSIONS.CRM_ASSIGN);
  const data = await dealData(input, ctx, d.accountId, d);
  if (data.path && data.path !== d.path) {
    const stage = (await getPipeline(d.pipelineId)).stages.find((s) => s.key === d.stage);
    if (stage?.track && stage.track !== 'ALL' && stage.track !== data.path) throw ApiError.badRequest(`Move the deal out of "${stage.name.en}" before changing how it is sold`);
  }
  const old = Object.fromEntries(Object.keys(data).map((k) => [k, d.get(k)]));
  d.set(data); if (data.custom) d.markModified('custom');
  await d.save();
  audit(ctx, 'CRM_DEAL_UPDATE', 'CrmDeal', d._id, data, old);
  return d;
}

async function assertStageRequirements(d: ICrmDeal, stage: ICrmStage) {
  const missing: string[] = [];
  for (const r of stage.requires) {
    if (r === 'amount' && !(d.monthlyValue > 0)) missing.push('the monthly value');
    if (r === 'nextStep' && !d.nextStep) missing.push('a next step');
    if (r === 'closeDate' && !d.expectedCloseDate) missing.push('an expected close date');
    if (r === 'proforma' && !d.proformaIds.length) missing.push('a proforma');
    if (r === 'survey' && !(await CrmSurvey.exists({ dealId: d._id, status: 'COMPLETED' }))) missing.push('a finished site survey');
    if (r === 'tender' && !(await CrmTender.exists({ dealId: d._id, archivedAt: null }))) missing.push('the tender it is for');
    if (r === 'decisionMaker' && !(await CrmContact.exists({ accountId: d.accountId, role: 'DECISION_MAKER', archivedAt: null }))) missing.push('the decision maker');
  }
  if (missing.length) throw ApiError.badRequest(`Before "${stage.name.en}", add ${missing.join(' and ')}`);
}
/** `fromStage` is what the user saw; if someone else moved the deal meanwhile, nothing is overwritten. */
export async function moveDeal(id: unknown, toStage: unknown, fromStage: unknown, ctx: Ctx, opts: { force?: boolean; reason?: unknown; until?: unknown } = {}) {
  const d = await liveDeal(id);
  assertChange(d, ctx);
  if (d.status !== 'OPEN') throw ApiError.badRequest('This deal is closed. Reopen it first.');
  if (fromStage && d.stage !== fromStage) throw ApiError.conflict('Someone else just moved this deal. The board has been refreshed.');
  const p = await getPipeline(d.pipelineId);
  const stage = stageOf(p, toStage);
  if (stage.key === d.stage) return d;
  if (stage.track && stage.track !== 'ALL' && stage.track !== (d.path || 'DIRECT')) throw ApiError.badRequest(stage.track === 'TENDER' ? `"${stage.name.en}" is for tenders. Change how this deal is sold to "Tender" first.` : `"${stage.name.en}" is for direct sales. This deal is a tender.`);
  if (!opts.force) await assertStageRequirements(d, stage);
  const now = new Date(); const why = str(opts.reason, 300);
  if (stage.hold && !why && !opts.force) throw ApiError.badRequest('Write why this deal is put on hold');
  const hold = stage.hold ? { reason: why, until: date(opts.until, 'Date to look again'), from: d.stage, at: now } : null;
  const moved = await CrmDeal.findOneAndUpdate({ _id: d._id, stage: d.stage, status: 'OPEN' }, { $set: { stage: stage.key, stageEnteredAt: now, hold }, $push: { stageHistory: { stage: stage.key, at: now, by: ctx.userId || null } } }, { new: true });
  if (!moved) throw ApiError.conflict('Someone else just moved this deal. The board has been refreshed.');
  const from = p.stages.find((s) => s.key === d.stage)?.name.en ?? d.stage;
  await system(d.accountId, d._id, `${from} → ${stage.name.en}`, ctx.by || 'USER', ctx, hold?.reason ?? '');
  audit(ctx, 'CRM_DEAL_STAGE', 'CrmDeal', d._id, { stage: stage.key }, { stage: d.stage });
  await fire('STAGE_CHANGED', moved);
  return moved;
}
/** Monthly and one-time amounts of a proforma in birr, before VAT and after its discount: the same meaning as on a deal. */
export const offerAmounts = (p: any) => { const rate = p.exchangeRate || 1; return { monthly: round2(((p.subtotal || 0) - (p.discountAmount || 0)) * rate), oneTime: round2((p.oneTimeSubtotal || 0) * rate) }; };
/** What still stands between this deal and "won". Shown before the button is pressed, and checked again on the server. */
export async function closingCheck(d: ICrmDeal) {
  const cfg = await getConfig();
  const [account, accepted, tender, contract] = await Promise.all([
    CrmAccount.findById(d.accountId).lean(), Proforma.find({ _id: { $in: d.proformaIds }, status: { $in: [ProformaStatus.ACCEPTED, ProformaStatus.CONVERTED] } }).sort({ updatedAt: -1 }).lean(),
    CrmTender.findOne({ dealId: d._id, archivedAt: null }).select('status code outcome').lean(), CrmContract.findOne({ dealId: d._id, live: true }).select('status number').lean(),
  ]);
  const offer = accepted.length === 1 ? accepted[0] : null; const amount = offer ? offerAmounts(offer) : { monthly: d.monthlyValue, oneTime: d.oneTimeValue };
  const byTender = tender?.status === 'WON';
  const rows: { key: string; ok: boolean; always?: boolean; text: { en: string; am: string } }[] = [
    { key: 'client', always: true, ok: !!account && !account.archivedAt && account.status !== 'DO_NOT_CONTACT', text: bi('A client we may do business with', 'ልንሰራ የምንችለው ደንበኛ') },
    { key: 'price', always: true, ok: amount.monthly > 0 || amount.oneTime > 0, text: bi('A price', 'ዋጋ') },
    ...(cfg.closing.offer ? [{ key: 'offer', ok: accepted.length > 0 || byTender, text: d.path === 'TENDER' ? bi('A tender we won', 'ያሸነፍነው ጨረታ') : bi('A proforma the client accepted', 'ደንበኛው የተቀበለው ፕሮፎርማ') }] : []),
    ...(cfg.closing.duration ? [{ key: 'duration', ok: !d.monthsAssumed || !!(offer as any)?.contractMonths, text: bi('A confirmed length of the agreement', 'የተረጋገጠ የውል ርዝመት') }] : []),
    ...(cfg.closing.contract ? [{ key: 'contract', ok: contract?.status === 'ACTIVE', text: bi('A signed agreement', 'የተፈረመ ውል') }] : []),
  ];
  return { ready: rows.every((r) => r.ok), rows, basis: (accepted.length ? 'PROFORMA' : byTender ? 'TENDER' : '') as ICrmClosing['basis'], offer, tenderId: byTender ? tender!._id : null, account };
}
export async function closeDeal(id: unknown, outcome: 'WON' | 'LOST', input: Record<string, unknown>, ctx: Ctx) {
  const d = await liveDeal(id);
  assertChange(d, ctx);
  if (d.status !== 'OPEN') throw ApiError.badRequest('This deal is already closed');
  const reason = str(input.reason, 120); const note = str(input.note, 1000); const now = new Date(); const cfg = await getConfig();
  const set: Record<string, any> = { status: outcome, closedAt: now, lostReason: '', lostNote: '', winReason: '', hold: null, ...(input.competitor !== undefined ? { competitor: str(input.competitor, 160) } : {}) };
  let closing: ICrmClosing;
  if (outcome === 'LOST') {
    if (!reason) throw ApiError.badRequest('Choose why the deal was lost');
    if (!cfg.lists.lostReasons.some((x) => x.key === reason)) throw ApiError.badRequest('Choose a reason from the list');
    set.lostReason = reason; set.lostNote = note;
    closing = { at: now, by: ctx.userId ? oid(ctx.userId) : null, why: note, basis: '', exception: '', missing: [], accountStatusBefore: '' };
  } else {
    if (reason && !cfg.lists.winReasons.some((x) => x.key === reason)) throw ApiError.badRequest('Choose a reason from the list');
    const check = await closingCheck(d); const missing = check.rows.filter((r) => !r.ok); const exception = str(input.exception, 500);
    const names = missing.map((r) => r.text.en.charAt(0).toLowerCase() + r.text.en.slice(1)).join(', ');
    if (missing.some((r) => r.always)) throw ApiError.badRequest(`Before this deal can be won it needs: ${names}`);
    if (missing.length) {
      if (!exception) throw ApiError.badRequest(`Before this deal can be won it needs: ${names}`);
      if (!isSystem(ctx)) need(ctx, 'win a deal without everything it needs', PERMISSIONS.CRM_ASSIGN);
      if (exception.length < 10) throw ApiError.badRequest('Write why this exception is allowed');
    }
    // The accepted offer is the price that was agreed, so the deal takes it over.
    if (check.offer) {
      const a = offerAmounts(check.offer); const months = (check.offer as any).contractMonths || d.contractMonths;
      Object.assign(set, { monthlyValue: a.monthly, oneTimeValue: a.oneTime, contractMonths: months, monthsAssumed: d.monthsAssumed && !(check.offer as any).contractMonths, value: dealValue(a.monthly, months, a.oneTime, cfg.value.includeOneTime) });
    }
    set.winReason = reason;
    closing = { at: now, by: ctx.userId ? oid(ctx.userId) : null, why: note, basis: missing.some((r) => r.key === 'offer') ? 'EXCEPTION' : check.basis, proformaId: (check.offer?._id as any) ?? null, tenderId: (check.tenderId as any) ?? null, exception: missing.length ? exception : '', missing: missing.map((r) => r.key), accountStatusBefore: check.account!.status };
  }
  const closed = await CrmDeal.findOneAndUpdate({ _id: d._id, status: 'OPEN' }, { $set: { ...set, closing } }, { new: true });
  if (!closed) throw ApiError.badRequest('This deal is already closed');
  if (outcome === 'WON') await CrmAccount.updateOne({ _id: d.accountId }, { status: 'CUSTOMER' });
  await CrmAgentAction.updateMany({ dealId: d._id, status: 'PROPOSED' }, { status: 'EXPIRED' });
  await system(d.accountId, d._id, outcome === 'WON' ? 'Deal won' : `Deal lost: ${reason}`, ctx.by || 'USER', ctx, [note, closing.exception && `Exception: ${closing.exception}`].filter(Boolean).join('\n'));
  audit(ctx, `CRM_DEAL_${outcome}`, 'CrmDeal', d._id, { status: outcome, reason, closing, value: closed.value }, { status: 'OPEN', value: d.value });
  await fire(outcome === 'WON' ? 'DEAL_WON' : 'DEAL_LOST', closed);
  return closed;
}
export async function reopenDeal(id: unknown, input: Record<string, unknown>, ctx: Ctx) {
  const d = await liveDeal(id);
  assertChange(d, ctx);
  if (d.status === 'OPEN') return d;
  const why = str(input.why, 500); if (!why) throw ApiError.badRequest('Write why this deal is opened again');
  if (d.handoff && d.handoff.state !== 'RETURNED') throw ApiError.badRequest('Operations already has this deal, so it stays won. Ask them to send it back first.');
  const contract = await CrmContract.findOne({ dealId: d._id, live: true, status: { $in: ['ACTIVE', 'PENDING_SIGNATURE', 'RENEWED'] } }).select('number').lean();
  if (contract) throw ApiError.badRequest(`Agreement ${contract.number} was made from this deal. End that agreement first.`);
  const was = d.status; const before = d.closing?.accountStatusBefore;
  const back = await CrmDeal.findOneAndUpdate({ _id: d._id, status: was }, { $set: { status: 'OPEN', closedAt: null, lostReason: '', lostNote: '', winReason: '', closing: null, stageEnteredAt: new Date() }, $push: { reopened: { at: new Date(), by: ctx.userId || null, why } } }, { new: true });
  if (!back) throw ApiError.conflict('Someone else just changed this deal. Refresh the page.');
  // The client becomes what they were before, unless another won deal or agreement makes them a client anyway.
  if (was === 'WON' && before && before !== 'CUSTOMER' && !(await CrmDeal.exists({ accountId: d.accountId, status: 'WON', archivedAt: null, _id: { $ne: d._id } })) && !(await CrmContract.exists({ accountId: d.accountId, status: 'ACTIVE' }))) {
    await CrmAccount.updateOne({ _id: d.accountId, status: 'CUSTOMER' }, { status: before });
  }
  await system(d.accountId, d._id, 'Deal opened again', 'USER', ctx, why);
  audit(ctx, 'CRM_DEAL_REOPEN', 'CrmDeal', d._id, { status: 'OPEN', why }, { status: was, closing: d.closing });
  return back;
}
export async function archiveDeal(id: unknown, ctx: Ctx) {
  const d = await liveDeal(id);
  if (d.handoff && d.handoff.state !== 'RETURNED') throw ApiError.badRequest('Operations already has this deal, so it cannot be archived');
  if (await CrmContract.exists({ dealId: d._id, live: true, status: { $ne: 'DRAFT' } })) throw ApiError.badRequest('An agreement was made from this deal, so it cannot be archived');
  d.archivedAt = new Date(); await d.save();
  await CrmAgentAction.updateMany({ dealId: d._id, status: 'PROPOSED' }, { status: 'EXPIRED' });
  audit(ctx, 'CRM_DEAL_ARCHIVE', 'CrmDeal', d._id);
}

// ── Scoring a list of deals in one pass ────────────────────────────────────
export async function history(): Promise<History> {
  const closed = await CrmDeal.find({ status: { $in: ['WON', 'LOST'] }, archivedAt: null }).select('status source accountId stageHistory.stage').lean();
  if (!closed.length) return EMPTY_HISTORY;
  const industries = new Map((await CrmAccount.find({ _id: { $in: closed.map((d) => d.accountId) } }).select('industry').lean()).map((a) => [String(a._id), a.industry]));
  const h: History = { reached: {}, bySource: {}, byIndustry: {}, closed: 0, won: 0 };
  const count = (row: Record<string, { closed: number; won: number }>, key: string | undefined, won: boolean) => { if (!key) return; row[key] ??= { closed: 0, won: 0 }; row[key].closed++; if (won) row[key].won++; };
  for (const d of closed) {
    const won = d.status === 'WON';
    h.closed++; if (won) h.won++;
    for (const s of new Set((d.stageHistory || []).map((x) => x.stage))) count(h.reached, s, won);
    count(h.bySource, d.source, won); count(h.byIndustry, industries.get(String(d.accountId)), won);
  }
  return h;
}
export type Scored = Record<string, any> & { _id: Types.ObjectId; value: number; chance: number; atRisk: boolean; held: boolean };

export async function scoreDeals(filter: Record<string, unknown>, now = new Date()): Promise<Scored[]> {
  const deals = await CrmDeal.find({ archivedAt: null, ...filter }).sort({ updatedAt: -1 }).limit(2000).lean();
  if (!deals.length) return [];
  const accountIds = [...new Set(deals.map((d) => String(d.accountId)))];
  const [accounts, contacts, proformas, pipelines, h, users] = await Promise.all([
    CrmAccount.find({ _id: { $in: accountIds } }).select('-notes -custom').lean(),
    CrmContact.find({ accountId: { $in: accountIds }, archivedAt: null }).select('accountId role').lean(),
    Proforma.find({ _id: { $in: deals.flatMap((d) => d.proformaIds || []) } }).select('number status validityDate subtotal grandTotal discountAmount oneTimeSubtotal exchangeRate currency contractMonths revision issuedAt followUpAt').lean(),
    CrmPipeline.find().lean(), history(), User.find().select('firstName lastName').lean(),
  ]);
  const byId = <T extends { _id: any }>(rows: T[]) => new Map(rows.map((r) => [String(r._id), r]));
  const [accountMap, proformaMap, pipelineMap, userMap] = [byId(accounts as any[]), byId(proformas as any[]), byId(pipelines as any[]), byId(users as any[])];
  const roles = new Map<string, string[]>();
  for (const c of contacts) roles.set(String(c.accountId), [...(roles.get(String(c.accountId)) || []), c.role]);

  return deals.map((d) => {
    const account = accountMap.get(String(d.accountId));
    const pipeline = pipelineMap.get(String(d.pipelineId));
    const stageIndex = Math.max(0, pipeline?.stages.findIndex((s: ICrmStage) => s.key === d.stage) ?? 0);
    const stage: ICrmStage = pipeline?.stages[stageIndex] ?? DEFAULT_STAGES[0];
    const docs = (d.proformaIds || []).map((p) => proformaMap.get(String(p))).filter(Boolean) as any[];
    const latest = docs.filter((p) => ![ProformaStatus.CANCELLED, ProformaStatus.WITHDRAWN].includes(p.status)).pop();
    const expired = latest?.status === ProformaStatus.EXPIRED || (latest?.status === ProformaStatus.ISSUED && daysBetween(new Date(latest.validityDate), now) >= 1);
    const offer = latest && [ProformaStatus.DRAFT, ProformaStatus.REVIEW, ProformaStatus.APPROVED].includes(latest.status) ? 'DRAFT' : latest?.status === ProformaStatus.CONVERTED ? 'ACCEPTED' : latest?.status === ProformaStatus.REJECTED ? 'EXPIRED' : latest?.status;
    const people = roles.get(String(d.accountId)) || [];
    const facts: DealFacts = {
      stageIndex, daysInStage: Math.max(0, daysBetween(new Date(d.stageEnteredAt), now)), ageDays: Math.max(0, daysBetween(new Date(d.createdAt), now)),
      daysSinceContact: d.lastActivityAt ? Math.max(0, daysBetween(new Date(d.lastActivityAt), now)) : null,
      nextStep: !d.nextStep ? 'NONE' : d.nextStepAt && daysBetween(new Date(d.nextStepAt), now) >= 1 ? 'OVERDUE' : 'PLANNED',
      closeDate: !d.expectedCloseDate ? 'NONE' : daysBetween(new Date(d.expectedCloseDate), now) >= 1 ? 'PAST' : 'FUTURE',
      daysToClose: d.expectedCloseDate ? daysBetween(now, new Date(d.expectedCloseDate)) : null,
      contacts: people.length, roles: people, value: d.value, competitor: d.competitor, source: d.source, industry: account?.industry || '',
      proforma: !latest ? 'NONE' : expired ? 'EXPIRED' : offer,
    };
    const open = d.status === 'OPEN'; const held = open && !!stage.hold;
    // A paused deal is not judged on being quiet, only on the day somebody promised to look again.
    const waiting = held && !(d.hold?.until && new Date(d.hold.until) <= now);
    const calculated = open ? winChance(stage, facts, h) : { chance: d.status === 'WON' ? 100 : 0, base: 0, factors: [] };
    const byHand = open && typeof d.probability === 'number';
    const score = byHand ? { ...calculated, calculated: calculated.chance, chance: d.probability! } : calculated;
    const risks = open && !waiting ? dealRisks(stage, facts) : [];
    const owner = d.ownerId ? userMap.get(String(d.ownerId)) : null;
    return { ...d, account: account ? { _id: account._id, name: account.name, nameAm: account.nameAm, status: account.status, orgType: account.orgType, industry: account.industry, language: account.language,
 proformaCompanyId: account.proformaCompanyId, companyId: account.companyId } : null,
      ownerName: owner ? `${owner.firstName} ${owner.lastName}`.trim() : '', teamNames: (d.teamIds ?? []).map((t) => { const u = userMap.get(String(t)); return u ? `${u.firstName} ${u.lastName}`.trim() : ''; }).filter(Boolean),
      stageName: stage.name, stageColor: stage.color, facts, ...score, byHand, held, risks, atRisk: open && isAtRisk(risks), proformas: docs } as Scored;
  });
}
