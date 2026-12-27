import { createHash, randomBytes, timingSafeEqual } from 'crypto';
import { Router, Request, Response, NextFunction } from 'express';
import { authenticate } from '../../middleware/auth';
import { authorize } from '../../middleware/rbac';
import { ApiError } from '../../common/ApiError';
import { PERMISSIONS } from '../../types';
import { ServiceRole } from '../../models/ServiceRole';
import { Proforma } from '../../models/Proforma';
import { ProformaSite } from '../../models/ProformaSite';
import { AGENTS, AUTONOMY, CrmAccount, CrmActivity, CrmAgentAction, CrmAutomation, CrmContact, CrmDeal, CrmPipeline, CrmSettings, STAGE_REQUIREMENTS, TRIGGERS } from '../../models/Crm';
import { bi, phoneKey, relationship } from './crm.engine';
import * as core from './crm.core';
import * as erp from './crm.erp';
import * as ai from './crm.ai';
import { decide, runAgents } from './crm.agents';
import { insights, kpis } from './crm.insights';
import { fire } from './crm.automation';

const router = Router();
const { CRM_READ, CRM_WRITE, CRM_DEAL, CRM_CLOSE, CRM_HANDOFF, CRM_AGENT, CRM_ARCHIVE, CRM_SETTINGS, PROFORMA_WRITE } = PERMISSIONS;
type Handler = (req: Request, ctx: core.Ctx) => Promise<unknown>;
const ctxOf = (req: Request): core.Ctx => ({ userId: req.user?.userId, permissions: req.user?.permissions ?? [], ip: req.ip, ua: req.get('user-agent') });
const run = (fn: Handler, status = 200) => async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.method !== 'GET' && (!req.body || typeof req.body !== 'object' || Array.isArray(req.body))) req.body = {};
    res.status(status).json({ success: true, data: (await fn(req, ctxOf(req))) ?? null });
  } catch (e) { next(e); }
};
const q = (req: Request, k: string) => (typeof req.query[k] === 'string' ? (req.query[k] as string).trim() : '');

// ── Leads from the website (key, no login) ─────────────────────────────────
const hash = (s: string) => createHash('sha256').update(s).digest();
const hits = new Map<string, { n: number; until: number }>();
function limit(ip: string) {
  const now = Date.now(); if (hits.size > 5000) for (const [k, v] of hits) if (v.until < now) hits.delete(k);
  const h = hits.get(ip); if (!h || h.until < now) { hits.set(ip, { n: 1, until: now + 60_000 }); return; }
  if (++h.n > 30) throw new ApiError(429, 'Too many requests. Try again in a minute.');
}
router.post('/inbound/lead', run(async (req) => {
  limit(req.ip || '');
  const s = await CrmSettings.findOne({ key: 'main' }).select('+inboundKeyHash');
  const given = String(req.get('x-crm-key') || '');
  if (!s?.inboundKeyHash || !given || !timingSafeEqual(hash(given), Buffer.from(s.inboundKeyHash, 'hex'))) throw ApiError.unauthorized('Invalid key');
  const f = (k: string, max: number) => (typeof req.body[k] === 'string' || typeof req.body[k] === 'number' ? String(req.body[k]).trim().slice(0, max) : '');
  const [name, phone, message, source] = [f('name', 160), f('phone', 40), f('message', 5000), f('source', 80) || 'Website'];
  const rawEmail = f('email', 200).toLowerCase(); const email = /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(rawEmail) ? rawEmail : '';
  const company = f('company', 200) || name;
  if (!company || (!phone && !email)) throw ApiError.badRequest('company (or name) and phone or email are required');
  const web: core.Ctx = { permissions: [], by: 'WEB' };
  const byContact = await CrmContact.findOne({ archivedAt: null, $or: [...(phoneKey(phone) ? [{ phoneKey: phoneKey(phone) }] : []), ...(email ? [{ email }] : []), { _id: null }] });
  const known = (byContact && (await CrmAccount.findOne({ _id: byContact.accountId, archivedAt: null }))) || (await core.findDuplicates({ name: company, phone, email }))[0];
  const account = known ?? (await core.createAccount({ name: company, phone, email, source, allowDuplicate: true }, web));
  const contact = byContact ?? (name ? await core.saveContact(null, { accountId: account._id, name, phone, email }, web) : null);
  let deal = await CrmDeal.findOne({ accountId: account._id, status: 'OPEN', archivedAt: null }).sort({ updatedAt: -1 });
  const isNew = !deal;
  deal ??= await core.createDeal({ accountId: account._id, title: `${account.name}: website request`, source }, web);
  await CrmActivity.create({ type: 'MESSAGE', direction: 'IN', channel: 'WEB', by: 'WEB', accountId: account._id, dealId: deal._id, contactId: contact?._id ?? null, subject: 'Website request', body: message });
  const at = new Date(); await Promise.all([CrmAccount.updateOne({ _id: account._id }, { $max: { lastActivityAt: at } }), CrmDeal.updateOne({ _id: deal._id }, { $max: { lastActivityAt: at } })]);
  await fire('LEAD_INBOUND', deal);
  return { received: true, reference: deal.code, new: isNew };
}, 201));

