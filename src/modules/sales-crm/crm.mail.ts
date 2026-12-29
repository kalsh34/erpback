import { config } from '../../config/env';
import { CrmAccount, CrmActivity, CrmContact, ICrmAccount, ICrmContact } from '../../models/Crm';
import { CrmContract, CrmEmail, CrmOptOut, CrmTemplate, ICrmEmail } from '../../models/CrmSales';

import { Proforma } from '../../models/Proforma';
import { User } from '../../models/User';
import { ProformaService } from '../marketing/proforma.service';
import { ApiError } from '../../common/ApiError';
import { PERMISSIONS } from '../../types';
import { Ctx, addActivity, assertSee, audit, date, liveAccount, liveDeal, need, oid, str } from './crm.core';
import { bytes, readFile } from './crm.files';

/**
 * EMAIL. The CRM only knows the Provider below, so changing the company that sends
 * the mail is a change of settings on the server, not of code. SENT means that the
 * provider took the message; DELIVERED and BOUNCED only ever come from the provider.
 */
export interface MailOut { to: string; toName: string; from: string; fromName: string; replyTo: string; subject: string; html: string; text: string; headers: Record<string, string>; files: { name: string; type: string; content: Buffer }[] }
export interface Provider { name: string; reports: boolean; send(m: MailOut): Promise<{ id: string }> }
/** `temporary` = worth trying again. `account` = the settings are wrong, so every other message would fail too. */
export class MailError extends Error { constructor(message: string, public temporary = false, public account = false) { super(message); } }
const clean = (s: string) => s.replace(/[\r\n]+/g, ' ').trim();

let transport: any = null;
const PROVIDERS: Record<string, () => Provider> = {
  smtp: () => ({ name: 'smtp', reports: false, async send(m) {
    const s = config.mail.smtp;
    transport ??= require('nodemailer').createTransport({ host: s.host, port: s.port, secure: s.secure || s.port === 465, requireTLS: !(s.secure || s.port === 465) && !/^(localhost|127\.)/.test(s.host), auth: s.user ? { user: s.user, pass: s.pass } : undefined, connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 30_000, disableFileAccess: true, disableUrlAccess: true });
    try { const r = await transport.sendMail({ from: { name: m.fromName, address: m.from }, to: { name: m.toName, address: m.to }, replyTo: m.replyTo || undefined, subject: m.subject, html: m.html, text: m.text, headers: m.headers, attachments: m.files.map((f) => ({ filename: f.name, contentType: f.type, content: f.content })) }); return { id: String(r.messageId ?? '') }; }
    catch (e: any) { throw new MailError(clean(String(e?.message ?? 'The mail server refused the message')).slice(0, 300), ['ETIMEDOUT', 'ECONNECTION', 'ESOCKET', 'ECONNRESET', 'EDNS'].includes(e?.code) || (e?.responseCode >= 400 && e?.responseCode < 500), e?.code === 'EAUTH'); }
  } }),
  brevo: () => http('brevo', 'https://api.brevo.com/v3/smtp/email', { 'api-key': config.mail.apiKey }, (m) => ({ sender: { name: m.fromName, email: m.from }, to: [{ email: m.to, ...(m.toName ? { name: m.toName } : {}) }], ...(m.replyTo ? { replyTo: { email: m.replyTo } } : {}), subject: m.subject, htmlContent: m.html, textContent: m.text, headers: m.headers, ...(m.files.length ? { attachment: m.files.map((f) => ({ name: f.name, content: f.content.toString('base64') })) } : {}) }), (j) => j?.messageId),
  resend: () => http('resend', 'https://api.resend.com/emails', { Authorization: `Bearer ${config.mail.apiKey}` }, (m) => ({ from: `"${m.fromName.replace(/["\\]/g, '')}" <${m.from}>`, to: [m.to], ...(m.replyTo ? { reply_to: m.replyTo } : {}), subject: m.subject, html: m.html, text: m.text, headers: m.headers, ...(m.files.length ? { attachments: m.files.map((f) => ({ filename: f.name, content: f.content.toString('base64') })) } : {}) }), (j) => j?.id),
};
function http(name: string, url: string, headers: Record<string, string>, body: (m: MailOut) => unknown, id: (j: any) => unknown): Provider {
  return { name, reports: true, async send(m) {
    let r: Response; try { r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Accept: 'application/json', ...headers }, body: JSON.stringify(body(m)), signal: AbortSignal.timeout(30_000) }); } catch { throw new MailError('The mail provider did not answer', true); }
    const j: any = await r.json().catch(() => ({})); if (r.ok) return { id: String(id(j) ?? '') };
    throw new MailError(clean(String(j?.message ?? `The mail provider answered ${r.status}`)).slice(0, 300), r.status === 429 || r.status >= 500, r.status === 401 || r.status === 403 || r.status === 402);
  } };
}
let testProvider: Provider | null = null;
/** Only the checks use this. */
export const useProvider = (p: Provider | null) => { testProvider = p; };
export function provider(): Provider | null { return testProvider ?? (missing().length ? null : PROVIDERS[config.mail.provider]()); }
function missing(): string[] {
  const m = config.mail; if (testProvider) return []; if (!PROVIDERS[m.provider]) return ['CRM_MAIL_PROVIDER'];
  return [...(m.from ? [] : ['CRM_MAIL_FROM']), ...(m.provider === 'smtp' ? (m.smtp.host ? [] : ['CRM_SMTP_HOST']) : m.apiKey ? [] : ['CRM_MAIL_API_KEY'])];
}
/** What the pages may know: whether it works and which settings are missing, never a key. */
export function mailStatus() {
  const lacks = missing(); const campaign = [...lacks, ...(config.mail.publicUrl ? [] : ['CRM_PUBLIC_URL']), ...(config.mail.bulk ? [] : ['CRM_MAIL_BULK'])]; const p = provider();
  return { ready: !lacks.length, provider: p?.name ?? '', from: lacks.length ? '' : config.mail.from, fromName: config.mail.fromName, replyTo: config.mail.replyTo, missing: lacks, campaigns: !campaign.length, campaignMissing: campaign, reports: !!p?.reports && !!config.mail.webhookKey };
}
export const NOT_READY = 'Sending email is not set up on the server yet. Nothing was sent. An administrator has to add the mail provider first.';

