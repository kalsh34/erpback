import { Types } from 'mongoose';
import { CrmAccount, CrmContact, CrmDeal, ICrmDeal, ICrmHandover, ICrmLocation } from '../../models/Crm';
import { CrmContract } from '../../models/CrmSales';
import { Company } from '../../models/Company';
import { Site } from '../../models/Site';
import { User } from '../../models/User';
import { Proforma, ProformaStatus } from '../../models/Proforma';
import { ProformaService } from '../marketing/proforma.service';
import { CompanyService } from '../hr/companies/company.service';
import { SiteService } from '../hr/sites/site.service';
import { ApiError } from '../../common/ApiError';
import { PERMISSIONS, SiteStatus, SiteType } from '../../types';
import { bi, nameKey } from './crm.engine';
import { Ctx, assertChange, assertSee, audit, date, has, liveAccount, liveDeal, need, num, oid, str, system } from './crm.core';
import { getConfig } from './crm.config';
import { staffing } from './crm.erp';
import { tell, usersWith } from './crm.notify';

/**
 * WON DEAL → OPERATIONS, in two steps by two sides. Sales sends a complete
 * package. Operations accepts it, or sends it back with a reason. Only accepting
 * touches companies and sites, and it never assigns a guard or changes a payroll.
 */
type State = 'NOT_READY' | 'READY' | ICrmHandover['state'];
/** Deals handed over before this version were finished in one step. */
const stateOf = (d: Pick<ICrmDeal, 'handoff'>): ICrmHandover['state'] | null => (!d.handoff ? null : (d.handoff.state as string) === 'DONE' ? 'COMPLETED' : d.handoff.state);
const endOf = (start: Date, months: number) => { const e = new Date(start); e.setMonth(e.getMonth() + months); e.setDate(e.getDate() - 1); return e; };
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const auditCtx = (ctx: Ctx) => (ctx.userId ? { userId: ctx.userId, ip: ctx.ip, ua: ctx.ua } : undefined);

async function companyFor(account: { companyId?: unknown; name: string }) {
  return account.companyId ? Company.findById(account.companyId).select('name code agreementStartDate agreementEndDate').lean() : Company.findOne({ name: new RegExp(`^${esc(account.name)}$`, 'i') }).select('name code agreementStartDate agreementEndDate').lean();
}
/** What Operations needs before they can start. */
async function readiness(deal: ICrmDeal) {
  const [contacts, contract, cfg] = await Promise.all([CrmContact.find({ accountId: deal.accountId, archivedAt: null }).lean(), CrmContract.findOne({ dealId: deal._id, live: true }).select('number status').lean(), getConfig()]);
  const rows = [
    { key: 'won', ok: deal.status === 'WON', text: bi('The deal is won', 'ስምምነቱ አሸንፏል') },
    { key: 'contact', ok: contacts.some((c) => c.phone || c.email), text: bi('A person at the client, with a phone or email', 'ስልክ ወይም ኢሜይል ያለው የደንበኛው ተጠሪ') },
    { key: 'posts', ok: deal.needs.length > 0, text: bi('The guard posts and how they are covered', 'የጥበቃ ቦታዎች እና ሽፋናቸው') },
    { key: 'price', ok: deal.monthlyValue > 0 || deal.oneTimeValue > 0, text: bi('An agreed price', 'የተስማማ ዋጋ') },
    ...(cfg.closing.contract ? [{ key: 'contract', ok: contract?.status === 'ACTIVE', text: bi('A signed agreement', 'የተፈረመ ውል') }] : []),
  ];
  return { rows, contacts, contract, ready: rows.every((r) => r.ok) };
}

