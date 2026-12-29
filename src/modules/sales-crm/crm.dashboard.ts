import { CrmActivity, CrmDeal } from '../../models/Crm';
import { CrmCampaign, CrmContract, CrmTender } from '../../models/CrmSales';
import { Proforma, ProformaStatus } from '../../models/Proforma';
import { PERMISSIONS } from '../../types';
import { DAY, daysBetween, round2 } from './crm.engine';
import { Ctx, Scored, getPipeline, getSettings, has, oid, scoreDeals, seesAll } from './crm.core';
import { getConfig } from './crm.config';
import { FLAGS, Q, activityCounts, dealFilter, isId, range } from './crm.lists';
import { campaignNumbers } from './crm.campaigns';
import { renewals } from './crm.erp';
import { BEFORE_SUBMISSION, tenderVisible } from './crm.tenders';

/**
 * THE DASHBOARD. Every number is counted from records the reader may open, and
 * uses the same rules as the list it links to. Three kinds of money are kept
 * apart: an estimate (open deals), a signed agreement, and money received. The
 * ERP has no client invoices or payments, so the last one is said to be unknown.
 * All deal and agreement amounts are in birr; a proforma in another currency was
 * already changed to birr with the exchange rate written on it.
 */
const sum = (rows: any[], f: (d: any) => number) => round2(rows.reduce((s, d) => s + f(d), 0));
const ym = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
/** The share of a period's target: 12 months of targets for a year, half a month for half a month. */
export function monthsIn(a: Date, b: Date) { let n = 0; for (let d = new Date(a.getFullYear(), a.getMonth(), 1); d <= b; d = new Date(d.getFullYear(), d.getMonth() + 1, 1)) { const last = new Date(d.getFullYear(), d.getMonth() + 1, 0); const days = daysBetween(d > a ? d : a, last < b ? last : b) + 1; n += Math.min(1, days / last.getDate()); } return Math.round(n * 100) / 100; }

