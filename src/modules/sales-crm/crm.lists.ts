import { ACCOUNT_STATUSES, ACTIVITY_TYPES, CrmAccount, CrmActivity, CrmContact, CrmDeal } from '../../models/Crm';
import { CrmContract, CrmEmail, CrmIssue, CrmSurvey, CrmTender, ISSUE_STATUSES, ISSUE_TYPES } from '../../models/CrmSales';
import { User } from '../../models/User';
import { ApiError } from '../../common/ApiError';
import { DAY } from './crm.engine';
import { CONTACT_TYPES, Ctx, Scored, hiddenDeals, oid, rx, scoreDeals, visible, withoutCosts } from './crm.core';
import { getConfig } from './crm.config';
import { clientHealth } from './crm.erp';
import { contractFilter, contractState } from './crm.contracts';
import { issueVisible } from './crm.care';
import { surveyFilter } from './crm.surveys';
import { tenderFilter, tenderOut } from './crm.tenders';
import { daysUntil, range } from './crm.dates';

/**
 * THE TABLES. Searching, filtering, sorting and paging happen here on the server,
 * and an Excel file is the same list without pages, so both always agree.
 */
export type Q = (k: string) => string;
export interface Page<T = any> { rows: T[]; total: number; page: number; pages: number; size: number }
export const isId = (v: string) => /^[a-f\d]{24}$/i.test(v);
export { range };
/** Everything at once is only for Excel files, and even then not without a limit. */
export const ALL = 20_000;
const pager = (q: Q, all?: boolean) => { const size = all ? ALL : Math.min(100, Math.max(1, parseInt(q('limit'), 10) || 25)); const page = all ? 1 : Math.max(1, Math.min(10_000, parseInt(q('page'), 10) || 1)); return { size, page, skip: (page - 1) * size }; };
const sorter = (q: Q, allowed: Record<string, string>, usual: Record<string, 1 | -1>): Record<string, 1 | -1> => { const f = allowed[q('sort')]; return f ? { [f]: q('dir') === 'desc' ? -1 : 1, _id: 1 } : { ...usual, _id: 1 }; };
const page = <T>(rows: T[], total: number, p: ReturnType<typeof pager>): Page<T> => ({ rows, total, page: p.page, pages: Math.max(1, Math.ceil(total / p.size)), size: p.size });
export async function people(ids: unknown[]) { return new Map((await User.find({ _id: { $in: [...new Set(ids.filter(Boolean).map(String))] } }).select('firstName lastName').lean()).map((u) => [String(u._id), `${u.firstName} ${u.lastName}`.trim()])); }
export async function clients(ids: unknown[]) { return new Map((await CrmAccount.find({ _id: { $in: [...new Set(ids.filter(Boolean).map(String))] } }).select('name nameAm orgType source').lean()).map((a) => [String(a._id), a])); }
const accountIds = async (s: string) => (await CrmAccount.find({ $or: ['name', 'nameAm', 'tradingName'].map((k) => ({ [k]: rx(s) })) }).select('_id').limit(500).lean()).map((a) => a._id);