export async function handoverView(dealId: unknown, ctx: Ctx) {
  const deal = await liveDeal(dealId); const receiver = has(ctx, PERMISSIONS.CRM_HANDOVER);
  if (!receiver) assertSee(deal, ctx);
  const account = await liveAccount(deal.accountId); const [{ rows, contacts, contract, ready }, company, staff] = await Promise.all([readiness(deal), companyFor(account), staffing(deal, ctx)]);
  const state: State = stateOf(deal) ?? (ready ? 'READY' : 'NOT_READY'); const renewal = deal.renewal;
  const sites = await Site.find({ status: SiteStatus.ACTIVE }).select('siteName siteCode location companyId client agreedManpower agreementEndDate').lean();
  const mine = sites.filter((s) => (company && String(s.companyId) === String(company._id)) || (!s.companyId && s.client && nameKey(s.client) === account.nameKey) || nameKey(s.siteName) === nameKey(deal.siteName || account.name));
  const old = renewal ? sites.filter((s) => renewal.siteIds.some((id) => String(id) === String(s._id))) : [];
  const start = renewal ? new Date(new Date(renewal.endsAt).getTime() + 86_400_000) : deal.expectedCloseDate && deal.expectedCloseDate > new Date() ? deal.expectedCloseDate : new Date();
  const locations: ICrmLocation[] = old.length
    ? old.map((s) => ({ key: String(s._id), siteName: s.siteName, location: s.location, siteType: SiteType.COMMERCIAL, siteCode: s.siteCode, guards: s.agreedManpower || 0, siteId: s._id as Types.ObjectId }))
    : [{ key: 'l1', siteName: deal.siteName || account.name, location: deal.siteAddress || account.address || account.city, siteType: SiteType.COMMERCIAL, siteCode: '', guards: staff.needed, siteId: null }];
  const users = new Map((await User.find({ _id: { $in: (deal.handoff?.log ?? []).map((l) => l.by) } }).select('firstName lastName').lean()).map((u) => [String(u._id), `${u.firstName} ${u.lastName}`.trim()]));
  return {
    deal: { _id: deal._id, code: deal.code, title: deal.title, monthlyValue: deal.monthlyValue, oneTimeValue: deal.oneTimeValue, contractMonths: deal.contractMonths, value: deal.value, kind: deal.kind },
    account: { _id: account._id, name: account.name, nameAm: account.nameAm, phone: account.phone, address: account.address, tin: account.tin }, state, checks: rows, contract, company, willCreateCompany: !company, needed: staff.needed, toHire: staff.toHire,
    package: deal.handoff ? { ...deal.handoff, locations: deal.handoff.locations ?? [] } : { kind: renewal ? 'RENEWAL' : 'NEW_SITES', locations, start, end: endOf(start, deal.contractMonths), requirements: '', note: '' },
    contacts: contacts.map((c) => ({ name: c.name, position: c.position, phone: c.phone, email: c.email })), posts: deal.needs.map((n) => ({ roleName: n.roleName, posts: n.posts, headcount: n.headcount, manpower: n.manpower })),
    log: (deal.handoff?.log ?? []).map((l) => ({ ...l, byName: users.get(String(l.by)) ?? '' })), sites: mine.map((s) => ({ _id: s._id, siteName: s.siteName, siteCode: s.siteCode, location: s.location, linked: !!s.companyId })),
    can: { send: has(ctx, PERMISSIONS.CRM_HANDOFF) && (state === 'READY' || state === 'RETURNED') && ready, receive: receiver && ['PENDING', 'FAILED'].includes(state), complete: receiver && state === 'ACCEPTED', createCompany: !!company || has(ctx, PERMISSIONS.COMPANY_CREATE) },
  };
}