export async function dashboard(q: Q, ctx: Ctx, now = new Date()) {
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate()); const given = range(q); const from = given?.$gte ?? new Date(now.getFullYear(), now.getMonth(), 1); const until = given?.$lt ?? new Date(now.getFullYear(), now.getMonth() + 1, 1);
  if (given && !given.$gte) from.setTime(new Date(until.getFullYear(), until.getMonth(), 1).getTime()); const period = { from, to: new Date(until.getTime() - 1) };
  // The dates say which results count. What is open now is open now, whatever the dates are.
  const base = await dealFilter((k) => (['from', 'to', 'status', 'flag', 'closeFrom', 'closeTo', 'closedFrom', 'closedTo'].includes(k) ? '' : q(k)), ctx); const cfg = await getConfig();
  const [open, closed, made, pipeline, settings] = await Promise.all([scoreDeals({ ...base, status: 'OPEN' }, now), scoreDeals({ ...base, status: { $in: ['WON', 'LOST'] }, closedAt: { $gte: from, $lt: until } }, now), CrmDeal.find({ ...base, archivedAt: null, createdAt: { $gte: from, $lt: until } }).select('source').lean(), getPipeline(), getSettings()]);
  const won = closed.filter((d) => d.status === 'WON'); const lost = closed.filter((d) => d.status === 'LOST'); const live = open.filter((d) => !d.held); const count = (k: string) => open.filter((d) => FLAGS[k](d, now)).length;
  const money = (rows: Scored[]) => ({ count: rows.length, monthly: sum(rows, (d) => d.monthlyValue), oneTime: sum(rows, (d) => d.oneTimeValue ?? 0), total: sum(rows, (d) => d.value) });

  // Whether to narrow the other records to the same deals and clients as the filters above.
  const narrowed = ['ownerId', 'unit', 'source', 'orgType', 'stage'].some((k) => q(k)); const dealIds = await CrmDeal.distinct('_id', { ...base, archivedAt: null }); const mine = !seesAll(ctx) || narrowed;
  const months = monthsIn(from, period.to); const personal = isId(q('ownerId')) ? cfg.targets[q('ownerId')] ?? 0 : seesAll(ctx) ? settings.monthlyTarget : cfg.targets[String(ctx.userId)] ?? 0;
  const target = round2(personal * months); const actual = sum(won, (d) => d.value);

  const wantTenders = has(ctx, PERMISSIONS.CRM_READ, PERMISSIONS.CRM_TENDER, PERMISSIONS.CRM_TENDER_APPROVE); const tenderBase: any = { archivedAt: null, $and: [tenderVisible(ctx), ...(narrowed ? [{ $or: [{ dealId: { $in: dealIds } }, ...(isId(q('ownerId')) ? [{ officerId: oid(q('ownerId')) }] : [])] }] : [])] };
  const proformaBase: any = { status: ProformaStatus.ISSUED, ...(mine ? { _id: { $in: (await CrmDeal.distinct('proformaIds', { ...base, archivedAt: null })) as any[] } } : {}) }; const today = new Date(Date.UTC(now.getFullYear(), now.getMonth(), now.getDate()));
  const [tasks, awaiting, expiring, expired, closing, evaluating, contracts, due, handovers, campaigns] = await Promise.all([
    activityCounts((k) => (k === 'ownerId' ? q('ownerId') : k === 'mine' && !seesAll(ctx) ? '1' : ''), ctx),
    Proforma.countDocuments({ ...proformaBase, validityDate: { $gte: today } }), Proforma.countDocuments({ ...proformaBase, validityDate: { $gte: today, $lte: new Date(today.getTime() + cfg.proforma.expiryWarnDays * DAY) } }), Proforma.countDocuments({ ...proformaBase, validityDate: { $lt: today } }),
    wantTenders ? CrmTender.find({ ...tenderBase, status: { $in: BEFORE_SUBMISSION }, deadline: { $gte: now, $lte: new Date(now.getTime() + 14 * DAY) } }).sort({ deadline: 1 }).select('code title deadline checklist').limit(50).lean() : [], wantTenders ? CrmTender.countDocuments({ ...tenderBase, status: { $in: ['SUBMITTED', 'EVALUATION'] } }) : 0,
    has(ctx, PERMISSIONS.CRM_CONTRACT_READ, PERMISSIONS.CRM_CONTRACT, PERMISSIONS.CRM_CONTRACT_APPROVE) ? CrmContract.find({ status: 'ACTIVE', end: { $gte: start }, ...(q('unit') ? { unit: q('unit') } : {}), ...(narrowed ? { $or: [{ dealId: { $in: dealIds } }, ...(isId(q('ownerId')) ? [{ renewalOwnerId: oid(q('ownerId')) }] : [])] } : {}) }).select('monthlyValue value signedAt end').lean() : null,
    has(ctx, PERMISSIONS.CRM_CONTRACT_READ, PERMISSIONS.CRM_CONTRACT, PERMISSIONS.CRM_CONTRACT_APPROVE) ? renewals(now) : [], scoreDeals({ ...base, status: 'WON', $or: [{ handoff: null }, { 'handoff.state': { $in: ['PENDING', 'RETURNED', 'RUNNING', 'FAILED'] } }] }, now),
    has(ctx, PERMISSIONS.CRM_CAMPAIGN, PERMISSIONS.CRM_CAMPAIGN_APPROVE) ? CrmCampaign.find({ status: { $in: ['SENDING', 'PAUSED', 'DONE'] }, startedAt: { $ne: null } }).sort({ startedAt: -1 }).limit(5).select('name status startedAt').lean() : [],
  ]);
  const numbers = campaigns.length ? await campaignNumbers(campaigns.map((c) => c._id)) : new Map(); const small = (d: Scored) => ({ _id: d._id, title: d.title, client: d.account?.name ?? '', value: d.value, owner: d.ownerName, at: d.closedAt, status: d.status, reason: d.status === 'WON' ? d.winReason : d.lostReason });
  const mineDue = due.filter((r) => !narrowed || (isId(q('ownerId')) && String(r.contract?.renewalOwnerId ?? r.account.ownerId) === q('ownerId')) || (q('orgType') && r.account.orgType === q('orgType')));
  return {
    period, team: seesAll(ctx), currency: 'ETB', estimate: { ...money(live), weighted: sum(live, (d) => (d.value * d.chance) / 100), held: open.length - live.length },
    signed: contracts ? { count: contracts.length, monthly: sum(contracts, (c) => c.monthlyValue), total: sum(contracts, (c) => c.value) } : null, realized: null,
    stages: pipeline.stages.map((s) => ({ key: s.key, name: s.name, color: s.color, hold: !!s.hold, ...money(open.filter((d) => d.stage === s.key)) })), attention: { overdueTasks: tasks.OVERDUE, todayTasks: tasks.TODAY, noNext: count('noNext'), overdueNext: count('overdue'), noOwner: count('noOwner'), late: count('late'), risk: count('risk') },
    proformas: { awaiting, expiring, expired }, tenders: { closing: closing.length, evaluating, next: closing.slice(0, 5).map((t) => ({ _id: t._id, code: t.code, title: t.title, deadline: t.deadline, missing: t.checklist.filter((c) => c.required && c.state === 'MISSING').length })) },
    target: { set: target > 0, target, actual, percent: target ? Math.round((actual / target) * 100) : null, months }, results: { won: money(won), lost: money(lost), leads: made.length, winRate: closed.length ? Math.round((won.length / closed.length) * 100) : null, lossRate: closed.length ? Math.round((lost.length / closed.length) * 100) : null },
    closings: Array.from({ length: 4 }, (_, i) => { const m = new Date(now.getFullYear(), now.getMonth() + i, 1); const rows = live.filter((d) => d.expectedCloseDate && (ym(new Date(d.expectedCloseDate)) === ym(m) || (i === 0 && new Date(d.expectedCloseDate) < m))); return { month: ym(m), count: rows.length, total: sum(rows, (d) => d.value), weighted: sum(rows, (d) => (d.value * d.chance) / 100) }; }), undated: live.filter((d) => !d.expectedCloseDate).length,
    renewals: mineDue.slice(0, 6).map((r) => ({ accountId: r.account._id, name: r.account.name, contractId: r.contract?._id ?? null, daysLeft: r.daysLeft, renewing: r.renewing, dealId: r.deal?._id ?? null })), renewalCount: mineDue.length,
    recent: closed.sort((a, b) => +new Date(b.closedAt) - +new Date(a.closedAt)).slice(0, 6).map(small), handovers: { count: handovers.length, rows: handovers.slice(0, 5).map((d) => ({ _id: d._id, title: d.title, client: d.account?.name ?? '', state: d.handoff?.state ?? 'NOT_SENT' })) },
    campaigns: campaigns.map((c) => ({ _id: c._id, name: c.name, status: c.status, ...numbers.get(String(c._id)) })), talks: await CrmActivity.countDocuments({ type: { $in: ['CALL', 'EMAIL', 'MEETING', 'SITE_VISIT', 'MESSAGE'] }, at: { $gte: from, $lt: until }, ...(mine ? { dealId: { $in: dealIds } } : {}) }),
  };
}