// ── Text ───────────────────────────────────────────────────────────────────
export const FIELDS = ['client', 'contact', 'first_name', 'position', 'sender', 'deal', 'proforma', 'today'] as const;
type Values = Partial<Record<(typeof FIELDS)[number], string>>;
export const unknownFields = (s: string) => [...new Set([...s.matchAll(/\{\{\s*([^{}]*?)\s*\}\}/g)].map((m) => m[1]).filter((k) => !FIELDS.includes(k as any)))];
export const usedFields = (s: string) => [...new Set([...s.matchAll(/\{\{\s*([^{}]*?)\s*\}\}/g)].map((m) => m[1]))];
export function checkText(...texts: string[]) { const bad = unknownFields(texts.join('\n')); if (bad.length) throw ApiError.badRequest(`These fields do not exist: ${bad.map((b) => `{{${b}}}`).join(', ')}`); if (/\{\{|\}\}/.test(texts.join('\n').replace(/\{\{\s*[^{}]*?\s*\}\}/g, ''))) throw ApiError.badRequest('A field is not closed. Write it like {{client}}.'); }
/** An empty value is refused, so nobody ever receives "Dear ,". */
export function fill(s: string, v: Values) { return s.replace(/\{\{\s*([^{}]*?)\s*\}\}/g, (_, k) => { const x = v[k as keyof Values]; if (!x) throw ApiError.badRequest(`There is no value for {{${k}}} for this person`); return x; }); }
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export function htmlOf(text: string, footer = '') {
  const body = text.split(/\n{2,}/).map((p) => `<p style="margin:0 0 14px">${esc(p).replace(/\n/g, '<br>').replace(/https?:\/\/[^\s<&]+(?:&#38;[^\s<&]+)*/g, (u) => `<a href="${u}">${u}</a>`)}</p>`).join('');
  return `<!doctype html><html><body style="margin:0;padding:24px;font-family:Arial,'Noto Sans Ethiopic',sans-serif;font-size:15px;line-height:1.55;color:#1e293b">${body}${footer}</body></html>`;
}
export function valuesFor(p: { account?: Pick<ICrmAccount, 'name' | 'nameAm'> | null; contact?: Pick<ICrmContact, 'name' | 'position'> | null; sender?: string; deal?: string; proforma?: string }, language: 'en' | 'am'): Values {
  // Titles such as Ato, W/ro or Mr. are not a first name.
  const words = (p.contact?.name ?? '').split(/\s+/).filter(Boolean); const first = words.length > 1 && /^(ato|w\/?ro|w\/?rt|weizero|weizerit|mr|mrs|ms|dr|eng|prof|አቶ|ወ\/ሮ|ወ\/ሪት|ዶ\/ር|ኢንጂነር)\.?$/i.test(words[0]) ? words[1] : words[0];
  return { client: (language === 'am' && p.account?.nameAm) || p.account?.name, contact: p.contact?.name, first_name: first, position: p.contact?.position, sender: p.sender, deal: p.deal, proforma: p.proforma, today: new Date().toLocaleDateString(language === 'am' ? 'am-ET' : 'en-GB', { day: 'numeric', month: 'long', year: 'numeric' }) };
}
export const validEmail = (s: string) => /^[^@\s<>"',;]+@[^@\s<>"',;]+\.[^@\s<>"',;.]{2,}$/.test(s) && s.length <= 200;

