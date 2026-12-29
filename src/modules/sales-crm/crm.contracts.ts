import { Types } from 'mongoose';
import { CrmAccount, CrmActivity, CrmDeal, ICrmDeal } from '../../models/Crm';
import { CONTRACT_STATUSES, CrmContract, CrmIssue, ContractState, ICrmContract } from '../../models/CrmSales';
import { PROFORMA_BILLING, Proforma, ProformaStatus } from '../../models/Proforma';
import { ProformaSequence } from '../../models/ProformaSequence';
import { Site } from '../../models/Site';
import { twoPersonRuleOn } from '../../models/AccessPolicy';
import { ApiError } from '../../common/ApiError';
import { PERMISSIONS } from '../../types';
import { bi, round2 } from './crm.engine';
import { Ctx, assertChange, audit, date, dealValue, liveAccount, liveDeal, need, needsTotal, num, oid, oneOf, ownerOrNull, priceNeeds, str, system } from './crm.core';
import { CrmConfig, getConfig, inList } from './crm.config';
import { monthsBetween, startRenewal } from './crm.erp';
import { handoverState } from './crm.handover';
import { tell, usersWith } from './crm.notify';
import { daysUntil, range } from './crm.dates';

/** AGREEMENTS with clients: from draft, through approval and signature, to renewal. */
const DAY = 86_400_000;
const who = (ctx: Ctx) => (ctx.userId ? oid(ctx.userId) : null);
const line = (state: string, ctx: Ctx, note = '') => ({ state, at: new Date(), by: who(ctx), note });

export function contractState(c: Pick<ICrmContract, 'status' | 'end' | 'noticeDays'>, cfg: CrmConfig, now = new Date()): ContractState {
  if (c.status !== 'ACTIVE') return c.status;
  const left = daysUntil(now, new Date(c.end));
  return left < 0 ? 'EXPIRED' : left <= Math.max(c.noticeDays || 0, ...cfg.contract.reminderDays) ? 'EXPIRING' : 'ACTIVE';
}
async function nextNumber(prefix: string) {
  const year = new Date().getFullYear();
  const c = await ProformaSequence.findOneAndUpdate({ key: `CRM-CONTRACT-${year}` }, { $inc: { seq: 1 } }, { new: true, upsert: true, setDefaultsOnInsert: true });
  return `${prefix}/${year}/${String(c!.seq).padStart(4, '0')}`;
}
export async function liveContract(id: unknown) { const c = await CrmContract.findById(oid(id, 'agreement')); if (!c) throw ApiError.notFound('Agreement not found'); return c; }

async function contractData(input: Record<string, any>, accountId: unknown, current?: ICrmContract) {
  const out: Record<string, any> = {}; const cfg = await getConfig();
  for (const [k, max] of Object.entries({ title: 200, paymentTerms: 500, scope: 6000, notes: 4000 })) if (input[k] !== undefined) out[k] = str(input[k], max);
  if (input.unit !== undefined) { if (!inList(cfg, 'units', String(input.unit))) throw ApiError.badRequest('Choose a business unit from the list'); out.unit = String(input.unit); }
  if (input.billing !== undefined) out.billing = oneOf(input.billing, PROFORMA_BILLING, 'Billing');
  if (input.start !== undefined) out.start = date(input.start, 'Start date'); if (input.end !== undefined) out.end = date(input.end, 'End date');
  const [start, end] = [out.start ?? current?.start, out.end ?? current?.end];
  if (!start || !end) throw ApiError.badRequest('Enter the start and end date of the agreement'); if (end <= start) throw ApiError.badRequest('The end date must be after the start date');
  if (input.noticeDays !== undefined) out.noticeDays = num(input.noticeDays, 'Notice days', 0, 365);
  if (input.renewalOwnerId !== undefined) out.renewalOwnerId = await ownerOrNull(input.renewalOwnerId);
  if (input.needs !== undefined) out.needs = await priceNeeds(input.needs);
  if (input.monthlyValue !== undefined) out.monthlyValue = round2(num(input.monthlyValue, 'Monthly amount')); else if (out.needs?.length) out.monthlyValue = needsTotal(out.needs);
  if (input.oneTimeValue !== undefined) out.oneTimeValue = round2(num(input.oneTimeValue === '' ? 0 : input.oneTimeValue, 'One-time charges'));
  if (input.properties !== undefined) { if (!Array.isArray(input.properties) || input.properties.length > 60) throw ApiError.badRequest('At most 60 places'); out.properties = input.properties.map((p: unknown) => str(p, 300)).filter(Boolean); }
  if (input.siteIds !== undefined) {
    if (!Array.isArray(input.siteIds) || input.siteIds.length > 60) throw ApiError.badRequest('At most 60 sites');
    const account = await CrmAccount.findById(accountId).select('companyId').lean(); const sites = await Site.find({ _id: { $in: input.siteIds.map((x: unknown) => oid(x, 'site')) } }).select('companyId siteName').lean();
    const other = sites.find((s) => s.companyId && account?.companyId && String(s.companyId) !== String(account.companyId)); if (other) throw ApiError.badRequest(`${other.siteName} belongs to another client`);
    out.siteIds = sites.map((s) => s._id);
  }
  out.value = dealValue(out.monthlyValue ?? current?.monthlyValue ?? 0, monthsBetween(start, end), out.oneTimeValue ?? current?.oneTimeValue ?? 0, true);
  return out;
}

