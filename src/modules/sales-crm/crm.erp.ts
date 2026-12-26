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
import { CompanyService } from '../hr/companies/company.service';
import { SiteService } from '../hr/sites/site.service';
import { NotificationService } from '../notifications/notification.service';
import { ApiError } from '../../common/ApiError';
import { CompanyStatus, EmployeeCategory, EmployeeStatus, PERMISSIONS, SiteStatus, SiteType } from '../../types';
import { bi, daysBetween, nameKey, phoneKey, round2 } from './crm.engine';
import { Ctx, audit, createDeal, getPipeline, getSettings, has, liveAccount, liveDeal, moveDeal, need, oid, scoreDeals, system } from './crm.core';
import { fire } from './crm.automation';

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
  if (needed && has(ctx, PERMISSIONS.GUARD_PAYROLL_READ)) {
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
    Site.find({ companyId: { $in: ids } }).select('siteName siteCode companyId status agreedManpower actualManpower agreementEndDate').lean(),
    CrmDeal.find({ accountId: { $in: linked.map((a) => a._id) }, status: 'OPEN', kind: 'RENEWAL', archivedAt: null }).select('accountId').lean(),
  ]);
  const counts = new Map((await PrimarySiteAssignment.aggregate([{ $match: { siteId: { $in: sites.map((s) => s._id) }, isCurrent: true } }, { $group: { _id: '$siteId', n: { $sum: 1 } } }])).map((r: any) => [String(r._id), r.n as number]));
  const renewing = new Set(renewals.map((r) => String(r.accountId)));
  for (const a of linked) {
    const company = companies.find((c) => String(c._id) === String(a.companyId));
    if (!company) continue;
    const mine = sites.filter((s) => String(s.companyId) === String(a.companyId));
    const active = mine.filter((s) => s.status === SiteStatus.ACTIVE);
    const rows = mine.map((s) => ({ _id: s._id, name: s.siteName, code: s.siteCode, status: s.status, agreed: s.agreedManpower || 0, actual: counts.get(String(s._id)) ?? s.actualManpower ?? 0, endsAt: s.agreementEndDate ?? null }));
    const live = rows.filter((r) => r.status === SiteStatus.ACTIVE);
    const agreed = live.reduce((s, r) => s + r.agreed, 0);
    // Count each site's own shortage, so extra guards at one site do not hide a gap at another.
    const short = live.reduce((s, r) => s + Math.max(0, r.agreed - r.actual), 0);
    const ends = [company.agreementEndDate, ...active.map((s) => s.agreementEndDate)].filter(Boolean).map((d) => new Date(d as Date)).sort((x, y) => x.getTime() - y.getTime());
    // The first agreement to end. Dates more than 180 days old are old records, not a pending renewal.
    const endsAt = ends.find((d) => daysBetween(d, now) <= 180) ?? null;
    const daysLeft = endsAt ? daysBetween(now, endsAt) : null;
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
  need(ctx, 'create proformas', PERMISSIONS.SERVICE_MANAGE, PERMISSIONS.PROFORMA_ISSUE);
  const deal = await liveDeal(dealId);
  if (deal.status !== 'OPEN') throw ApiError.badRequest('This deal is closed');
  if (!deal.needs.length) throw ApiError.badRequest('Add the guard posts this client needs first');
  const draft = await Proforma.findOne({ _id: { $in: deal.proformaIds }, status: ProformaStatus.DRAFT });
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
    if (deal.ownerId && deal.status === 'OPEN') await NotificationService.create({ userId: String(deal.ownerId), title: 'Proforma accepted', message: `${deal.title}: ${p.number} was accepted. Mark the deal as won to hand it to Operations.`, type: 'SUCCESS', link: `/crm/deals/${deal._id}` });
    await fire('PROFORMA_ACCEPTED', deal);
  }
}

