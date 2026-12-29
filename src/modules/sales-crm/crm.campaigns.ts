import { randomBytes } from 'crypto';
import { config } from '../../config/env';
import { ACCOUNT_STATUSES, CrmAccount, CrmContact, CrmDeal } from '../../models/Crm';
import { CrmCampaign, CrmEmail, CrmOptOut, CrmSegment, IAudience, ICrmCampaign } from '../../models/CrmSales';
import { twoPersonRuleOn } from '../../models/AccessPolicy';
import { User } from '../../models/User';
import { ApiError } from '../../common/ApiError';
import { PERMISSIONS } from '../../types';
import { round2 } from './crm.engine';
import { Ctx, audit, createDeal, date, need, oid, oneOf, str } from './crm.core';
import { getConfig, inList } from './crm.config';
import { MailError, checkText, fill, htmlOf, mailStatus, provider, usedFields, validEmail, valuesFor } from './crm.mail';
import { tell, usersWith } from './crm.notify';

/**
 * CAMPAIGNS: one message to many clients. Written by one person, approved by
 * another, sent in small batches by the server. Everybody can stop them with one click.
 */
const line = (state: string, ctx: Ctx | null, note = '') => ({ state, at: new Date(), by: ctx?.userId ? oid(ctx.userId) : null, note });
const same = (a: unknown, b: unknown) => !!a && !!b && String(a) === String(b);
export async function readAudience(v: any): Promise<IAudience> {
  const list = (k: string, max = 40) => { const x = v?.[k]; if (x === undefined || x === null) return []; if (!Array.isArray(x) || x.length > max) throw ApiError.badRequest('That group of clients is not valid'); return [...new Set(x.map((y: unknown) => str(y, 120)).filter(Boolean))]; };
  const statuses = list('statuses'); if (statuses.some((s) => !ACCOUNT_STATUSES.includes(s as any))) throw ApiError.badRequest('Unknown client status');
  return { orgTypes: list('orgTypes'), industries: list('industries'), cities: list('cities'), statuses, ownerIds: list('ownerIds').map((o) => String(oid(o, 'person'))), tags: list('tags'), onlyConsent: v?.onlyConsent !== false };
}
/** Who gets it, and why the others do not. An address appears once, whoever uses it. */
export async function audienceOf(a: IAudience) {
  const f: Record<string, unknown> = { archivedAt: null, status: a.statuses.length ? { $in: a.statuses.filter((s) => s !== 'DO_NOT_CONTACT') } : { $nin: ['DO_NOT_CONTACT', 'INACTIVE'] } };
  if (a.orgTypes.length) f.orgType = { $in: a.orgTypes }; if (a.industries.length) f.industry = { $in: a.industries }; if (a.cities.length) f.city = { $in: a.cities.map((c) => new RegExp(`^${c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, 'i')) }; if (a.ownerIds.length) f.ownerId = { $in: a.ownerIds }; if (a.tags.length) f.tags = { $in: a.tags };
  const accounts = await CrmAccount.find(f).select('name nameAm language').lean(); const byId = new Map(accounts.map((x) => [String(x._id), x])); const people = await CrmContact.find({ accountId: { $in: accounts.map((x) => x._id) }, archivedAt: null }).sort({ createdAt: 1 }).lean();
  const emails = people.map((p) => p.email).filter(Boolean); const [out, blocked] = await Promise.all([CrmOptOut.find({ email: { $in: emails } }).select('email').lean(), CrmContact.distinct('email', { email: { $in: emails }, $or: [{ doNotContact: true }, { consent: 'NO' }, { unsubscribedAt: { $ne: null } }] })]);
  const no = new Set([...out.map((o) => o.email), ...(blocked as string[])]); const seen = new Set<string>(); const skipped = { noEmail: 0, optedOut: 0, bounced: 0, noConsent: 0, duplicate: 0 }; const to: { contact: (typeof people)[number]; account: (typeof accounts)[number] }[] = [];
  for (const p of people) {
    const e = p.email.toLowerCase(); if (!validEmail(e)) skipped.noEmail++; else if (no.has(e)) skipped.optedOut++; else if (p.emailState) skipped.bounced++; else if (a.onlyConsent && p.consent !== 'YES') skipped.noConsent++; else if (seen.has(e)) skipped.duplicate++; else { seen.add(e); to.push({ contact: p, account: byId.get(String(p.accountId))! }); }
  }
  return { to, skipped, clients: new Set(to.map((t) => String(t.account._id))).size };
}
export async function saveSegment(id: unknown, input: Record<string, any>, ctx: Ctx) { const name = str(input.name, 120); if (!name) throw ApiError.badRequest('Give the group a name'); const set = { name, audience: await readAudience(input.audience) }; const s = id ? await CrmSegment.findByIdAndUpdate(oid(id, 'group'), set, { new: true }) : await CrmSegment.create({ ...set, createdBy: ctx.userId || null }); if (!s) throw ApiError.notFound('Group not found'); audit(ctx, 'CRM_SEGMENT_SAVE', 'CrmSegment', s._id, { name }); return s; }

async function live(id: unknown) { const c = await CrmCampaign.findById(oid(id, 'campaign')); if (!c) throw ApiError.notFound('Campaign not found'); return c; }
export async function saveCampaign(id: unknown, input: Record<string, any>, ctx: Ctx) {
  const c = id ? await live(id) : new CrmCampaign({ createdBy: ctx.userId || null, audience: await readAudience(input.audience), log: [line('DRAFT', ctx)] }); if (c.status !== 'DRAFT') throw ApiError.badRequest('Only a draft can be edited. Ask for it to be sent back first.');
  for (const [k, max] of Object.entries({ name: 160, purpose: 500, basis: 300, fromName: 120, replyTo: 200 })) if (input[k] !== undefined) c.set(k, str(input[k], max)); if (!c.name) throw ApiError.badRequest('Give the campaign a name'); if (c.replyTo && !validEmail(c.replyTo)) throw ApiError.badRequest('The reply address is not a valid email address');
  if (input.unit !== undefined) { if (!inList(await getConfig(), 'units', String(input.unit))) throw ApiError.badRequest('Choose a business unit from the list'); c.unit = String(input.unit); }
  if (input.audience !== undefined) c.audience = await readAudience(input.audience); if (input.language !== undefined) c.language = oneOf(input.language, ['CLIENT', 'en', 'am'] as const, 'Language');
  for (const k of ['subject', 'body'] as const) if (input[k] !== undefined) c.set(k, { en: str(input[k]?.en, k === 'subject' ? 200 : 10_000), am: str(input[k]?.am, k === 'subject' ? 200 : 10_000) });
  checkText(c.subject.en, c.subject.am, c.body.en, c.body.am); await c.save(); audit(ctx, id ? 'CRM_CAMPAIGN_UPDATE' : 'CRM_CAMPAIGN_CREATE', 'CrmCampaign', c._id, { name: c.name }); return c;
}
/** Which text a client gets: their own language when it is written, otherwise the other one. */
function textFor(c: ICrmCampaign, account: { name: string; nameAm: string; language: string }, contact: { name: string; position: string }, sender: string) {
  const want = c.language === 'CLIENT' ? (account.language === 'am' ? 'am' : 'en') : c.language; const lang = (c.subject[want] && c.body[want] ? want : want === 'am' ? 'en' : 'am') as 'en' | 'am'; const v = valuesFor({ account, contact, sender }, lang);
  return { lang, subject: fill(c.subject[lang], v), body: fill(c.body[lang], v) };
}
const footerFor = (lang: 'en' | 'am', link: string) => `<hr style="border:0;border-top:1px solid #e2e8f0;margin:24px 0 12px"><p style="font-size:12px;color:#64748b;margin:0">${lang === 'am' ? 'ይህን መልእክት ከቫይታል ሴኩሪቲ ነው የደረስዎት።' : 'You receive this message from Vital Security.'} <a href="${link}" style="color:#64748b">${lang === 'am' ? 'ከእንግዲህ አይላክልኝ' : 'Stop these emails'}</a></p>`;

export async function campaignPreview(id: unknown, ctx: Ctx) {
  const c = await live(id); const a = await audienceOf(c.audience); const u = await User.findById(ctx.userId).select('firstName lastName').lean(); const sender = c.fromName || (u ? `${u.firstName} ${u.lastName}`.trim() : config.mail.fromName); const samples = []; const problems: string[] = [];
  if (!((c.subject.en && c.body.en) || (c.subject.am && c.body.am))) problems.push('Write the subject and the message in at least one language'); if (!a.to.length) problems.push('Nobody in this group can receive the campaign'); const { maxRecipients } = (await getConfig()).campaign; if (a.to.length > maxRecipients) problems.push(`This is more than ${maxRecipients} people, the most allowed for one campaign`); if (!c.audience.onlyConsent && !c.basis) problems.push('Write why we may contact people who did not agree to marketing email');
  if (['deal', 'proforma'].some((f) => usedFields([c.subject.en, c.subject.am, c.body.en, c.body.am].join('\n')).includes(f))) problems.push('A campaign cannot use {{deal}} or {{proforma}}');
  let empty = 0; if (!problems.length) for (const t of a.to) { try { const x = textFor(c, t.account as any, t.contact, sender); if (samples.length < 3) samples.push({ to: t.contact.email, name: t.contact.name, client: t.account.name, ...x }); } catch { empty++; } } if (empty) problems.push(`${empty} people have no value for one of the fields in the text`);
  return { count: a.to.length, clients: a.clients, skipped: a.skipped, samples, problems, mail: mailStatus() };
}
export async function testCampaign(id: unknown, ctx: Ctx) {
  const c = await live(id); const p = provider(); if (!p) throw new ApiError(503, 'Sending email is not set up on the server yet. Nothing was sent.'); const u = await User.findById(ctx.userId).select('firstName lastName email').lean(); if (!u || !validEmail(u.email)) throw ApiError.badRequest('Your account has no valid email address for a test');
  const name = `${u.firstName} ${u.lastName}`.trim(); const x = textFor(c, { name: 'Example Client PLC', nameAm: 'ምሳሌ ደንበኛ', language: c.language === 'am' ? 'am' : 'en' }, { name, position: 'Manager' }, c.fromName || name);
  try { await p.send({ to: u.email, toName: name, from: config.mail.from, fromName: c.fromName || config.mail.fromName, replyTo: c.replyTo || config.mail.replyTo, subject: `[Test] ${x.subject}`, html: htmlOf(x.body, footerFor(x.lang, '#')), text: x.body, headers: {}, files: [] }); } catch (e) { throw new ApiError(502, `The test was not sent: ${(e as Error).message}`); }
  audit(ctx, 'CRM_CAMPAIGN_TEST', 'CrmCampaign', c._id); return { sentTo: u.email };
}

export async function moveCampaign(id: unknown, step: string, input: Record<string, any>, ctx: Ctx): Promise<ICrmCampaign> {
  const c = await live(id); const note = str(input.note, 300); const approver = () => need(ctx, 'approve and send campaigns', PERMISSIONS.CRM_CAMPAIGN_APPROVE);
  const go = async (from: ICrmCampaign['status'][], set: Record<string, unknown>, state: string) => { const d = await CrmCampaign.findOneAndUpdate({ _id: c._id, status: { $in: from } }, { $set: set, $push: { log: line(state, ctx, note) } }, { new: true }); if (!d) throw ApiError.badRequest('The campaign is not at that step any more. Refresh the page.'); audit(ctx, `CRM_CAMPAIGN_${state}`, 'CrmCampaign', c._id, { status: d.status, note }, { status: c.status }); return d; };
  const link = `/crm/email/campaigns/${c._id}`; const others = (ids: unknown[]) => ids.filter((u) => u && !same(u, ctx.userId));
  if (step === 'submit') { const p = await campaignPreview(c._id, ctx); if (p.problems.length) throw ApiError.badRequest(p.problems[0]); const d = await go(['DRAFT'], { status: 'PENDING_APPROVAL', submittedBy: ctx.userId || null }, 'PENDING_APPROVAL'); await tell('approvals', others(await usersWith(PERMISSIONS.CRM_CAMPAIGN_APPROVE)), { title: 'A campaign waits for approval', message: `${c.name}: ${p.count} people`, link }); return d; }
  if (step === 'approve') { approver(); if ((await twoPersonRuleOn()) && [c.createdBy, c.submittedBy].some((u) => same(u, ctx.userId))) throw ApiError.forbidden('You prepared this campaign, so you cannot approve it. Another account with the right to approve must do this step.'); const d = await go(['PENDING_APPROVAL'], { status: 'APPROVED', approvedBy: oid(ctx.userId), approvedAt: new Date() }, 'APPROVED'); await tell('campaigns', others([c.submittedBy, c.createdBy]), { title: 'Campaign approved', message: c.name, type: 'SUCCESS', link }); return d; }
  if (step === 'return') { approver(); if (!note) throw ApiError.badRequest('Write what has to change'); const d = await go(['PENDING_APPROVAL', 'APPROVED', 'SCHEDULED'], { status: 'DRAFT', approvedBy: null, approvedAt: null, scheduledAt: null }, 'RETURNED'); await tell('campaigns', others([c.submittedBy, c.createdBy]), { title: 'Campaign sent back', message: `${c.name}: ${note}`, type: 'WARNING', link }); return d; }
  if (step === 'send') {
    approver(); const m = mailStatus(); if (!m.campaigns) throw new ApiError(503, m.ready ? 'The mail provider is not confirmed for campaigns yet. Nothing was sent.' : 'Sending email is not set up on the server yet. Nothing was sent.'); const p = await campaignPreview(c._id, ctx); if (p.problems.length) throw ApiError.badRequest(p.problems[0]);
    const at = date(input.at, 'Sending time'); if (at && at.getTime() > Date.now() + 60_000) return go(['APPROVED'], { status: 'SCHEDULED', scheduledAt: at }, 'SCHEDULED'); const d = await go(['APPROVED', 'SCHEDULED'], { status: 'SENDING', startedAt: new Date(), scheduledAt: null, pausedWhy: '' }, 'SENDING'); await enqueue(d); return d;
  }
  if (step === 'pause') { approver(); return go(['SENDING', 'SCHEDULED'], { status: 'PAUSED', pausedWhy: note || 'Paused by hand' }, 'PAUSED'); }
  if (step === 'resume') { approver(); if (!mailStatus().campaigns) throw new ApiError(503, 'Sending email is not set up on the server yet. Nothing was sent.'); const d = await go(['PAUSED'], { status: 'SENDING', pausedWhy: '', startedAt: c.startedAt ?? new Date() }, 'SENDING'); await enqueue(d); return d; }
  if (step === 'cancel') { const d = await go(['DRAFT', 'PENDING_APPROVAL', 'APPROVED', 'SCHEDULED', 'SENDING', 'PAUSED'], { status: 'CANCELLED', finishedAt: new Date() }, 'CANCELLED'); await CrmEmail.updateMany({ campaignId: c._id, status: 'QUEUED' }, { status: 'SKIPPED', error: 'The campaign was cancelled' }); return d; }
  if (step === 'retry') { approver(); const n = await CrmEmail.updateMany({ campaignId: c._id, status: 'FAILED', error: { $ne: UNSURE } }, { status: 'QUEUED', attempts: 0, error: '' }); if (!n.modifiedCount) throw ApiError.badRequest('There is nothing to try again'); return go(['DONE', 'SENDING', 'PAUSED'], { status: 'SENDING', finishedAt: null, pausedWhy: '' }, 'RETRY'); }
  throw ApiError.badRequest('Unknown step');
}
const UNSURE = 'The server stopped while sending, so it is not sure whether this one arrived';
/** Writes one row for each person. Doing it twice adds nobody twice. */
async function enqueue(c: ICrmCampaign) {
  const a = await audienceOf(c.audience); const u = await User.findById(c.createdBy).select('firstName lastName').lean(); const sender = c.fromName || (u ? `${u.firstName} ${u.lastName}`.trim() : config.mail.fromName); if (await CrmEmail.exists({ campaignId: c._id })) return;
  const rows = a.to.map((t) => { const base = { kind: 'CAMPAIGN', campaignId: c._id, accountId: t.account._id, contactId: t.contact._id, to: t.contact.email, toName: t.contact.name, token: randomBytes(20).toString('hex'), createdBy: c.createdBy }; try { const x = textFor(c, t.account as any, t.contact, sender); return { ...base, subject: x.subject, body: x.body, status: 'QUEUED' }; } catch (e) { return { ...base, subject: '', body: '', status: 'SKIPPED', error: (e as Error).message }; } });
  await CrmEmail.insertMany(rows as any, { ordered: false }).catch((e: any) => { if (e?.code !== 11000) throw e; });
}

/** One batch for every running campaign. Runs every minute; the lease stops two servers from sending the same campaign. */
export async function sendDue(now = new Date()): Promise<number> {
  for (const c of await CrmCampaign.find({ status: 'SCHEDULED', scheduledAt: { $lte: now } })) { const d = await CrmCampaign.findOneAndUpdate({ _id: c._id, status: 'SCHEDULED' }, mailStatus().campaigns ? { $set: { status: 'SENDING', startedAt: now, scheduledAt: null }, $push: { log: line('SENDING', null) } } : { $set: { status: 'PAUSED', pausedWhy: 'Sending email is not set up on the server' }, $push: { log: line('PAUSED', null) } }, { new: true }); if (d?.status === 'SENDING') await enqueue(d); }
  // Never send again when it is unknown whether the first try arrived.
  await CrmEmail.updateMany({ kind: 'CAMPAIGN', status: 'SENDING', updatedAt: { $lt: new Date(now.getTime() - 10 * 60_000) } }, { status: 'FAILED', error: UNSURE });
  const cfg = (await getConfig()).campaign; let sent = 0; const day = new Date(now.getTime() - 86_400_000);
  for (const found of await CrmCampaign.find({ status: 'SENDING' }).sort({ startedAt: 1 })) {
    const c = await CrmCampaign.findOneAndUpdate({ _id: found._id, status: 'SENDING', $or: [{ lockedAt: null }, { lockedAt: { $lt: new Date(now.getTime() - 10 * 60_000) } }] }, { lockedAt: now }, { new: true }); if (!c) continue;
    try {
      const p = provider(); if (!p || !mailStatus().campaigns) { await pause(c, 'Sending email is not set up on the server'); continue; }
      const left = Math.min(cfg.batchSize, cfg.dailyLimit - (await CrmEmail.countDocuments({ kind: 'CAMPAIGN', sentAt: { $gte: day } })));
      for (let i = 0; i < left; i++) {
        if (!(await CrmCampaign.exists({ _id: c._id, status: 'SENDING' }))) break; const m = await CrmEmail.findOneAndUpdate({ campaignId: c._id, status: 'QUEUED' }, { $set: { status: 'SENDING', provider: p.name }, $inc: { attempts: 1 } }, { new: true, sort: { createdAt: 1 } }); if (!m) break;
        // Somebody may have unsubscribed after the list was made.
        if ((await CrmOptOut.exists({ email: m.to })) || (await CrmContact.exists({ email: m.to, $or: [{ doNotContact: true }, { unsubscribedAt: { $ne: null } }, { consent: 'NO' }, { emailState: { $ne: '' } }] })) || (await CrmAccount.exists({ _id: m.accountId, status: 'DO_NOT_CONTACT' }))) { await CrmEmail.updateOne({ _id: m._id }, { status: 'SKIPPED', error: 'Asked not to be contacted' }); continue; }
        const link = `${config.mail.publicUrl}/api/crm/mail/unsubscribe/${m.token}`; const lang = /[\u1200-\u137f]/.test(m.body) ? 'am' : 'en';
        try { const r = await p.send({ to: m.to, toName: m.toName, from: config.mail.from, fromName: c.fromName || config.mail.fromName, replyTo: c.replyTo || config.mail.replyTo, subject: m.subject, html: htmlOf(m.body, footerFor(lang, link)), text: `${m.body}\n\n${lang === 'am' ? 'ከእንግዲህ አይላክልኝ' : 'Stop these emails'}: ${link}`, headers: { 'List-Unsubscribe': `<${link}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' }, files: [] }); await CrmEmail.updateOne({ _id: m._id }, { status: 'SENT', providerId: r.id, sentAt: new Date(), error: '' }); sent++; }
        catch (e) { const x = e as MailError; await CrmEmail.updateOne({ _id: m._id }, { status: (x.temporary || x.account) && m.attempts < 3 ? 'QUEUED' : 'FAILED', error: x.message.slice(0, 500) }); if (x.account) { await pause(c, `The mail provider refused our account: ${x.message}`); break; } if (x.temporary) break; }
      }
      if (!(await CrmEmail.exists({ campaignId: c._id, status: { $in: ['QUEUED', 'SENDING'] } }))) { const d = await CrmCampaign.findOneAndUpdate({ _id: c._id, status: 'SENDING' }, { $set: { status: 'DONE', finishedAt: new Date() }, $push: { log: line('DONE', null) } }); if (d) await tell('campaigns', [c.createdBy, c.approvedBy], { title: 'Campaign finished', message: c.name, type: 'SUCCESS', link: `/crm/email/campaigns/${c._id}` }); }
    } finally { await CrmCampaign.updateOne({ _id: c._id }, { lockedAt: null }); }
  }
  return sent;
}
async function pause(c: ICrmCampaign, why: string) { const d = await CrmCampaign.findOneAndUpdate({ _id: c._id, status: 'SENDING' }, { $set: { status: 'PAUSED', pausedWhy: why.slice(0, 300) }, $push: { log: line('PAUSED', null, why.slice(0, 300)) } }); if (d) await tell('campaigns', [c.createdBy, c.approvedBy], { title: 'Campaign paused', message: `${c.name}: ${why}`, type: 'WARNING', link: `/crm/email/campaigns/${c._id}` }); }

