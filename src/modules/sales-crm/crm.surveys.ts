import { CrmAccount, CrmDeal } from '../../models/Crm';
import { CrmSurvey, ICrmSurvey, SURVEY_STATUSES } from '../../models/CrmSales';
import { CrmSettings } from '../../models/Crm';
import { ApiError } from '../../common/ApiError';
import { twoPersonRuleOn } from '../../models/AccessPolicy';
import { PERMISSIONS } from '../../types';
import { Ctx, addActivity, assertSee, audit, date, has, hiddenDeals, liveAccount, liveDeal, mayChange, need, num, oid, ownerOrNull, priceNeeds, str, system, updateDeal } from './crm.core';
import { getConfig, inList } from './crm.config';
import { tell, usersWith } from './crm.notify';

/** SITE SURVEYS: what a place needs, written down by somebody who went there. */
const same = (a: unknown, b: unknown) => !!a && !!b && String(a) === String(b);
/** Entrances, weak points and the report are only for the people who work on this site. */
const SENSITIVE = ['entryExit', 'risks', 'report'] as const;
const line = (state: string, ctx: Ctx, note = '') => ({ state, at: new Date(), by: ctx.userId ? oid(ctx.userId) : null, note });
async function rights(s: Pick<ICrmSurvey, 'dealId' | 'officerId' | 'createdBy'>, ctx: Ctx) {
  const deal = s.dealId ? await CrmDeal.findById(s.dealId).select('ownerId teamIds').lean() : null;
  const mine = same(s.officerId, ctx.userId) || same(s.createdBy, ctx.userId);
  const seller = !!deal && (same(deal.ownerId, ctx.userId) || (deal.teamIds ?? []).some((t) => same(t, ctx.userId)));
  return { secret: mine || seller || has(ctx, PERMISSIONS.CRM_CONFIDENTIAL), change: has(ctx, PERMISSIONS.CRM_SURVEY) && (mine || (deal ? mayChange(deal as any, ctx) : true)) };
}
const mask = (s: any, secret: boolean) => (secret ? s : { ...s, entryExit: '', risks: '', report: '', hiddenDetails: SENSITIVE.some((k) => !!s[k]) });
export async function liveSurvey(id: unknown) { const s = await CrmSurvey.findById(oid(id, 'survey')); if (!s) throw ApiError.notFound('Survey not found'); return s; }

