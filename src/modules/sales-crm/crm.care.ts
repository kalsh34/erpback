import { CrmContact, CrmDeal, CrmSettings } from '../../models/Crm';
import { CrmIssue, ICrmIssue, ISSUE_STATUSES, ISSUE_TYPES } from '../../models/CrmSales';
import { Site } from '../../models/Site';
import { ApiError } from '../../common/ApiError';
import { PERMISSIONS } from '../../types';
import { Ctx, assertSee, audit, createDeal, date, has, liveAccount, liveDeal, num, oid, oneOf, optId, ownerOrNull, str, system } from './crm.core';
import { tell } from './crm.notify';

/** CLIENT CARE: feedback, complaints, account reviews and ideas for more work, kept apart from sales notes. */
const same = (a: unknown, b: unknown) => !!a && !!b && String(a) === String(b);
const line = (state: string, ctx: Ctx, note = '') => ({ state, at: new Date(), by: ctx.userId ? oid(ctx.userId) : null, note });
/** A confidential complaint is only for the people handling it and for those with that right. */
const maySee = (i: Pick<ICrmIssue, 'confidential' | 'ownerId' | 'createdBy'>, ctx: Ctx) => !i.confidential || has(ctx, PERMISSIONS.CRM_CONFIDENTIAL) || same(i.ownerId, ctx.userId) || same(i.createdBy, ctx.userId);
export const issueVisible = (ctx: Ctx): Record<string, unknown> => (has(ctx, PERMISSIONS.CRM_CONFIDENTIAL) ? {} : { $or: [{ confidential: { $ne: true } }, ...(ctx.userId ? [{ ownerId: oid(ctx.userId) }, { createdBy: oid(ctx.userId) }] : [])] });
export async function liveIssue(id: unknown, ctx: Ctx) { const i = await CrmIssue.findById(oid(id, 'record')); if (!i || !maySee(i, ctx)) throw ApiError.notFound('Record not found'); return i; }

