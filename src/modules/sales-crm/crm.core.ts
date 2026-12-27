import { Types } from 'mongoose';
import {
  CrmAccount, CrmActivity, CrmAgentAction, CrmContact, CrmDeal, CrmPipeline, CrmSettings, ICrmAccount, ICrmDeal, ICrmNeed, ICrmPipeline, ICrmSettings, ICrmStage,
  ACCOUNT_STATUSES, ACTIVITY_TYPES, CONTACT_ROLES, DEAL_KINDS,
} from '../../models/Crm';
import { Proforma, ProformaStatus } from '../../models/Proforma';
import { ServiceRole, RoleCategory } from '../../models/ServiceRole';
import { User } from '../../models/User';
import { ApiError } from '../../common/ApiError';
import { AuditService } from '../../core/audit/AuditService';
import { computeEffectivePermissions } from '../../middleware/rbac';
import { PERMISSIONS } from '../../types';
import { DealFacts, EMPTY_HISTORY, History, bi, daysBetween, dealRisks, isAtRisk, nameKey, phoneKey, round2, winChance } from './crm.engine';
import { fire } from './crm.automation';

export interface Ctx { userId?: string; permissions: string[]; ip?: string; ua?: string; by?: string }
export const has = (ctx: Ctx, ...perms: string[]) => perms.some((p) => ctx.permissions.includes(p));
export const need = (ctx: Ctx, what: string, ...perms: string[]) => { if (!has(ctx, ...perms)) throw ApiError.forbidden(`You do not have permission to ${what}`); };
export const CONTACT_TYPES = ['CALL', 'EMAIL', 'MEETING', 'SITE_VISIT', 'MESSAGE'];