router.use(authenticate);
router.use(authorize(CRM_READ));
const write = authorize(CRM_WRITE); const deal = authorize(CRM_DEAL); const close = authorize(CRM_CLOSE); const agent = authorize(CRM_AGENT);
const archive = authorize(CRM_ARCHIVE); const manage = authorize(CRM_SETTINGS);

// ── Start screen ───────────────────────────────────────────────────────────
router.get('/setup', run(async (_req, ctx) => {
  const [pipeline, settings, team, roles] = await Promise.all([core.getPipeline(), core.getSettings(), core.owners(), ServiceRole.find({ status: 'ACTIVE' }).sort({ roleName: 1 }).select('roleCode roleName defaultMonthlyRate multiplier allowRateOverride category').lean()]);
  return { pipeline, owners: team, roles, fields: settings.fields, ai: await ai.aiOn(), can: {
    write: core.has(ctx, CRM_WRITE), deal: core.has(ctx, CRM_DEAL), close: core.has(ctx, CRM_CLOSE), handoff: core.has(ctx, CRM_HANDOFF), agent: core.has(ctx, CRM_AGENT),
    archive: core.has(ctx, CRM_ARCHIVE), manage: core.has(ctx, CRM_SETTINGS), quote: core.has(ctx, PROFORMA_WRITE),
  } };
}));
router.get('/pulse', run(async () => {
  const last = await Promise.all([CrmDeal, CrmActivity, CrmAgentAction, CrmAccount].map((M: any) => M.findOne().sort({ updatedAt: -1 }).select('updatedAt').lean()));
  return { at: Math.max(0, ...last.map((x: any) => (x ? new Date(x.updatedAt).getTime() : 0))) };
}));
const queue = async () => {
  const actions = await CrmAgentAction.find({ status: 'PROPOSED' }).sort({ priority: -1, createdAt: 1 }).limit(60).lean();
  const names = new Map((await CrmAccount.find({ _id: { $in: actions.map((a) => a.accountId) } }).select('name').lean()).map((a) => [String(a._id), a.name]));
  return actions.map((a) => ({ ...a, accountName: names.get(String(a.accountId)) || '' }));
};
router.get('/today', run(async (_req, ctx) => {
  const [numbers, actions, due, settings] = await Promise.all([kpis(ctx.userId), queue(), erp.renewals(), core.getSettings()]);
  return { ...numbers, actions, renewals: due.slice(0, 6).map((r) => ({ accountId: r.account._id, name: r.account.name, daysLeft: r.health.daysLeft, agreed: r.health.agreed, actual: r.health.actual, score: r.health.score, renewing: r.health.renewing })), renewalCount: due.length, lastAgentRunAt: settings.lastAgentRunAt };
}));
router.get('/insights', run(() => insights()));