/** From a won deal the agreement copies what was agreed. Without a deal it records an agreement signed before the CRM. */
export async function createContract(input: Record<string, any>, ctx: Ctx) {
  let deal: ICrmDeal | null = null; let base: Record<string, any> = {};
  if (input.dealId) {
    deal = await liveDeal(input.dealId); assertChange(deal, ctx);
    if (deal.status === 'LOST') throw ApiError.badRequest('This deal was lost');
    const had = await CrmContract.findOne({ dealId: deal._id, live: true }).select('number').lean(); if (had) throw ApiError.conflict(`This deal already has agreement ${had.number}`);
    const p = deal.proformaIds.length ? await Proforma.findOne({ _id: { $in: deal.proformaIds }, status: { $in: [ProformaStatus.ACCEPTED, ProformaStatus.CONVERTED] } }).sort({ updatedAt: -1 }).lean() : null;
    const start = deal.renewal ? new Date(new Date(deal.renewal.endsAt).getTime() + DAY) : p?.startDate ?? new Date(); const end = new Date(start); end.setMonth(end.getMonth() + deal.contractMonths); end.setDate(end.getDate() - 1);
    base = { title: deal.title, start, end, monthlyValue: deal.monthlyValue, oneTimeValue: deal.oneTimeValue, billing: p?.billing ?? 'MONTHLY', paymentTerms: p?.paymentTerms ?? '', scope: p?.shiftNote ?? '', unit: deal.unit, properties: deal.siteName ? [[deal.siteName, deal.siteAddress].filter(Boolean).join(', ')] : [] };
  }
  const account = await liveAccount(deal ? deal.accountId : input.accountId); const cfg = await getConfig();
  const data = await contractData({ ...base, ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) }, account._id);
  const number = str(input.number, 60) || (await nextNumber(cfg.contract.prefix));
  const previousId = deal?.renewal?.contractId ?? null;
  let c: ICrmContract;
  try {
    c = await CrmContract.create({ needs: deal?.needs ?? [], ...(deal?.renewal?.siteIds?.length ? { siteIds: deal.renewal.siteIds } : {}), renewalOwnerId: deal?.ownerId ?? account.ownerId ?? null, ...data, number, accountId: account._id, dealId: deal?._id ?? null, previousId, createdBy: who(ctx), log: [line('DRAFT', ctx)] });
  } catch (e: any) { if (e?.code === 11000) throw ApiError.conflict(e?.keyPattern?.number ? `Agreement number ${number} is already used` : 'An agreement for this was already made. Refresh the page.'); throw e; }
  await system(account._id, deal?._id ?? null, `Agreement ${c.number} drafted`, 'USER', ctx); audit(ctx, 'CRM_CONTRACT_CREATE', 'CrmContract', c._id, { number: c.number, start: c.start, end: c.end, value: c.value });
  return c;
}
/** Free while it is a draft. Later, use `amend`, which keeps the old terms. */
export async function updateContract(id: unknown, input: Record<string, any>, ctx: Ctx) {
  const c = await liveContract(id);
  if (c.status !== 'DRAFT') {
    // Who looks after the renewal is our own arrangement, not a term of the agreement.
    if (Object.keys(input).every((k) => ['renewalOwnerId', 'notes'].includes(k))) { const d = await contractData(input, c.accountId, c); delete d.value; Object.assign(c, d); await c.save(); audit(ctx, 'CRM_CONTRACT_UPDATE', 'CrmContract', c._id, d); return c; }
    throw ApiError.badRequest('Only a draft can be edited. Use "Change terms" for an agreement that is already in use.');
  }
  const data = await contractData(input, c.accountId, c); const old = Object.fromEntries(Object.keys(data).map((k) => [k, c.get(k)]));
  if (input.number !== undefined && str(input.number, 60) && str(input.number, 60) !== c.number) { const n = str(input.number, 60); if (await CrmContract.exists({ number: n, _id: { $ne: c._id } })) throw ApiError.conflict(`Agreement number ${n} is already used`); data.number = n; }
  Object.assign(c, data); await c.save(); audit(ctx, 'CRM_CONTRACT_UPDATE', 'CrmContract', c._id, data, old); return c;
}