async function readLocations(raw: unknown, account: { companyId?: unknown }): Promise<ICrmLocation[]> {
  if (!Array.isArray(raw) || !raw.length || raw.length > 30) throw ApiError.badRequest('Add between 1 and 30 locations');
  const seen = new Set<string>();
  return Promise.all(raw.map(async (r: any, i) => {
    const siteName = str(r?.siteName, 200); const location = str(r?.location, 300); const guards = Math.ceil(num(r?.guards ?? 0, 'Guards', 0, 10_000)); const siteCode = str(r?.siteCode, 40).toUpperCase();
    const siteType = String(r?.siteType || SiteType.COMMERCIAL); if (!Object.values(SiteType).includes(siteType as SiteType)) throw ApiError.badRequest('Choose a valid site type');
    let siteId: Types.ObjectId | null = null;
    if (r?.siteId) {
      siteId = oid(r.siteId, 'site'); if (seen.has(String(siteId))) throw ApiError.badRequest('The same site is in the list twice'); seen.add(String(siteId));
      const s = await Site.findById(siteId).select('companyId siteName').lean(); if (!s) throw ApiError.badRequest('That site no longer exists');
      if (s.companyId && account.companyId && String(s.companyId) !== String(account.companyId)) throw ApiError.badRequest(`${s.siteName} belongs to another client`);
    } else {
      if (!siteName || !location) throw ApiError.badRequest(`Location ${i + 1} needs a name and an address`);
      if (siteCode) { if (seen.has(siteCode)) throw ApiError.badRequest(`Site code ${siteCode} is used twice`); seen.add(siteCode); if (await Site.exists({ siteCode })) throw ApiError.conflict(`Site code ${siteCode} is already used`); }
    }
    return { key: str(r?.key, 40) || `l${i + 1}`, siteName, location, siteType, siteCode, guards, siteId };
  }));
}

export async function sendHandover(dealId: unknown, input: Record<string, any>, ctx: Ctx) {
  need(ctx, 'send a deal to Operations', PERMISSIONS.CRM_HANDOFF);
  const deal = await liveDeal(dealId); assertChange(deal, ctx);
  if (deal.status !== 'WON') throw ApiError.badRequest('Only a won deal can be handed to Operations');
  const now = stateOf(deal); if (now && now !== 'RETURNED') throw ApiError.conflict('This deal was already handed to Operations');
  const { rows, contacts, contract } = await readiness(deal); const missing = rows.filter((r) => !r.ok);
  if (missing.length) throw ApiError.badRequest(`Operations still needs: ${missing.map((m) => m.text.en).join(', ')}`);
  const account = await liveAccount(deal.accountId); const view = await handoverView(deal._id, ctx);
  const locations = await readLocations(input.locations ?? view.package.locations, account);
  const start = date(input.start ?? view.package.start, 'Start date'); if (!start) throw ApiError.badRequest('Enter the start date');
  const end = date(input.end, 'End date') ?? endOf(start, deal.contractMonths); if (end <= start) throw ApiError.badRequest('The end date must be after the start date');
  const proforma = deal.proformaIds.length ? await Proforma.findOne({ _id: { $in: deal.proformaIds }, status: ProformaStatus.ACCEPTED }).sort({ updatedAt: -1 }).select('number').lean() : null;
  const at = new Date(); const by = ctx.userId ? oid(ctx.userId) : null; const note = str(input.note, 1000);
  const handoff: ICrmHandover = {
    state: 'PENDING', kind: deal.renewal ? 'RENEWAL' : 'NEW_SITES', locations, start, end, requirements: str(input.requirements, 4000), note, contractId: (contract?._id as any) ?? null, proformaNumber: proforma?.number ?? '',
    contacts: contacts.map((c) => ({ name: c.name, position: c.position, phone: c.phone, email: c.email })), posts: deal.needs.map((n) => ({ roleName: n.roleName, posts: n.posts, headcount: n.headcount, manpower: n.manpower })),
    at, by: by as any, log: [...(deal.handoff?.log ?? []), { state: 'PENDING', at, by, note }],
  };
  const sent = await CrmDeal.findOneAndUpdate({ _id: deal._id, status: 'WON', $or: [{ handoff: null }, { 'handoff.state': 'RETURNED' }] }, { $set: { handoff } }, { new: true });
  if (!sent) throw ApiError.conflict('This deal was already handed to Operations');
  await system(deal.accountId, deal._id, 'Sent to Operations', 'USER', ctx, note); audit(ctx, 'CRM_HANDOVER_SEND', 'CrmDeal', deal._id, { locations, start, end });
  await tell('handovers', await usersWith(PERMISSIONS.CRM_HANDOVER), { title: 'New handover from Sales', message: `${account.name}: ${locations.map((l) => l.siteName).join(', ')}. Starts ${start.toISOString().slice(0, 10)}. Check it and accept it or send it back.`, link: `/crm/handovers/${deal._id}` });
  return handoverView(deal._id, ctx);
}