// ── Command bar and note reading ───────────────────────────────────────────
router.post('/ask', run(async (req, ctx) => {
  const pipeline = await core.getPipeline(); const query = await ai.understand(req.body.text, pipeline);
  if (query.intent === 'RENEWALS') return { query, renewals: (await erp.renewals()).map((r) => ({ accountId: r.account._id, name: r.account.name, daysLeft: r.health.daysLeft, agreed: r.health.agreed, actual: r.health.actual, score: r.health.score, renewing: r.health.renewing })) };
  if (query.intent === 'SEARCH') {
    const words = query.words.split(/\s+/).filter(Boolean).slice(0, 6);
    const accounts = words.length ? await CrmAccount.find({ archivedAt: null, $or: words.map((w) => ({ name: core.rx(w) })) }).select('_id name').lean() : [];
    const rows = words.length ? await CrmActivity.find({ type: { $nin: ['SYSTEM', 'DRAFT'] }, $and: words.map((w) => ({ $or: [{ subject: core.rx(w) }, { body: core.rx(w) }, { accountId: { $in: accounts.filter((a) => core.rx(w).test(a.name)).map((a) => a._id) } }] })) }).sort({ at: -1 }).limit(30).lean() : [];
    const names = new Map((await CrmAccount.find({ _id: { $in: rows.map((r) => r.accountId) } }).select('name').lean()).map((a) => [String(a._id), a.name]));
    return { query, activities: rows.map((r) => ({ ...r, accountName: names.get(String(r.accountId)) || '' })) };
  }
  const now = new Date(); const ym = (d: Date) => d.getFullYear() * 12 + d.getMonth();
  const words = query.words.toLowerCase().split(/\s+/).filter(Boolean);
  const deals = (await core.scoreDeals({ status: query.status }, now)).filter((d) => {
    const close = d.expectedCloseDate ? new Date(d.expectedCloseDate) : null; const hay = `${d.title} ${d.account?.name} ${d.account?.nameAm} ${d.code} ${d.competitor}`.toLowerCase();
    return (!query.atRisk || d.atRisk) && (!query.mine || String(d.ownerId) === ctx.userId) && (!query.minValue || d.value >= query.minValue) && (!query.maxValue || d.value <= query.maxValue)
      && (!query.quietDays || (d.facts.daysSinceContact ?? d.facts.ageDays) >= query.quietDays) && (!query.stage || d.stage === query.stage) && words.every((w) => hay.includes(w))
      && (!query.closing || (close && (query.closing === 'OVERDUE' ? close < now : ym(close) === ym(now) + (query.closing === 'NEXT_MONTH' ? 1 : 0))));
  }).sort((a, b) => b.value - a.value).slice(0, 50);
  return { query, deals };
}));
router.post('/capture', write, run((req) => ai.capture(req.body.text)));
/** Saves what the person confirmed after reading a note: client, contact, deal and the note itself. */
router.post('/capture/save', write, run(async (req, ctx) => {
  const b = req.body;
  const found = b.accountId ? await core.liveAccount(b.accountId) : (await core.findDuplicates({ name: b.company, phone: b.phone, email: b.email }))[0];
  const account = found ?? (await core.createAccount({ name: b.company, phone: b.phone, email: b.email, city: b.city, language: b.language, source: b.source || 'Note', allowDuplicate: true }, ctx));
  let contact = null;
  if (b.contact) {
    contact = (await CrmContact.find({ accountId: account._id, archivedAt: null })).find((c) => c.name.toLowerCase() === String(b.contact).trim().toLowerCase() || (phoneKey(b.phone) && c.phoneKey === phoneKey(b.phone))) ?? (await core.saveContact(null, { accountId: account._id, name: b.contact, phone: b.phone, email: b.email }, ctx));
  }
  let deal = b.dealId ? await core.liveDeal(b.dealId) : await CrmDeal.findOne({ accountId: account._id, status: 'OPEN', archivedAt: null }).sort({ updatedAt: -1 });
  const newDeal = !deal && b.createDeal !== false && core.has(ctx, CRM_DEAL);
  if (newDeal) deal = await core.createDeal({ accountId: account._id, title: b.guards ? `${account.name}: ${Number(b.guards)} guards` : account.name, nextStep: b.nextStep, nextStepAt: b.nextStepAt || null, source: b.source || 'Note' }, ctx);
  await core.addActivity({ type: b.type || 'NOTE', accountId: account._id, dealId: deal?._id, contactId: contact?._id, body: b.text, subject: b.guards ? `Needs ${Number(b.guards)} guards` : '', ...(!newDeal && deal && b.nextStep ? { nextStep: b.nextStep, nextStepAt: b.nextStepAt || null } : {}) }, ctx);
  return { accountId: account._id, dealId: deal?._id ?? null, existing: !!found, newDeal };
}, 201));

// ── Suggestions ────────────────────────────────────────────────────────────
router.get('/actions', run((req) => (q(req, 'log') ? CrmAgentAction.find({ status: { $in: ['EXECUTED', 'DISMISSED', 'FAILED'] } }).sort({ decidedAt: -1 }).limit(100).populate('decidedBy', 'firstName lastName').lean() : queue())));
router.post('/actions/run', agent, run((_req, ctx) => runAgents(ctx)));
router.post('/actions/:id/approve', agent, run((req, ctx) => decide(req.params.id, true, ctx)));
router.post('/actions/:id/dismiss', agent, run((req, ctx) => decide(req.params.id, false, ctx)));