async function data(input: Record<string, any>, ctx: Ctx, secret: boolean) {
  const out: Record<string, any> = {}; const cfg = await getConfig();
  for (const [k, max] of Object.entries({ siteName: 200, siteAddress: 400, siteType: 60, purpose: 500, shift: 200, qualifications: 1000, entryExit: 2000, risks: 4000, assumptions: 2000, feedback: 2000, nextAction: 300, report: 6000 })) {
    if (input[k] === undefined) continue;
    if (!secret && SENSITIVE.includes(k as any)) throw ApiError.forbidden('You do not have permission to change the security details of this site');
    out[k] = str(input[k], max);
  }
  if (input.unit !== undefined) { if (!inList(cfg, 'units', String(input.unit))) throw ApiError.badRequest('Choose a business unit from the list'); out.unit = String(input.unit); }
  if (input.needs !== undefined) out.needs = await priceNeeds(input.needs);
  if (input.startWanted !== undefined) out.startWanted = date(input.startWanted, 'Wanted start date'); if (input.visitAt !== undefined) out.visitAt = date(input.visitAt, 'Visit date');
  if (input.officerId !== undefined) out.officerId = await ownerOrNull(input.officerId);
  if (input.estimatedGuards !== undefined) out.estimatedGuards = Math.ceil(num(input.estimatedGuards || 0, 'Guards', 0, 10_000));
  return out;
}
export async function createSurvey(input: Record<string, any>, ctx: Ctx) {
  const deal = input.dealId ? await liveDeal(input.dealId) : null; if (deal) assertSee(deal, ctx);
  const account = await liveAccount(deal ? deal.accountId : input.accountId);
  const d = await data({ siteName: deal?.siteName || account.name, siteAddress: deal?.siteAddress || account.address, unit: deal?.unit, ...Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined)) }, ctx, true);
  if (!d.siteName) throw ApiError.badRequest('Enter the name of the place');
  const n = await CrmSettings.findOneAndUpdate({ key: 'main' }, { $inc: { surveySeq: 1 } }, { new: true, upsert: true, setDefaultsOnInsert: true });
  const s = await CrmSurvey.create({ officerId: ctx.userId || null, ...d, code: `S-${String(n!.surveySeq).padStart(4, '0')}`, accountId: account._id, dealId: deal?._id ?? null, createdBy: ctx.userId || null, log: [line('DRAFT', ctx)] });
  await system(account._id, deal?._id ?? null, `Site survey ${s.code} started`, 'USER', ctx); audit(ctx, 'CRM_SURVEY_CREATE', 'CrmSurvey', s._id, { code: s.code });
  return input.visitAt ? setSurveyStatus(s._id, 'SCHEDULED', {}, ctx) : s;
}
export async function updateSurvey(id: unknown, input: Record<string, any>, ctx: Ctx) {
  const s = await liveSurvey(id); const r = await rights(s, ctx); if (!r.change) throw ApiError.forbidden('This survey belongs to somebody else');
  if (s.status === 'CANCELLED') throw ApiError.badRequest('This survey was cancelled'); if (s.approval === 'APPROVED' || s.approval === 'PENDING') throw ApiError.badRequest('The report was already handed in, so it cannot be changed. Ask for it to be sent back.');
  const d = await data(input, ctx, r.secret); const old = Object.fromEntries(Object.keys(d).map((k) => [k, s.get(k)]));
  if (d.siteName === '') throw ApiError.badRequest('Enter the name of the place');
  Object.assign(s, d); await s.save();
  if (d.officerId && !same(old.officerId, d.officerId) && !same(d.officerId, ctx.userId) && s.status === 'SCHEDULED') await tell('tasks', [d.officerId], { title: 'Site survey for you', message: `${s.siteName}${s.visitAt ? `, ${s.visitAt.toISOString().slice(0, 10)}` : ''}`, link: `/crm/surveys/${s._id}` });
  const hide = (o: any) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, SENSITIVE.includes(k as any) ? '(changed)' : v]));
  audit(ctx, 'CRM_SURVEY_UPDATE', 'CrmSurvey', s._id, hide(d), hide(old)); return mask(s.toObject(), r.secret);
}
const NEXT: Record<string, string[]> = { DRAFT: ['SCHEDULED', 'COMPLETED', 'CANCELLED'], SCHEDULED: ['SCHEDULED', 'COMPLETED', 'CANCELLED', 'DRAFT'], COMPLETED: [], CANCELLED: ['DRAFT'] };
export async function setSurveyStatus(id: unknown, to: string, input: Record<string, any>, ctx: Ctx) {
  const s = await liveSurvey(id); const r = await rights(s, ctx); if (!r.change) throw ApiError.forbidden('This survey belongs to somebody else');
  if (!SURVEY_STATUSES.includes(to as any) || !NEXT[s.status].includes(to)) throw ApiError.badRequest('The survey cannot move to that step');
  const note = str(input.note, 500); const set: Record<string, any> = { status: to };
  if (to === 'SCHEDULED') { const visitAt = input.visitAt ? date(input.visitAt, 'Visit date') : s.visitAt; if (!visitAt) throw ApiError.badRequest('Choose the day of the visit'); if (!s.officerId) throw ApiError.badRequest('Choose who will go'); set.visitAt = visitAt; }
  if (to === 'COMPLETED') { if (!s.needs.length && !s.estimatedGuards) throw ApiError.badRequest('Write down the guard posts, or how many guards the place needs'); set.visitAt = s.visitAt ?? new Date(); }
  if (to === 'CANCELLED' && !note) throw ApiError.badRequest('Write why the survey is cancelled');
  const done = await CrmSurvey.findOneAndUpdate({ _id: s._id, status: s.status }, { $set: set, $push: { log: line(to, ctx, note) } }, { new: true }); if (!done) throw ApiError.conflict('Somebody else just changed this survey. Refresh the page.');
  if (to === 'SCHEDULED' && !same(s.officerId, ctx.userId)) await tell('tasks', [s.officerId], { title: 'Site survey for you', message: `${s.siteName}, ${set.visitAt.toISOString().slice(0, 10)}`, link: `/crm/surveys/${s._id}` });
  // The visit is a real contact with the client, so it goes on the timeline as one.
  if (to === 'COMPLETED') await addActivity({ type: 'SITE_VISIT', accountId: s.accountId, dealId: s.dealId, surveyId: s._id, subject: `Site survey ${s.code}: ${s.siteName}`, body: s.feedback, outcome: s.estimatedGuards ? `${s.estimatedGuards} guards needed` : '', nextAction: s.nextAction, at: set.visitAt > new Date() ? new Date() : set.visitAt }, { ...ctx, by: 'SURVEY' });
  audit(ctx, `CRM_SURVEY_${to}`, 'CrmSurvey', s._id, { status: to, note }, { status: s.status }); return mask(done.toObject(), r.secret);
}
/** The report: hand in, then somebody with the right approves it or sends it back. */
export async function surveyReport(id: unknown, step: string, input: Record<string, any>, ctx: Ctx) {
  const s = await liveSurvey(id); const r = await rights(s, ctx); const note = str(input.note, 500);
  if (step === 'submit') { if (!r.change) throw ApiError.forbidden('This survey belongs to somebody else'); if (s.status !== 'COMPLETED') throw ApiError.badRequest('Finish the visit first'); if (!['NONE', 'RETURNED'].includes(s.approval)) throw ApiError.badRequest('The report was already handed in'); if (!s.needs.length) throw ApiError.badRequest('Add the guard posts this place needs, so the offer can be priced'); }
  else if (step === 'approve' || step === 'return') {
    need(ctx, 'approve survey reports', PERMISSIONS.CRM_SURVEY_APPROVE); if (s.approval !== 'PENDING') throw ApiError.badRequest('This report is not waiting for approval'); if (step === 'return' && !note) throw ApiError.badRequest('Write what has to change');
    if (step === 'approve' && (await twoPersonRuleOn()) && same(s.log.filter((l) => l.state === 'REPORT').pop()?.by, ctx.userId)) throw ApiError.forbidden('You handed in this report, so you cannot approve it. Another account must do this step.');
  } else throw ApiError.badRequest('Unknown step');
  const to = step === 'submit' ? 'PENDING' : step === 'approve' ? 'APPROVED' : 'RETURNED';
  const done = await CrmSurvey.findOneAndUpdate({ _id: s._id, approval: s.approval }, { $set: { approval: to, ...(step === 'approve' ? { approvedBy: oid(ctx.userId), approvedAt: new Date() } : {}) }, $push: { log: line(step === 'submit' ? 'REPORT' : to, ctx, note) } }, { new: true }); if (!done) throw ApiError.conflict('Somebody else just changed this survey. Refresh the page.');
  const link = `/crm/surveys/${s._id}`;
  if (step === 'submit') await tell('approvals', (await usersWith(PERMISSIONS.CRM_SURVEY_APPROVE)).filter((u) => u !== ctx.userId), { title: 'Survey report waits for approval', message: `${s.code}: ${s.siteName}`, link });
  else await tell('approvals', [s.officerId, s.createdBy].filter((u) => !same(u, ctx.userId)), { title: step === 'approve' ? 'Survey report approved' : 'Survey report sent back', message: `${s.code}: ${s.siteName}${note ? `. ${note}` : ''}`, type: step === 'approve' ? 'SUCCESS' : 'WARNING', link });
  await system(s.accountId, s.dealId ?? null, step === 'submit' ? `Survey report ${s.code} handed in` : step === 'approve' ? `Survey report ${s.code} approved` : `Survey report ${s.code} sent back`, 'USER', ctx, note); audit(ctx, `CRM_SURVEY_REPORT_${to}`, 'CrmSurvey', s._id, { note }); return mask(done.toObject(), r.secret);
}
/** Puts the approved posts on the deal, where the proforma is made from. */
export async function applySurvey(id: unknown, input: Record<string, any>, ctx: Ctx) {
  const s = await liveSurvey(id); if (s.approval !== 'APPROVED') throw ApiError.badRequest('The survey report has to be approved first');
  const deal = await liveDeal(s.dealId ?? input.dealId); if (!same(deal.accountId, s.accountId)) throw ApiError.badRequest('That deal belongs to another client');
  const d = await updateDeal(deal._id, { needs: s.needs.map((n) => ({ roleId: n.roleId, posts: n.posts, monthlyRate: n.monthlyRate })), siteName: s.siteName, siteAddress: s.siteAddress }, ctx);
  await CrmSurvey.updateOne({ _id: s._id }, { $set: { dealId: deal._id, appliedAt: new Date() } }); await system(deal.accountId, deal._id, `Posts taken from survey ${s.code}`, 'USER', ctx); return d;
}
export async function surveyFilter(q: (k: string) => string, ctx: Ctx) {
  const f: Record<string, any> = {}; const id = (k: string) => /^[a-f\d]{24}$/i.test(q(k));
  if (SURVEY_STATUSES.includes(q('status') as any)) f.status = q('status'); if (['PENDING', 'APPROVED', 'RETURNED'].includes(q('approval'))) f.approval = q('approval'); if (id('officerId')) f.officerId = oid(q('officerId')); if (id('dealId')) f.dealId = oid(q('dealId')); if (id('accountId')) f.accountId = oid(q('accountId')); if (q('unit')) f.unit = q('unit');
  const hidden = await hiddenDeals(ctx); if (hidden.length) f.$or = [{ dealId: { $nin: hidden } }, { officerId: oid(ctx.userId) }]; return f;
}
export async function surveyView(id: unknown, ctx: Ctx) {
  const s = await liveSurvey(id); if (s.dealId && !same(s.officerId, ctx.userId)) assertSee(await liveDeal(s.dealId), ctx);
  const r = await rights(s, ctx); await s.populate([{ path: 'officerId approvedBy createdBy', select: 'firstName lastName' }, { path: 'log.by', select: 'firstName lastName' }]);
  const [account, deal] = await Promise.all([CrmAccount.findById(s.accountId).select('name nameAm').lean(), s.dealId ? CrmDeal.findById(s.dealId).select('title code status').lean() : null]);
  return { survey: mask(s.toObject(), r.secret), account, deal, can: { change: r.change, secret: r.secret, approve: has(ctx, PERMISSIONS.CRM_SURVEY_APPROVE) && s.approval === 'PENDING' } };
}