// ── Clients ────────────────────────────────────────────────────────────────
export async function listAccounts(q: Q, all = false): Promise<Page> {
  const p = pager(q, all); const f: Record<string, any> = { archivedAt: null };
  if (ACCOUNT_STATUSES.includes(q('status') as any)) f.status = q('status'); if (q('orgType')) f.orgType = q('orgType') === 'NONE' ? { $in: ['', null] } : q('orgType'); if (q('industry')) f.industry = q('industry'); if (q('source')) f.source = q('source'); if (q('city')) f.city = rx(q('city'));
  if (q('ownerId') === 'NONE') f.ownerId = null; else if (isId(q('ownerId'))) f.ownerId = oid(q('ownerId')); if (q('duplicates') === '1') f.possibleDuplicateOf = { $ne: null }; const made = range(q); if (made) f.createdAt = made;
  if (q('quiet') === '1') { const { clientQuietDays } = (await getConfig()).followUp; const before = new Date(Date.now() - clientQuietDays * DAY); f.$and = [{ createdAt: { $lte: before } }, { $or: [{ lastActivityAt: null }, { lastActivityAt: { $lte: before } }] }]; }
  if (q('search')) { const s = q('search'); f.$or = ['name', 'nameAm', 'tradingName', 'phone', 'email', 'tin', 'city', 'industry', 'tags'].map((k) => ({ [k]: rx(s) })); const by = await CrmContact.find({ archivedAt: null, $or: [{ name: rx(s) }, { phone: rx(s) }, { email: rx(s) }] }).distinct('accountId'); if (by.length) f.$or.push({ _id: { $in: by } }); }
  const [rows, total] = await Promise.all([CrmAccount.find(f).sort(sorter(q, { name: 'name', status: 'status', city: 'city', orgType: 'orgType', created: 'createdAt', last: 'lastActivityAt' }, { name: 1 })).collation({ locale: 'en' }).skip(p.skip).limit(p.size).lean(), CrmAccount.countDocuments(f)]); const ids = rows.map((r) => r._id);
  const [health, deals, contacts, owners] = await Promise.all([clientHealth(rows as any), CrmDeal.aggregate([{ $match: { accountId: { $in: ids }, status: 'OPEN', archivedAt: null } }, { $group: { _id: '$accountId', n: { $sum: 1 }, value: { $sum: '$value' } } }]), CrmContact.aggregate([{ $match: { accountId: { $in: ids }, archivedAt: null } }, { $group: { _id: '$accountId', n: { $sum: 1 } } }]), people(rows.map((r) => r.ownerId))]);
  const by = (xs: any[], id: unknown) => xs.find((x) => String(x._id) === String(id));
  return page(rows.map((r) => { const h = health.get(String(r._id)); const d = by(deals, r._id); return { ...r, ownerName: owners.get(String(r.ownerId)) ?? '', openDeals: d?.n ?? 0, openValue: d?.value ?? 0, contacts: by(contacts, r._id)?.n ?? 0, health: h ? { score: h.score, agreed: h.agreed, actual: h.actual, sites: h.sites.length, daysLeft: h.daysLeft } : null }; }), total, p);
}

// ── Deals ──────────────────────────────────────────────────────────────────
/** The filters every screen about deals understands. `flag` holds the ones that need a scored deal. */
export async function dealFilter(q: Q, ctx: Ctx): Promise<Record<string, any>> {
  const f: Record<string, any> = { $and: [visible(ctx)] }; const and = f.$and as any[];
  if (['OPEN', 'WON', 'LOST'].includes(q('status'))) f.status = q('status'); if (q('ownerId') === 'NONE') f.ownerId = null; else if (isId(q('ownerId'))) and.push({ $or: [{ ownerId: oid(q('ownerId')) }, { teamIds: oid(q('ownerId')) }] });
  if (q('stage')) f.stage = q('stage'); if (q('source')) f.source = q('source'); if (q('unit')) f.unit = q('unit'); if (['DIRECT', 'TENDER'].includes(q('path'))) f.path = q('path'); if (['NEW', 'RENEWAL', 'EXPANSION', 'WINBACK'].includes(q('kind'))) f.kind = q('kind'); if (q('serviceType')) f.serviceType = q('serviceType'); if (isId(q('accountId'))) f.accountId = oid(q('accountId')); if (isId(q('campaignId'))) f.campaignId = oid(q('campaignId')); if (q('reason')) f.lostReason = q('reason');
  if (q('orgType')) and.push({ accountId: { $in: await CrmAccount.distinct('_id', { orgType: q('orgType') }) } });
  if (q('search')) and.push({ $or: [{ title: rx(q('search')) }, { code: rx(q('search')) }, { siteName: rx(q('search')) }, { competitor: rx(q('search')) }, { accountId: { $in: await accountIds(q('search')) } }] });
  const [made, closes, closed] = [range(q), range(q, 'closeFrom', 'closeTo'), range(q, 'closedFrom', 'closedTo')]; if (made) f.createdAt = made; if (closes) f.expectedCloseDate = closes; if (closed) f.closedAt = closed; return f;
}
export const FLAGS: Record<string, (d: Scored, now: Date) => boolean> = {
  noNext: (d) => d.status === 'OPEN' && !d.held && !d.nextStep, overdue: (d) => d.status === 'OPEN' && !d.held && d.facts.nextStep === 'OVERDUE', noOwner: (d) => d.status === 'OPEN' && !d.ownerId, risk: (d) => d.atRisk, held: (d) => d.held, late: (d) => d.status === 'OPEN' && d.facts.closeDate === 'PAST',
  quiet: (d) => d.status === 'OPEN' && !d.held && (d.facts.daysSinceContact ?? d.facts.ageDays) >= 14, handover: (d) => d.status === 'WON' && !['ACCEPTED', 'COMPLETED', 'DONE'].includes(d.handoff?.state ?? ''),
};
const DEAL_SORT: Record<string, (d: Scored) => any> = { title: (d) => d.title.toLowerCase(), client: (d) => (d.account?.name ?? '').toLowerCase(), value: (d) => d.value, monthly: (d) => d.monthlyValue, chance: (d) => d.chance, close: (d) => (d.expectedCloseDate ? +new Date(d.expectedCloseDate) : Infinity), next: (d) => (d.nextStepAt ? +new Date(d.nextStepAt) : Infinity), stage: (d) => d.facts.stageIndex, owner: (d) => d.ownerName.toLowerCase(), created: (d) => +new Date(d.createdAt), closed: (d) => (d.closedAt ? +new Date(d.closedAt) : 0) };
export async function filteredDeals(q: Q, ctx: Ctx, now = new Date()) {
  const rows = await scoreDeals(await dealFilter(q, ctx), now); const flag = FLAGS[q('flag')]; const kept = flag ? rows.filter((d) => flag(d, now)) : rows; const key = DEAL_SORT[q('sort')]; const dir = q('dir') === 'desc' ? -1 : 1;
  if (key) kept.sort((a, b) => { const [x, y] = [key(a), key(b)]; return (x < y ? -1 : x > y ? 1 : 0) * dir; }); return kept.map((d) => withoutCosts(d, ctx));
}
export async function listDeals(q: Q, ctx: Ctx, all = false): Promise<Page<Scored>> { const p = pager(q, all); const rows = await filteredDeals(q, ctx); return page(rows.slice(p.skip, p.skip + p.size), rows.length, p); }