// ── Clients ────────────────────────────────────────────────────────────────
router.get('/accounts', run(async (req) => {
  const page = Math.max(1, parseInt(q(req, 'page'), 10) || 1); const size = Math.min(100, Math.max(1, parseInt(q(req, 'limit'), 10) || 50));
  const filter: Record<string, unknown> = { archivedAt: null };
  if (['PROSPECT', 'CUSTOMER', 'FORMER'].includes(q(req, 'status'))) filter.status = q(req, 'status');
  if (q(req, 'search')) filter.$or = ['name', 'nameAm', 'phone', 'email', 'tin', 'city', 'industry', 'tags'].map((k) => ({ [k]: core.rx(q(req, 'search')) }));
  const [rows, total] = await Promise.all([CrmAccount.find(filter).sort({ name: 1 }).skip((page - 1) * size).limit(size).lean(), CrmAccount.countDocuments(filter)]);
  const ids = rows.map((r) => r._id);
  const [health, deals, people] = await Promise.all([erp.clientHealth(rows as any), CrmDeal.aggregate([{ $match: { accountId: { $in: ids }, status: 'OPEN', archivedAt: null } }, { $group: { _id: '$accountId', n: { $sum: 1 }, value: { $sum: '$value' } } }]), CrmContact.aggregate([{ $match: { accountId: { $in: ids }, archivedAt: null } }, { $group: { _id: '$accountId', n: { $sum: 1 } } }])]);
  const by = (xs: any[], id: unknown) => xs.find((x) => String(x._id) === String(id));
  return { rows: rows.map((r) => { const h = health.get(String(r._id)); return { ...r, openDeals: by(deals, r._id)?.n ?? 0, openValue: by(deals, r._id)?.value ?? 0, contacts: by(people, r._id)?.n ?? 0, health: h ? { score: h.score, agreed: h.agreed, actual: h.actual, sites: h.sites.length, daysLeft: h.daysLeft } : null }; }), total, page, pages: Math.ceil(total / size) || 1 };
}));
router.post('/accounts', write, run((req, ctx) => core.createAccount(req.body, ctx), 201));
router.get('/accounts/duplicates', run(async (req) => (await core.findDuplicates({ name: q(req, 'name'), phone: q(req, 'phone'), email: q(req, 'email'), tin: q(req, 'tin') })).map((a) => ({ _id: a._id, name: a.name }))));
router.get('/accounts/:id', run(async (req) => {
  const account = await core.liveAccount(req.params.id); const now = new Date();
  const [contacts, deals, activities, health, proformas] = await Promise.all([
    CrmContact.find({ accountId: account._id, archivedAt: null }).sort({ createdAt: 1 }).lean(), core.scoreDeals({ accountId: account._id }, now), CrmActivity.find({ accountId: account._id }).sort({ at: -1 }).limit(100).populate('createdBy', 'firstName lastName').lean(),
    erp.clientHealth([account], now), account.proformaCompanyId ? Proforma.find({ companyId: account.proformaCompanyId }).sort({ issueDate: -1 }).limit(20).select('number status issueDate validityDate grandTotal').lean() : [],
  ]);
  const talks = activities.filter((a) => core.CONTACT_TYPES.includes(a.type));
  return { account, contacts: contacts.map((c) => ({ ...c, strength: relationship(talks.filter((t) => String(t.contactId) === String(c._id)), now) })), deals, activities, health: health.get(String(account._id)) ?? null, proformas, strength: relationship(talks, now) };
}));
router.put('/accounts/:id', write, run((req, ctx) => core.updateAccount(req.params.id, req.body, ctx)));
router.delete('/accounts/:id', archive, run((req, ctx) => core.archiveAccount(req.params.id, ctx)));
router.post('/accounts/:id/merge', archive, run((req, ctx) => core.mergeAccounts(req.params.id, req.body.fromId, ctx)));
router.post('/contacts', write, run((req, ctx) => core.saveContact(null, req.body, ctx), 201));
router.put('/contacts/:id', write, run((req, ctx) => core.saveContact(req.params.id, req.body, ctx)));
router.delete('/contacts/:id', write, run((req, ctx) => core.archiveContact(req.params.id, ctx)));

