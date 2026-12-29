import { randomBytes } from 'crypto';
import { CrmAccount, CrmDeal, CrmSettings } from '../../models/Crm';
import { CrmTender, DOC_STATES, ICrmTender, ITenderDoc, TENDER_STATUSES, TenderStatus } from '../../models/CrmSales';
import { FileAttachment } from '../../core/files/FileAttachment';
import { twoPersonRuleOn } from '../../models/AccessPolicy';
import { ApiError } from '../../common/ApiError';
import { PERMISSIONS } from '../../types';
import { round2 } from './crm.engine';
import { Ctx, addActivity, audit, createDeal, date, dealValue, getPipeline, has, liveAccount, liveDeal, moveDeal, need, num, oid, optId, ownerOrNull, seesAll, str, system } from './crm.core';
import { getConfig, inList } from './crm.config';
import { tell, usersWith } from './crm.notify';
import { range } from './crm.dates';

/**
 * TENDERS. Every step goes through MOVES. A bid can only be handed in after
 * somebody else with that right approved exactly the amount that is handed in,
 * and what was handed in is stored as a version that can no longer change.
 */
const same = (a: unknown, b: unknown) => !!a && !!b && String(a) === String(b);
const line = (state: string, ctx: Ctx, note = '') => ({ state, at: new Date(), by: ctx.userId ? oid(ctx.userId) : null, note });
export const OPEN_TENDER: TenderStatus[] = ['NEW', 'ELIGIBILITY', 'DECISION', 'PREPARATION', 'REVIEW', 'APPROVED', 'SUBMITTED', 'EVALUATION'];
export const BEFORE_SUBMISSION: TenderStatus[] = ['NEW', 'ELIGIBILITY', 'DECISION', 'PREPARATION', 'REVIEW', 'APPROVED'];
const MOVES: Record<TenderStatus, TenderStatus[]> = {
  NEW: ['ELIGIBILITY', 'DECISION', 'CANCELLED'], ELIGIBILITY: ['DECISION', 'NEW', 'CANCELLED'], DECISION: ['PREPARATION', 'NO_GO', 'ELIGIBILITY', 'CANCELLED'], PREPARATION: ['REVIEW', 'CANCELLED'], REVIEW: ['APPROVED', 'PREPARATION', 'CANCELLED'],
  APPROVED: ['SUBMITTED', 'PREPARATION', 'CANCELLED'], SUBMITTED: ['EVALUATION', 'WON', 'LOST', 'CANCELLED', 'PREPARATION'], EVALUATION: ['WON', 'LOST', 'CANCELLED'], WON: [], LOST: [], CANCELLED: [], NO_GO: ['DECISION'],
};
const NAMES: Record<TenderStatus, string> = { NEW: 'New', ELIGIBILITY: 'Checking if we qualify', DECISION: 'Go or no-go', PREPARATION: 'Preparing', REVIEW: 'Internal review', APPROVED: 'Approved to submit', SUBMITTED: 'Submitted', EVALUATION: 'Being evaluated', WON: 'Won', LOST: 'Lost', CANCELLED: 'Cancelled', NO_GO: 'We do not take part' };

/** "14:00 in Addis Ababa" as one exact moment, whatever clock the server or the reader uses. */
export function zoned(v: unknown, timeZone: string, label: string): Date | null {
  if (v === '' || v === null || v === undefined) return null; const s = String(v);
  if (/[zZ]$|[+-]\d\d:\d\d$/.test(s)) return date(s, label);
  const m = /^(\d{4})-(\d\d)-(\d\d)(?:T(\d\d):(\d\d))?/.exec(s); if (!m) throw ApiError.badRequest(`${label} is not a valid date`);
  const wanted = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 17), +(m[5] ?? 0));
  const shown = (t: number) => { const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(t)).map((x) => [x.type, x.value])); return Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute); };
  let t = wanted - (shown(wanted) - wanted); t -= shown(t) - wanted; const d = new Date(t); if (Number.isNaN(d.getTime())) throw ApiError.badRequest(`${label} is not a valid date`); return d;
}
const zoneOk = (z: string) => { try { new Intl.DateTimeFormat('en', { timeZone: z }); return true; } catch { return false; } };