export function oid(value: unknown, label = 'id'): Types.ObjectId {
  const s = String((value as any)?._id ?? value ?? '');
  if (!/^[a-f\d]{24}$/i.test(s)) throw ApiError.badRequest(`Invalid ${label}`);
  return new Types.ObjectId(s);
}
const optId = (v: unknown, label: string) => (v ? oid(v, label) : null);
const str = (v: unknown, max = 300) => {
  if (v === undefined || v === null) return '';
  if (typeof v === 'object') throw ApiError.badRequest('Text expected');
  const s = String(v).trim();
  if (s.length > max) throw ApiError.badRequest(`Text is too long (at most ${max} characters)`);
  return s;
};
const num = (v: unknown, label: string, min = 0, max = 1e12) => {
  const n = Number(v);
  if (v === '' || v === null || !Number.isFinite(n) || n < min || n > max) throw ApiError.badRequest(`${label} must be a number between ${min} and ${max}`);
  return n;
};
const date = (v: unknown, label: string) => {
  if (v === null || v === undefined || v === '') return null;
  const d = new Date(String(v));
  if (Number.isNaN(d.getTime()) || d.getFullYear() < 2000 || d.getFullYear() > 2100) throw ApiError.badRequest(`${label} must be a valid date`);
  return d;
};
const oneOf = <T extends string>(v: unknown, all: readonly T[], label: string): T => {
  if (!all.includes(v as T)) throw ApiError.badRequest(`${label} must be one of: ${all.join(', ')}`);
  return v as T;
};
export const rx = (s: unknown) => new RegExp(String(s ?? '').slice(0, 100).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');

export function audit(ctx: Ctx, action: string, entity: string, id: unknown, newValues?: Record<string, unknown>, oldValues?: Record<string, unknown>) {
  if (ctx.userId) void AuditService.log({ userId: ctx.userId, action, entity, entityId: /^[a-f\d]{24}$/i.test(String(id)) ? String(id) : undefined, newValues, oldValues, ipAddress: ctx.ip, userAgent: ctx.ua });
}

// ── Settings, pipeline, owners ─────────────────────────────────────────────
export async function getSettings(): Promise<ICrmSettings> {
  const found = await CrmSettings.findOne({ key: 'main' });
  return found ?? (await CrmSettings.findOneAndUpdate({ key: 'main' }, { $setOnInsert: { key: 'main' } }, { new: true, upsert: true, setDefaultsOnInsert: true }))!;
}

const DEFAULT_STAGES: ICrmStage[] = [
  { key: 'new', name: bi('New lead', 'አዲስ ጥያቄ'), probability: 10, slaDays: 3, color: '#64748b', requires: [] },
  { key: 'qualified', name: bi('Qualified', 'የተረጋገጠ'), probability: 25, slaDays: 7, color: '#0ea5e9', requires: [] },
  { key: 'survey', name: bi('Site survey', 'የቦታ ጥናት'), probability: 40, slaDays: 10, color: '#6366f1', requires: [] },
  { key: 'proposal', name: bi('Proforma sent', 'ፕሮፎርማ ተልኳል'), probability: 55, slaDays: 15, color: '#f59e0b', requires: ['amount'] },
  { key: 'negotiation', name: bi('Negotiation', 'ድርድር'), probability: 75, slaDays: 14, color: '#10b981', requires: ['amount'] },
];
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
async function ownerOrNull(v: unknown) {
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
export async function findDuplicates(a: { name?: string; phone?: string; email?: string; tin?: string }, exceptId?: unknown) {
  const or: Record<string, unknown>[] = [];
  const nk = nameKey(a.name || ''); const pk = phoneKey(a.phone || '');
  if (nk) or.push({ nameKey: nk });
  if (pk) or.push({ phoneKey: pk });
  if (a.email) or.push({ email: a.email.toLowerCase() });
  if (a.tin) or.push({ tin: a.tin.toUpperCase() });
  if (!or.length) return [];
  return CrmAccount.find({ archivedAt: null, ...(exceptId ? { _id: { $ne: oid(exceptId) } } : {}), $or: or }).limit(5);
}

async function accountData(input: Record<string, unknown>, current?: ICrmAccount) {
  const out: Record<string, unknown> = {};
  for (const [k, max] of Object.entries({ name: 200, nameAm: 200, industry: 120, city: 120, address: 400, phone: 40, email: 200, website: 200, tin: 40, source: 80 })) {
    if (input[k] !== undefined) out[k] = str(input[k], max);
  }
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

export async function createAccount(input: Record<string, unknown>, ctx: Ctx) {
  const data = await accountData(input);
  if (input.allowDuplicate !== true) {
    const dup = (await findDuplicates(data as any))[0];
    if (dup) throw ApiError.conflict(`This looks like ${dup.name}, which is already in the CRM`);
  }
  if (data.ownerId === undefined && ctx.userId && has(ctx, PERMISSIONS.CRM_WRITE)) data.ownerId = oid(ctx.userId);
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
  const old = Object.fromEntries(Object.keys(data).map((k) => [k, a.get(k)]));
  a.set(data); if (data.custom) a.markModified('custom');
  await a.save();
  audit(ctx, 'CRM_ACCOUNT_UPDATE', 'CrmAccount', a._id, data, old);
  return a;
}
export async function archiveAccount(id: unknown, ctx: Ctx) {
  const a = await liveAccount(id);
  if (await CrmDeal.exists({ accountId: a._id, status: 'OPEN', archivedAt: null })) throw ApiError.badRequest('This client has open deals. Close them first.');
  a.archivedAt = new Date(); await a.save();
  await CrmAgentAction.updateMany({ accountId: a._id, status: 'PROPOSED' }, { status: 'EXPIRED' });
  audit(ctx, 'CRM_ACCOUNT_ARCHIVE', 'CrmAccount', a._id);
}

/** Moves everything from `fromId` to `intoId`. The old record is archived, never deleted. */
export async function mergeAccounts(intoId: unknown, fromId: unknown, ctx: Ctx) {
  need(ctx, 'merge clients', PERMISSIONS.CRM_ARCHIVE);
  const [into, from] = [await liveAccount(intoId), await liveAccount(fromId)];
  if (String(into._id) === String(from._id)) throw ApiError.badRequest('Choose two different clients');
  for (const link of ['proformaCompanyId', 'companyId'] as const) {
    if (into[link] && from[link] && String(into[link]) !== String(from[link])) throw ApiError.conflict('Both clients are linked to different ERP records, so they cannot be merged');
  }
  const fill = ['nameAm', 'industry', 'city', 'address', 'phone', 'phoneKey', 'email', 'website', 'tin', 'source', 'ownerId', 'proformaCompanyId', 'companyId'] as const;
  const before = into.toObject();
  // Archive first: the ERP link is unique among live accounts.
  from.archivedAt = new Date(); from.mergedInto = into._id as Types.ObjectId; await from.save();
  for (const k of fill) if (!into[k] && from[k]) into.set(k, from[k]);
  if (from.status === 'CUSTOMER') into.status = 'CUSTOMER';
  into.tags = [...new Set([...into.tags, ...from.tags])];
  if (from.lastActivityAt && (!into.lastActivityAt || from.lastActivityAt > into.lastActivityAt)) into.lastActivityAt = from.lastActivityAt;
  await into.save();
  await Promise.all([CrmContact, CrmDeal, CrmActivity].map((M: any) => M.updateMany({ accountId: from._id }, { accountId: into._id })));
  await CrmAgentAction.updateMany({ accountId: from._id, status: 'PROPOSED' }, { status: 'EXPIRED' });
  await system(into._id, null, `Merged with ${from.name}`, ctx.by || 'USER', ctx);
  audit(ctx, 'CRM_ACCOUNT_MERGE', 'CrmAccount', into._id, { merged: String(from._id) }, before as any);
  return into;
}

// ── Contacts ───────────────────────────────────────────────────────────────
export async function saveContact(id: unknown | null, input: Record<string, unknown>, ctx: Ctx) {
  const c = id ? await CrmContact.findOne({ _id: oid(id, 'contact'), archivedAt: null }) : new CrmContact({ accountId: (await liveAccount(input.accountId))._id });
  if (!c) throw ApiError.notFound('Contact not found');
  for (const [k, max] of Object.entries({ name: 160, position: 160, phone: 40, email: 200, notes: 2000 })) if (input[k] !== undefined) c.set(k, str(input[k], max));
  if (!c.name) throw ApiError.badRequest('Name is required');
  if (c.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(c.email)) throw ApiError.badRequest('Email is not valid');
  if (input.role !== undefined) c.role = oneOf(input.role, CONTACT_ROLES, 'Role');
  if (input.doNotContact !== undefined) c.doNotContact = input.doNotContact === true;
  c.phoneKey = phoneKey(c.phone);
  await c.save();
  audit(ctx, id ? 'CRM_CONTACT_UPDATE' : 'CRM_CONTACT_CREATE', 'CrmContact', c._id, { name: c.name, role: c.role });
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
export async function addActivity(input: Record<string, unknown>, ctx: Ctx) {
  const deal = input.dealId ? await liveDeal(input.dealId) : null;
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
    createdBy: ctx.userId || null, by: ctx.by || 'USER',
  });
  if (CONTACT_TYPES.includes(type)) await touch(account._id, deal?._id, at);
  if (deal && (input.nextStep !== undefined || input.nextStepAt !== undefined)) {
    await updateDeal(deal._id, { nextStep: input.nextStep ?? deal.nextStep, nextStepAt: input.nextStepAt ?? null }, ctx);
  }
  return a;
}
export async function updateActivity(id: unknown, input: Record<string, unknown>, ctx: Ctx) {
  const a = await CrmActivity.findById(oid(id, 'activity'));
  if (!a) throw ApiError.notFound('Activity not found');
  if (a.type === 'SYSTEM') throw ApiError.badRequest('System entries cannot be changed');
  if (input.done !== undefined) {
    if (a.type !== 'TASK') throw ApiError.badRequest('Only tasks can be completed');
    a.doneAt = input.done === true ? new Date() : null;
  }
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
  return a;
}
export async function deleteActivity(id: unknown, ctx: Ctx) {
  const a = await CrmActivity.findById(oid(id, 'activity'));
  if (!a) throw ApiError.notFound('Activity not found');
  if (a.type === 'SYSTEM') throw ApiError.badRequest('System entries cannot be deleted');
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
async function priceNeeds(raw: unknown): Promise<ICrmNeed[]> {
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
const needsTotal = (needs: ICrmNeed[]) => round2(needs.reduce((s, n) => s + round2(n.headcount * n.monthlyRate), 0));

async function dealData(input: Record<string, unknown>, current?: ICrmDeal) {
  const out: Record<string, any> = {};
  for (const [k, max] of Object.entries({ title: 200, siteName: 200, siteAddress: 400, nextStep: 300, source: 80, competitor: 160 })) if (input[k] !== undefined) out[k] = str(input[k], max);
  if (input.kind !== undefined) out.kind = oneOf(input.kind, DEAL_KINDS, 'Kind');
  if (input.expectedCloseDate !== undefined) out.expectedCloseDate = date(input.expectedCloseDate, 'Close date');
  if (input.nextStepAt !== undefined) out.nextStepAt = date(input.nextStepAt, 'Next step date');
  if (input.ownerId !== undefined) out.ownerId = await ownerOrNull(input.ownerId);
  if (input.contractMonths !== undefined) out.contractMonths = num(input.contractMonths, 'Contract months', 1, 120);
  if (input.needs !== undefined) out.needs = await priceNeeds(input.needs);
  if (input.custom !== undefined) out.custom = await customFields('deal', input.custom, current?.custom);
  const needs = out.needs ?? current?.needs ?? [];
  if (needs.length) out.monthlyValue = needsTotal(needs);
  else if (input.monthlyValue !== undefined) out.monthlyValue = round2(num(input.monthlyValue, 'Monthly value'));
  const monthly = out.monthlyValue ?? current?.monthlyValue ?? 0;
  out.value = round2(monthly * (out.contractMonths ?? current?.contractMonths ?? 12));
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
  const data = await dealData(input);
  const stage = input.stage ? stageOf(pipeline, input.stage).key : pipeline.stages[0].key;
  if (data.ownerId === undefined) data.ownerId = account.ownerId ?? (ctx.userId && has(ctx, PERMISSIONS.CRM_WRITE) ? oid(ctx.userId) : null);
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
  if (d.status !== 'OPEN' && ['needs', 'monthlyValue', 'contractMonths'].some((k) => input[k] !== undefined)) throw ApiError.badRequest('Reopen the deal before changing its value');
  if (input.title !== undefined && !str(input.title)) throw ApiError.badRequest('Title is required');
  const data = await dealData(input, d);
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
    if (r === 'decisionMaker' && !(await CrmContact.exists({ accountId: d.accountId, role: 'DECISION_MAKER', archivedAt: null }))) missing.push('the decision maker');
  }
  if (missing.length) throw ApiError.badRequest(`Before "${stage.name.en}", add ${missing.join(' and ')}`);
}
/** `fromStage` is what the user saw; if someone else moved the deal meanwhile, nothing is overwritten. */
export async function moveDeal(id: unknown, toStage: unknown, fromStage: unknown, ctx: Ctx, opts: { force?: boolean } = {}) {
  const d = await liveDeal(id);
  if (d.status !== 'OPEN') throw ApiError.badRequest('This deal is closed. Reopen it first.');
  if (fromStage && d.stage !== fromStage) throw ApiError.conflict('Someone else just moved this deal. The board has been refreshed.');
  const p = await getPipeline(d.pipelineId);
  const stage = stageOf(p, toStage);
  if (stage.key === d.stage) return d;
  if (!opts.force) await assertStageRequirements(d, stage);
  const now = new Date();
  const moved = await CrmDeal.findOneAndUpdate({ _id: d._id, stage: d.stage, status: 'OPEN' }, { $set: { stage: stage.key, stageEnteredAt: now }, $push: { stageHistory: { stage: stage.key, at: now, by: ctx.userId || null } } }, { new: true });
  if (!moved) throw ApiError.conflict('Someone else just moved this deal. The board has been refreshed.');
  const from = p.stages.find((s) => s.key === d.stage)?.name.en ?? d.stage;
  await system(d.accountId, d._id, `${from} → ${stage.name.en}`, ctx.by || 'USER', ctx);
  audit(ctx, 'CRM_DEAL_STAGE', 'CrmDeal', d._id, { stage: stage.key }, { stage: d.stage });
  await fire('STAGE_CHANGED', moved);
  return moved;
}
export async function closeDeal(id: unknown, outcome: 'WON' | 'LOST', input: Record<string, unknown>, ctx: Ctx) {
  const d = await liveDeal(id);
  const lostReason = str(input.reason, 120);
  if (outcome === 'LOST' && !lostReason) throw ApiError.badRequest('Choose why the deal was lost');
  if (outcome === 'WON' && !(d.monthlyValue > 0)) throw ApiError.badRequest('Add the monthly value before marking the deal as won');
  const closed = await CrmDeal.findOneAndUpdate({ _id: d._id, status: 'OPEN' }, { $set: {
    status: outcome, closedAt: new Date(), lostReason: outcome === 'LOST' ? lostReason : '', lostNote: outcome === 'LOST' ? str(input.note, 1000) : '',
    ...(input.competitor !== undefined ? { competitor: str(input.competitor, 160) } : {}),
  } }, { new: true });
  if (!closed) throw ApiError.badRequest('This deal is already closed');
  if (outcome === 'WON') await CrmAccount.updateOne({ _id: d.accountId }, { status: 'CUSTOMER' });
  await CrmAgentAction.updateMany({ dealId: d._id, status: 'PROPOSED' }, { status: 'EXPIRED' });
  await system(d.accountId, d._id, outcome === 'WON' ? 'Deal won' : `Deal lost: ${lostReason}`, ctx.by || 'USER', ctx);
  audit(ctx, `CRM_DEAL_${outcome}`, 'CrmDeal', d._id, { status: outcome, lostReason });
  await fire(outcome === 'WON' ? 'DEAL_WON' : 'DEAL_LOST', closed);
  return closed;
}
export async function reopenDeal(id: unknown, ctx: Ctx) {
  const d = await liveDeal(id);
  if (d.status === 'OPEN') return d;
  if (d.handoff) throw ApiError.badRequest('This deal was already handed to Operations, so it stays won');
  d.status = 'OPEN'; d.closedAt = null; d.lostReason = ''; d.lostNote = ''; d.stageEnteredAt = new Date();
  await d.save();
  await system(d.accountId, d._id, 'Deal reopened', 'USER', ctx);
  audit(ctx, 'CRM_DEAL_REOPEN', 'CrmDeal', d._id);
  return d;
}
export async function archiveDeal(id: unknown, ctx: Ctx) {
  const d = await liveDeal(id);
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
export type Scored = Record<string, any> & { _id: Types.ObjectId; value: number; chance: number; atRisk: boolean };

export async function scoreDeals(filter: Record<string, unknown>, now = new Date()): Promise<Scored[]> {
  const deals = await CrmDeal.find({ archivedAt: null, ...filter }).sort({ updatedAt: -1 }).limit(2000).lean();
  if (!deals.length) return [];
  const accountIds = [...new Set(deals.map((d) => String(d.accountId)))];
  const [accounts, contacts, proformas, pipelines, h, users] = await Promise.all([
    CrmAccount.find({ _id: { $in: accountIds } }).lean(),
    CrmContact.find({ accountId: { $in: accountIds }, archivedAt: null }).select('accountId role').lean(),
    Proforma.find({ _id: { $in: deals.flatMap((d) => d.proformaIds || []) } }).select('number status validityDate subtotal grandTotal').lean(),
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
    const latest = docs.filter((p) => p.status !== ProformaStatus.CANCELLED).pop();
    const expired = latest?.status === ProformaStatus.EXPIRED || (latest?.status === ProformaStatus.ISSUED && daysBetween(new Date(latest.validityDate), now) >= 1);
    const people = roles.get(String(d.accountId)) || [];
    const facts: DealFacts = {
      stageIndex, daysInStage: Math.max(0, daysBetween(new Date(d.stageEnteredAt), now)), ageDays: Math.max(0, daysBetween(new Date(d.createdAt), now)),
      daysSinceContact: d.lastActivityAt ? Math.max(0, daysBetween(new Date(d.lastActivityAt), now)) : null,
      nextStep: !d.nextStep ? 'NONE' : d.nextStepAt && daysBetween(new Date(d.nextStepAt), now) >= 1 ? 'OVERDUE' : 'PLANNED',
      closeDate: !d.expectedCloseDate ? 'NONE' : daysBetween(new Date(d.expectedCloseDate), now) >= 1 ? 'PAST' : 'FUTURE',
      daysToClose: d.expectedCloseDate ? daysBetween(now, new Date(d.expectedCloseDate)) : null,
      contacts: people.length, roles: people, value: d.value, competitor: d.competitor, source: d.source, industry: account?.industry || '',
      proforma: !latest ? 'NONE' : expired ? 'EXPIRED' : latest.status === ProformaStatus.CONVERTED ? 'ACCEPTED' : latest.status,
    };
    const open = d.status === 'OPEN';
    const score = open ? winChance(stage, facts, h) : { chance: d.status === 'WON' ? 100 : 0, base: 0, factors: [] };
    const risks = open ? dealRisks(stage, facts) : [];
    const owner = d.ownerId ? userMap.get(String(d.ownerId)) : null;
    return { ...d, account: account ? { _id: account._id, name: account.name, nameAm: account.nameAm, status: account.status, language: account.language, proformaCompanyId: account.proformaCompanyId, companyId: account.companyId } : null,
      ownerName: owner ? `${owner.firstName} ${owner.lastName}`.trim() : '', stageName: stage.name, stageColor: stage.color, facts, ...score, risks, atRisk: open && isAtRisk(risks), proformas: docs } as Scored;
  });
}
