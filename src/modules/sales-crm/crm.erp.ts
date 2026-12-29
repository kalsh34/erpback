import { Types } from 'mongoose';
import { CrmAccount, CrmContact, CrmDeal, ICrmAccount, ICrmDeal } from '../../models/Crm';
import { Company } from '../../models/Company';
import { Site } from '../../models/Site';
import { Employee } from '../../models/Employee';
import { PrimarySiteAssignment } from '../../models/PrimarySiteAssignment';
import { GuardSiteCompensation } from '../../models/GuardSiteCompensation';
import { Proforma, ProformaStatus } from '../../models/Proforma';
import { ProformaCompany } from '../../models/ProformaCompany';
import { ProformaSite } from '../../models/ProformaSite';
import { ServiceRole } from '../../models/ServiceRole';
import { ProformaService } from '../marketing/proforma.service';
import { ProformaCompanyService } from '../marketing/company.service';
import { ProformaSiteService } from '../marketing/site.service';
import { CrmContract, ICrmContract } from '../../models/CrmSales';
import { getConfig } from './crm.config';
import { tell, usersWith } from './crm.notify';
import { ApiError } from '../../common/ApiError';
import { CompanyStatus, EmployeeCategory, EmployeeStatus, PERMISSIONS, SiteStatus } from '../../types';
import { bi, daysBetween, nameKey, phoneKey, round2 } from './crm.engine';
import { Ctx, assertChange, audit, createDeal, dealValue, getPipeline, getSettings, has, liveAccount, liveDeal, moveDeal, need, offerAmounts, oid, scoreDeals, system } from './crm.core';
import { fire } from './crm.automation';
import { daysUntil } from './crm.dates';

/** Everything the CRM reads from, or hands to, the rest of the ERP. */

// ── Can we staff it, and does it pay? ──────────────────────────────────────
export async function staffing(deal: ICrmDeal, ctx: Ctx) {
  const needed = Math.ceil(deal.needs.filter((n) => n.manpower).reduce((s, n) => s + n.headcount, 0));
  const [guards, assigned, others] = await Promise.all([
    Employee.find({ category: EmployeeCategory.GUARD, status: EmployeeStatus.ACTIVE }).select('_id').lean(),
    PrimarySiteAssignment.distinct('guardId', { isCurrent: true }),
    scoreDeals({ status: 'OPEN', _id: { $ne: deal._id } }),
  ]);
  const busy = new Set(assigned.map(String));
  const free = guards.filter((g) => !busy.has(String(g._id))).length;
  const promised = Math.ceil(others.filter((d) => d.chance >= 50).reduce((s, d) => s + d.needs.filter((n: any) => n.manpower).reduce((x: number, n: any) => x + n.headcount, 0), 0));
  const toHire = Math.max(0, needed - Math.max(0, free - promised));
  let margin = null;
  if (needed && has(ctx, PERMISSIONS.GUARD_PAYROLL_READ, PERMISSIONS.CRM_MARGIN)) {
    const rates = await GuardSiteCompensation.find({ isCurrent: true, role: { $in: ['GUARD_MALE', 'GUARD_FEMALE', 'GUARD'] }, compensationAmount: { $gt: 0 } }).select('compensationAmount').lean();
    if (rates.length) {
      const averagePay = round2(rates.reduce((s, r) => s + r.compensationAmount, 0) / rates.length);
      const income = round2(deal.needs.filter((n) => n.manpower).reduce((s, n) => s + n.headcount * n.monthlyRate, 0));
      const cost = round2(averagePay * needed);
      margin = { averagePay, posts: rates.length, income, cost, amount: round2(income - cost), percent: income ? Math.round(((income - cost) / income) * 100) : 0 };
    }
  }
  return { needed, active: guards.length, free, promised, toHire, margin };
}