const inTeam = (t: Pick<ICrmTender, 'officerId' | 'reviewerIds' | 'createdBy'>, ctx: Ctx) => !t.officerId || same(t.officerId, ctx.userId) || same(t.createdBy, ctx.userId) || (t.reviewerIds ?? []).some((r) => same(r, ctx.userId));
export const tenderVisible = (ctx: Ctx): Record<string, unknown> => { if (seesAll(ctx) || has(ctx, PERMISSIONS.CRM_TENDER_APPROVE)) return {}; const me = oid(ctx.userId); return { $or: [{ officerId: me }, { createdBy: me }, { reviewerIds: me }, { officerId: null }] }; };
export async function liveTender(id: unknown, ctx: Ctx) {
  const t = await CrmTender.findOne({ _id: oid(id, 'tender'), archivedAt: null }); if (!t) throw ApiError.notFound('Tender not found');
  if (!seesAll(ctx) && !has(ctx, PERMISSIONS.CRM_TENDER_APPROVE) && !inTeam(t, ctx)) throw ApiError.forbidden('This tender belongs to somebody else'); return t;
}
const mayEdit = (t: ICrmTender, ctx: Ctx) => { if (!inTeam(t, ctx) && !has(ctx, PERMISSIONS.CRM_ASSIGN, PERMISSIONS.CRM_TENDER_APPROVE)) throw ApiError.forbidden('Only the tender officer, the reviewers or a manager can change this tender'); };
export const tenderOut = (t: any, ctx: Ctx) => { const o = t.toObject ? t.toObject() : t; if (has(ctx, PERMISSIONS.CRM_MARGIN)) return o; const { estimatedCost: _e, ...rest } = o; return rest; };