// ── Deals ──────────────────────────────────────────────────────────────────
router.get('/deals', run(async (req) => {
  const status = ['WON', 'LOST'].includes(q(req, 'status')) ? q(req, 'status') : 'OPEN';
  return core.scoreDeals({ status, ...(/^[a-f\d]{24}$/i.test(q(req, 'ownerId')) ? { ownerId: q(req, 'ownerId') } : {}) });
}));
router.post('/deals', deal, run((req, ctx) => core.createDeal(req.body, ctx), 201));
router.get('/deals/:id', run(async (req, ctx) => {
  const [deal] = await core.scoreDeals({ _id: core.oid(req.params.id, 'deal') });
  if (!deal) throw ApiError.notFound('Deal not found');
  const now = new Date();
  const [account, contacts, activities, staff, actions] = await Promise.all([
    CrmAccount.findById(deal.accountId).lean(), CrmContact.find({ accountId: deal.accountId, archivedAt: null }).sort({ createdAt: 1 }).lean(),
    CrmActivity.find({ $or: [{ dealId: deal._id }, { accountId: deal.accountId, dealId: null }] }).sort({ at: -1 }).limit(100).populate('createdBy', 'firstName lastName').lean(),
    erp.staffing(deal as any, ctx), CrmAgentAction.find({ dealId: deal._id, status: 'PROPOSED' }).sort({ priority: -1 }).limit(4).lean(),
  ]);
  const sites = account?.proformaCompanyId ? await ProformaSite.find({ companyId: account.proformaCompanyId, status: 'ACTIVE' }).select('siteName address').lean() : [];
  const talks = activities.filter((a) => core.CONTACT_TYPES.includes(a.type));
  return { deal, account, contacts: contacts.map((c) => ({ ...c, strength: relationship(talks.filter((t) => String(t.contactId) === String(c._id)), now) })), activities, staffing: staff, actions, sites };
}));
router.put('/deals/:id', deal, run((req, ctx) => core.updateDeal(req.params.id, req.body, ctx)));
router.delete('/deals/:id', archive, run((req, ctx) => core.archiveDeal(req.params.id, ctx)));
router.post('/deals/:id/move', deal, run((req, ctx) => core.moveDeal(req.params.id, req.body.stage, req.body.from, ctx)));
router.post('/deals/:id/win', close, run((req, ctx) => core.closeDeal(req.params.id, 'WON', req.body, ctx)));
router.post('/deals/:id/lose', close, run((req, ctx) => core.closeDeal(req.params.id, 'LOST', req.body, ctx)));
router.post('/deals/:id/reopen', close, run((req, ctx) => core.reopenDeal(req.params.id, ctx)));
router.post('/deals/:id/quote', deal, run((req, ctx) => erp.createQuote(req.params.id, req.body, ctx), 201));
router.get('/deals/:id/handoff', run((req, ctx) => erp.handoffPreview(req.params.id, ctx)));
router.post('/deals/:id/handoff', authorize(CRM_HANDOFF), run((req, ctx) => erp.runHandoff(req.params.id, req.body, ctx)));
router.post('/deals/:id/draft', deal, run((req, ctx) => ai.draftMessage(req.params.id, req.body, ctx), 201));
router.get('/deals/:id/brief', run((req) => ai.meetingBrief(req.params.id)));
router.post('/drafts', write, run(async (req, ctx) => {
  const ids = Array.isArray(req.body.dealIds) ? [...new Set(req.body.dealIds.map(String))].slice(0, 25) : []; let made = 0; const skipped: string[] = [];
  for (const id of ids) { try { if (await CrmActivity.exists({ dealId: core.oid(id), type: 'DRAFT' })) { skipped.push(String(id)); continue; } await ai.draftMessage(id, { plain: true }, ctx); made++; } catch { skipped.push(String(id)); } }
  return { made, skipped: skipped.length };
}, 201));
router.get('/drafts', run(async () => {
  const rows = await CrmActivity.find({ type: 'DRAFT' }).sort({ createdAt: -1 }).limit(100).lean();
  const [people, accounts] = await Promise.all([CrmContact.find({ _id: { $in: rows.map((r) => r.contactId) } }).select('name phone email doNotContact').lean(), CrmAccount.find({ _id: { $in: rows.map((r) => r.accountId) } }).select('name').lean()]);
  return rows.map((r) => ({ ...r, contact: people.find((p) => String(p._id) === String(r.contactId)) ?? null, accountName: accounts.find((a) => String(a._id) === String(r.accountId))?.name ?? '' }));
}));