// ── How is an existing client doing? ───────────────────────────────────────
export async function clientHealth(accounts: Pick<ICrmAccount, '_id' | 'companyId' | 'lastActivityAt'>[], now = new Date()) {
  const linked = accounts.filter((a) => a.companyId);
  const out = new Map<string, any>();
  if (!linked.length) return out;
  const ids = linked.map((a) => a.companyId!);
  const [companies, sites, renewals] = await Promise.all([
    Company.find({ _id: { $in: ids } }).lean(),
    Site.find({ companyId: { $in: ids } }).select('siteName siteCode companyId status agreedManpower actualManpower agreementStartDate agreementEndDate').lean(),
    CrmDeal.find({ accountId: { $in: linked.map((a) => a._id) }, status: 'OPEN', kind: 'RENEWAL', archivedAt: null }).select('accountId').lean(),
  ]);
  const counts = new Map((await PrimarySiteAssignment.aggregate([{ $match: { siteId: { $in: sites.map((s) => s._id) }, isCurrent: true } }, { $group: { _id: '$siteId', n: { $sum: 1 } } }])).map((r: any) => [String(r._id), r.n as number]));
  const renewing = new Set(renewals.map((r) => String(r.accountId)));
  for (const a of linked) {
    const company = companies.find((c) => String(c._id) === String(a.companyId));
    if (!company) continue;
    const mine = sites.filter((s) => String(s.companyId) === String(a.companyId));
    const active = mine.filter((s) => s.status === SiteStatus.ACTIVE);
    const rows = mine.map((s) => ({ _id: s._id, name: s.siteName, code: s.siteCode, status: s.status, agreed: s.agreedManpower || 0, actual: counts.get(String(s._id)) ?? s.actualManpower ?? 0, startsAt: s.agreementStartDate && daysUntil(now, s.agreementStartDate) > 0 ? s.agreementStartDate : null, endsAt: s.agreementEndDate ?? null }));
    // A site whose service has not begun yet is not short of guards.
    const live = rows.filter((r) => r.status === SiteStatus.ACTIVE && !r.startsAt);
    const agreed = live.reduce((s, r) => s + r.agreed, 0);
    // Count each site's own shortage, so extra guards at one site do not hide a gap at another.
    const short = live.reduce((s, r) => s + Math.max(0, r.agreed - r.actual), 0);
    const ends = [company.agreementEndDate, ...active.map((s) => s.agreementEndDate)].filter(Boolean).map((d) => new Date(d as Date)).sort((x, y) => x.getTime() - y.getTime());
    // The first agreement to end. Dates more than 180 days old are old records, not a pending renewal.
    const endsAt = ends.find((d) => daysBetween(d, now) <= 180) ?? null;
    const daysLeft = endsAt ? daysUntil(now, endsAt) : null;
    const reasons: { points: number; text: { en: string; am: string } }[] = [];
    const lose = (points: number, en: string, am: string) => reasons.push({ points: -points, text: bi(en, am) });
    if (company.status !== CompanyStatus.ACTIVE) lose(60, 'The company is inactive in the ERP', 'ድርጅቱ በሲስተሙ ንቁ አይደለም');
    if (agreed && short) lose(Math.min(40, Math.round((short / agreed) * 80)), `${short} of ${agreed} agreed guards are missing`, `ከ${agreed} ስምምነት ጥበቃዎች ${short} ጎድለዋል`);
    if (daysLeft !== null && daysLeft < 0) lose(30, `Agreement ended ${-daysLeft} days ago`, `ውሉ ከ${-daysLeft} ቀናት በፊት አብቅቷል`);
    else if (daysLeft !== null && daysLeft <= 90 && !renewing.has(String(a._id))) lose(25, `Agreement ends in ${daysLeft} days, no renewal started`, `ውሉ በ${daysLeft} ቀናት ያበቃል፣ እድሳት አልተጀመረም`);
    const quiet = a.lastActivityAt ? daysBetween(new Date(a.lastActivityAt), now) : null;
    if (quiet !== null && quiet > 60) lose(15, `No contact for ${quiet} days`, `ለ${quiet} ቀናት ግንኙነት የለም`);
    out.set(String(a._id), { score: Math.max(0, 100 + reasons.reduce((s, r) => s + r.points, 0)), reasons, company: { _id: company._id, name: company.name, code: company.code, status: company.status }, sites: rows, agreed, actual: live.reduce((s, r) => s + r.actual, 0), short, endsAt, daysLeft, renewing: renewing.has(String(a._id)) });
  }
  return out;
}

// ── Bring in what the ERP already knows ────────────────────────────────────
interface ImportRow { key: string; name: string; from: 'COMPANY' | 'PROFORMA_COMPANY' | 'BOTH'; companyId?: any; proformaCompanyId?: any; matches?: { _id: any; name: string } | null; data: Record<string, any>; contacts: any[] }
const tooClose = (a: { tin?: string; name: string; phone?: string }, b: { tin?: string; name: string; phone?: string }) =>
  a.tin && b.tin ? a.tin.toUpperCase() === b.tin.toUpperCase() : nameKey(a.name) === nameKey(b.name);