// ── Work to do and everything that was said ────────────────────────────────
const LINKS: [string, string][] = [['tenderId', '/crm/tenders/'], ['surveyId', '/crm/surveys/'], ['contractId', '/crm/contracts/'], ['proformaId', '/marketing/proformas/'], ['dealId', '/crm/deals/']];
export async function listActivities(q: Q, ctx: Ctx, all = false): Promise<Page> {
  const p = pager(q, all); const now = new Date(); const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()); const end = new Date(start.getTime() + DAY); const f: Record<string, any> = {}; const and: any[] = []; const tab = q('tab');
  const tasks = ['TODAY', 'OVERDUE', 'UPCOMING', 'COMPLETED', 'TASKS'].includes(tab);
  if (tasks) { f.type = 'TASK'; if (tab === 'TODAY') Object.assign(f, { doneAt: null, dueAt: { $gte: start, $lt: end } }); else if (tab === 'OVERDUE') Object.assign(f, { doneAt: null, dueAt: { $lt: start } }); else if (tab === 'UPCOMING') Object.assign(f, { doneAt: null, dueAt: { $gte: end } }); else if (tab === 'COMPLETED') f.doneAt = { $ne: null }; else f.doneAt = null; }
  else if (tab === 'TALKS') f.type = { $in: CONTACT_TYPES }; else if (tab === 'EVERYTHING') f.type = { $ne: 'DRAFT' }; else f.type = { $nin: ['DRAFT', 'SYSTEM'] };
  if (ACTIVITY_TYPES.includes(q('type') as any) && !tasks) f.type = q('type'); if (q('mine') === '1') and.push({ $or: [{ ownerId: oid(ctx.userId) }, { createdBy: oid(ctx.userId) }] }); else if (isId(q('ownerId'))) and.push({ ownerId: oid(q('ownerId')) });
  if (['IN', 'OUT'].includes(q('direction'))) f.direction = q('direction'); for (const k of ['accountId', 'dealId', 'contactId', 'tenderId', 'surveyId', 'contractId', 'proformaId']) if (isId(q(k))) f[k] = oid(q(k));
  if (q('proof') === 'VERIFIED') f.emailId = { $ne: null }; else if (q('proof') === 'MANUAL') { f.emailId = null; f.type ??= 'EMAIL'; }
  const when = range(q); if (when) and.push({ [tasks ? (tab === 'COMPLETED' ? 'doneAt' : 'dueAt') : 'at']: when }); if (q('search')) and.push({ $or: [{ subject: rx(q('search')) }, { body: rx(q('search')) }, { outcome: rx(q('search')) }, { accountId: { $in: await accountIds(q('search')) } }] });
  // Someone else's deal stays private, but a task given to me is always mine to see.
  const hidden = await hiddenDeals(ctx); if (hidden.length) and.push({ $or: [{ dealId: { $nin: hidden } }, { ownerId: oid(ctx.userId) }, { createdBy: oid(ctx.userId) }] }); if (and.length) f.$and = and;
  const usual: Record<string, 1 | -1> = tab === 'COMPLETED' ? { doneAt: -1 } : tasks ? { dueAt: 1 } : { at: -1 };
  const [rows, total] = await Promise.all([CrmActivity.find(f).sort(sorter(q, { date: tasks ? 'dueAt' : 'at', type: 'type', subject: 'subject' }, usual)).skip(p.skip).limit(p.size).lean(), CrmActivity.countDocuments(f)]);
  const [names, who, deals, contacts] = await Promise.all([clients(rows.map((r) => r.accountId)), people(rows.flatMap((r) => [r.ownerId, r.createdBy])), CrmDeal.find({ _id: { $in: rows.map((r) => r.dealId).filter(Boolean) } }).select('title code').lean(), CrmContact.find({ _id: { $in: rows.map((r) => r.contactId).filter(Boolean) } }).select('name').lean()]);
  return page(rows.map((r) => ({ ...r, accountName: names.get(String(r.accountId))?.name ?? '', ownerName: who.get(String(r.ownerId)) ?? '', byName: who.get(String(r.createdBy)) ?? '', dealTitle: deals.find((d) => String(d._id) === String(r.dealId))?.title ?? '', contactName: contacts.find((c) => String(c._id) === String(r.contactId))?.name ?? '',
    link: (() => { const l = LINKS.find(([k]) => (r as any)[k]); return l ? `${l[1]}${(r as any)[l[0]]}` : `/crm/clients/${r.accountId}`; })(), late: r.type === 'TASK' && !r.doneAt && !!r.dueAt && r.dueAt < start, verified: !!r.emailId })), total, p);
}
/** How many tasks wait under each tab, for me or for everybody I may see. */
export async function activityCounts(q: Q, ctx: Ctx) { const out: Record<string, number> = {}; await Promise.all(['TODAY', 'OVERDUE', 'UPCOMING', 'COMPLETED'].map(async (tab) => { out[tab] = (await listActivities((k) => (k === 'tab' ? tab : k === 'limit' ? '1' : k === 'mine' || k === 'ownerId' ? q(k) : ''), ctx)).total; })); return out; }