/** These make up the bid. Once it is being reviewed or approved they are frozen. */
const BID = ['bidAmount', 'estimatedCost', 'months', 'technical', 'financial'];
async function data(input: Record<string, any>, ctx: Ctx, current?: ICrmTender) {
  const out: Record<string, any> = {}; const cfg = await getConfig();
  for (const [k, max] of Object.entries({ title: 300, reference: 120, category: 80, source: 200, url: 500, eligibility: 4000, registrations: 2000, technical: 6000, financial: 6000, notes: 4000 })) if (input[k] !== undefined) out[k] = str(input[k], max);
  if (out.url && !/^https?:\/\//i.test(out.url)) { if (/^[a-z][a-z0-9+.-]*:/i.test(out.url)) throw ApiError.badRequest('The link must start with http:// or https://'); out.url = `https://${out.url}`; }
  if (input.unit !== undefined) { if (!inList(cfg, 'units', String(input.unit))) throw ApiError.badRequest('Choose a business unit from the list'); out.unit = String(input.unit); }
  const tz = input.timeZone !== undefined ? str(input.timeZone, 60) || 'Africa/Addis_Ababa' : current?.timeZone ?? 'Africa/Addis_Ababa'; if (!zoneOk(tz)) throw ApiError.badRequest('That time zone does not exist'); if (input.timeZone !== undefined) out.timeZone = tz;
  for (const [k, label] of [['publishedAt', 'Publication date'], ['discoveredAt', 'Discovery date']] as const) if (input[k] !== undefined) out[k] = date(input[k], label);
  for (const [k, label] of [['deadline', 'Deadline'], ['inspectionAt', 'Site inspection'], ['clarifyBy', 'Last day for questions']] as const) if (input[k] !== undefined) out[k] = zoned(input[k], tz, label);
  if (out.deadline === null || (!current && !out.deadline)) throw ApiError.badRequest('Enter the deadline of the tender'); if (out.discoveredAt === null) delete out.discoveredAt;
  if (input.bidSecurity !== undefined) out.bidSecurity = { amount: round2(num(input.bidSecurity?.amount || 0, 'Bid security')), type: str(input.bidSecurity?.type, 80), expiresAt: date(input.bidSecurity?.expiresAt, 'Bid security end date') };
  if (input.officerId !== undefined) out.officerId = await ownerOrNull(input.officerId);
  if (input.reviewerIds !== undefined) { if (!Array.isArray(input.reviewerIds) || input.reviewerIds.length > 10) throw ApiError.badRequest('At most 10 reviewers'); out.reviewerIds = (await Promise.all([...new Set(input.reviewerIds.map(String))].map(ownerOrNull))).filter(Boolean); }
  if (input.bidAmount !== undefined) out.bidAmount = round2(num(input.bidAmount || 0, 'Bid amount')); if (input.months !== undefined) out.months = num(input.months || 0, 'Months', 0, 120);
  if (input.estimatedCost !== undefined) { need(ctx, 'see or change our costs', PERMISSIONS.CRM_MARGIN); out.estimatedCost = input.estimatedCost === '' || input.estimatedCost === null ? null : round2(num(input.estimatedCost, 'Our cost')); }
  if (current && !['NEW', 'ELIGIBILITY', 'DECISION', 'PREPARATION'].includes(current.status)) {
    const frozen = BID.filter((k) => out[k] !== undefined && String(out[k] ?? '') !== String((current as any)[k] ?? '')); if (frozen.length) throw ApiError.badRequest(['REVIEW', 'APPROVED'].includes(current.status) ? 'The bid is being reviewed or was approved. Send it back to preparation before changing it.' : 'The bid was handed in, so it cannot be changed');
    if (!['REVIEW', 'APPROVED'].includes(current.status) && out.deadline && out.deadline.getTime() !== current.deadline.getTime()) throw ApiError.badRequest('The bid was handed in, so the deadline cannot be changed');
  }
  return out;
}
export async function createTender(input: Record<string, any>, ctx: Ctx) {
  const deal = input.dealId ? await liveDeal(input.dealId) : null; const account = await liveAccount(deal ? deal.accountId : input.accountId);
  const d = await data(input, ctx); if (!d.title) throw ApiError.badRequest('Enter the title of the tender');
  if (d.reference && input.allowDuplicate !== true) { const dup = await CrmTender.findOne({ archivedAt: null, accountId: account._id, reference: d.reference }).select('code').lean(); if (dup) throw ApiError.conflict(`${dup.code} already has this reference number`); }
  if (deal) { const had = await CrmTender.findOne({ dealId: deal._id, archivedAt: null }).select('code').lean(); if (had) throw ApiError.conflict(`This deal already belongs to tender ${had.code}`); if (deal.path !== 'TENDER') { await CrmDeal.updateOne({ _id: deal._id }, { path: 'TENDER' }); } }
  const n = await CrmSettings.findOneAndUpdate({ key: 'main' }, { $inc: { tenderSeq: 1 } }, { new: true, upsert: true, setDefaultsOnInsert: true });
  const checklist = (await getConfig()).tender.checklist.map((c, i) => ({ key: `d${i + 1}`, name: c.name, required: c.required, state: 'MISSING' as const, note: '' }));
  const t = await CrmTender.create({ officerId: ctx.userId || null, ...d, code: `T-${String(n!.tenderSeq).padStart(4, '0')}`, accountId: account._id, dealId: deal?._id ?? null, checklist, createdBy: ctx.userId || null, log: [line('NEW', ctx)] });
  await system(account._id, deal?._id ?? null, `Tender ${t.code} added: ${t.title}`, 'USER', ctx); audit(ctx, 'CRM_TENDER_CREATE', 'CrmTender', t._id, { code: t.code, title: t.title, deadline: t.deadline });
  if (t.officerId && !same(t.officerId, ctx.userId)) await tell('tenders', [t.officerId], { title: 'A tender for you', message: `${t.code}: ${t.title}`, link: `/crm/tenders/${t._id}` });
  return tenderOut(t, ctx);
}
export async function updateTender(id: unknown, input: Record<string, any>, ctx: Ctx) {
  const t = await liveTender(id, ctx); mayEdit(t, ctx); const d = await data(input, ctx, t); if (d.title === '') throw ApiError.badRequest('Enter the title of the tender');
  const old = Object.fromEntries(Object.keys(d).map((k) => [k, t.get(k)])); const officer = t.officerId; Object.assign(t, d); await t.save();
  audit(ctx, 'CRM_TENDER_UPDATE', 'CrmTender', t._id, d, old); if (d.officerId && !same(officer, d.officerId) && !same(d.officerId, ctx.userId)) await tell('tenders', [d.officerId], { title: 'A tender for you', message: `${t.code}: ${t.title}`, link: `/crm/tenders/${t._id}` });
  return tenderOut(t, ctx);
}

/** One line of the document list. A file must already be attached to this tender. */
export async function saveDoc(id: unknown, key: string, input: Record<string, any>, ctx: Ctx) {
  const t = await liveTender(id, ctx); mayEdit(t, ctx); if (!['NEW', 'ELIGIBILITY', 'DECISION', 'PREPARATION', 'REVIEW'].includes(t.status)) throw ApiError.badRequest('The documents are fixed once the bid is approved. Send it back to preparation first.');
  let doc = t.checklist.find((c) => c.key === key) as ITenderDoc | undefined;
  if (key === 'new') { const name = str(input.name, 120); if (!name) throw ApiError.badRequest('Enter the name of the document'); if (t.checklist.length >= 60) throw ApiError.badRequest('At most 60 documents'); t.checklist.push({ key: randomBytes(4).toString('hex'), name, required: input.required !== false, state: 'MISSING', note: '' } as any); doc = t.checklist[t.checklist.length - 1] as any; }
  if (!doc) throw ApiError.notFound('That document is not in the list'); if (input.remove === true) { t.checklist = t.checklist.filter((c) => c.key !== doc!.key) as any; await t.save(); audit(ctx, 'CRM_TENDER_DOC_REMOVE', 'CrmTender', t._id, { name: doc.name }); return tenderOut(t, ctx); }
  if (input.state !== undefined) {
    if (!DOC_STATES.includes(input.state) || input.state === 'SUBMITTED') throw ApiError.badRequest('Choose the state of the document'); if (input.state === 'APPROVED') need(ctx, 'approve tender documents', PERMISSIONS.CRM_TENDER_APPROVE);
    doc.state = input.state; doc.at = new Date(); doc.by = ctx.userId ? oid(ctx.userId) : null;
  }
  if (input.required !== undefined) doc.required = input.required === true; if (input.note !== undefined) doc.note = str(input.note, 300); if (input.name !== undefined && key !== 'new') doc.name = str(input.name, 120) || doc.name;
  if (input.fileId !== undefined) { const f = optId(input.fileId, 'file'); if (f && !(await FileAttachment.exists({ _id: f, entityType: 'crm-tender', entityId: t._id }))) throw ApiError.badRequest('Attach the file to this tender first'); doc.fileId = f; if (f && doc.state === 'MISSING') { doc.state = 'RECEIVED'; doc.at = new Date(); doc.by = ctx.userId ? oid(ctx.userId) : null; } }
  t.markModified('checklist'); await t.save(); return tenderOut(t, ctx);
}
export async function clarify(id: unknown, input: Record<string, any>, ctx: Ctx) {
  const t = await liveTender(id, ctx); mayEdit(t, ctx); const answer = str(input.answer, 4000);
  if (input.questionId) { const c = t.clarifications.find((x) => String(x._id) === String(input.questionId)); if (!c) throw ApiError.notFound('Question not found'); if (!answer) throw ApiError.badRequest('Write the answer'); c.answer = answer; c.answeredAt = new Date(); }
  else { const question = str(input.question, 2000); if (!question) throw ApiError.badRequest('Write the question'); t.clarifications.push({ question, answer, askedAt: new Date(), answeredAt: answer ? new Date() : null } as any); }
  await t.save(); await addActivity({ type: 'NOTE', accountId: t.accountId, dealId: t.dealId, tenderId: t._id, subject: `Tender ${t.code}: ${input.questionId ? 'answer received' : 'question asked'}`, body: answer || str(input.question, 2000) }, ctx); return tenderOut(t, ctx);
}

const missingDocs = (t: ICrmTender, ok: string[]) => t.checklist.filter((c) => c.required && !ok.includes(c.state));
export async function moveTender(id: unknown, toRaw: unknown, input: Record<string, any>, ctx: Ctx) {
  const t = await liveTender(id, ctx); const to = String(toRaw) as TenderStatus; const cfg = await getConfig(); const now = new Date(); const note = str(input.note, 1000); const exception = str(input.exception, 500); const approver = has(ctx, PERMISSIONS.CRM_TENDER_APPROVE);
  if (!TENDER_STATUSES.includes(to) || !MOVES[t.status].includes(to)) throw ApiError.badRequest(`A tender in "${NAMES[t.status]}" cannot move there`);
  const decides = (t.status === 'DECISION' && (to === 'PREPARATION' || to === 'NO_GO')) || to === 'APPROVED' || (t.status === 'REVIEW' && to === 'PREPARATION') || t.status === 'NO_GO' || (t.status === 'SUBMITTED' && to === 'PREPARATION');
  if (decides) need(ctx, 'decide about tenders', PERMISSIONS.CRM_TENDER_APPROVE); else if (!approver) { need(ctx, 'work on tenders', PERMISSIONS.CRM_TENDER); mayEdit(t, ctx); }
  const set: Record<string, any> = { status: to }; const push: Record<string, any> = {}; const names = (d: ITenderDoc[]) => d.slice(0, 4).map((x) => x.name).join(', ') + (d.length > 4 ? '…' : '');
  /** Rules may only be passed by somebody who approves bids, with the reason written down. */
  const unless = (bad: boolean, message: string) => { if (!bad) return; if (!exception) throw ApiError.badRequest(message); need(ctx, 'allow an exception', PERMISSIONS.CRM_TENDER_APPROVE); if (exception.length < 10) throw ApiError.badRequest('Write why this exception is allowed'); };

  if (t.status === 'NEW' && to === 'DECISION' && cfg.tender.eligibility) throw ApiError.badRequest('Check first if we qualify');
  if (t.status === 'DECISION' && (to === 'PREPARATION' || to === 'NO_GO')) { if (to === 'NO_GO' && !note) throw ApiError.badRequest('Write why we do not take part'); set.go = { yes: to === 'PREPARATION', why: note, at: now, by: oid(ctx.userId) }; }
  if (to === 'REVIEW') { if (!(t.bidAmount > 0)) throw ApiError.badRequest('Enter the bid amount first'); const m = missingDocs(t, ['RECEIVED', 'DRAFTED', 'REVIEWED', 'APPROVED']); unless(m.length > 0, `These documents are still missing: ${names(m)}`); set.approval = { state: 'PENDING', at: now, by: ctx.userId ? oid(ctx.userId) : null, note, amount: t.bidAmount, exception: !!exception }; }
  if (to === 'APPROVED') {
    const sent = t.log.filter((l) => l.state === 'REVIEW').pop()?.by; if ((await twoPersonRuleOn()) && [sent, t.officerId].some((u) => same(u, ctx.userId))) throw ApiError.forbidden('You prepared this bid, so you cannot approve it. Another account with the right to approve must do this step.');
    const m = missingDocs(t, ['REVIEWED', 'APPROVED']); unless(m.length > 0, `These documents still have to be reviewed: ${names(m)}`);
    set.approval = { state: 'APPROVED', at: now, by: oid(ctx.userId), note: [note, exception && `Exception: ${exception}`].filter(Boolean).join('. '), amount: t.bidAmount, exception: !!exception }; set.checklist = t.checklist.map((c) => ({ ...(c as any).toObject?.() ?? c, state: c.state === 'REVIEWED' ? 'APPROVED' : c.state }));
  }
  if (to === 'PREPARATION' && ['REVIEW', 'APPROVED', 'SUBMITTED'].includes(t.status)) { if (!note) throw ApiError.badRequest('Write what has to change'); if (t.status === 'SUBMITTED' && t.deadline < now) throw ApiError.badRequest('The deadline has passed, so the bid can no longer be replaced'); set.approval = { state: 'RETURNED', at: now, by: ctx.userId ? oid(ctx.userId) : null, note, amount: t.bidAmount, exception: false }; }
  if (to === 'SUBMITTED') {
    if (t.approval?.state !== 'APPROVED' || t.approval.amount !== t.bidAmount) throw ApiError.badRequest('This bid has not been approved'); const method = str(input.method, 120); const receipt = str(input.receipt, 200); if (!method) throw ApiError.badRequest('Write how the bid was handed in'); if (!receipt) throw ApiError.badRequest('Write the receipt number, or who received it');
    const at = zoned(input.at, t.timeZone, 'Time of submission') ?? now; if (at.getTime() > now.getTime() + 300_000) throw ApiError.badRequest('The time of submission is in the future'); const late = at > t.deadline; unless(late, 'The deadline has passed. An approver can allow this with a written reason.');
    const files = await FileAttachment.find({ entityType: 'crm-tender', entityId: t._id }).select('_id').lean(); const docs = t.checklist.map((c) => ({ ...((c as any).toObject?.() ?? c), state: c.state === 'APPROVED' ? 'SUBMITTED' : c.state }));
    set.submission = { at, by: ctx.userId ? oid(ctx.userId) : null, method, receipt, late, exception: late ? exception : '' }; set.checklist = docs;
    push.versions = { no: t.versions.length + 1, at, by: ctx.userId ? oid(ctx.userId) : null, bidAmount: t.bidAmount, technical: t.technical, financial: t.financial, docs, fileIds: files.map((f) => f._id), receipt };
  }
  if (to === 'WON' || to === 'LOST' || (to === 'CANCELLED' && ['SUBMITTED', 'EVALUATION'].includes(t.status))) {
    if (to !== 'WON' && !note) throw ApiError.badRequest(to === 'LOST' ? 'Write why we lost' : 'Write why it was cancelled');
    const value = to === 'WON' ? round2(num(input.value === undefined || input.value === '' ? t.bidAmount : input.value, 'Contract value')) : 0;
    set.outcome = { result: to, at: now, awardedAt: date(input.awardedAt, 'Award date'), value, reason: note, winner: str(input.winner, 160) };
  } else if (to === 'CANCELLED' && !note) throw ApiError.badRequest('Write why it is cancelled');

  const done = await CrmTender.findOneAndUpdate({ _id: t._id, status: t.status, updatedAt: t.updatedAt }, { $set: set, $push: { ...push, log: line(to, ctx, [note, exception && `Exception: ${exception}`].filter(Boolean).join('. ')) } }, { new: true });
  if (!done) throw ApiError.conflict('Somebody else just changed this tender. Refresh the page.');
  audit(ctx, `CRM_TENDER_${to}`, 'CrmTender', t._id, { ...set, checklist: undefined, note, exception }, { status: t.status });
  await system(t.accountId, t.dealId ?? null, `Tender ${t.code}: ${NAMES[to].toLowerCase()}`, 'USER', ctx, note);
  if (t.status === 'DECISION' && to === 'PREPARATION') await tenderDeal(done, ctx);
  await followDeal(done, to, ctx);
  const link = `/crm/tenders/${t._id}`; const others = (ids: unknown[]) => ids.filter((u) => u && !same(u, ctx.userId));
  if (to === 'REVIEW') await tell('approvals', others([...t.reviewerIds, ...(await usersWith(PERMISSIONS.CRM_TENDER_APPROVE))]), { title: 'A bid waits for review', message: `${t.code}: ${t.title}`, link });
  else if (decides || ['WON', 'LOST'].includes(to)) await tell('tenders', others([t.officerId, t.createdBy]), { title: `Tender: ${NAMES[to].toLowerCase()}`, message: `${t.code}: ${t.title}${note ? `. ${note}` : ''}`, type: to === 'WON' || to === 'APPROVED' ? 'SUCCESS' : to === 'LOST' ? 'WARNING' : 'INFO', link });
  return tenderOut(done, ctx);
}
/** "Go" opens the deal, unless the tender already belongs to one. */
export async function tenderDeal(t: ICrmTender, ctx: Ctx) {
  if (t.dealId) return liveDeal(t.dealId); const stage = (await getPipeline()).stages.find((s) => s.track === 'TENDER'); const months = t.months || undefined;
  const deal = await createDeal({ accountId: t.accountId, title: t.title, path: 'TENDER', source: 'Tender', ownerId: t.officerId ? String(t.officerId) : undefined, unit: t.unit, contractMonths: months, expectedCloseDate: t.deadline, nextStep: 'Prepare the bid', nextStepAt: new Date(Math.max(Date.now(), t.deadline.getTime() - 3 * 86_400_000)), ...(stage ? { stage: stage.key } : {}) }, ctx, bidOnDeal(t));
  const mine = await CrmTender.updateOne({ _id: t._id, dealId: null }, { dealId: deal._id }); if (!mine.modifiedCount) { await CrmDeal.updateOne({ _id: deal._id }, { archivedAt: new Date() }); return liveDeal((await CrmTender.findById(t._id))!.dealId); }
  return deal;
}
/** The bid is for the whole period; a deal shows what comes in every month. */
function bidOnDeal(t: Pick<ICrmTender, 'bidAmount' | 'months'>, total = t.bidAmount): any { if (!(total > 0) || !t.months) return {}; const monthlyValue = round2(total / t.months); return { monthlyValue, contractMonths: t.months, monthsAssumed: false, value: dealValue(monthlyValue, t.months, 0, true) }; }
async function followDeal(t: ICrmTender, to: TenderStatus, ctx: Ctx) {
  const deal = t.dealId ? await CrmDeal.findOne({ _id: t.dealId, status: 'OPEN', archivedAt: null }) : null; if (!deal) return; const erp: Ctx = { ...ctx, by: 'TENDER' };
  if (to === 'SUBMITTED' || to === 'WON') { const set = bidOnDeal(t, to === 'WON' ? t.outcome!.value : t.bidAmount); if (Object.keys(set).length && (to === 'WON' || !deal.needs.length)) await CrmDeal.updateOne({ _id: deal._id }, { $set: { ...set, value: dealValue(set.monthlyValue, set.contractMonths, deal.oneTimeValue, (await getConfig()).value.includeOneTime) } }); }
  if (to === 'SUBMITTED') { const p = await getPipeline(deal.pipelineId); const s = p.stages.filter((x) => x.track === 'TENDER').pop(); if (s && s.key !== deal.stage) await moveDeal(deal._id, s.key, null, erp, { force: true }).catch((e) => console.error('[CRM] tender stage:', e.message)); }
  // The result never closes the deal by itself: a person does, with the reason.
  if (['WON', 'LOST', 'CANCELLED'].includes(to)) await CrmDeal.updateOne({ _id: deal._id }, { nextStep: to === 'WON' ? 'Mark the deal as won' : 'Close the deal', nextStepAt: new Date() });
}
export async function archiveTender(id: unknown, ctx: Ctx) { const t = await liveTender(id, ctx); mayEdit(t, ctx); if (t.versions.length) throw ApiError.badRequest('A bid was handed in for this tender, so it stays on record'); await CrmTender.updateOne({ _id: t._id }, { archivedAt: new Date(), dealId: null }); audit(ctx, 'CRM_TENDER_ARCHIVE', 'CrmTender', t._id, { code: t.code }); }

export function tenderFilter(q: (k: string) => string, ctx: Ctx, now = new Date()): Record<string, any> {
  const f: Record<string, any> = { archivedAt: null, $and: [tenderVisible(ctx)] }; const s = q('state'); const id = (k: string) => /^[a-f\d]{24}$/i.test(q(k));
  if (TENDER_STATUSES.includes(s as any)) f.status = s; else if (s === 'OPEN') f.status = { $in: OPEN_TENDER }; else if (s === 'CLOSING') { f.status = { $in: BEFORE_SUBMISSION }; f.deadline = { $gte: now, $lte: new Date(now.getTime() + 14 * 86_400_000) }; } else if (s === 'WAITING') f.status = { $in: ['SUBMITTED', 'EVALUATION'] }; else if (s === 'FINISHED') f.status = { $in: ['WON', 'LOST', 'CANCELLED', 'NO_GO'] };
  if (id('officerId')) f.officerId = oid(q('officerId')); if (id('ownerId')) f.officerId = oid(q('ownerId')); if (id('accountId')) f.accountId = oid(q('accountId')); if (id('dealId')) f.dealId = oid(q('dealId')); if (q('unit')) f.unit = q('unit');
  const when = range(q); if (when) f.$and.push({ deadline: when }); return f;
}
export async function tenderView(id: unknown, ctx: Ctx) {
  const t = await liveTender(id, ctx); await t.populate([{ path: 'officerId reviewerIds createdBy', select: 'firstName lastName' }, { path: 'log.by', select: 'firstName lastName' }]);
  const [account, deal, cfg] = await Promise.all([CrmAccount.findById(t.accountId).select('name nameAm').lean(), t.dealId ? CrmDeal.findById(t.dealId).select('title code status').lean() : null, getConfig()]);
  const approver = has(ctx, PERMISSIONS.CRM_TENDER_APPROVE); return { tender: tenderOut(t, ctx), account, deal, moves: MOVES[t.status].filter((m) => !(t.status === 'NEW' && (cfg.tender.eligibility ? m === 'DECISION' : m === 'ELIGIBILITY'))), names: NAMES, can: { edit: has(ctx, PERMISSIONS.CRM_TENDER, PERMISSIONS.CRM_TENDER_APPROVE), approve: approver, margin: has(ctx, PERMISSIONS.CRM_MARGIN) } };
}