export async function importPreview() {
  const [companies, clients, accounts, proformas, used] = await Promise.all([
    Company.find().lean(), ProformaCompany.find().lean(), CrmAccount.find({ archivedAt: null }).lean(),
    Proforma.find({ status: { $in: [ProformaStatus.DRAFT, ProformaStatus.ISSUED, ProformaStatus.ACCEPTED] } }).select('number companyId').lean(), CrmDeal.distinct('proformaIds'),
  ]);
  const linkedCompany = new Set(accounts.map((a) => String(a.companyId))); const linkedClient = new Set(accounts.map((a) => String(a.proformaCompanyId)));
  const rows: ImportRow[] = [];
  for (const c of companies) {
    if (linkedCompany.has(String(c._id))) continue;
    rows.push({ key: `c${c._id}`, name: c.name, from: 'COMPANY', companyId: c._id, contacts: c.contactPerson ? [{ name: c.contactPerson, phone: c.phone || '' }] : [],
      data: { name: c.name, phone: c.phone || '', email: c.email || '', tin: c.tin || '', address: c.address || '', status: c.status === CompanyStatus.ACTIVE ? 'CUSTOMER' : 'FORMER' } });
  }
  for (const p of clients) {
    if (linkedClient.has(String(p._id))) continue;
    const contacts = p.contacts.map((x) => ({ name: x.fullName, position: x.position, phone: x.phone, email: x.email }));
    const same = rows.find((r) => r.from === 'COMPANY' && tooClose(r.data as any, p));
    const data = { name: p.name, nameAm: p.nameAm, phone: p.primaryPhone, email: p.primaryEmail, tin: p.tin, address: p.address, city: p.city, industry: p.industry, website: p.website };
    if (same) { same.from = 'BOTH'; same.proformaCompanyId = p._id; same.contacts = contacts.length ? contacts : same.contacts; same.data = { ...same.data, ...Object.fromEntries(Object.entries(data).filter(([, v]) => v)) }; }
    else rows.push({ key: `p${p._id}`, name: p.name, from: 'PROFORMA_COMPANY', proformaCompanyId: p._id, contacts, data: { ...data, status: p.status === CompanyStatus.ACTIVE ? 'PROSPECT' : 'FORMER' } });
  }
  for (const r of rows) { const m = accounts.find((a) => tooClose(a, r.data as any)); r.matches = m ? { _id: m._id, name: m.name } : null; }
  const usedSet = new Set(used.map(String));
  return { rows, openProformas: proformas.filter((p) => !usedSet.has(String(p._id))).length };
}

export async function importFromErp(ctx: Ctx) {
  const { rows } = await importPreview();
  let created = 0; let linked = 0; let contacts = 0; let deals = 0;
  for (const r of rows) {
    let account: ICrmAccount;
    const links = { ...(r.companyId ? { companyId: r.companyId } : {}), ...(r.proformaCompanyId ? { proformaCompanyId: r.proformaCompanyId } : {}) };
    try {
      if (r.matches) {
        const a = await liveAccount(r.matches._id);
        for (const [k, v] of Object.entries(links)) if (!a.get(k)) a.set(k, v);
        if (r.companyId && r.data.status === 'CUSTOMER') a.status = 'CUSTOMER';
        await a.save(); account = a; linked++;
      } else {
        account = await CrmAccount.create({ ...r.data, ...links, nameKey: nameKey(r.data.name), phoneKey: phoneKey(r.data.phone), source: 'ERP' }); created++;
      }
    } catch (e: any) { if (e?.code === 11000) continue; throw e; } // Another import linked it first.
    for (const c of r.contacts) {
      if (!c.name || (await CrmContact.exists({ accountId: account._id, name: c.name, archivedAt: null }))) continue;
      await CrmContact.create({ accountId: account._id, name: c.name, position: c.position || '', phone: c.phone || '', phoneKey: phoneKey(c.phone || ''), email: c.email || '' }); contacts++;
    }
  }
  const used = new Set((await CrmDeal.distinct('proformaIds')).map(String));
  const pipeline = await getPipeline();
  const open = await Proforma.find({ status: { $in: [ProformaStatus.DRAFT, ProformaStatus.ISSUED, ProformaStatus.ACCEPTED] } }).sort({ issueDate: 1 }).lean();
  for (const p of open) {
    if (used.has(String(p._id))) continue;
    const account = await CrmAccount.findOne({ proformaCompanyId: p.companyId, archivedAt: null });
    if (!account) continue;
    const site = await ProformaSite.findById(p.siteId).lean();
    const deal = await createDeal({ accountId: account._id, title: site ? `${account.name}: ${site.siteName}` : account.name, source: 'ERP', stage: p.status === ProformaStatus.DRAFT ? pipeline.stages[0].key : pipeline.proposalStage || pipeline.stages[0].key }, ctx, {
      needs: p.items.map((i) => ({ roleId: i.roleId, roleName: i.roleName, posts: i.postsPerDay, multiplier: i.multiplier, monthlyRate: i.unitRate, headcount: i.totalHeadcount, manpower: !i.category || i.category === 'MANPOWER' })) as any,
      monthlyValue: p.subtotal, contractMonths: 12, value: round2(p.subtotal * 12), proformaIds: [p._id] as any, siteName: site?.siteName || '', siteAddress: site?.address || '', stageEnteredAt: p.issuedAt || p.createdAt,
    } as any);
    await system(account._id, deal._id, `Imported from proforma ${p.number}`, 'ERP', ctx); deals++;
  }
  audit(ctx, 'CRM_IMPORT', 'CrmAccount', 'import', { created, linked, contacts, deals });
  return { created, linked, contacts, deals };
}

