import { Router, Request, Response, NextFunction } from 'express';
import { authorize } from '../../middleware/rbac';
import { ApiError } from '../../common/ApiError';
import { AuditLog } from '../../models/AuditLog';
import { CAMPAIGN_STATUSES, CrmCampaign, CrmSegment, CrmTemplate, CrmView } from '../../models/CrmSales';
import { PERMISSIONS } from '../../types';
import { MAX_FILE, addFile, bytes, handoverFile, handoverFiles, listFiles, readFile, receive, removeFile, showFile, tagFile } from './crm.files';
import { asked, ctxOf, download, q, run, XLSX_TYPE } from './crm.http';
import { Ctx, assertSee, audit, has, liveAccount, liveDeal, need, oid, str, withoutCosts } from './crm.core';
import { acceptHandover, completeHandover, handoverList, handoverView, returnHandover, sendHandover } from './crm.handover';
import { activityCounts, listActivities, listContracts, listEmails, listIssues, listSurveys, listTenders, people } from './crm.lists';
import * as contracts from './crm.contracts';
import * as surveys from './crm.surveys';
import * as tenders from './crm.tenders';
import * as care from './crm.care';
import * as mail from './crm.mail';
import * as campaigns from './crm.campaigns';
import { dashboard } from './crm.dashboard';
import { listFile, report, reportFile, reportList } from './crm.reports';
import { startRenewal } from './crm.erp';

const P = PERMISSIONS;
/** What Operations sees of a handover: the work, never the prices of the sale. */
const forOperations = (v: Awaited<ReturnType<typeof handoverView>>, ctx: Ctx) => {
  if (has(ctx, P.CRM_READ)) return v; const { monthlyValue: _m, oneTimeValue: _o, value: _v, ...deal } = v.deal as any; const c: any = v.contract;
  return { ...v, deal, contract: c ? { _id: c._id, number: c.number, status: c.status, start: c.start, end: c.end } : null };
};

// ── Operations: opened with the handover right alone, without the rest of the CRM ──
export const operations = Router(); const receiver = authorize(P.CRM_HANDOVER);
operations.get('/handovers', receiver, run((req) => handoverList(q(req, 'state') || 'WAITING')));
operations.get('/handovers/:id', receiver, run(async (req, ctx) => ({ ...forOperations(await handoverView(req.params.id, ctx), ctx), files: (await handoverFiles(req.params.id)).map(showFile) })));
operations.get('/handovers/:id/files/:file', receiver, async (req, res, next) => { try { const f = await handoverFile(req.params.id, req.params.file); download(res, f.originalName, f.mimeType, await bytes(f)); } catch (e) { next(e); } });
operations.post('/handovers/:id/accept', receiver, run(async (req, ctx) => forOperations(await acceptHandover(req.params.id, req.body, ctx), ctx)));
operations.post('/handovers/:id/return', receiver, run(async (req, ctx) => forOperations(await returnHandover(req.params.id, req.body.why, ctx), ctx)));
operations.post('/handovers/:id/complete', receiver, run(async (req, ctx) => forOperations(await completeHandover(req.params.id, req.body.note, ctx), ctx)));

// ── Everything below is mounted after the "may read the CRM" check ─────────
const router = Router();
router.get('/deals/:id/handoff', run((req, ctx) => handoverView(req.params.id, ctx)));
router.post('/deals/:id/handoff', authorize(P.CRM_HANDOFF), run((req, ctx) => sendHandover(req.params.id, req.body, ctx)));
router.post('/deals/:id/again', authorize(P.CRM_DEAL), run(async (req, ctx) => withoutCosts((await care.tryAgain(req.params.id, ctx)).toObject(), ctx), 201));