const MOVES: Record<string, { from: string; to: ICrmContract['status']; approve: boolean }> = {
  submit: { from: 'DRAFT', to: 'PENDING_APPROVAL', approve: false }, approve: { from: 'PENDING_APPROVAL', to: 'PENDING_SIGNATURE', approve: true }, return: { from: 'PENDING_APPROVAL', to: 'DRAFT', approve: true }, sign: { from: 'PENDING_SIGNATURE', to: 'ACTIVE', approve: true },
};
export async function moveContract(id: unknown, step: string, input: Record<string, any>, ctx: Ctx) {
  const m = MOVES[step]; if (!m) throw ApiError.badRequest('Unknown step');
  if (m.approve) need(ctx, 'approve agreements', PERMISSIONS.CRM_CONTRACT_APPROVE);
  const c = await liveContract(id); const note = str(input.note, 500); const set: Record<string, any> = { status: m.to };
  if (c.status !== m.from) throw ApiError.badRequest('This agreement is not at that step any more. Refresh the page.');
  if (step === 'submit') { if (!(c.monthlyValue > 0 || c.oneTimeValue > 0)) throw ApiError.badRequest('Enter the amount first'); set.submittedBy = who(ctx); }
  if (step === 'return' && !note) throw ApiError.badRequest('Write what has to change');
  if (step === 'approve') {
    if ((await twoPersonRuleOn()) && [c.createdBy, c.submittedBy].some((u) => u && String(u) === String(ctx.userId))) throw ApiError.forbidden('You prepared this agreement, so you cannot approve it. Another account with the right to approve must do this step.');
    Object.assign(set, { approvedBy: who(ctx), approvedAt: new Date() });
  }
  if (step === 'sign') {
    const signedAt = date(input.signedAt, 'Signature date'); const signedBy = str(input.signedBy, 160);
    if (!signedAt || !signedBy) throw ApiError.badRequest('Enter who signed for the client, and when'); if (signedAt.getTime() > Date.now() + DAY) throw ApiError.badRequest('The signature date is in the future');
    Object.assign(set, { signedAt, signedBy, signatureNote: note });
  }
  const done = await CrmContract.findOneAndUpdate({ _id: c._id, status: m.from }, { $set: set, $push: { log: line(m.to, ctx, note) } }, { new: true });
  if (!done) throw ApiError.conflict('Somebody else just changed this agreement. Refresh the page.');
  if (step === 'sign') {
    await CrmAccount.updateOne({ _id: c.accountId }, { status: 'CUSTOMER' });
    // The new agreement takes the place of the old one, which keeps its own terms and dates.
    if (c.previousId) await CrmContract.updateOne({ _id: c.previousId, status: 'ACTIVE' }, { $set: { status: 'RENEWED', nextId: c._id }, $push: { log: line('RENEWED', ctx, `Continued by ${c.number}`) } });
  }
  await system(c.accountId, c.dealId ?? null, { submit: `Agreement ${c.number} sent for approval`, approve: `Agreement ${c.number} approved`, return: `Agreement ${c.number} sent back`, sign: `Agreement ${c.number} signed` }[step]!, 'USER', ctx, note);
  audit(ctx, `CRM_CONTRACT_${step.toUpperCase()}`, 'CrmContract', c._id, set, { status: c.status });
  const link = `/crm/contracts/${c._id}`;
  if (step === 'submit') await tell('approvals', (await usersWith(PERMISSIONS.CRM_CONTRACT_APPROVE)).filter((u) => u !== ctx.userId), { title: 'Agreement waits for approval', message: `${c.number}: ${c.title}`, link });
  else await tell('approvals', [c.submittedBy, c.createdBy].filter((u) => String(u) !== String(ctx.userId)), { title: { approve: 'Agreement approved', return: 'Agreement sent back', sign: 'Agreement signed' }[step]!, message: `${c.number}: ${c.title}${note ? `. ${note}` : ''}`, type: step === 'return' ? 'WARNING' : 'SUCCESS', link });
  return done;
}
/** Changes the terms of a signed agreement. What it said before is kept as a numbered version. */
export async function amendContract(id: unknown, input: Record<string, any>, ctx: Ctx) {
  need(ctx, 'change a signed agreement', PERMISSIONS.CRM_CONTRACT_APPROVE);
  const c = await liveContract(id); const why = str(input.why, 500); if (!why) throw ApiError.badRequest('Write why the terms change');
  if (c.status !== 'ACTIVE') throw ApiError.badRequest('Only an active agreement can be changed this way');
  const data = await contractData(input, c.accountId, c);
  const before = Object.fromEntries(['title', 'start', 'end', 'monthlyValue', 'oneTimeValue', 'value', 'billing', 'paymentTerms', 'scope', 'needs', 'siteIds', 'properties', 'noticeDays'].map((k) => [k, (c.toObject() as any)[k]]));
  const done = await CrmContract.findOneAndUpdate({ _id: c._id, status: 'ACTIVE', updatedAt: c.updatedAt }, { $set: data, $push: { versions: { no: c.versions.length + 1, at: new Date(), by: who(ctx), why, before }, log: line('CHANGED', ctx, why) } }, { new: true });
  if (!done) throw ApiError.conflict('Somebody else just changed this agreement. Refresh the page.');
  await system(c.accountId, c.dealId ?? null, `Terms of agreement ${c.number} changed`, 'USER', ctx, why); audit(ctx, 'CRM_CONTRACT_AMEND', 'CrmContract', c._id, { ...data, why }, before); return done;
}
export async function endContract(id: unknown, input: Record<string, any>, ctx: Ctx) {
  need(ctx, 'end an agreement', PERMISSIONS.CRM_CONTRACT_APPROVE);
  const c = await liveContract(id); const why = str(input.why, 500); if (!why) throw ApiError.badRequest('Write why the agreement ends');
  if (['TERMINATED', 'RENEWED'].includes(c.status)) throw ApiError.badRequest('This agreement has already ended');
  const at = date(input.at, 'End date') ?? new Date();
  const done = await CrmContract.findOneAndUpdate({ _id: c._id, status: c.status }, { $set: { status: 'TERMINATED', live: false, terminatedAt: at, terminationReason: why }, $push: { log: line('TERMINATED', ctx, why) } }, { new: true });
  if (!done) throw ApiError.conflict('Somebody else just changed this agreement. Refresh the page.');
  if (c.status === 'ACTIVE' && !(await CrmContract.exists({ accountId: c.accountId, status: 'ACTIVE' }))) await CrmAccount.updateOne({ _id: c.accountId, status: 'CUSTOMER' }, { status: 'FORMER' });
  await system(c.accountId, c.dealId ?? null, `Agreement ${c.number} ended`, 'USER', ctx, why); audit(ctx, 'CRM_CONTRACT_END', 'CrmContract', c._id, { why, at }, { status: c.status }); return done;
}
export async function renewContract(id: unknown, ctx: Ctx) { const c = await liveContract(id); return startRenewal({ contractId: c._id }, ctx); }

