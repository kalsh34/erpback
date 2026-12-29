import { createHmac, timingSafeEqual } from 'crypto';
import { Router } from 'express';
import { config } from '../../config/env';
import { CrmAccount, CrmContact } from '../../models/Crm';
import { ApiError } from '../../common/ApiError';
import { run } from './crm.http';
import { byToken, mailEvent, optOut } from './crm.mail';
import { system } from './crm.core';

/** The two addresses that people and the mail provider open without signing in. */
const router = Router();
const page = (title: string, body: string) => `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${title}</title><style>body{font:16px/1.6 system-ui,'Noto Sans Ethiopic',sans-serif;max-width:34rem;margin:12vh auto;padding:0 1.25rem;color:#1e293b}button{font:inherit;padding:.65rem 1.25rem;border:0;border-radius:.5rem;background:#1d4ed8;color:#fff;cursor:pointer}</style></head><body><h1 style="font-size:1.4rem">${title}</h1>${body}</body></html>`;
const html = (res: any, status: number, text: string) => { res.status(status).setHeader('Content-Type', 'text/html; charset=utf-8'); res.setHeader('Referrer-Policy', 'no-referrer'); res.setHeader('Cache-Control', 'no-store'); res.send(text); };
const GONE = page('This link does not work', '<p>The link is not complete or is no longer valid. Answer the email and we will take you off the list.</p><p lang="am">ይህ ሊንክ አይሠራም። ለኢሜይሉ ምላሽ ከሰጡን ከዝርዝሩ እናወጣዎታለን።</p>');
// Mail scanners open every link in a message, so opening the page changes nothing: only the button does.
router.get('/mail/unsubscribe/:token', async (req, res, next) => { try { const m = await byToken(req.params.token); if (!m) { html(res, 404, GONE); return; } html(res, 200, page('Stop these emails?', '<p>You will get no more campaign emails from Vital Security at this address.</p><p lang="am">ከቫይታል ሴኩሪቲ በዚህ አድራሻ የማስታወቂያ ኢሜይል ከእንግዲህ አይደርስዎትም።</p><form method="post"><button type="submit">Stop / አቁም</button></form>')); } catch (e) { next(e); } });
router.post('/mail/unsubscribe/:token', async (req, res, next) => {
  try {
    const m = await byToken(req.params.token); if (!m) { html(res, 404, GONE); return; } const first = !(await CrmContact.exists({ email: m.to, unsubscribedAt: { $ne: null } })); await optOut(m.to, 'Unsubscribed');
    if (first && m.accountId && (await CrmAccount.exists({ _id: m.accountId }))) await system(m.accountId, null, 'Asked for no more campaign emails', 'WEB', undefined, m.toName);
    html(res, 200, page('Done', '<p>You will get no more campaign emails from us at this address.</p><p lang="am">ተፈጽሟል። በዚህ አድራሻ የማስታወቂያ ኢሜይል ከእንግዲህ አይደርስዎትም።</p>'));
  } catch (e) { next(e); }
});
const equal = (a: string, b: string) => { const [x, y] = [Buffer.from(a), Buffer.from(b)]; return x.length === y.length && timingSafeEqual(x, y); };
/** Brevo sends our key in a header. Resend signs the message instead (the "whsec_…" secret). The key is never part of the address, so it cannot end up in a log. */
function trusted(req: any): boolean {
  const key = config.mail.webhookKey; if (!key) return false; const given = String(req.get('x-crm-key') || String(req.get('authorization') || '').replace(/^Bearer\s+/i, '')); if (given) return equal(given, key);
  const [id, at, signs] = ['svix-id', 'svix-timestamp', 'svix-signature'].map((h) => String(req.get(h) || '')); if (!id || !at || !signs || !req.rawBody || Math.abs(Date.now() / 1000 - Number(at)) > 300) return false;
  const want = createHmac('sha256', Buffer.from(key.replace(/^whsec_/, ''), 'base64')).update(`${id}.${at}.${req.rawBody.toString('utf8')}`).digest('base64'); return signs.split(' ').some((s) => equal(s.replace(/^v1,/, ''), want));
}
router.post('/mail/events', run(async (req) => { if (!trusted(req)) throw ApiError.unauthorized('Invalid key'); const list = Array.isArray(req.body?.events) ? req.body.events.slice(0, 500) : [req.body]; let known = 0; for (const e of list) if (await mailEvent(e)) known++; return { known }; }));
export default router;