// ── Surveys, tenders, agreements, client care, email ───────────────────────
export async function listSurveys(q: Q, ctx: Ctx, all = false): Promise<Page> {
  const p = pager(q, all); const f = await surveyFilter(q, ctx); const when = range(q); if (when) f.visitAt = when; if (q('search')) f.$and = [{ $or: [{ siteName: rx(q('search')) }, { code: rx(q('search')) }, { siteAddress: rx(q('search')) }, { accountId: { $in: await accountIds(q('search')) } }] }];
  const [rows, total] = await Promise.all([CrmSurvey.find(f).select('-entryExit -risks -report -log').sort(sorter(q, { visit: 'visitAt', site: 'siteName', status: 'status', created: 'createdAt' }, { createdAt: -1 })).skip(p.skip).limit(p.size).lean(), CrmSurvey.countDocuments(f)]);
  const [names, who] = await Promise.all([clients(rows.map((r) => r.accountId)), people(rows.map((r) => r.officerId))]); return page(rows.map((r) => ({ ...r, accountName: names.get(String(r.accountId))?.name ?? '', officerName: who.get(String(r.officerId)) ?? '' })), total, p);
}
export async function listTenders(q: Q, ctx: Ctx, all = false): Promise<Page> {
  const p = pager(q, all); const now = new Date(); const f = tenderFilter(q, ctx, now); if (q('category')) f.category = q('category'); if (q('orgType')) f.$and.push({ accountId: { $in: await CrmAccount.distinct('_id', { orgType: q('orgType') }) } }); if (q('search')) f.$and.push({ $or: [{ title: rx(q('search')) }, { code: rx(q('search')) }, { reference: rx(q('search')) }, { accountId: { $in: await accountIds(q('search')) } }] });
  const [rows, total] = await Promise.all([CrmTender.find(f).select('-versions -log -technical -financial -clarifications').sort(sorter(q, { deadline: 'deadline', title: 'title', bid: 'bidAmount', status: 'status', created: 'createdAt' }, { deadline: q('state') === 'FINISHED' ? -1 : 1 })).skip(p.skip).limit(p.size).lean(), CrmTender.countDocuments(f)]);
  const [names, who] = await Promise.all([clients(rows.map((r) => r.accountId)), people(rows.map((r) => r.officerId))]);
  return page(rows.map((r) => ({ ...tenderOut(r, ctx), accountName: names.get(String(r.accountId))?.name ?? '', officerName: who.get(String(r.officerId)) ?? '', missing: r.checklist.filter((c) => c.required && c.state === 'MISSING').length, documents: r.checklist.length, hoursLeft: Math.round((r.deadline.getTime() - now.getTime()) / 3_600_000) })), total, p);
}
export async function listContracts(q: Q, all = false): Promise<Page> {
  const p = pager(q, all); const cfg = await getConfig(); const now = new Date(); const f = contractFilter(q, cfg, now); if (q('search')) (f.$and ??= []).push({ $or: [{ number: rx(q('search')) }, { title: rx(q('search')) }, { properties: rx(q('search')) }, { accountId: { $in: await accountIds(q('search')) } }] });
  const [rows, total] = await Promise.all([CrmContract.find(f).select('-versions -log -scope').sort(sorter(q, { end: 'end', start: 'start', number: 'number', value: 'value', monthly: 'monthlyValue' }, { end: 1 })).skip(p.skip).limit(p.size).lean(), CrmContract.countDocuments(f)]);
  const [names, who, renewals] = await Promise.all([clients(rows.map((r) => r.accountId)), people(rows.map((r) => r.renewalOwnerId)), CrmDeal.find({ _id: { $in: rows.map((r) => r.renewalDealId).filter(Boolean) } }).select('status').lean()]);
  return page(rows.map((r) => ({ ...r, accountName: names.get(String(r.accountId))?.name ?? '', ownerName: who.get(String(r.renewalOwnerId)) ?? '', state: contractState(r as any, cfg, now), daysLeft: r.status === 'ACTIVE' ? daysUntil(now, r.end) : null, renewal: renewals.find((d) => String(d._id) === String(r.renewalDealId))?.status ?? '' })), total, p);
}
export async function listIssues(q: Q, ctx: Ctx, all = false): Promise<Page> {
  const p = pager(q, all); const f: Record<string, any> = { $and: [issueVisible(ctx)] }; if (ISSUE_TYPES.includes(q('type') as any)) f.type = q('type'); if (q('status') === 'ACTIVE') f.status = { $ne: 'RESOLVED' }; else if (ISSUE_STATUSES.includes(q('status') as any)) f.status = q('status'); if (isId(q('accountId'))) f.accountId = oid(q('accountId')); if (isId(q('ownerId'))) f.ownerId = oid(q('ownerId')); const when = range(q); if (when) f.createdAt = when;
  if (q('search')) f.$and.push({ $or: [{ title: rx(q('search')) }, { code: rx(q('search')) }, { accountId: { $in: await accountIds(q('search')) } }] }); const [rows, total] = await Promise.all([CrmIssue.find(f).sort(sorter(q, { due: 'dueAt', created: 'createdAt', type: 'type' }, { status: 1, createdAt: -1 })).skip(p.skip).limit(p.size).populate('log.by', 'firstName lastName').lean(), CrmIssue.countDocuments(f)]);
  const [names, who] = await Promise.all([clients(rows.map((r) => r.accountId)), people(rows.map((r) => r.ownerId))]); return page(rows.map((r) => ({ ...r, accountName: names.get(String(r.accountId))?.name ?? '', ownerName: who.get(String(r.ownerId)) ?? '', late: r.status !== 'RESOLVED' && !!r.dueAt && r.dueAt < new Date() })), total, p);
}
export async function listEmails(q: Q, ctx: Ctx, all = false): Promise<Page> {
  const p = pager(q, all); const f: Record<string, any> = { $and: [] as any[] }; f.kind = ['PERSONAL', 'CAMPAIGN', 'TEST'].includes(q('kind')) ? q('kind') : 'PERSONAL'; if (q('status')) f.status = q('status'); for (const k of ['campaignId', 'accountId', 'dealId', 'contactId', 'proformaId']) if (isId(q(k))) f[k] = oid(q(k)); const when = range(q); if (when) f.createdAt = when; if (q('mine') === '1' || f.kind === 'TEST') f.createdBy = oid(ctx.userId);
  if (q('search')) f.$and.push({ $or: [{ to: rx(q('search')) }, { toName: rx(q('search')) }, { subject: rx(q('search')) }, { accountId: { $in: await accountIds(q('search')) } }] }); const hidden = await hiddenDeals(ctx); if (hidden.length) f.$and.push({ $or: [{ dealId: { $nin: hidden } }, { createdBy: oid(ctx.userId) }] }); if (!f.$and.length) delete f.$and;
  const [rows, total] = await Promise.all([CrmEmail.find(f).select('-token -requestKey').sort(sorter(q, { date: 'createdAt', to: 'to', status: 'status' }, { createdAt: -1 })).skip(p.skip).limit(p.size).lean(), CrmEmail.countDocuments(f)]);
  const [names, who] = await Promise.all([clients(rows.map((r) => r.accountId)), people(rows.map((r) => r.createdBy))]); return page(rows.map((r) => ({ ...r, accountName: names.get(String(r.accountId))?.name ?? '', byName: who.get(String(r.createdBy)) ?? '' })), total, p);
}