/** The renewal, step by step, read from what really happened. */
async function renewalSteps(c: ICrmContract, cfg: CrmConfig) {
  const deal = await CrmDeal.findOne({ 'renewal.contractId': c._id, archivedAt: null }).sort({ createdAt: -1 }).lean(); const next = await CrmContract.findOne({ previousId: c._id, live: true }).lean();
  const [talked, offer] = deal ? await Promise.all([CrmActivity.exists({ dealId: deal._id, type: { $in: ['CALL', 'EMAIL', 'MEETING', 'SITE_VISIT', 'MESSAGE'] } }), deal.proformaIds.length ? Proforma.findOne({ _id: { $in: deal.proformaIds }, status: { $ne: ProformaStatus.CANCELLED } }).sort({ createdAt: -1 }).select('number status').lean() : null]) : [null, null];
  const h = deal ? handoverState(deal as any) : null; const state = contractState(c, cfg);
  return { deal: deal ? { _id: deal._id, code: deal.code, status: deal.status } : null, next: next ? { _id: next._id, number: next.number, status: next.status } : null, steps: [
    { key: 'due', done: state !== 'ACTIVE' || !!deal, text: bi('The end date is close', 'የውሉ ማብቂያ ቀርቧል') }, { key: 'owner', done: !!c.renewalOwnerId, text: bi('Somebody is responsible', 'ኃላፊ ተመድቧል') },
    { key: 'contact', done: !!talked, text: bi('The client was contacted', 'ደንበኛው ተነጋግሯል') }, { key: 'needs', done: !!deal && !deal.monthsAssumed, text: bi('The new needs and length are confirmed', 'አዲሱ ፍላጎት እና የውል ርዝመት ተረጋግጧል') },
    { key: 'offer', done: !!offer, text: bi('The renewal offer is prepared', 'የእድሳት ዋጋ ተዘጋጅቷል') }, { key: 'agreement', done: next?.status === 'ACTIVE', text: bi('The new agreement is approved and signed', 'አዲሱ ውል ጸድቆ ተፈርሟል') },
    { key: 'handover', done: h === 'ACCEPTED' || h === 'COMPLETED', text: bi('Operations accepted the renewal', 'ኦፕሬሽን እድሳቱን ተቀብሏል') },
  ] };
}