// Who changed what. Costs stay hidden from people without that right.
const history = async (entity: string, id: string, ctx: Ctx) => {
  const rows = await AuditLog.find({ entity, entityId: oid(id) }).sort({ createdAt: -1 }).limit(60).select('action userId oldValues newValues createdAt').lean(); const names = await people(rows.map((r) => r.userId)); const drop = has(ctx, P.CRM_MARGIN) ? [] : ['monthlyCost', 'estimatedCost'];
  const clean = (v: any) => (v ? Object.fromEntries(Object.entries(v).filter(([k]) => !drop.includes(k))) : undefined); return rows.map((r) => ({ _id: r._id, action: r.action, at: r.createdAt, by: names.get(String(r.userId)) ?? '', before: clean(r.oldValues), after: clean(r.newValues) }));
};
router.get('/accounts/:id/changes', run(async (req, ctx) => { await liveAccount(req.params.id); return history('CrmAccount', req.params.id, ctx); }));
router.get('/deals/:id/changes', run(async (req, ctx) => { assertSee(await liveDeal(req.params.id), ctx); return history('CrmDeal', req.params.id, ctx); }));

// ── Activities, follow-ups and history ─────────────────────────────────────
router.get('/activities', run(async (req, ctx) => { const list = await listActivities(asked(req), ctx); return q(req, 'counts') === '1' ? { ...list, counts: await activityCounts(asked(req), ctx) } : list; }));

// ── Site surveys ───────────────────────────────────────────────────────────
const survey = authorize(P.CRM_SURVEY);
router.get('/surveys', run((req, ctx) => listSurveys(asked(req), ctx)));
router.post('/surveys', survey, run((req, ctx) => surveys.createSurvey(req.body, ctx), 201));
router.get('/surveys/:id', run((req, ctx) => surveys.surveyView(req.params.id, ctx)));
router.put('/surveys/:id', survey, run(async (req, ctx) => { await surveys.updateSurvey(req.params.id, req.body, ctx); return surveys.surveyView(req.params.id, ctx); }));
router.post('/surveys/:id/status', survey, run(async (req, ctx) => { await surveys.setSurveyStatus(req.params.id, String(req.body.status), req.body, ctx); return surveys.surveyView(req.params.id, ctx); }));
router.post('/surveys/:id/submit', survey, run(async (req, ctx) => { await surveys.surveyReport(req.params.id, 'submit', req.body, ctx); return surveys.surveyView(req.params.id, ctx); }));
router.post('/surveys/:id/approve', authorize(P.CRM_SURVEY_APPROVE), run(async (req, ctx) => { await surveys.surveyReport(req.params.id, 'approve', req.body, ctx); return surveys.surveyView(req.params.id, ctx); }));
router.post('/surveys/:id/return', authorize(P.CRM_SURVEY_APPROVE), run(async (req, ctx) => { await surveys.surveyReport(req.params.id, 'return', req.body, ctx); return surveys.surveyView(req.params.id, ctx); }));
router.post('/surveys/:id/apply', authorize(P.CRM_DEAL), run((req, ctx) => surveys.applySurvey(req.params.id, req.body, ctx)));

// ── Tenders ────────────────────────────────────────────────────────────────
const tender = authorize(P.CRM_TENDER, P.CRM_TENDER_APPROVE);
router.get('/tenders', run((req, ctx) => listTenders(asked(req), ctx)));
router.post('/tenders', authorize(P.CRM_TENDER), run(async (req, ctx) => tenders.tenderOut(await tenders.createTender(req.body, ctx), ctx), 201));
router.get('/tenders/:id', run((req, ctx) => tenders.tenderView(req.params.id, ctx)));
router.put('/tenders/:id', tender, run(async (req, ctx) => { await tenders.updateTender(req.params.id, req.body, ctx); return tenders.tenderView(req.params.id, ctx); }));
router.delete('/tenders/:id', tender, run((req, ctx) => tenders.archiveTender(req.params.id, ctx)));
router.post('/tenders/:id/move', tender, run(async (req, ctx) => { await tenders.moveTender(req.params.id, req.body.to, req.body, ctx); return tenders.tenderView(req.params.id, ctx); }));
router.put('/tenders/:id/documents/:key', tender, run(async (req, ctx) => { await tenders.saveDoc(req.params.id, req.params.key, req.body, ctx); return tenders.tenderView(req.params.id, ctx); }));
router.post('/tenders/:id/questions', tender, run(async (req, ctx) => { await tenders.clarify(req.params.id, req.body, ctx); return tenders.tenderView(req.params.id, ctx); }));