async function data(input: Record<string, any>, accountId: unknown) {
  const out: Record<string, any> = {};
  for (const [k, max] of Object.entries({ title: 200, detail: 4000 })) if (input[k] !== undefined) out[k] = str(input[k], max);
  if (input.severity !== undefined) out.severity = oneOf(input.severity, ['LOW', 'MEDIUM', 'HIGH'] as const, 'How serious');
  if (input.confidential !== undefined) out.confidential = input.confidential === true;
  if (input.ownerId !== undefined) out.ownerId = await ownerOrNull(input.ownerId); if (input.dueAt !== undefined) out.dueAt = date(input.dueAt, 'Deadline');
  if (input.score !== undefined) { const n = input.score === '' || input.score === null ? null : num(input.score, 'Score', 1, 5); if (n !== null && !Number.isInteger(n)) throw ApiError.badRequest('The score is a whole number from 1 to 5'); out.score = n; }
  if (input.contactId !== undefined) { out.contactId = optId(input.contactId, 'contact'); if (out.contactId && !(await CrmContact.exists({ _id: out.contactId, accountId }))) throw ApiError.badRequest('That contact belongs to another client'); }
  if (input.siteId !== undefined) { out.siteId = optId(input.siteId, 'site'); if (out.siteId && !(await Site.exists({ _id: out.siteId }))) throw ApiError.badRequest('That site no longer exists'); }
  return out;
}
export async function createIssue(input: Record<string, any>, ctx: Ctx) {
  const account = await liveAccount(input.accountId); const type = oneOf(input.type, ISSUE_TYPES, 'Type'); const d = await data(input, account._id); if (!d.title) throw ApiError.badRequest('Write a short title');
  if (type === 'COMPLAINT' && !d.dueAt) d.dueAt = new Date(Date.now() + 3 * 86_400_000);
  const n = await CrmSettings.findOneAndUpdate({ key: 'main' }, { $inc: { issueSeq: 1 } }, { new: true, upsert: true, setDefaultsOnInsert: true });
  // Feedback and a finished review need no follow-up unless somebody gives them a deadline.
  const done = (type === 'FEEDBACK' || type === 'REVIEW') && !d.dueAt;
  const i = await CrmIssue.create({ ownerId: account.ownerId ?? (ctx.userId || null), ...d, type, code: `C-${String(n!.issueSeq).padStart(4, '0')}`, accountId: account._id, status: done ? 'RESOLVED' : 'OPEN', resolvedAt: done ? new Date() : null, createdBy: ctx.userId || null, log: [line('OPEN', ctx)] });
  // The shared timeline only says that something exists, never what a confidential record is about.
  await system(account._id, null, i.confidential ? 'A confidential record was added' : `${{ COMPLAINT: 'Complaint', FEEDBACK: 'Feedback', REVIEW: 'Account review', GROWTH: 'Growth idea' }[type]}: ${i.title}`, 'USER', ctx);
  audit(ctx, 'CRM_ISSUE_CREATE', 'CrmIssue', i._id, { code: i.code, type, confidential: i.confidential });
  if (!same(i.ownerId, ctx.userId) && i.status === 'OPEN') await tell('issues', [i.ownerId], { title: type === 'COMPLAINT' ? 'A client complained' : 'Something to follow up', message: `${account.name}: ${i.title}`, type: type === 'COMPLAINT' ? 'WARNING' : 'INFO', link: `/crm/clients/${account._id}?tab=care` });
  return i;
}
export async function updateIssue(id: unknown, input: Record<string, any>, ctx: Ctx) {
  const i = await liveIssue(id, ctx); const d = await data(input, i.accountId); if (d.title === '') throw ApiError.badRequest('Write a short title'); const old = Object.fromEntries(Object.keys(d).map((k) => [k, i.get(k)])); const owner = i.ownerId;
  if (input.status !== undefined) {
    const to = oneOf(input.status, ISSUE_STATUSES, 'Status'); const resolution = str(input.resolution, 2000);
    if (to === 'RESOLVED' && !resolution && !i.resolution) throw ApiError.badRequest('Write how it was solved');
    if (to !== i.status) i.log.push(line(to, ctx, resolution || str(input.note, 500)) as any);
    old.status = i.status; d.status = to; if (resolution) d.resolution = resolution; d.resolvedAt = to === 'RESOLVED' ? i.resolvedAt ?? new Date() : null;
  }
  Object.assign(i, d); await i.save(); audit(ctx, 'CRM_ISSUE_UPDATE', 'CrmIssue', i._id, i.confidential ? { fields: Object.keys(d) } : d, i.confidential ? undefined : old);
  if (d.ownerId && !same(owner, d.ownerId) && !same(d.ownerId, ctx.userId)) await tell('issues', [d.ownerId], { title: 'A client matter is now yours', message: i.title, link: `/crm/clients/${i.accountId}?tab=care` });
  return i;
}
/** A growth idea becomes a deal once. */
export async function issueToDeal(id: unknown, ctx: Ctx) {
  const i = await liveIssue(id, ctx); if (i.type !== 'GROWTH') throw ApiError.badRequest('Only a growth idea can become a deal'); if (i.dealId) return liveDeal(i.dealId);
  const mine = await CrmIssue.findOneAndUpdate({ _id: i._id, dealId: null, status: { $ne: 'RESOLVED' } }, { $set: { status: 'RESOLVED', resolvedAt: new Date(), resolution: 'Became a deal' }, $push: { log: line('RESOLVED', ctx, 'Became a deal') } }); if (!mine) throw ApiError.conflict('Somebody else just did this. Refresh the page.');
  try { const deal = await createDeal({ accountId: i.accountId, title: i.title, kind: 'EXPANSION', source: 'Existing client' }, ctx); await CrmIssue.updateOne({ _id: i._id }, { dealId: deal._id }); return deal; }
  catch (e) { await CrmIssue.updateOne({ _id: i._id, dealId: null }, { $set: { status: i.status, resolvedAt: null, resolution: i.resolution } }); throw e; }
}
/** Tries again with a client we lost: a new deal with the old posts. The lost deal keeps its history and its reason. */
export async function tryAgain(dealId: unknown, ctx: Ctx) {
  const old = await liveDeal(dealId); assertSee(old, ctx); if (old.status !== 'LOST') throw ApiError.badRequest('Only a lost deal can be tried again');
  const open = await CrmDeal.findOne({ accountId: old.accountId, status: 'OPEN', archivedAt: null, 'custom.retryOf': String(old._id) }); if (open) return open;
  const deal = await createDeal({ accountId: old.accountId, title: old.title, kind: 'WINBACK', source: old.source, siteName: old.siteName, siteAddress: old.siteAddress, contractMonths: old.contractMonths, nextStep: 'Ask if anything has changed', nextStepAt: new Date(Date.now() + 86_400_000) }, ctx, { needs: old.needs, monthlyValue: old.monthlyValue, value: old.value, custom: { ...old.custom, retryOf: String(old._id) } } as any);
  await system(old.accountId, deal._id, `New try after ${old.code}, which was lost: ${old.lostReason}`, 'USER', ctx); return deal;
}