// ── One-click proforma ─────────────────────────────────────────────────────
export async function createQuote(dealId: unknown, input: Record<string, any>, ctx: Ctx) {
  need(ctx, 'create proformas', PERMISSIONS.PROFORMA_WRITE);
  const deal = await liveDeal(dealId); assertChange(deal, ctx);
  if (deal.status !== 'OPEN') throw ApiError.badRequest('This deal is closed');
  if (!deal.needs.length) throw ApiError.badRequest('Add the guard posts this client needs first');
  const draft = await Proforma.findOne({ _id: { $in: deal.proformaIds }, status: { $in: [ProformaStatus.DRAFT, ProformaStatus.REVIEW, ProformaStatus.APPROVED] } });
  if (draft) throw ApiError.conflict(`This deal already has a draft: ${draft.number}. Edit or cancel it first.`);
  const account = await liveAccount(deal.accountId);

  if (account.proformaCompanyId && !(await ProformaCompany.exists({ _id: account.proformaCompanyId }))) account.proformaCompanyId = null;
  if (!account.proformaCompanyId) {
    const tin = String(input.company?.tin || account.tin || '').trim().toUpperCase();
    const existing = tin ? await ProformaCompany.findOne({ tin }) : null;
    if (!existing && !input.company) throw ApiError.badRequest('Register this client for proformas first (TIN, address, city, phone and email)');
    const client = existing ?? (await ProformaCompanyService.create({ ...input.company, name: input.company.name || account.name, nameAm: input.company.nameAm || account.nameAm, industry: account.industry, status: undefined }, ctx));
    account.proformaCompanyId = client._id as Types.ObjectId; account.tin ||= client.tin;
    await account.save();
  }
  const siteName = String(input.siteName || deal.siteName || '').trim();
  let siteId = input.siteId ? oid(input.siteId, 'site') : null;
  if (!siteId) {
    if (!siteName) throw ApiError.badRequest('Enter the site this proforma is for');
    const sites = await ProformaSite.find({ companyId: account.proformaCompanyId, status: CompanyStatus.ACTIVE });
    const found = sites.find((s) => nameKey(s.siteName) === nameKey(siteName));
    siteId = (found ?? (await ProformaSiteService.create({ companyId: String(account.proformaCompanyId), siteName, address: input.siteAddress || deal.siteAddress, city: account.city }, ctx)))._id as Types.ObjectId;
  }
  const roles = new Map((await ServiceRole.find({ _id: { $in: deal.needs.map((n) => n.roleId) } })).map((r) => [String(r._id), r]));
  const proforma = await ProformaService.create({
    companyId: String(account.proformaCompanyId), siteId: String(siteId), validityDays: input.validityDays, notes: input.notes, internalNotes: `CRM ${deal.code}`,
    ...(deal.monthsAssumed ? {} : { contractMonths: deal.contractMonths }), ...(deal.oneTimeValue ? { oneTimeCharges: [{ name: 'One-time charges', amount: deal.oneTimeValue }] } : {}),
    items: deal.needs.map((n) => ({ roleId: String(n.roleId), postsPerDay: n.posts, ...(roles.get(String(n.roleId))?.allowRateOverride ? { unitRate: n.monthlyRate } : {}) })),
  }, ctx);
  await CrmDeal.updateOne({ _id: deal._id }, { $addToSet: { proformaIds: proforma._id }, ...(siteName && !deal.siteName ? { siteName } : {}) });
  await system(account._id, deal._id, `Proforma draft ${proforma.number} created`, ctx.by || 'USER', ctx);
  return proforma;
}