/** Numbers of one or more campaigns. Opens and clicks are only given when the provider really reported some. */
export async function campaignNumbers(ids: unknown[]) {
  const [mail, deals] = await Promise.all([CrmEmail.aggregate([{ $match: { campaignId: { $in: ids } } }, { $group: { _id: { c: '$campaignId', s: '$status' }, n: { $sum: 1 }, opened: { $sum: { $cond: ['$openedAt', 1, 0] } }, clicked: { $sum: { $cond: ['$clickedAt', 1, 0] } }, replied: { $sum: { $cond: ['$repliedAt', 1, 0] } } } }]), CrmDeal.aggregate([{ $match: { campaignId: { $in: ids }, archivedAt: null } }, { $group: { _id: '$campaignId', n: { $sum: 1 }, value: { $sum: '$value' }, won: { $sum: { $cond: [{ $eq: ['$status', 'WON'] }, 1, 0] } } } }])]);
  return new Map(ids.map((id) => { const rows = mail.filter((m: any) => same(m._id.c, id)); const n = (...s: string[]) => rows.filter((r: any) => s.includes(r._id.s)).reduce((x: number, r: any) => x + r.n, 0); const sum = (k: string) => rows.reduce((x: number, r: any) => x + r[k], 0); const d = deals.find((x: any) => same(x._id, id)); const reported = n('DELIVERED', 'BOUNCED', 'COMPLAINED') + sum('opened') + sum('clicked') > 0;
    return [String(id), { people: n('QUEUED', 'SENDING', 'SENT', 'DELIVERED', 'BOUNCED', 'COMPLAINED', 'FAILED', 'SKIPPED'), waiting: n('QUEUED', 'SENDING'), sent: n('SENT', 'DELIVERED', 'BOUNCED', 'COMPLAINED'), delivered: reported ? n('DELIVERED') : null, bounced: reported ? n('BOUNCED') : null, failed: n('FAILED'), skipped: n('SKIPPED'), opened: sum('opened') ? sum('opened') : null, clicked: sum('clicked') ? sum('clicked') : null, replied: sum('replied'), deals: d?.n ?? 0, dealValue: round2(d?.value ?? 0), won: d?.won ?? 0 }]; }));
}
/** An answer to a campaign becomes a deal that remembers where it came from. */
export async function leadFromCampaign(emailId: unknown, input: Record<string, any>, ctx: Ctx) {
  const m = await CrmEmail.findOne({ _id: oid(emailId, 'email'), kind: 'CAMPAIGN' }); if (!m) throw ApiError.notFound('Email not found'); const had = await CrmDeal.findOne({ campaignId: m.campaignId, accountId: m.accountId, archivedAt: null }); if (had) return had; const a = await CrmAccount.findById(m.accountId).select('name').lean();
  return createDeal({ accountId: m.accountId, title: str(input.title, 200) || `${a?.name}: answer to a campaign`, source: 'Email campaign', contactId: m.contactId ? String(m.contactId) : undefined }, ctx, { campaignId: m.campaignId } as any);
}