export async function returnHandover(dealId: unknown, whyRaw: unknown, ctx: Ctx) {
  need(ctx, 'send a handover back', PERMISSIONS.CRM_HANDOVER);
  const why = str(whyRaw, 1000); if (!why) throw ApiError.badRequest('Write what has to be corrected');
  const deal = await liveDeal(dealId); const at = new Date(); const by = oid(ctx.userId);
  const done = await CrmDeal.findOneAndUpdate({ _id: deal._id, 'handoff.state': { $in: ['PENDING', 'FAILED'] }, 'handoff.locations.done': { $ne: true } }, { $set: { 'handoff.state': 'RETURNED' }, $push: { 'handoff.log': { state: 'RETURNED', at, by, note: why } } }, { new: true });
  if (!done) throw ApiError.badRequest('Only a handover that still waits can be sent back');
  await system(deal.accountId, deal._id, 'Operations sent the handover back', 'USER', ctx, why); audit(ctx, 'CRM_HANDOVER_RETURN', 'CrmDeal', deal._id, { why });
  await tell('handovers', [deal.ownerId, deal.handoff?.by], { title: 'Handover sent back', message: `${deal.title}: ${why}`, type: 'WARNING', link: `/crm/deals/${deal._id}` });
  return handoverView(deal._id, ctx);
}

/** Next free VSP-T number, the way the site list already counts. */
async function nextSiteCode(taken: Set<string>) {
  const top = (await Site.find({ siteCode: /^VSP-T\d+$/i }).select('siteCode').lean()).map((s) => Number(s.siteCode.replace(/\D/g, ''))).sort((a, b) => b - a)[0] ?? 0;
  for (let n = top + 1; ; n++) { const code = `VSP-T${n}`; if (!taken.has(code)) { taken.add(code); return code; } }
}
/**
 * Operations says yes. New places become sites once, places we already guard are
 * reused, and a renewal moves the end date of the agreement it renews. Each finished
 * location is remembered, so a retry after a failure goes on where it stopped.
 */