// ── Agreements and renewals ────────────────────────────────────────────────
const readContract = authorize(P.CRM_CONTRACT_READ, P.CRM_CONTRACT, P.CRM_CONTRACT_APPROVE); const contract = authorize(P.CRM_CONTRACT, P.CRM_CONTRACT_APPROVE); const signer = authorize(P.CRM_CONTRACT_APPROVE);
router.get('/contracts', readContract, run((req) => listContracts(asked(req))));
router.post('/contracts', authorize(P.CRM_CONTRACT), run((req, ctx) => contracts.createContract(req.body, ctx), 201));
router.get('/contracts/:id', readContract, run((req) => contracts.contractView(req.params.id)));
router.put('/contracts/:id', contract, run(async (req, ctx) => { await contracts.updateContract(req.params.id, req.body, ctx); return contracts.contractView(req.params.id); }));
router.post('/contracts/:id/move', contract, run(async (req, ctx) => { await contracts.moveContract(req.params.id, String(req.body.step), req.body, ctx); return contracts.contractView(req.params.id); }));
router.post('/contracts/:id/amend', signer, run(async (req, ctx) => { await contracts.amendContract(req.params.id, req.body, ctx); return contracts.contractView(req.params.id); }));
router.post('/contracts/:id/end', signer, run(async (req, ctx) => { await contracts.endContract(req.params.id, req.body, ctx); return contracts.contractView(req.params.id); }));
router.post('/renewals', authorize(P.CRM_DEAL), run(async (req, ctx) => { const r = await startRenewal({ accountId: req.body.accountId, contractId: req.body.contractId }, ctx); return { dealId: r.deal._id, made: r.made }; }));

// ── Client care ────────────────────────────────────────────────────────────
const write = authorize(P.CRM_WRITE);
router.get('/issues', run((req, ctx) => listIssues(asked(req), ctx)));
router.post('/issues', write, run((req, ctx) => care.createIssue(req.body, ctx), 201));
router.put('/issues/:id', write, run((req, ctx) => care.updateIssue(req.params.id, req.body, ctx)));
router.post('/issues/:id/deal', authorize(P.CRM_DEAL), run(async (req, ctx) => ({ dealId: (await care.issueToDeal(req.params.id, ctx))._id }), 201));

// ── Attachments ────────────────────────────────────────────────────────────
const attach = authorize(P.CRM_WRITE, P.CRM_DEAL, P.CRM_SURVEY, P.CRM_TENDER, P.CRM_CONTRACT);
const upload = (req: Request, res: Response, next: NextFunction) => receive(req, res, (e: any) => next(e ? ApiError.badRequest(e.code === 'LIMIT_FILE_SIZE' ? `A file can be at most ${MAX_FILE / 1024 / 1024} MB` : 'The file could not be read') : undefined));
router.get('/files/:kind/:id', run((req, ctx) => listFiles(req.params.kind, req.params.id, ctx)));
router.post('/files/:kind/:id', attach, upload, run((req, ctx) => addFile(req.params.kind, req.params.id, req.file as any, req.body, ctx), 201));
router.get('/file/:id', async (req, res, next) => { try { const f = await readFile(req.params.id, ctxOf(req)); download(res, f.originalName, f.mimeType, await bytes(f)); } catch (e) { next(e); } });
router.put('/file/:id', attach, run((req, ctx) => tagFile(req.params.id, req.body.share === true, ctx)));
router.delete('/file/:id', attach, run((req, ctx) => removeFile(req.params.id, ctx)));