// ── Won deal → Operations ──────────────────────────────────────────────────
export async function handoffPreview(dealId: unknown, ctx: Ctx) {
  const deal = await liveDeal(dealId); const account = await liveAccount(deal.accountId);
  const company = account.companyId ? await Company.findById(account.companyId).select('name code').lean() : await Company.findOne({ name: new RegExp(`^${account.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i') }).select('name code').lean();
  const last = (await Site.find({ siteCode: /^VSP-T\d+$/i }).select('siteCode').lean()).map((s) => Number(s.siteCode.replace(/\D/g, ''))).sort((a, b) => b - a)[0];
  const check = await staffing(deal, ctx);
  return {
    done: deal.handoff?.state === 'DONE' ? deal.handoff : null, company, willCreateCompany: !company, manpower: check.needed, toHire: check.toHire,
    site: { siteName: deal.siteName || account.name, location: deal.siteAddress || account.address || account.city, siteCode: last ? `VSP-T${last + 1}` : `CRM-${deal.code.replace(/\D/g, '')}`, siteType: SiteType.COMMERCIAL },
    canRun: has(ctx, PERMISSIONS.SITE_CREATE) && (!!company || has(ctx, PERMISSIONS.COMPANY_CREATE)),
  };
}
export async function runHandoff(dealId: unknown, input: Record<string, any>, ctx: Ctx) {
  const deal = await liveDeal(dealId);
  if (deal.status !== 'WON') throw ApiError.badRequest('Only a won deal can be handed to Operations');
  need(ctx, 'create sites', PERMISSIONS.SITE_CREATE);
  const account = await liveAccount(deal.accountId);
  const preview = await handoffPreview(deal._id, ctx);
  if (preview.willCreateCompany) need(ctx, 'create companies', PERMISSIONS.COMPANY_CREATE);
  const start = input.agreementStartDate ? new Date(String(input.agreementStartDate)) : new Date();
  if (Number.isNaN(start.getTime())) throw ApiError.badRequest('Start date is not valid');
  const end = new Date(start); end.setMonth(end.getMonth() + deal.contractMonths); end.setDate(end.getDate() - 1);
  const site = { siteName: String(input.siteName || preview.site.siteName).trim(), siteCode: String(input.siteCode || preview.site.siteCode).trim().toUpperCase(), location: String(input.location || preview.site.location).trim(), siteType: input.siteType || preview.site.siteType };
  if (!site.siteName || !site.siteCode || !site.location) throw ApiError.badRequest('Site name, code and location are required');
  if (!Object.values(SiteType).includes(site.siteType)) throw ApiError.badRequest('Choose a valid site type');
  if (!deal.handoff?.siteId && (await Site.exists({ siteCode: site.siteCode }))) throw ApiError.conflict(`Site code ${site.siteCode} is already used`);

  // One run at a time. Finished steps are remembered, so a retry continues instead of repeating.
  const claimed = await CrmDeal.findOneAndUpdate({ _id: deal._id, status: 'WON', $or: [{ handoff: null }, { 'handoff.state': 'RUNNING', 'handoff.startedAt': { $lt: new Date(Date.now() - 60_000) } }, { 'handoff.state': 'FAILED' }] },
    { $set: { handoff: { ...(deal.handoff || {}), state: 'RUNNING', startedAt: new Date() } } }, { new: true });
  if (!claimed) throw ApiError.conflict('This deal was already handed to Operations');
  const progress: Record<string, any> = { ...claimed.handoff };
  try {
    const manpower = preview.manpower;
    if (!progress.companyId) {
      const company = preview.company ?? (await CompanyService.create({ name: account.name, phone: account.phone || undefined, email: account.email || undefined, tin: account.tin || undefined, address: account.address || undefined, agreementStartDate: start, agreementEndDate: end } as any, ctx.userId ? { userId: ctx.userId, ip: ctx.ip, ua: ctx.ua } : undefined));
      progress.companyId = company._id;
      await CrmDeal.updateOne({ _id: deal._id }, { 'handoff.companyId': company._id });
    }
    if (!account.companyId) { account.companyId = progress.companyId; account.status = 'CUSTOMER'; await account.save(); }
    if (!progress.siteId) {
      const created = await SiteService.create({ ...site, companyId: progress.companyId, client: account.name, agreedManpower: manpower, actualManpower: 0, agreementStartDate: start, agreementEndDate: end, address: deal.siteAddress || undefined } as any, ctx.userId ? { userId: ctx.userId, ip: ctx.ip, ua: ctx.ua } : undefined);
      progress.siteId = created._id;
      await CrmDeal.updateOne({ _id: deal._id }, { 'handoff.siteId': created._id });
    }
    let converted = '';
    if (has(ctx, PERMISSIONS.SERVICE_MANAGE, PERMISSIONS.PROFORMA_ISSUE)) {
      const p = await Proforma.findOne({ _id: { $in: deal.proformaIds }, status: { $in: [ProformaStatus.ACCEPTED, ProformaStatus.ISSUED] } }).sort({ createdAt: -1 });
      if (p) { await ProformaService.setStatus(String(p._id), ProformaStatus.CONVERTED, ctx); converted = p.number; }
    }
    const brief = [`Client: ${account.name}`, `Site: ${site.siteName} (${site.siteCode}), ${site.location}`, `Start: ${start.toISOString().slice(0, 10)}, end: ${end.toISOString().slice(0, 10)}`,
      ...deal.needs.map((n) => `${n.roleName}: ${n.posts} post(s), ${n.headcount} ${n.manpower ? 'people' : 'unit(s)'}`), `Guards needed: ${manpower}. Still to hire: ${preview.toHire}.`, ...(converted ? [`Proforma: ${converted}`] : [])].join('\n');
    await NotificationService.createForPermission(PERMISSIONS.GUARD_ASSIGN_SITE, { title: 'New site to staff', message: brief.replace(/\n/g, ' · ').slice(0, 900), type: 'INFO', link: `/sites/${progress.siteId}` });
    await CrmDeal.updateOne({ _id: deal._id }, { handoff: { state: 'DONE', companyId: progress.companyId, siteId: progress.siteId, at: new Date(), by: ctx.userId } });
    await system(account._id, deal._id, `Handed to Operations: ${site.siteName} (${site.siteCode})`, ctx.by || 'USER', ctx, brief);
    audit(ctx, 'CRM_HANDOFF', 'CrmDeal', deal._id, { companyId: progress.companyId, siteId: progress.siteId, proforma: converted });
    return liveDeal(deal._id);
  } catch (e) {
    const keep = progress.companyId || progress.siteId;
    await CrmDeal.updateOne({ _id: deal._id }, { handoff: keep ? { state: 'FAILED', companyId: progress.companyId, siteId: progress.siteId } : null });
    throw e;
  }
}

/** Agreements that end soon, for Today, the command bar and the renewal agent. */
export async function renewals(now = new Date()) {
  const { renewalDays } = await getSettings();
  const accounts = await CrmAccount.find({ companyId: { $ne: null }, archivedAt: null });
  const health = await clientHealth(accounts, now);
  return accounts.map((a) => ({ account: a, health: health.get(String(a._id)) })).filter((r) => r.health && r.health.company.status === CompanyStatus.ACTIVE && r.health.daysLeft !== null && r.health.daysLeft <= renewalDays && r.health.daysLeft > -180)
    .sort((a, b) => a.health.daysLeft - b.health.daysLeft);
}