/** Proforma module events keep the deal in step, with no double entry. */
export async function onProforma(proformaId: unknown, status: string, userId?: string) {
  const deal = await CrmDeal.findOne({ proformaIds: proformaId, archivedAt: null });
  if (!deal) return;
  const p = await Proforma.findById(proformaId).lean();
  if (!p) return;
  const ctx: Ctx = { userId, permissions: [], by: 'ERP' };
  await system(deal.accountId, deal._id, `Proforma ${p.number}: ${status.toLowerCase()}`, 'ERP', ctx);
  if (status === ProformaStatus.ISSUED && deal.status === 'OPEN') {
    const pipeline = await getPipeline(deal.pipelineId);
    const order = (k: string) => pipeline.stages.findIndex((s) => s.key === k);
    if (pipeline.proposalStage && order(deal.stage) < order(pipeline.proposalStage)) await moveDeal(deal._id, pipeline.proposalStage, null, ctx, { force: true });
    await fire('PROFORMA_ISSUED', (await CrmDeal.findById(deal._id))!);
  }
  if (status === ProformaStatus.ACCEPTED) {
    if (deal.status === 'OPEN') await tell('proformas', [deal.ownerId], { title: 'Proforma accepted', message: `${deal.title}: ${p.number} was accepted. Mark the deal as won to hand it to Operations.`, type: 'SUCCESS', link: `/crm/deals/${deal._id}` });
    await fire('PROFORMA_ACCEPTED', deal);
  }
  if (status === ProformaStatus.REJECTED && deal.status === 'OPEN') await tell('proformas', [deal.ownerId], { title: 'Proforma rejected', message: `${deal.title}: the client said no to ${p.number}.${p.responseNote ? ` ${p.responseNote}` : ''}`, type: 'WARNING', link: `/crm/deals/${deal._id}` });
  if (status === ProformaStatus.REVIEW) await tell('approvals', (await usersWith(PERMISSIONS.PROFORMA_ISSUE)).filter((u) => u !== userId), { title: 'Proforma waits for approval', message: `${p.number} for ${deal.title}`, link: `/marketing/proformas/${p._id}` });
  if (status === ProformaStatus.APPROVED || status === 'RETURNED') await tell('approvals', [p.submittedBy], { title: status === 'RETURNED' ? 'Proforma sent back' : 'Proforma approved', message: `${p.number} for ${deal.title}${status === 'RETURNED' ? `: ${p.reviewNote}` : ''}`, type: status === 'RETURNED' ? 'WARNING' : 'SUCCESS', link: `/marketing/proformas/${p._id}` });
}

/**
 * A draft was changed: the open deal follows it, so the two never show different
 * prices. An issued document cannot change, and a closed deal is left alone.
 */