// ── One email to one person ────────────────────────────────────────────────
/** Only somebody in the client list can be written to, and never somebody who asked us not to. */
async function recipient(input: Record<string, any>) {
  const contact = input.contactId ? await CrmContact.findOne({ _id: oid(input.contactId, 'contact'), archivedAt: null }) : null; if (input.contactId && !contact) throw ApiError.badRequest('That person is no longer in the client list');
  const deal = input.dealId ? await liveDeal(input.dealId) : null; const account = await liveAccount(contact?.accountId ?? deal?.accountId ?? input.accountId); if (deal && String(deal.accountId) !== String(account._id)) throw ApiError.badRequest('That deal belongs to another client');
  const to = (contact ? contact.email : account.email).toLowerCase(); if (!validEmail(to)) throw ApiError.badRequest(contact ? `${contact.name} has no valid email address` : `${account.name} has no valid email address`);
  if (account.status === 'DO_NOT_CONTACT' || contact?.doNotContact || (await CrmContact.exists({ email: to, doNotContact: true }))) throw ApiError.badRequest('This person asked not to be contacted'); if (contact?.emailState) throw ApiError.badRequest('Mail to this address came back before. Correct the address first.');
  return { contact, deal, account, to };
}
const senderName = async (ctx: Ctx) => { const u = await User.findById(ctx.userId).select('firstName lastName email').lean(); return { name: u ? `${u.firstName} ${u.lastName}`.trim() : config.mail.fromName, email: u?.email ?? '' }; };
export async function previewEmail(input: Record<string, any>, ctx: Ctx) {
  const { contact, deal, account, to } = await recipient(input); if (deal) assertSee(deal, ctx); const me = await senderName(ctx); const subject = str(input.subject, 200); const body = str(input.body, 10_000); checkText(subject, body);
  const p = input.proformaId ? await Proforma.findById(oid(input.proformaId, 'proforma')).select('number').lean() : null; const v = valuesFor({ account, contact, sender: me.name, deal: deal?.title, proforma: p?.number }, account.language as any);
  return { to, toName: contact?.name ?? account.name, subject: fill(subject, v), body: fill(body, v) };
}
export async function sendEmail(input: Record<string, any>, ctx: Ctx): Promise<ICrmEmail> {
  need(ctx, 'send emails', PERMISSIONS.CRM_EMAIL); const test = input.test === true; const p = provider();
  const who = await recipient(input); if (who.deal) assertSee(who.deal, ctx); const text = await previewEmail(input, ctx); if (!text.subject || !text.body) throw ApiError.badRequest('Write a subject and a message');
  const me = await senderName(ctx); const ids: string[] = Array.isArray(input.fileIds) ? [...new Set(input.fileIds.map(String) as string[])] : []; if (ids.length > 5) throw ApiError.badRequest('At most 5 attachments');
  const files = await Promise.all(ids.map((id) => readFile(id, ctx))); if (files.reduce((s, f) => s + f.size, 0) > 10 * 1024 * 1024) throw ApiError.badRequest('The attachments are larger than 10 MB together');
  const allowed = new Set([String(who.account._id), String(who.deal?._id ?? ''), ...(await CrmContract.distinct('_id', { accountId: who.account._id })).map(String)]);
  if (files.some((f) => ['crm-survey', 'crm-issue', 'crm-tender'].includes(f.entityType))) throw ApiError.badRequest('Internal documents of a survey, tender or complaint cannot be sent to a client');
  if (files.some((f) => !allowed.has(String(f.entityId)))) throw ApiError.badRequest('That file belongs to another client');
  if (!p) throw new ApiError(503, NOT_READY); if (test && !validEmail(me.email)) throw ApiError.badRequest('Your account has no valid email address for a test');
  const proforma = input.proformaId ? await Proforma.findById(oid(input.proformaId, 'proforma')).select('number status').lean() : null; if (proforma && !['ISSUED', 'ACCEPTED'].includes(proforma.status)) throw ApiError.badRequest('Issue the proforma before sending it');
  const key = typeof input.requestKey === 'string' && /^[\w-]{8,60}$/.test(input.requestKey) ? `${ctx.userId}:${input.requestKey}` : undefined; let mail: ICrmEmail;
  try { mail = await CrmEmail.create({ kind: test ? 'TEST' : 'PERSONAL', accountId: who.account._id, contactId: who.contact?._id ?? null, dealId: who.deal?._id ?? null, proformaId: proforma?._id ?? null, to: test ? me.email : who.to, toName: test ? me.name : text.toName, subject: test ? `[Test] ${text.subject}` : text.subject, body: text.body, fileIds: files.map((f) => f._id), status: 'SENDING', provider: p.name, attempts: 1, createdBy: oid(ctx.userId), ...(key ? { requestKey: key } : {}) }); }
  catch (e: any) { if (e?.code === 11000) return (await CrmEmail.findOne({ requestKey: key }))!; throw e; }
  try {
    const r = await p.send({ to: mail.to, toName: mail.toName, from: config.mail.from, fromName: `${me.name}, ${config.mail.fromName}`, replyTo: validEmail(me.email) ? me.email : config.mail.replyTo, subject: mail.subject, html: htmlOf(mail.body), text: mail.body, headers: {}, files: await Promise.all(files.map(async (f) => ({ name: f.originalName, type: f.mimeType, content: await bytes(f) }))) });
    mail.status = 'SENT'; mail.providerId = r.id; mail.sentAt = new Date(); await mail.save();
  } catch (e) { mail.status = 'FAILED'; mail.error = (e as Error).message.slice(0, 500); await mail.save(); audit(ctx, 'CRM_EMAIL_FAILED', 'CrmEmail', mail._id, { error: mail.error }); return mail; }
  audit(ctx, test ? 'CRM_EMAIL_TEST' : 'CRM_EMAIL_SENT', 'CrmEmail', mail._id, { subject: mail.subject, provider: p.name }); if (test) return mail;
  await addActivity({ type: 'EMAIL', direction: 'OUT', channel: 'EMAIL', accountId: who.account._id, dealId: who.deal?._id, contactId: who.contact?._id, proformaId: proforma?._id, subject: mail.subject, body: mail.body }, ctx).then((a: any) => CrmActivity.updateOne({ _id: a._id }, { emailId: mail._id }));
  if (input.draftId) await CrmActivity.deleteOne({ _id: oid(input.draftId, 'draft'), type: 'DRAFT', accountId: who.account._id });
  if (proforma) await ProformaService.deliver(String(proforma._id), { method: 'EMAIL', to: mail.to, emailId: mail._id }, ctx);
  if (input.followUpAt) await addActivity({ type: 'TASK', accountId: who.account._id, dealId: who.deal?._id, contactId: who.contact?._id, subject: `Ask for an answer: ${mail.subject}`.slice(0, 300), dueAt: date(input.followUpAt, 'Follow-up date'), ownerId: ctx.userId }, ctx);
  return mail;
}
/** We do not read mailboxes, so an answer is written down by a person. */
export async function logReply(id: unknown, input: Record<string, any>, ctx: Ctx) {
  const m = await CrmEmail.findById(oid(id, 'email')); if (!m || !['SENT', 'DELIVERED'].includes(m.status)) throw ApiError.badRequest('Only an email that was sent can have an answer'); const deal = m.dealId ? await liveDeal(m.dealId) : null; if (deal) assertSee(deal, ctx);
  if (!m.repliedAt) { m.repliedAt = date(input.at, 'Date of the answer') ?? new Date(); await m.save(); }
  await addActivity({ type: 'EMAIL', direction: 'IN', channel: 'EMAIL', accountId: m.accountId, dealId: m.dealId, contactId: m.contactId, subject: `Answer to: ${m.subject}`.slice(0, 300), body: str(input.body, 5000) }, ctx); audit(ctx, 'CRM_EMAIL_REPLY', 'CrmEmail', m._id); return m;
}