export async function acceptHandover(dealId: unknown, input: Record<string, any>, ctx: Ctx) {
  need(ctx, 'accept a handover', PERMISSIONS.CRM_HANDOVER);
  const deal = await liveDeal(dealId); const account = await liveAccount(deal.accountId); const stale = new Date(Date.now() - 60_000);
  const st = stateOf(deal); if (st === 'ACCEPTED' || st === 'COMPLETED') throw ApiError.conflict('This handover was already accepted');
  const company = await companyFor(account);
  if (!company) need(ctx, 'add the client to the company list. Ask an administrator to add it first', PERMISSIONS.COMPANY_CREATE);
  const edits = Array.isArray(input.locations) ? input.locations : [];
  const planned = (deal.handoff?.locations ?? []).map((l) => { const e = l.done ? null : edits.find((x: any) => x?.key === l.key); return e ? { ...l, siteName: e.siteName ?? l.siteName, location: e.location ?? l.location, siteType: e.siteType ?? l.siteType, siteCode: e.siteCode ?? l.siteCode, guards: e.guards ?? l.guards, siteId: e.siteId === undefined ? l.siteId : e.siteId || null } : l; });
  // A site made by an earlier try that stopped halfway is taken over, not made again.
  for (const l of planned) if (!l.done && !l.siteId && l.siteCode && company) { const made = await Site.findOne({ siteCode: String(l.siteCode).toUpperCase(), companyId: company._id, createdAt: { $gte: deal.handoff!.at ?? new Date() } }).select('_id').lean(); if (made) l.siteId = made._id as Types.ObjectId; }
  const todo = planned.filter((l) => !l.done);
  const open = todo.length ? await readLocations(todo.map((l) => ({ ...l, siteCode: l.siteId ? '' : l.siteCode })), { companyId: company?._id }) : [];
  const taken = new Set<string>(open.map((l) => l.siteCode)); const locations: ICrmLocation[] = [];
  for (const l of planned) { const n = l.done ? l : open[todo.indexOf(l)]; locations.push({ ...n, siteCode: n.siteId || n.siteCode ? n.siteCode : await nextSiteCode(taken) }); }

  // One at a time: whoever claims it first does the work.
  const claimed = await CrmDeal.findOneAndUpdate({ _id: deal._id, status: 'WON', $or: [{ 'handoff.state': { $in: ['PENDING', 'FAILED'] } }, { 'handoff.state': 'RUNNING', 'handoff.startedAt': { $lt: stale } }] },
    { $set: { 'handoff.state': 'RUNNING', 'handoff.startedAt': new Date(), 'handoff.locations': locations } }, { new: true });
  if (!claimed) throw ApiError.conflict(st === 'RUNNING' ? 'Somebody is accepting this handover right now' : 'This handover is not waiting for Operations');
  const h = claimed.handoff!; const { start, end } = { start: new Date(h.start), end: new Date(h.end) };
  try {
    let companyId = h.companyId ?? (company?._id as Types.ObjectId | undefined);
    if (!companyId) companyId = (await CompanyService.create({ name: account.name, phone: account.phone || undefined, email: account.email || undefined, tin: account.tin || undefined, address: account.address || undefined, agreementStartDate: start, agreementEndDate: end } as any, auditCtx(ctx)))._id as Types.ObjectId;
    await CrmDeal.updateOne({ _id: deal._id }, { 'handoff.companyId': companyId });
    if (!account.companyId) { account.companyId = companyId as any; account.status = 'CUSTOMER'; await account.save(); }
    if (h.kind === 'RENEWAL' && company && (!company.agreementEndDate || new Date(company.agreementEndDate) < end)) {
      await CompanyService.update(String(companyId), { agreementEndDate: end } as any, auditCtx(ctx));
      audit(ctx, 'CRM_RENEWAL_APPLIED', 'Company', companyId, { agreementEndDate: end, deal: deal.code }, { agreementEndDate: company.agreementEndDate });
    }
    for (const [i, l] of h.locations.entries()) {
      if (l.done) continue;
      let siteId = l.siteId ?? null;
      if (siteId) {
        const old = (await Site.findById(siteId).lean())!;
        const set: Record<string, unknown> = { agreementEndDate: end, ...(h.kind === 'RENEWAL' && old.agreementStartDate ? {} : { agreementStartDate: start }), ...(l.guards && l.guards !== old.agreedManpower ? { agreedManpower: l.guards } : {}), ...(old.companyId ? {} : { companyId }) };
        await SiteService.update(String(siteId), set as any, auditCtx(ctx));
        audit(ctx, 'CRM_RENEWAL_APPLIED', 'Site', siteId, { ...set, deal: deal.code }, Object.fromEntries(Object.keys(set).map((k) => [k, (old as any)[k] ?? null])));
      } else {
        siteId = (await SiteService.create({ siteName: l.siteName, siteCode: l.siteCode, location: l.location, siteType: l.siteType, companyId, client: account.name, agreedManpower: l.guards, actualManpower: 0, agreementStartDate: start, agreementEndDate: end, address: l.location } as any, auditCtx(ctx)))._id as Types.ObjectId;
      }
      await CrmDeal.updateOne({ _id: deal._id }, { [`handoff.locations.${i}.siteId`]: siteId, [`handoff.locations.${i}.done`]: true, ...(i === 0 ? { 'handoff.siteId': siteId } : {}) }); l.siteId = siteId;
    }
    const siteIds = h.locations.map((l) => l.siteId!).filter(Boolean);
    if (h.contractId) await CrmContract.updateOne({ _id: h.contractId }, { $addToSet: { siteIds: { $each: siteIds } } });
    const p = deal.proformaIds.length ? await Proforma.findOne({ _id: { $in: deal.proformaIds }, status: ProformaStatus.ACCEPTED }).sort({ updatedAt: -1 }) : null;
    if (p) await ProformaService.setStatus(String(p._id), ProformaStatus.CONVERTED, ctx);
    const at = new Date(); const note = str(input.note, 1000);
    await CrmDeal.updateOne({ _id: deal._id }, { $set: { 'handoff.state': 'ACCEPTED' }, $push: { 'handoff.log': { state: 'ACCEPTED', at, by: oid(ctx.userId), note } } });
    const list = h.locations.map((l) => l.siteName).join(', '); const guards = h.locations.reduce((s, l) => s + l.guards, 0);
    await system(deal.accountId, deal._id, `Accepted by Operations: ${list}`, 'USER', ctx, note); audit(ctx, 'CRM_HANDOVER_ACCEPT', 'CrmDeal', deal._id, { companyId, siteIds });
    await tell('handovers', [deal.ownerId, h.by], { title: 'Operations accepted the handover', message: `${deal.title}: ${list}`, type: 'SUCCESS', link: `/crm/deals/${deal._id}` });
    if (h.kind === 'NEW_SITES') await tell('handovers', (await usersWith(PERMISSIONS.GUARD_ASSIGN_SITE)).filter((u) => u !== ctx.userId), { title: 'New site to staff', message: `${account.name}: ${list}. ${guards} guards from ${start.toISOString().slice(0, 10)}.`, link: `/sites/${siteIds[0]}` });
    return handoverView(deal._id, ctx);
  } catch (e) {
    await CrmDeal.updateOne({ _id: deal._id, 'handoff.state': 'RUNNING' }, { $set: { 'handoff.state': 'FAILED' }, $push: { 'handoff.log': { state: 'FAILED', at: new Date(), by: oid(ctx.userId), note: ((e as Error).message || '').slice(0, 300) } } });
    throw e;
  }
}
export async function completeHandover(dealId: unknown, noteRaw: unknown, ctx: Ctx) {
  need(ctx, 'finish a handover', PERMISSIONS.CRM_HANDOVER);
  const deal = await liveDeal(dealId); const note = str(noteRaw, 1000);
  const done = await CrmDeal.findOneAndUpdate({ _id: deal._id, 'handoff.state': 'ACCEPTED' }, { $set: { 'handoff.state': 'COMPLETED' }, $push: { 'handoff.log': { state: 'COMPLETED', at: new Date(), by: oid(ctx.userId), note } } });
  if (!done) throw ApiError.badRequest('Only an accepted handover can be finished');
  await system(deal.accountId, deal._id, 'Handover finished: the service is running', 'USER', ctx, note); audit(ctx, 'CRM_HANDOVER_COMPLETE', 'CrmDeal', deal._id, { note });
  await tell('handovers', [deal.ownerId], { title: 'Handover finished', message: `${deal.title}: the service is running.`, type: 'SUCCESS', link: `/crm/deals/${deal._id}` });
  return handoverView(deal._id, ctx);
}