export async function onProformaUpdated(proformaId: unknown, userId?: string) {
  const p = await Proforma.findById(proformaId).lean();
  const deal = p && (await CrmDeal.findOne({ proformaIds: p._id, archivedAt: null, status: 'OPEN' }));
  if (!p || !deal) return;
  const newest = await Proforma.findOne({ _id: { $in: deal.proformaIds }, status: { $nin: [ProformaStatus.CANCELLED, ProformaStatus.WITHDRAWN, ProformaStatus.REJECTED] } }).sort({ createdAt: -1 }).select('_id').lean();
  if (String(newest?._id) !== String(p._id)) return;
  const a = offerAmounts(p); const months = p.contractMonths || deal.contractMonths; const { includeOneTime } = (await getConfig()).value;
  const value = dealValue(a.monthly, months, a.oneTime, includeOneTime); const rate = p.exchangeRate || 1;
  if (deal.monthlyValue === a.monthly && deal.oneTimeValue === a.oneTime && deal.contractMonths === months) return;
  const before = { monthlyValue: deal.monthlyValue, oneTimeValue: deal.oneTimeValue, contractMonths: deal.contractMonths, value: deal.value };
  await CrmDeal.updateOne({ _id: deal._id, status: 'OPEN' }, { $set: { monthlyValue: a.monthly, oneTimeValue: a.oneTime, contractMonths: months, value, ...(p.contractMonths ? { monthsAssumed: false } : {}),
    needs: p.items.map((i) => ({ roleId: i.roleId, roleName: i.roleName, posts: i.postsPerDay, multiplier: i.multiplier, monthlyRate: round2(i.unitRate * rate), headcount: i.totalHeadcount, manpower: !i.category || i.category === 'MANPOWER' })) } });
  const ctx: Ctx = { userId, permissions: [], by: 'ERP' };
  await system(deal.accountId, deal._id, `Price follows proforma ${p.number}`, 'ERP', ctx, `${before.monthlyValue} → ${a.monthly} a month`);
  audit(ctx, 'CRM_DEAL_FOLLOWS_PROFORMA', 'CrmDeal', deal._id, { proforma: p.number, monthlyValue: a.monthly, oneTimeValue: a.oneTime, contractMonths: months, value }, before);
}
/** A new version of a proforma belongs to the same deal as the old one. */
export async function onProformaRevised(proformaId: unknown, previousId: unknown, userId?: string) {
  const deal = await CrmDeal.findOneAndUpdate({ proformaIds: previousId, archivedAt: null }, { $addToSet: { proformaIds: proformaId } });
  if (deal) await system(deal.accountId, deal._id, 'New proforma version started', 'ERP', { userId, permissions: [], by: 'ERP' });
}

/** One key per client and end date: whatever happened to that renewal, it is never offered or created twice. */
export const renewalKey = (accountId: unknown, endsAt: Date) => `${accountId}:${endsAt.getFullYear()}-${String(endsAt.getMonth() + 1).padStart(2, '0')}-${String(endsAt.getDate()).padStart(2, '0')}`;
export interface RenewalRow { account: ICrmAccount; contract: ICrmContract | null; endsAt: Date; daysLeft: number; agreed: number; actual: number | null; score: number | null; key: string; companyId: Types.ObjectId | null; siteIds: Types.ObjectId[]; deal: { _id: Types.ObjectId; status: string } | null; renewing: boolean }

/**
 * Agreements that end soon, for the dashboard, the command bar and the renewal agent.
 * A client with an agreement in the CRM is judged by that agreement; the others by
 * the dates on their company and sites in the ERP.
 */
export async function renewals(now = new Date()): Promise<RenewalRow[]> {
  const { renewalDays } = await getSettings();
  const contracts = await CrmContract.find({ status: 'ACTIVE' });
  const withContract = new Set(contracts.map((c) => String(c.accountId)));
  const accounts = await CrmAccount.find({ archivedAt: null, $or: [{ companyId: { $ne: null } }, { _id: { $in: contracts.map((c) => c.accountId) } }] });
  const health = await clientHealth(accounts, now); const rows: Omit<RenewalRow, 'deal' | 'renewing'>[] = [];
  const near = (d: number) => d <= renewalDays && d > -180;
  for (const c of contracts) {
    const account = accounts.find((a) => String(a._id) === String(c.accountId)); const daysLeft = daysUntil(now, c.end); const h = health.get(String(c.accountId));
    if (account && near(daysLeft)) rows.push({ account, contract: c, endsAt: c.end, daysLeft, agreed: Math.ceil(c.needs.filter((n) => n.manpower).reduce((s, n) => s + n.headcount, 0)), actual: h?.actual ?? null, score: h?.score ?? null, key: renewalKey(account._id, c.end), companyId: account.companyId ?? null, siteIds: c.siteIds });
  }
  for (const account of accounts) {
    const h = health.get(String(account._id));
    if (!h || withContract.has(String(account._id)) || h.company.status !== CompanyStatus.ACTIVE || h.daysLeft === null || !near(h.daysLeft)) continue;
    // The sites whose own date ends with it, and the sites that never had a date of their own.
    const siteIds = h.sites.filter((s: any) => s.status === SiteStatus.ACTIVE && (!s.endsAt || Math.abs(daysBetween(new Date(s.endsAt), h.endsAt)) <= 31)).map((s: any) => s._id);
    rows.push({ account, contract: null, endsAt: h.endsAt, daysLeft: h.daysLeft, agreed: h.agreed, actual: h.actual, score: h.score, key: renewalKey(account._id, h.endsAt), companyId: account.companyId ?? null, siteIds });
  }
  const deals = await CrmDeal.find({ 'renewal.key': { $in: rows.map((r) => r.key) }, archivedAt: null }).select('status renewal').lean();
  const open = new Set((await CrmDeal.find({ kind: 'RENEWAL', status: 'OPEN', archivedAt: null, accountId: { $in: rows.map((r) => r.account._id) }, renewal: null }).select('accountId').lean()).map((d) => String(d.accountId)));
  return rows.map((r) => { const d = deals.find((x) => x.renewal?.key === r.key); return { ...r, deal: d ? { _id: d._id as Types.ObjectId, status: d.status } : null, renewing: !!d || open.has(String(r.account._id)) }; }).sort((a, b) => a.daysLeft - b.daysLeft);
}