// ── Email ──────────────────────────────────────────────────────────────────
const emailer = authorize(P.CRM_EMAIL); const campaigner = authorize(P.CRM_CAMPAIGN, P.CRM_CAMPAIGN_APPROVE); const writer = authorize(P.CRM_CAMPAIGN); const approver = authorize(P.CRM_CAMPAIGN_APPROVE);
router.get('/mail/status', run(async () => ({ ...mail.mailStatus(), fields: mail.FIELDS })));
router.get('/mail', run((req, ctx) => { if (q(req, 'kind') === 'CAMPAIGN') need(ctx, 'open campaigns', P.CRM_CAMPAIGN, P.CRM_CAMPAIGN_APPROVE); return listEmails(asked(req), ctx); }));
router.post('/mail/preview', emailer, run((req, ctx) => mail.previewEmail(req.body, ctx)));
router.post('/mail/send', emailer, run(async (req, ctx) => (await mail.emailRows([await mail.sendEmail(req.body, ctx)]))[0], 201));
router.post('/mail/:id/reply', emailer, run(async (req, ctx) => (await mail.emailRows([await mail.logReply(req.params.id, req.body, ctx)]))[0]));
router.post('/mail/:id/deal', authorize(P.CRM_DEAL), run(async (req, ctx) => ({ dealId: (await campaigns.leadFromCampaign(req.params.id, req.body, ctx))._id }), 201));
router.get('/templates', run(() => CrmTemplate.find({ archivedAt: null }).sort({ name: 1 }).lean()));
const templates = authorize(P.CRM_CAMPAIGN, P.CRM_SETTINGS);
router.post('/templates', templates, run((req, ctx) => mail.saveTemplate(null, req.body, ctx), 201));
router.put('/templates/:id', templates, run((req, ctx) => mail.saveTemplate(req.params.id, req.body, ctx)));
router.delete('/templates/:id', templates, run(async (req, ctx) => { const t = await CrmTemplate.findOneAndUpdate({ _id: oid(req.params.id), archivedAt: null }, { archivedAt: new Date() }); if (!t) throw ApiError.notFound('Template not found'); audit(ctx, 'CRM_TEMPLATE_ARCHIVE', 'CrmTemplate', t._id, { name: t.name }); }));
router.get('/segments', campaigner, run(() => CrmSegment.find().sort({ name: 1 }).lean()));
router.post('/segments', writer, run((req, ctx) => campaigns.saveSegment(null, req.body, ctx), 201));
router.put('/segments/:id', writer, run((req, ctx) => campaigns.saveSegment(req.params.id, req.body, ctx)));
router.delete('/segments/:id', writer, run(async (req, ctx) => { await CrmSegment.deleteOne({ _id: oid(req.params.id) }); audit(ctx, 'CRM_SEGMENT_DELETE', 'CrmSegment', req.params.id); }));
router.post('/audience', campaigner, run(async (req) => { const a = await campaigns.audienceOf(await campaigns.readAudience(req.body.audience)); return { count: a.to.length, clients: a.clients, skipped: a.skipped }; }));
router.get('/campaigns', campaigner, run(async (req) => {
  const f: Record<string, unknown> = CAMPAIGN_STATUSES.includes(q(req, 'status') as any) ? { status: q(req, 'status') } : {}; if (q(req, 'search')) f.name = new RegExp(q(req, 'search').replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i'); const page = Math.max(1, parseInt(q(req, 'page'), 10) || 1);
  const [rows, total] = await Promise.all([CrmCampaign.find(f).sort({ createdAt: -1 }).skip((page - 1) * 25).limit(25).select('-body -log').lean(), CrmCampaign.countDocuments(f)]); const n = await campaigns.campaignNumbers(rows.map((r) => r._id)); return { rows: rows.map((r) => ({ ...r, numbers: n.get(String(r._id)) })), total, page, pages: Math.max(1, Math.ceil(total / 25)), size: 25 };
}));
router.post('/campaigns', writer, run((req, ctx) => campaigns.saveCampaign(null, req.body, ctx), 201));
router.get('/campaigns/:id', campaigner, run(async (req) => { const c = await CrmCampaign.findById(oid(req.params.id)).lean(); if (!c) throw ApiError.notFound('Campaign not found'); const names = await people([c.createdBy, c.submittedBy, c.approvedBy, ...c.log.map((l) => l.by)]); const by = (id: unknown) => names.get(String(id)) ?? ''; return { campaign: { ...c, log: c.log.map((l) => ({ ...l, byName: by(l.by) })), createdByName: by(c.createdBy), approvedByName: by(c.approvedBy) }, numbers: (await campaigns.campaignNumbers([c._id])).get(String(c._id)) }; }));
router.put('/campaigns/:id', writer, run((req, ctx) => campaigns.saveCampaign(req.params.id, req.body, ctx)));
router.get('/campaigns/:id/preview', campaigner, run((req, ctx) => campaigns.campaignPreview(req.params.id, ctx)));
router.post('/campaigns/:id/test', campaigner, run((req, ctx) => campaigns.testCampaign(req.params.id, ctx)));
for (const s of ['submit', 'cancel']) router.post(`/campaigns/:id/${s}`, campaigner, run((req, ctx) => campaigns.moveCampaign(req.params.id, s, req.body, ctx)));
for (const s of ['approve', 'return', 'send', 'pause', 'resume', 'retry']) router.post(`/campaigns/:id/${s}`, approver, run((req, ctx) => campaigns.moveCampaign(req.params.id, s, req.body, ctx)));

// ── Dashboard, reports, Excel, saved views ─────────────────────────────────
router.get('/dashboard', run((req, ctx) => dashboard(asked(req), ctx)));
const reports = authorize(P.CRM_REPORT);
router.get('/reports', reports, run(async (_req, ctx) => reportList(ctx)));
router.get('/reports/:key', reports, run((req, ctx) => report(req.params.key, asked(req), ctx)));
const exporter = authorize(P.CRM_EXPORT); const send = (fn: (req: Request, ctx: Ctx) => Promise<{ name: string; file: Buffer }>) => async (req: Request, res: Response, next: NextFunction) => { try { const f = await fn(req, ctxOf(req)); download(res, f.name, XLSX_TYPE, f.file); } catch (e) { next(e); } };
router.get('/export/report/:key', exporter, send((req, ctx) => { need(ctx, 'read reports', P.CRM_REPORT); return reportFile(req.params.key, asked(req), ctx); }));
router.get('/export/:what', exporter, send((req, ctx) => listFile(req.params.what, asked(req), ctx)));
/** A saved view is a private bookmark of one person. It holds filters, never records. */
router.get('/views', run((req, ctx) => CrmView.find({ userId: oid(ctx.userId), page: q(req, 'page') }).sort({ name: 1 }).lean()));
router.post('/views', authorize(P.CRM_READ), run(async (req, ctx) => {
  const page = str(req.body.page, 40); const name = str(req.body.name, 60); if (!page || !name) throw ApiError.badRequest('Give the view a name'); const f = req.body.filters; if (!f || typeof f !== 'object' || Array.isArray(f) || Object.keys(f).length > 40) throw ApiError.badRequest('These filters cannot be saved');
  const filters = Object.fromEntries(Object.entries(f).filter(([k, v]) => /^\w{1,40}$/.test(k) && typeof v === 'string' && v).map(([k, v]) => [k, (v as string).slice(0, 200)])); if ((await CrmView.countDocuments({ userId: oid(ctx.userId), page })) >= 30) throw ApiError.badRequest('At most 30 saved views on one page');
  return CrmView.findOneAndUpdate({ userId: oid(ctx.userId), page, name }, { filters }, { new: true, upsert: true, setDefaultsOnInsert: true });
}, 201));
router.delete('/views/:id', authorize(P.CRM_READ), run(async (req, ctx) => { await CrmView.deleteOne({ _id: oid(req.params.id), userId: oid(ctx.userId) }); }));
export default router;
