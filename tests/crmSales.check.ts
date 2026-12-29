import mongoose from 'mongoose';
import { ServiceRole } from '../src/models/ServiceRole';
import { Proforma } from '../src/models/Proforma';
import { Notification } from '../src/models/Notification';
import { AuditLog } from '../src/models/AuditLog';
import { CrmAccount, CrmActivity, CrmDeal } from '../src/models/Crm';
import { remind } from '../src/modules/sales-crm/crm.reminders';
import { DAY, admin, ago, ahead, check, person, preset, run, until } from './crmHelp';

/** Clients, ownership, pipeline, closing, proforma approval and versions, site surveys, settings. */
run('sales', async () => {
  const boss = await admin(); const sales = preset('sales'); const [ann, ben, lead] = [await person('Ann', sales), await person('Ben', sales), await person('Lead', preset('sales-manager'))];
  const nobody = await person('Nobody', ['crm.read']); const ceo = await person('Ceo', [...preset('sales-manager'), 'crm.write'], 'CEO');
  const setup = (await ann.call('GET', '/crm/setup')).data; check('the pipeline has the stages of the new process, for direct sales and for tenders', setup.pipeline.stages.map((s: any) => s.key), ['new', 'contact', 'qualified', 'survey', 'preparing', 'proposal', 'negotiation', 'tender', 'submitted', 'hold']);
  check('a seller is told what they may do', [setup.can.deal, setup.can.team, setup.can.margin, setup.can.assign, setup.can.tenderApprove, setup.can.report, setup.me], [true, false, false, false, false, true, ann.id]);
  check('the CEO only reads', [(await ceo.call('GET', '/crm/setup')).data.can.write, (await ceo.call('POST', '/crm/accounts', { name: 'X' })).status], [false, 403]);

  // ── Clients
  const a = await ann.call('POST', '/crm/accounts', { name: 'Lion Bank S.C.', orgType: 'PRIVATE', industry: 'Banking', tin: ' 00-123 456 ', city: 'Addis Ababa', source: 'Referral', email: 'info@lion.et', phone: '0911000001' }); const lion = a.data;
  check('a client is saved with its owner and a clean TIN', [a.status, lion.ownerId, lion.tin], [201, ann.id, '00123456']);
  check('the same TIN is always refused', [(await ben.call('POST', '/crm/accounts', { name: 'Another name', tin: '00123456', allowDuplicate: true })).status], [409]);
  check('a similar name is refused first, then allowed and marked for review', [(await ben.call('POST', '/crm/accounts', { name: 'LION BANK' })).status, String((await ben.call('POST', '/crm/accounts', { name: 'LION BANK', allowDuplicate: true })).data.possibleDuplicateOf)], [409, lion._id]);
  const twin = (await CrmAccount.findOne({ name: 'LION BANK' }))!; check('a seller cannot clear that mark or merge', [(await ann.call('POST', `/crm/accounts/${twin._id}/not-duplicate`)).status, (await ann.call('POST', `/crm/accounts/${lion._id}/merge`, { fromId: twin._id })).status], [403, 403]);
  check('a manager can say they are two clients', [(await lead.call('POST', `/crm/accounts/${twin._id}/not-duplicate`)).status, (await CrmAccount.findById(twin._id))!.possibleDuplicateOf], [200, null]);
  check('a type that is not in the list is refused', (await ann.call('PUT', `/crm/accounts/${lion._id}`, { orgType: 'ALIEN' })).status, 400);
  const hana = (await ann.call('POST', '/crm/contacts', { accountId: lion._id, name: 'Hana', phone: '0911000002', email: 'Hana@Lion.et', role: 'DECISION_MAKER', consent: 'YES' })).data;
  check('a contact is saved with consent and its date', [hana.email, hana.consent, !!hana.consentAt], ['hana@lion.et', 'YES', true]);
  await ann.call('DELETE', `/crm/contacts/${hana._id}`); const gone = (await ann.call('GET', `/crm/accounts/${lion._id}`)).data; check('a contact who left is kept apart', [gone.contacts.length, gone.formerContacts.map((c: any) => c.name)], [0, ['Hana']]);
  check('and can come back', [(await ann.call('PUT', `/crm/contacts/${hana._id}`, { active: true })).status, (await ann.call('GET', `/crm/accounts/${lion._id}`)).data.contacts.length], [200, 1]);
  const list = (await ben.call('GET', '/crm/accounts?search=hana&sort=name&dir=desc&limit=5')).data; check('the client list finds a client by its contact', [list.total, list.rows[0].name, list.page, list.pages, list.rows[0].contacts], [1, 'Lion Bank S.C.', 1, 1, 1]);
  check('filters: type, city, owner', [(await ben.call('GET', `/crm/accounts?orgType=PRIVATE&city=addis&ownerId=${ann.id}`)).data.total, (await ben.call('GET', '/crm/accounts?orgType=EMBASSY')).data.total, (await ben.call('GET', '/crm/accounts?orgType=NONE')).data.total], [1, 0, 1]);
  check('a wrong date in a filter is a clear 400', (await ben.call('GET', '/crm/accounts?from=2026-13-45')).status, 400);

  // ── Deals belong to their owner
  const guard = await ServiceRole.create({ roleCode: 'GRD', roleName: 'Guard', defaultMonthlyRate: 10000, multiplier: 3, allowRateOverride: true, vatApplicable: true } as any);
  const d1 = (await ann.call('POST', '/crm/deals', { accountId: lion._id, title: 'Head office guards', source: 'Referral', expectedCloseDate: ahead(20) })).data;
  check('whoever adds a deal owns it', d1.ownerId, ann.id);
  check('another seller cannot see, change, move, win or quote it', [(await ben.call('GET', `/crm/deals/${d1._id}`)).status, (await ben.call('PUT', `/crm/deals/${d1._id}`, { title: 'x' })).status, (await ben.call('POST', `/crm/deals/${d1._id}/move`, { stage: 'contact' })).status, (await ben.call('POST', `/crm/deals/${d1._id}/lose`, { reason: 'Price' })).status, (await ben.call('POST', `/crm/deals/${d1._id}/quote`, {})).status, (await ben.call('GET', `/crm/deals/${d1._id}/changes`)).status, (await ben.call('GET', `/crm/deals/${d1._id}/brief`)).status], [403, 403, 403, 403, 403, 403, 403]);
  check('it is not in the other seller\'s list, search or client page', [(await ben.call('GET', '/crm/deals')).data.length, (await ben.call('POST', '/crm/ask', { text: 'head office' })).data.deals.length, (await ben.call('GET', `/crm/accounts/${lion._id}`)).data.deals.length, (await ben.call('GET', `/crm/accounts/${lion._id}`)).data.hiddenDeals], [0, 0, 0, 1]);
  check('a manager sees it', (await lead.call('GET', '/crm/deals')).data.length, 1);
  await ann.call('POST', '/crm/activities', { type: 'CALL', dealId: d1._id, subject: 'Secret price talk', body: 'they pay 90000' });
  check('what was said about it stays private too', [(await ben.call('GET', '/crm/activities?search=secret')).data.total, (await lead.call('GET', '/crm/activities?search=secret')).data.total], [0, 1]);
  check('a seller cannot give a deal away, a manager can', [(await ann.call('PUT', `/crm/deals/${d1._id}`, { ownerId: ben.id })).status, (await lead.call('PUT', `/crm/deals/${d1._id}`, { ownerId: ben.id })).status, (await ann.call('GET', `/crm/deals/${d1._id}`)).status, (await ben.call('GET', `/crm/deals/${d1._id}`)).status], [403, 200, 403, 200]);
  await lead.call('PUT', `/crm/deals/${d1._id}`, { ownerId: ann.id, teamIds: [ben.id] }); check('a team member works on it as well', (await ben.call('PUT', `/crm/deals/${d1._id}`, { nextStep: 'Call Hana', nextStepAt: ahead(1) })).status, 200); await lead.call('PUT', `/crm/deals/${d1._id}`, { teamIds: [] });
  check('our cost is refused from a seller and hidden from them', [(await ann.call('PUT', `/crm/deals/${d1._id}`, { monthlyCost: 5 })).status, (await lead.call('PUT', `/crm/deals/${d1._id}`, { monthlyCost: 40000 })).data.monthlyCost, 'monthlyCost' in (await ann.call('GET', `/crm/deals/${d1._id}`)).data.deal, JSON.stringify((await ann.call('GET', `/crm/deals/${d1._id}/changes`)).data).includes('40000')], [403, 40000, false, false]);
  check('someone who only reads changes nothing', [(await nobody.call('POST', '/crm/deals', { accountId: lion._id })).status, (await nobody.call('POST', '/crm/contacts', { accountId: lion._id, name: 'x' })).status, (await nobody.call('GET', '/crm/reports')).status, (await nobody.call('GET', '/crm/contracts')).status, (await nobody.call('GET', '/crm/export/deals')).status], [403, 403, 403, 403, 403]);

  // ── The pipeline
  const move = (stage: string, more = {}) => ann.call('POST', `/crm/deals/${d1._id}/move`, { stage, ...more });
  const tenderStage = setup.pipeline.stages.find((s: any) => s.track === 'TENDER').key; const holdStage = setup.pipeline.stages.find((s: any) => s.hold).key;
  check('a direct deal cannot enter a tender stage', (await move(tenderStage)).status, 400);
  check('on hold needs a reason', (await move(holdStage)).status, 400);
  const held = await move(holdStage, { reason: 'Budget next year', until: ahead(30) }); check('on hold is remembered with its reason and is not counted as open money', [held.data.hold.reason, (await lead.call('GET', '/crm/dashboard')).data.estimate.count, (await lead.call('GET', '/crm/dashboard')).data.estimate.held], ['Budget next year', 0, 1]);
  const back = await move('contact'); check('back to work', [back.data.stage, back.data.hold], ['contact', null]);
  const values = (await ann.call('PUT', `/crm/deals/${d1._id}`, { needs: [{ roleId: guard._id, posts: 2, monthlyRate: 10000 }], oneTimeValue: 25000, contractMonths: 12, siteName: 'Head office', siteAddress: 'Kazanchis' })).data;
  check('monthly, one-time and total are separate and add up', [values.monthlyValue, values.oneTimeValue, values.value], [60000, 25000, 745000]);

  // ── Closing
  const early = await ann.call('POST', `/crm/deals/${d1._id}/win`, {}); check('a deal without an accepted proforma cannot be won', [early.status, /proforma the client accepted/.test(early.message)], [400, true]);
  check('a seller cannot write an exception, and a manager must explain it', [(await ann.call('POST', `/crm/deals/${d1._id}/win`, { exception: 'the client called me' })).status, (await lead.call('POST', `/crm/deals/${d1._id}/win`, { exception: 'ok' })).status], [403, 400]);

  // ── Proforma: draft → approval → issue → sent → new version → accepted
  const pf = (id: string, path = '') => `/marketing/proformas/${id}${path}`; const q1 = await ann.call('POST', `/crm/deals/${d1._id}/quote`, { company: { tin: '00123456', address: 'Kazanchis', city: 'Addis Ababa', primaryPhone: '0911000001', primaryEmail: 'info@lion.et' } });
  const p1 = q1.data; check('the proforma carries the amounts of the deal', [q1.status, p1?.subtotal, p1?.oneTimeSubtotal, p1?.contractMonths, p1?.vatAmount], [201, 60000, 25000, 12, 9000]);
  check('the grand total is monthly plus VAT, one-time apart', [p1.grandTotal, p1.oneTimeTotal], [69000, (await Proforma.findById(p1._id))!.oneTimeTotal]);
  const up = await ann.call('PUT', pf(p1._id), { items: [{ roleId: String(guard._id), postsPerDay: 3, unitRate: 10000 }], discount: { type: 'PERCENT', value: 10, reason: 'Two sites' } }); check('a discount lowers what is taxed', [up.status, up.data?.subtotal, up.data?.discountAmount, up.data?.vatAmount, up.data?.grandTotal], [200, 90000, 9000, 12150, 93150]);
  check('the open deal follows the draft', [(await until(async () => (await CrmDeal.findById(d1._id))!.monthlyValue === 81000)), (await CrmDeal.findById(d1._id))!.value], [true, 81000 * 12 + 25000]);
  check('a discount needs approval before it is issued', (await boss.call('POST', pf(p1._id, '/issue'))).status, 400);
  check('a seller cannot approve or issue', [(await ann.call('POST', pf(p1._id, '/approve'))).status, (await ann.call('POST', pf(p1._id, '/issue'))).status], [403, 403]);
  await ann.call('POST', pf(p1._id, '/submit')); check('while it waits it cannot be edited or issued', [(await ann.call('PUT', pf(p1._id), { notes: 'x' })).status, (await lead.call('POST', pf(p1._id, '/issue'))).status], [403, 400]);
  check('the manager hears about it', await until(async () => !!(await Notification.findOne({ userId: lead.id, title: 'Proforma waits for approval' }))));
  check('sending back needs a reason', (await lead.call('POST', pf(p1._id, '/return'), {})).status, 400); await lead.call('POST', pf(p1._id, '/return'), { note: 'Discount too high' }); await ann.call('PUT', pf(p1._id), { discount: { type: 'PERCENT', value: 5, reason: 'Two sites' } }); await ann.call('POST', pf(p1._id, '/submit'));
  const both = await Promise.all([lead.call('POST', pf(p1._id, '/approve')), lead.call('POST', pf(p1._id, '/approve'))]); check('approved once, even when pressed twice', both.map((r) => r.status).sort(), [200, 400]);
  const iss = await Promise.all([lead.call('POST', pf(p1._id, '/issue')), lead.call('POST', pf(p1._id, '/issue'))]); check('issued once', iss.filter((r) => r.status === 200).length, 1);
  check('the deal moves to the proposal stage', await until(async () => (await CrmDeal.findById(d1._id))!.stage === setup.pipeline.proposalStage));
  const sent = await ann.call('POST', pf(p1._id, '/delivery'), { method: 'HAND', to: 'Hana', note: 'By hand' }); check('how it was sent is written down, with a follow-up day', [sent.status, sent.data?.deliveries?.length, !!sent.data?.followUpAt], [200, 1, true]);
  check('a wrong way of sending is refused', (await ann.call('POST', pf(p1._id, '/delivery'), { method: 'PIGEON' })).status, 400);
  const rev = await Promise.all([ann.call('POST', pf(p1._id, '/revise')), ann.call('POST', pf(p1._id, '/revise'))]); const p2 = rev.find((r) => r.status === 201 || r.status === 200)!.data; check('one new version, numbered after the old one', [rev.filter((r) => r.status < 300).length, p2.number, p2.status], [1, `${p1.number}-R1`, 'DRAFT']);
  check('the old version still stands until the new one is issued', (await Proforma.findById(p1._id))!.status, 'ISSUED');
  await ann.call('PUT', pf(p2._id), { discount: { type: 'NONE' } }); check('without a discount it can be issued directly', (await lead.call('POST', pf(p2._id, '/issue'))).status, 200);
  const old = (await Proforma.findById(p1._id))!; check('the old one is withdrawn and points to the new one, its amounts unchanged', [old.status, String(old.supersededBy), old.grandTotal], ['WITHDRAWN', p2._id, Math.round(85500 * 1.15 * 100) / 100]);
  check('an answer before acceptance: rejected needs its own step', (await ann.call('POST', pf(p1._id, '/status'), { status: 'ACCEPTED' })).status, 400);
  await ann.call('POST', pf(p2._id, '/status'), { status: 'ACCEPTED', note: 'Signed by Hana' }); check('an accepted one cannot be revised', (await ann.call('POST', pf(p2._id, '/revise'))).status, 400);
  const ready = (await ann.call('GET', `/crm/deals/${d1._id}`)).data; check('the deal page says it is ready to be won', [ready.closing.ready, ready.closing.basis, ready.closing.offer.monthly], [true, 'PROFORMA', 90000]);
  check('someone without proformas rights still sees no proforma list', (await nobody.call('GET', `/crm/accounts/${lion._id}`)).data.proformas, []);

  {
  // The proforma list: sorting, whole days, Excel, and the deal behind it
  const plist = (qs: string, who = ann) => who.call('GET', `/marketing/proformas?${qs}`); const totals = async (dir: string) => ((await plist(`sort=total&dir=${dir}`)).data as any); const pick = (x: any) => (Array.isArray(x) ? x : x.rows ?? x.items ?? x.proformas ?? x.data).map((r: any) => r.grandTotal);
  const [rising, down] = [pick(await totals('asc')), pick(await totals('desc'))]; check('proformas sort by total, both ways', [rising.length > 1, rising.every((v: number, i: number) => !i || v >= rising[i - 1]), down.every((v: number, i: number) => !i || v <= down[i - 1])], [true, true, true]);
  const now = new Date(); const day = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`; check('"until today" includes today', pick((await plist(`from=${day}&to=${day}`)).data).length, rising.length);
  const px = await boss.call('GET', '/crm/export/proformas?sort=total'); check('proformas as Excel, for those who may read them', [px.status, px.type.includes('spreadsheet'), (await nobody.call('GET', '/crm/export/proformas')).status], [200, true, 403]);
  const seen = (await ann.call('GET', pf(p2._id))).data; check('a proforma shows its deal', [String(seen.deal?._id), seen.deal?.title], [String(d1._id), (await CrmDeal.findById(d1._id))!.title]); const clerk = await person('Clerk', ['service.read']); const plain = await clerk.call('GET', pf(p2._id)); check('...but not to somebody without the CRM', [plain.status, plain.data.deal ?? null], [200, null]);
  }

  const win = await Promise.all([ann.call('POST', `/crm/deals/${d1._id}/win`, { reason: 'Quality' }), ann.call('POST', `/crm/deals/${d1._id}/win`, { reason: 'Quality' })]); const won = win.find((w) => w.status === 200)!.data;
  check('won once, at the accepted price', [win.filter((w) => w.status === 200).length, won.monthlyValue, won.value, won.closing.basis, String(won.closing.proformaId)], [1, 90000, 90000 * 12 + 25000, 'PROFORMA', p2._id]);
  check('the client is now a customer', (await CrmAccount.findById(lion._id))!.status, 'CUSTOMER');
  check('opening it again needs a reason', (await ann.call('POST', `/crm/deals/${d1._id}/reopen`, {})).status, 400);
  const re = await ann.call('POST', `/crm/deals/${d1._id}/reopen`, { why: 'Client changed their mind' }); check('opened again, and the client is a prospect again', [re.data.status, re.data.reopened.length, (await CrmAccount.findById(lion._id))!.status], ['OPEN', 1, 'PROSPECT']);
  await ann.call('POST', `/crm/deals/${d1._id}/win`, { reason: 'Quality' });
  check('every sensitive step is in the audit log', (await AuditLog.distinct('action', { entityId: d1._id })).filter((x: string) => ['CRM_DEAL_WON', 'CRM_DEAL_REOPEN', 'CRM_DEAL_STAGE', 'CRM_DEAL_UPDATE', 'CRM_DEAL_CREATE'].includes(x)).length, 5);

  // ── Lost, and trying again
  const d2 = (await ben.call('POST', '/crm/deals', { accountId: twin._id, title: 'Branch', monthlyValue: 5000 })).data; check('a reason outside the list is refused', (await ben.call('POST', `/crm/deals/${d2._id}/lose`, { reason: 'Because' })).status, 400);
  await ben.call('POST', `/crm/deals/${d2._id}/lose`, { reason: 'Price', competitor: 'Rival' }); const again = await Promise.all([ben.call('POST', `/crm/deals/${d2._id}/again`), ann.call('POST', `/crm/deals/${d2._id}/again`)]); check('trying again makes a new deal and keeps the lost one; not for somebody else\'s deal', [again.map((r) => r.status), again[0].data.kind, (await CrmDeal.findById(d2._id))!.status], [[201, 403], 'WINBACK', 'LOST']);

  // ── Follow-ups
  const t1 = (await ann.call('POST', '/crm/activities', { type: 'TASK', accountId: lion._id, subject: 'Late', dueAt: ago(3) })).data; await ann.call('POST', '/crm/activities', { type: 'TASK', accountId: lion._id, subject: 'Now', dueAt: new Date(new Date().setHours(23, 0)) }); await ann.call('POST', '/crm/activities', { type: 'TASK', accountId: lion._id, subject: 'Later', dueAt: ahead(4), ownerId: ben.id });
  const tab = async (who: typeof ann, t: string, more = '') => (await who.call('GET', `/crm/activities?tab=${t}${more}`)).data; check('due today, overdue, upcoming, completed', [(await tab(ann, 'TODAY')).rows.map((r: any) => r.subject), (await tab(ann, 'OVERDUE')).rows.map((r: any) => r.subject), (await tab(ann, 'UPCOMING')).rows.map((r: any) => r.subject), (await tab(ann, 'COMPLETED')).total], [['Now'], ['Late'], ['Later'], 0]);
  await ann.call('PUT', `/crm/activities/${t1._id}`, { done: true }); const counts = (await tab(ann, 'TODAY', '&counts=1&mine=1')).counts; check('finished tasks move to Completed; counts agree', [counts.OVERDUE, counts.COMPLETED, counts.TODAY], [0, 1, 1]);
  check('Ben hears about his task', !!(await Notification.findOne({ userId: ben.id, message: /Later/ })) || !!(await Notification.findOne({ userId: ben.id, title: /task/i })));
  await ann.call('POST', '/crm/activities', { type: 'EMAIL', direction: 'OUT', accountId: lion._id, subject: 'I wrote to them' }); check('an email typed in by hand is not shown as sent by the system', (await tab(ann, 'EVERYTHING', '&search=I%20wrote')).rows[0].verified, false);

  // ── Site survey
  const d3 = (await ann.call('POST', '/crm/deals', { accountId: lion._id, title: 'Warehouse' })).data; const sv = (await ann.call('POST', '/crm/surveys', { dealId: d3._id, siteName: 'Warehouse Kality', visitAt: ahead(2), officerId: ann.id })).data;
  check('a survey with a day is scheduled', [sv.code, sv.status], ['S-0001', 'SCHEDULED']);
  check('it cannot be finished without posts or an estimate', (await ann.call('POST', `/crm/surveys/${sv._id}/status`, { status: 'COMPLETED' })).status, 400);
  await ann.call('PUT', `/crm/surveys/${sv._id}`, { needs: [{ roleId: guard._id, posts: 4, monthlyRate: 10000 }], risks: 'Broken back gate', entryExit: 'Two gates', estimatedGuards: 12, feedback: 'They like the plan' }); await ann.call('POST', `/crm/surveys/${sv._id}/status`, { status: 'COMPLETED' });
  check('the visit is on the client\'s timeline', !!(await CrmActivity.findOne({ surveyId: sv._id, type: 'SITE_VISIT' })));
  check('the security details are hidden from people outside', [(await nobody.call('GET', `/crm/surveys/${sv._id}`)).status, (await lead.call('GET', `/crm/surveys/${sv._id}`)).data.survey.risks], [403, 'Broken back gate']);
  const free = (await ann.call('POST', '/crm/surveys', { accountId: lion._id, siteName: 'Open place' })).data; await ann.call('PUT', `/crm/surveys/${free._id}`, { risks: 'No fence' }); const seenBen = (await ben.call('GET', `/crm/surveys/${free._id}`)).data; check('a colleague sees the survey but not its security details', [seenBen.survey.risks, seenBen.survey.hiddenDetails, seenBen.can.secret], ['', true, false]);
  check('the audit log does not repeat them', JSON.stringify(await AuditLog.find({ entity: 'CrmSurvey' }).lean()).includes('No fence'), false);
  await ann.call('POST', `/crm/surveys/${sv._id}/submit`); check('nobody approves their own report, and a returned one needs a reason', [(await ann.call('POST', `/crm/surveys/${sv._id}/approve`)).status, (await lead.call('POST', `/crm/surveys/${sv._id}/return`, {})).status], [403, 400]);
  check('posts can only be used after approval', (await ann.call('POST', `/crm/surveys/${sv._id}/apply`)).status, 400); await lead.call('POST', `/crm/surveys/${sv._id}/approve`); const applied = await ann.call('POST', `/crm/surveys/${sv._id}/apply`); check('the posts go to the deal', [applied.status, applied.data?.monthlyValue, applied.data?.siteName], [200, 120000, 'Warehouse Kality']);
  check('surveys on the list', [(await ann.call('GET', '/crm/surveys?status=COMPLETED')).data.total, (await ben.call('GET', '/crm/surveys')).data.total], [1, 1]);

  // ── Files
  const form = (name: string, type: string, body: string) => { const f = new FormData(); f.append('file', new Blob([body], { type }), name); return f; };
  const f1 = await ann.call('POST', `/crm/files/crm-deal/${d3._id}`, form('plan.pdf', 'application/pdf', '%PDF-1.4 plan')); check('a file is attached to a deal', [f1.status, f1.data?.name ?? f1.data?.originalName], [201, 'plan.pdf']);
  check('a program is refused', (await ann.call('POST', `/crm/files/crm-deal/${d3._id}`, form('x.exe', 'application/x-msdownload', 'MZ'))).status, 400);
  check('others cannot list, open or delete it', [(await ben.call('GET', `/crm/files/crm-deal/${d3._id}`)).status, (await ben.call('GET', `/crm/file/${f1.data._id}`)).status, (await ben.call('DELETE', `/crm/file/${f1.data._id}`)).status, (await ann.call('GET', `/crm/file/${f1.data._id}`)).raw.toString()], [403, 403, 403, '%PDF-1.4 plan']);
  check('nor through the staff file page', [(await boss.call('GET', `/files/crm-deal/${d3._id}`)).status >= 400], [true]);

  // ── Settings
  const conf = (config: any) => boss.call('PUT', '/crm/settings', { config }); check('settings are for those with the right', (await lead.call('PUT', '/crm/settings', { config: { closing: { offer: false } } })).status, (await lead.call('GET', '/crm/settings')).status);
  check('unknown and wrong settings are refused', [(await conf({ magic: 1 })).status, (await conf({ proforma: { validityDays: 0 } })).status, (await conf({ lists: { units: [{ en: 'Only this' }] } })).status, (await conf({ contract: { reminderDays: [] } })).status, (await conf({ targets: { [nobody.id]: 5 } })).status], [400, 400, 400, 400, 400]);
  await conf({ closing: { offer: false } }); await conf({ targets: { [ann.id]: 500000 }, lists: { sources: [{ key: 'Referral', en: 'By a friend', am: 'በጓደኛ' }, { en: 'Radio', am: 'ሬዲዮ' }] } });
  const now = (await boss.call('GET', '/crm/settings')).data.config; check('saving one page keeps the others', [now.closing.offer, now.closing.duration, now.targets[ann.id], now.lists.sources.length, now.lists.lostReasons.length], [false, true, 500000, 2, 7]);
  check('a source that was taken away stays on old deals but cannot be chosen', [(await CrmDeal.findById(d1._id))!.source, (await ann.call('POST', '/crm/deals', { accountId: lion._id, title: 'x', source: 'Cold call' })).status, (await ann.call('POST', '/crm/deals', { accountId: lion._id, title: 'Radio deal', source: 'Radio' })).status], ['Referral', 400, 201]);
  check('the change is in the audit log with the old value', !!(await AuditLog.findOne({ action: /CRM_SETTINGS/ })));
  await conf({ closing: { offer: true } });

  // ── Reminders come once
  await CrmDeal.collection.updateMany({ _id: { $in: [new mongoose.Types.ObjectId(d3._id)] } }, { $set: { createdAt: ago(5), nextStep: '' } }); await CrmAccount.collection.updateOne({ _id: new mongoose.Types.ObjectId(lion._id) }, { $set: { createdAt: ago(80), lastActivityAt: ago(60) } });
  const before = await Notification.countDocuments(); const n1 = await remind(); const mid = await Notification.countDocuments(); await Promise.all([remind(), remind()]); check('reminders arrive, and only once', [n1 > 0, mid - before === n1, (await Notification.countDocuments()) === mid], [true, true, true]);
  check('no next step and a quiet client are among them', [await Notification.countDocuments({ title: 'No next step', userId: ann.id }), await Notification.countDocuments({ title: 'Quiet client' })], [1, 1]);
  await conf({ notify: { tasks: false } }); await ann.call('POST', '/crm/activities', { type: 'TASK', accountId: lion._id, subject: 'Silent', dueAt: ago(1) }); check('a kind that is switched off stays silent', await remind(new Date(Date.now() + DAY / 24)), 0);
});