// ── Stop writing to me ─────────────────────────────────────────────────────
export async function optOut(email: string, why: string) {
  const at = new Date(); const e = email.toLowerCase(); await CrmOptOut.updateOne({ email: e }, { $setOnInsert: { email: e, why, at } }, { upsert: true }); await CrmContact.updateMany({ email: e, unsubscribedAt: null }, { unsubscribedAt: at, consent: 'NO', consentAt: at });
}
export const byToken = (token: unknown) => (typeof token === 'string' && /^[a-f0-9]{40}$/.test(token) ? CrmEmail.findOne({ token, kind: 'CAMPAIGN' }) : null);
/** Messages from the provider about what happened to a mail. Each provider names things in its own way. */
export async function mailEvent(b: any): Promise<boolean> {
  const raw = String(b?.type ?? b?.event ?? '').toLowerCase().replace(/^email\./, ''); const id = String(b?.data?.email_id ?? b?.['message-id'] ?? b?.id ?? ''); if (!id || !raw) return false; const m = await CrmEmail.findOne({ providerId: id }); if (!m) return false; const at = new Date();
  const LATER = ['BOUNCED', 'COMPLAINED'];
  if (raw === 'delivered') { if (!LATER.includes(m.status)) m.status = 'DELIVERED'; } else if (['bounced', 'hard_bounce', 'invalid_email', 'blocked'].includes(raw)) { m.status = 'BOUNCED'; m.error = str(b?.reason ?? b?.data?.bounce?.message ?? raw, 300); if (raw !== 'blocked') await CrmContact.updateMany({ email: m.to }, { emailState: 'BOUNCED' }); }
  else if (['complained', 'spam', 'complaint'].includes(raw)) { m.status = 'COMPLAINED'; await optOut(m.to, 'Marked as spam'); } else if (raw === 'unsubscribed') await optOut(m.to, 'Unsubscribed'); else if (['opened', 'unique_opened'].includes(raw)) m.openedAt ??= at; else if (['clicked', 'click'].includes(raw)) m.clickedAt ??= at; else return false;
  await m.save(); return true;
}