// ── Timeline ───────────────────────────────────────────────────────────────
router.post('/activities', write, run((req, ctx) => core.addActivity(req.body, ctx), 201));
router.put('/activities/:id', write, run((req, ctx) => core.updateActivity(req.params.id, req.body, ctx)));
router.delete('/activities/:id', write, run((req, ctx) => core.deleteActivity(req.params.id, ctx)));

// ── Import and settings ────────────────────────────────────────────────────
router.get('/import', manage, run(async () => { const p = await erp.importPreview(); return { total: p.rows.length, fresh: p.rows.filter((r) => !r.matches).length, matched: p.rows.filter((r) => r.matches).length, openProformas: p.openProformas, sample: p.rows.slice(0, 8).map((r) => ({ name: r.name, from: r.from, matches: r.matches?.name ?? '' })) }; }));
router.post('/import', manage, run((_req, ctx) => erp.importFromErp(ctx)));
router.get('/settings', manage, run(async () => ({ settings: await core.getSettings(), automations: await CrmAutomation.find().sort({ createdAt: 1 }).lean(), pipeline: await core.getPipeline(), aiAvailable: (await import('../assistant/llmClient')).isAssistantConfigured() })));
router.put('/settings', manage, run(async (req, ctx) => {
  const s = await core.getSettings(); const b = req.body; const int = (v: unknown, lo: number, hi: number, label: string) => { const n = Number(v); if (!Number.isInteger(n) || n < lo || n > hi) throw ApiError.badRequest(`${label} must be a whole number between ${lo} and ${hi}`); return n; };
  if (b.autonomy !== undefined) {
    const next = { ...s.autonomy };
    for (const [k, v] of Object.entries(b.autonomy || {})) { if (!AGENTS.includes(k as any) || !AUTONOMY.includes(v as any)) throw ApiError.badRequest('Unknown agent or level'); next[k] = v as any; }
    s.autonomy = next; s.markModified('autonomy');
  }
  if (b.followUpDays !== undefined) s.followUpDays = int(b.followUpDays, 1, 90, 'Follow-up days');
  if (b.renewalDays !== undefined) s.renewalDays = int(b.renewalDays, 7, 365, 'Renewal days');
  if (b.monthlyTarget !== undefined) s.monthlyTarget = int(b.monthlyTarget, 0, 1e12, 'Monthly target');
  if (b.aiWriting !== undefined) s.aiWriting = b.aiWriting === true;
  if (b.fields !== undefined) {
    if (!Array.isArray(b.fields) || b.fields.length > 40) throw ApiError.badRequest('At most 40 custom fields');
    const seen = new Set<string>();
    s.fields = b.fields.map((f: any) => {
      const label = String(f?.label ?? '').trim().slice(0, 60); if (!label) throw ApiError.badRequest('Every custom field needs a name');
      const key = typeof f?.key === 'string' && /^[a-z0-9_]{1,40}$/.test(f.key) ? f.key : `f_${randomBytes(4).toString('hex')}`; if (seen.has(key)) throw ApiError.badRequest('Two fields have the same key'); seen.add(key);
      if (!['deal', 'account'].includes(f.entity) || !['text', 'number', 'date', 'select', 'yesno'].includes(f.type)) throw ApiError.badRequest('Unknown field type');
      const options = f.type === 'select' ? (Array.isArray(f.options) ? f.options : []).map((o: unknown) => String(o).trim().slice(0, 60)).filter(Boolean).slice(0, 30) : []; if (f.type === 'select' && !options.length) throw ApiError.badRequest(`Add choices for "${label}"`);
      return { key, label, entity: f.entity, type: f.type, options };
    }) as any;
  }
  await s.save(); core.audit(ctx, 'CRM_SETTINGS_UPDATE', 'CrmSettings', s._id, b); return s;
}));
/** The key is shown once. Only its fingerprint is stored. */
router.post('/settings/inbound-key', manage, run(async (req, ctx) => {
  await core.getSettings();
  if (req.body.off === true) { await CrmSettings.updateOne({ key: 'main' }, { inboundKeyHash: '', inboundKeyHint: '' }); core.audit(ctx, 'CRM_INBOUND_KEY_OFF', 'CrmSettings', 'main'); return { key: '' }; }
  const key = `crm_${randomBytes(24).toString('hex')}`;
  await CrmSettings.updateOne({ key: 'main' }, { inboundKeyHash: hash(key).toString('hex'), inboundKeyHint: key.slice(-4) }); core.audit(ctx, 'CRM_INBOUND_KEY_NEW', 'CrmSettings', 'main'); return { key };
}));
router.put('/pipeline', manage, run(async (req, ctx) => {
  const p = await core.getPipeline(); const rows = req.body.stages;
  if (!Array.isArray(rows) || rows.length < 2 || rows.length > 12) throw ApiError.badRequest('A pipeline needs between 2 and 12 stages');
  const keys = new Set<string>();
  const stages = rows.map((r: any) => {
    const en = String(r?.name?.en ?? '').trim().slice(0, 40); if (!en) throw ApiError.badRequest('Every stage needs a name');
    const old = p.stages.find((s) => s.key === r.key); const key = old ? old.key : `s_${randomBytes(4).toString('hex')}`; if (keys.has(key)) throw ApiError.badRequest('A stage appears twice'); keys.add(key);
    const probability = Number(r.probability); const slaDays = Number(r.slaDays);
    if (!Number.isFinite(probability) || probability < 1 || probability > 99) throw ApiError.badRequest(`Chance for "${en}" must be between 1 and 99`);
    if (!Number.isInteger(slaDays) || slaDays < 1 || slaDays > 365) throw ApiError.badRequest(`Target days for "${en}" must be between 1 and 365`);
    return { key, name: bi(en, String(r?.name?.am ?? '').trim().slice(0, 40) || en), probability, slaDays, color: /^#[0-9a-f]{6}$/i.test(r.color) ? r.color : '#3b82f6', requires: (Array.isArray(r.requires) ? r.requires : []).filter((x: any) => STAGE_REQUIREMENTS.includes(x)) };
  });
  const removed = p.stages.filter((s) => !keys.has(s.key));
  const stuck = await CrmDeal.countDocuments({ pipelineId: p._id, status: 'OPEN', archivedAt: null, stage: { $in: removed.map((s) => s.key) } });
  if (stuck) throw ApiError.badRequest(`Move the ${stuck} open deal(s) out of ${removed.map((s) => `"${s.name.en}"`).join(', ')} first`);
  const wanted = String(req.body.proposalStage ?? p.proposalStage);
  await CrmPipeline.updateOne({ _id: p._id }, { stages, proposalStage: keys.has(wanted) ? wanted : '' }); core.audit(ctx, 'CRM_PIPELINE_UPDATE', 'CrmPipeline', p._id, { stages: stages.map((s) => s.name.en) });
  return core.getPipeline();
}));
const ruleData = async (b: any) => {
  if (!TRIGGERS.includes(b.trigger)) throw ApiError.badRequest('Choose when the rule runs');
  if (b.action === 'ASSIGN_OWNER' && !b.ownerId) throw ApiError.badRequest('Choose who the deal goes to');
  if (b.ownerId && !(await core.owners()).some((o) => o._id === String(b.ownerId))) throw ApiError.badRequest('That user cannot own deals');
  return { name: b.name, enabled: b.enabled !== false, trigger: b.trigger, stage: String(b.stage || ''), minValue: Number(b.minValue) || 0, idleDays: Number(b.idleDays) || 7, action: b.action, text: String(b.text || ''), dueInDays: Number(b.dueInDays ?? 1) || 0, ownerId: b.ownerId || null };
};
router.post('/automations', manage, run(async (req, ctx) => { const r = await CrmAutomation.create(await ruleData(req.body)); core.audit(ctx, 'CRM_RULE_CREATE', 'CrmAutomation', r._id, { name: r.name }); return r; }, 201));
router.put('/automations/:id', manage, run(async (req, ctx) => { const r = await CrmAutomation.findByIdAndUpdate(core.oid(req.params.id), await ruleData(req.body), { new: true, runValidators: true }); if (!r) throw ApiError.notFound('Rule not found'); core.audit(ctx, 'CRM_RULE_UPDATE', 'CrmAutomation', r._id, { name: r.name, enabled: r.enabled }); return r; }));
router.delete('/automations/:id', manage, run(async (req, ctx) => { await CrmAutomation.deleteOne({ _id: core.oid(req.params.id) }); core.audit(ctx, 'CRM_RULE_DELETE', 'CrmAutomation', req.params.id); }));

export default router;