/** The Operations inbox. It shows the package, not the rest of the CRM. */
export async function handoverList(state: string) {
  const filter: Record<string, unknown> = { archivedAt: null, status: 'WON', handoff: { $ne: null } };
  if (state === 'WAITING') filter['handoff.state'] = { $in: ['PENDING', 'FAILED', 'RUNNING'] }; else if (['RETURNED', 'ACCEPTED'].includes(state)) filter['handoff.state'] = state; else if (state === 'COMPLETED') filter['handoff.state'] = { $in: ['COMPLETED', 'DONE'] };
  const deals = await CrmDeal.find(filter).sort({ 'handoff.at': -1 }).limit(200).lean();
  const names = new Map((await CrmAccount.find({ _id: { $in: deals.map((d) => d.accountId) } }).select('name').lean()).map((a) => [String(a._id), a.name]));
  return deals.map((d) => ({ _id: d._id, code: d.code, title: d.title, client: names.get(String(d.accountId)) ?? '', state: stateOf(d as any), kind: d.handoff!.kind ?? 'NEW_SITES', start: d.handoff!.start ?? null, at: d.handoff!.at ?? null, guards: (d.handoff!.locations ?? []).reduce((s, l) => s + (l.guards || 0), 0), locations: (d.handoff!.locations ?? []).map((l) => l.siteName) }));
}
export { stateOf as handoverState };