export function contractFilter(q: (k: string) => string, cfg: CrmConfig, now = new Date()): Record<string, any> {
  const f: Record<string, any> = {}; const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()); const soon = new Date(today.getTime() + Math.max(...cfg.contract.reminderDays) * DAY); const s = q('state');
  if (s === 'EXPIRING') Object.assign(f, { status: 'ACTIVE', end: { $gte: today, $lte: soon } }); else if (s === 'EXPIRED') Object.assign(f, { status: 'ACTIVE', end: { $lt: today } }); else if (s === 'ACTIVE') Object.assign(f, { status: 'ACTIVE', end: { $gte: today } });
  else if (CONTRACT_STATUSES.includes(s as any)) f.status = s;
  if (/^[a-f\d]{24}$/i.test(q('ownerId'))) f.renewalOwnerId = new Types.ObjectId(q('ownerId')); if (/^[a-f\d]{24}$/i.test(q('accountId'))) f.accountId = new Types.ObjectId(q('accountId')); if (q('unit')) f.unit = q('unit');
  const when = range(q); if (when) f.$and = [{ end: when }];
  return f;
}
export async function contractView(id: unknown) {
  const c = await liveContract(id); const cfg = await getConfig();
  const [account, sites, previous, renewal, issues] = await Promise.all([CrmAccount.findById(c.accountId).select('name nameAm companyId').lean(), Site.find({ _id: { $in: c.siteIds } }).select('siteName siteCode agreedManpower agreementEndDate').lean(), c.previousId ? CrmContract.findById(c.previousId).select('number start end').lean() : null, renewalSteps(c, cfg), CrmIssue.countDocuments({ accountId: c.accountId, type: 'COMPLAINT', status: { $ne: 'RESOLVED' } })]);
  await c.populate([{ path: 'renewalOwnerId approvedBy createdBy submittedBy', select: 'firstName lastName' }, { path: 'log.by', select: 'firstName lastName' }]);
  return { contract: c.toObject(), state: contractState(c, cfg), daysLeft: daysUntil(new Date(), c.end), months: monthsBetween(c.start, c.end), account, sites, previous, renewal, openComplaints: issues };
}