/** Opens the renewal deal for one agreement. Asked twice, it gives back the same deal. */
export async function startRenewal(input: { accountId?: unknown; contractId?: unknown }, ctx: Ctx): Promise<{ deal: ICrmDeal; made: boolean }> {
  const all = await renewals(); let row: Pick<RenewalRow, 'account' | 'contract' | 'endsAt' | 'key' | 'companyId' | 'siteIds'> | undefined;
  if (input.contractId) {
    const c = await CrmContract.findById(oid(input.contractId, 'agreement')); if (!c) throw ApiError.notFound('Agreement not found');
    if (c.status !== 'ACTIVE') throw ApiError.badRequest('Only an active agreement can be renewed');
    const account = await liveAccount(c.accountId); row = { account, contract: c, endsAt: c.end, key: renewalKey(account._id, c.end), companyId: account.companyId ?? null, siteIds: c.siteIds };
  } else row = all.find((r) => String(r.account._id) === String(input.accountId));
  if (!row) throw ApiError.badRequest('This client has no agreement that ends soon');
  const existing = async () => CrmDeal.findOne({ 'renewal.key': row!.key, archivedAt: null });
  const had = await existing(); if (had) return { deal: had, made: false };
  const { account, contract } = row;
  const last = contract ? null : await CrmDeal.findOne({ accountId: account._id, status: 'WON', archivedAt: null }).sort({ closedAt: -1 });
  const from: any = contract ? { needs: contract.needs, monthlyValue: contract.monthlyValue, months: Math.max(1, monthsBetween(contract.start, contract.end)) } : last ? { needs: last.needs, monthlyValue: last.monthlyValue, months: last.contractMonths } : null;
  let deal: ICrmDeal;
  try {
    deal = await createDeal({ accountId: account._id, title: `${account.name}: renewal`, kind: 'RENEWAL', source: 'Existing client', expectedCloseDate: row.endsAt, siteName: last?.siteName ?? contract?.properties[0], siteAddress: last?.siteAddress, nextStep: 'Ask the client about renewing', nextStepAt: new Date(Date.now() + 2 * 86_400_000) }, ctx, {
      renewal: { key: row.key, endsAt: row.endsAt, contractId: (contract?._id as any) ?? null, companyId: row.companyId, siteIds: row.siteIds },
      ...(contract?.renewalOwnerId ? { ownerId: contract.renewalOwnerId } : account.ownerId ? { ownerId: account.ownerId } : {}),
      ...(from ? { needs: from.needs, monthlyValue: from.monthlyValue, contractMonths: from.months, monthsAssumed: true, value: dealValue(from.monthlyValue, from.months, 0, true) } : {}),
    } as any);
  } catch (e: any) { const other = e?.code === 11000 ? await existing() : null; if (other) return { deal: other, made: false }; throw e; }
  if (contract) await CrmContract.updateOne({ _id: contract._id }, { $set: { renewalDealId: deal._id } });
  await system(account._id, deal._id, contract ? `Renewal of ${contract.number} opened` : 'Renewal opened', ctx.by || 'USER', ctx);
  audit(ctx, 'CRM_RENEWAL_START', 'CrmDeal', deal._id, { key: row.key, contract: contract?.number ?? null });
  return { deal, made: true };
}
/** Whole months an agreement runs, counting its last day. */
export const monthsBetween = (start: Date, end: Date) => { const last = new Date(end); last.setDate(last.getDate() + 1); return (last.getFullYear() - start.getFullYear()) * 12 + last.getMonth() - start.getMonth() + (last.getDate() - start.getDate() >= 15 ? 1 : 0); };