// ── Templates and history ──────────────────────────────────────────────────
export async function saveTemplate(id: unknown, input: Record<string, any>, ctx: Ctx) {
  const t = id ? await CrmTemplate.findOne({ _id: oid(id, 'template'), archivedAt: null }) : new CrmTemplate(); if (!t) throw ApiError.notFound('Template not found');
  if (input.name !== undefined) t.name = str(input.name, 120); if (!t.name) throw ApiError.badRequest('Give the template a name'); if (input.purpose !== undefined) t.purpose = input.purpose === 'CAMPAIGN' ? 'CAMPAIGN' : 'PERSONAL';
  for (const k of ['subject', 'body'] as const) if (input[k] !== undefined) t.set(k, { en: str(input[k]?.en, k === 'subject' ? 200 : 10_000), am: str(input[k]?.am, k === 'subject' ? 200 : 10_000) });
  if (!((t.subject.en && t.body.en) || (t.subject.am && t.body.am))) throw ApiError.badRequest('Write the subject and the message in at least one language'); checkText(t.subject.en, t.subject.am, t.body.en, t.body.am); await t.save(); audit(ctx, id ? 'CRM_TEMPLATE_UPDATE' : 'CRM_TEMPLATE_CREATE', 'CrmTemplate', t._id, { name: t.name }); return t;
}
export async function emailRows(rows: ICrmEmail[] | any[]) {
  const [accounts, users] = await Promise.all([CrmAccount.find({ _id: { $in: rows.map((r) => r.accountId) } }).select('name').lean(), User.find({ _id: { $in: rows.map((r) => r.createdBy) } }).select('firstName lastName').lean()]);
  const a = new Map(accounts.map((x) => [String(x._id), x.name])); const u = new Map(users.map((x) => [String(x._id), `${x.firstName} ${x.lastName}`.trim()])); return rows.map((r) => { const { token: _t, requestKey: _k, ...o } = r.toObject ? r.toObject() : r; return { ...o, accountName: a.get(String(r.accountId)) ?? '', byName: u.get(String(r.createdBy)) ?? '' }; });
}
