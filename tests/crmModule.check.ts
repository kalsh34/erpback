import http from 'http';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import app from '../src/app';
import { config } from '../src/config/env';
import { User } from '../src/models/User';
import { Company } from '../src/models/Company';
import { Site } from '../src/models/Site';
import { Employee } from '../src/models/Employee';
import { ServiceRole } from '../src/models/ServiceRole';
import { Proforma } from '../src/models/Proforma';
import { ProformaCompany } from '../src/models/ProformaCompany';
import { GuardSiteCompensation } from '../src/models/GuardSiteCompensation';
import { Notification } from '../src/models/Notification';
import { CrmAccount, CrmActivity, CrmAgentAction, CrmDeal, CrmPipeline, CrmSettings } from '../src/models/Crm';
import { registerCorePermissions } from '../src/core/permissions/core.permissions';
import { registerHRPermissions } from '../src/modules/hr/permissions/hr.permissions';
import { registerPayrollPermissions } from '../src/modules/hr/permissions/payroll.permissions';
import { listenToErp, registerCrmPermissions } from '../src/modules/sales-crm/crm.setup';
import { DealFacts, forecast, nameKey, phoneKey, readDate, readNote, readQuery, redact, winChance } from '../src/modules/sales-crm/crm.engine';
import { runAgents, scheduledRun } from '../src/modules/sales-crm/crm.agents';
import { fireIdle } from '../src/modules/sales-crm/crm.automation';

/**
 * SALES & CRM: engine rules, API, permissions, agents and the ERP links.
 * Runs on a throwaway crm_check_* database.
 * Usage: npx ts-node --transpile-only tests/crmModule.check.ts
 */
const uri = `${process.env.CRM_CHECK_MONGO || 'mongodb://127.0.0.1:27017'}/crm_check_${Date.now()}`;
const DAY = 86_400_000; const ago = (d: number) => new Date(Date.now() - d * DAY); const ahead = (d: number) => new Date(Date.now() + d * DAY);
let failures = 0; let checks = 0;
function check(name: string, actual: unknown, expected: unknown = true) {
  checks++; const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) { failures++; console.error(`FAIL ${name}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`); } else console.log(`PASS ${name}`);
}
let base = '';
type Res = { status: number; data: any; message: string };
const as = (token: string) => async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Res> => {
  const r = await fetch(`${base}/api/crm${path}`, { method, headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
  const j: any = await r.json(); return { status: r.status, data: j.data, message: j.message };
};
const until = async (fn: () => Promise<boolean>) => { for (let i = 0; i < 60; i++) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 50)); } return false; };

function engine() {
  check('company endings do not matter', nameKey('Alpha Trading P.L.C.') === nameKey('ALPHA'), true);
  check('same-sound Amharic letters match', nameKey('ሐበሻ ሆቴል') === nameKey('ሀበሻ ሆቴል') && nameKey('ፀሐይ ባንክ') === nameKey('ጸሀይ ባንክ'), true);
  check('different names stay different', nameKey('Abyssinia Bank') === nameKey('Awash Bank'), false);
  check('a name made only of endings keeps a key', nameKey('Trading PLC').length > 0, true);
  check('phone formats match', [phoneKey('+251 911 22 33 44'), phoneKey('0911-223344'), phoneKey('911223344'), phoneKey('123')], ['911223344', '911223344', '911223344', '']);
  const monday = new Date(2026, 11, 28, 12);
  const n = readNote('Called Ato Dawit Bekele from Sunrise Hotel, 0911 22 33 44, dawit@sunrise.et. They need 12 security guards in Bole. Budget 150k birr. I will send the proforma on Thursday.', monday);
  check('note is read', [n.company, n.contact, n.phone, n.email, n.guards, n.city, n.amount, n.type, n.nextStepAt.slice(0, 10)], ['Sunrise Hotel', 'Dawit Bekele', '0911 22 33 44', 'dawit@sunrise.et', 12, 'Addis Ababa', 150000, 'CALL', '2026-12-31']);
  const am = readNote('ከአቶ ዳዊት በቀለ ጋር ተነጋገርኩ። 8 ጥበቃዎች ይፈልጋሉ። ነገ እንደውላለን።', monday);
  check('Amharic note is read', [am.contact, am.guards, am.language, am.nextStepAt.slice(0, 10)], ['ዳዊት በቀለ', 8, 'am', '2026-12-29']);
  check('ማክሰኞ is Tuesday, not Monday', readDate('በማክሰኞ እንገናኝ', new Date(2026, 11, 27, 12))!.getDay(), 2);
  const stages = [{ key: 'negotiation', name: { en: 'Negotiation', am: 'ድርድር' } }];
  const q1 = readQuery("Show me at-risk deals over $50k that haven't been touched in 7 days and draft follow-ups", stages);
  check('command: the brief\'s own example', [q1.intent, q1.atRisk, q1.minValue, q1.quietDays, q1.draft, q1.words], ['DEALS', true, 50000, 7, true, '']);
  const q2 = readQuery('what was said about pricing last week?', stages); check('command: search the timeline', [q2.intent, q2.words], ['SEARCH', 'pricing']);
  check('command: stage and owner', [readQuery('my deals in negotiation', stages).mine, readQuery('my deals in negotiation', stages).stage], [true, 'negotiation']);
  check('command: renewals', readQuery('which agreements end soon', stages).intent, 'RENEWALS');
  check('command: client name', readQuery('Sunrise Hotel', stages).words, 'sunrise hotel');
  check('phones and emails are removed before AI', redact('call 0911 22 33 44 or a.b@c.et about 12 guards'), 'call [phone] or [email] about 12 guards');
  const stage: any = { key: 's', name: { en: 'S', am: 'S' }, probability: 50, slaDays: 10, requires: [] };
  const good: DealFacts = { stageIndex: 2, daysInStage: 2, daysSinceContact: 1, ageDays: 10, nextStep: 'PLANNED', closeDate: 'FUTURE', daysToClose: 10, contacts: 3, roles: ['DECISION_MAKER', 'CHAMPION', 'USER'], proforma: 'ISSUED', value: 1, competitor: '', source: '', industry: '' };
  const bad: DealFacts = { ...good, daysSinceContact: 40, nextStep: 'NONE', closeDate: 'PAST', roles: ['BLOCKER'], contacts: 1, daysInStage: 30, proforma: 'EXPIRED' };
  const [g, b] = [winChance(stage, good), winChance(stage, bad)];
  check('good signs raise the chance, bad signs lower it', g.chance > 70 && b.chance < 10, true);
  check('the reasons add up to the chance', Math.abs(g.base + g.factors.reduce((s, f) => s + f.points, 0) - g.chance) <= 4, true);
  const learned = winChance(stage, good, { reached: { s: { closed: 20, won: 1 } }, bySource: {}, byIndustry: {}, closed: 20, won: 1 });
  check('past losses lower the chance', learned.chance < g.chance, true);
  const f = forecast([{ value: 100, chance: 50 }, { value: 200, chance: 25 }], 10); check('forecast', [f.expected, f.best, f.low >= 10 && f.low < f.expected, f.high <= f.best && f.high > f.expected], [110, 310, true, true]);
}

/** A fake provider records exactly what would leave the server. */
async function aiWriting(seller: any, admin: any) {
  const sent: string[] = []; let reply: (u: string) => string = (u) => u; let broken = false;
  const fake = http.createServer((req, res) => { let s = ''; req.on('data', (c) => (s += c)).on('end', () => { sent.push(s); if (broken) { res.statusCode = 500; res.end('{}'); return; } const u = JSON.parse(s).messages.pop().content; res.setHeader('Content-Type', 'application/json'); res.end(JSON.stringify({ model: 'fake', choices: [{ message: { role: 'assistant', content: reply(u) } }], usage: {} })); }); });
  await new Promise<void>((r) => fake.listen(0, '127.0.0.1', r)); config.ai.apiKey = 'test'; config.ai.baseUrl = `http://127.0.0.1:${(fake.address() as any).port}`; config.ai.model = 'fake';
  const acc = (await seller.call('POST', '/accounts', { name: 'Secret Hotel', nameAm: 'ሚስጥር ሆቴል' })).data; await seller.call('POST', '/contacts', { accountId: acc._id, name: 'Tigist Alemu', phone: '0988776655', email: 'tigist@secret.et', role: 'DECISION_MAKER' });
  const d = (await seller.call('POST', '/deals', { accountId: acc._id, title: 'S', monthlyValue: 5 })).data; await seller.call('POST', '/activities', { type: 'CALL', dealId: d._id, body: 'Tigist from ሚስጥር ሆቴል (Secret Hotel) said call 0988 77 66 55 or tigist@secret.et. TIGIST ALEMU decides.' });
  await seller.call('POST', `/deals/${d._id}/draft`, {}); await seller.call('GET', `/deals/${d._id}/brief`); await seller.call('POST', '/capture', { text: 'Call 0988776655 about guards' });
  check('AI writing is off until a manager turns it on: nothing is sent', sent.length, 0);
  await admin.call('PUT', '/settings', { aiWriting: true });
  reply = (u) => `Better: ${u}`; const draft = (await seller.call('POST', `/deals/${d._id}/draft`, {})).data; const brief = (await seller.call('GET', `/deals/${d._id}/brief`)).data;
  check('two requests were sent', sent.length, 2);
  check('no name, phone or email left the server', sent.filter((s) => /tigist|alemu|secret|ሚስጥር|0988|77 66|@secret/i.test(s)).length, 0);
  check('the names are back in the draft and the brief', [draft.ai, draft.draft.body.includes('Tigist Alemu') && !draft.draft.body.includes('{{'), brief.summary.includes('Tigist Alemu') && brief.summary.includes('Secret Hotel') && !brief.summary.includes('{{')], [true, true, true]);
  reply = () => 'Buy now at 50% off'; const bad = (await seller.call('POST', `/deals/${d._id}/draft`, {})).data; check('an answer that loses the names is thrown away', [bad.ai, bad.draft.body.includes('50%')], [false, false]);
  reply = () => '{"company":"Read Co","guards":-4,"nextStepAt":"soon"}'; const read = (await seller.call('POST', '/capture', { text: 'Read Co wants 7 guards, call 0988776655' })).data; check('strange AI values are ignored, good ones kept', [read.company, read.guards, read.phone, read.ai], ['Read Co', 7, '0988776655', true]);
  check('the note went out without its phone number', /0988776655/.test(sent[sent.length - 1]), false);
  broken = true; const down = (await seller.call('POST', `/deals/${d._id}/draft`, {})); check('if the provider is down, the built-in text is used', [down.status, down.data.ai], [201, false]);
  config.ai.apiKey = ''; fake.close(); (fake as any).closeAllConnections?.();
}

async function main() {
  engine();
  process.env.AI_API_KEY = ''; config.ai.apiKey = '';
  await mongoose.connect(uri); await Promise.all(Object.values(mongoose.models).filter((m) => /^Crm/.test(m.modelName)).map((m) => m.init()));
  registerCorePermissions(); registerHRPermissions(); registerPayrollPermissions(); registerCrmPermissions(); listenToErp();
  const server = http.createServer(app); await new Promise<void>((r) => server.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${(server.address() as any).port}`;
  const user = async (role: string, first: string, moduleGrants: string[] = [], moduleDenies: string[] = []) => { const u = await User.create({ email: `${first}@t.test`.toLowerCase(), password: 'x', firstName: first, lastName: 'T', role, moduleGrants, moduleDenies, isActive: true } as any); return { id: String(u._id), call: as(jwt.sign({ userId: String(u._id), email: u.email, role }, config.jwtSecret)) }; };
  const [admin, seller, ceo, hr] = [await user('SUPER_ADMIN', 'Admin'), await user('HEAD', 'Seller', ['crm']), await user('CEO', 'Ceo', ['crm']), await user('HR_ADMIN', 'Hr')];

  // Permissions
  check('no login, no data', (await as('')('GET', '/deals')).status, 401);
  check('no CRM permission, no data', (await hr.call('GET', '/deals')).status, 403);
  check('the CEO can read', (await ceo.call('GET', '/deals')).status, 200);
  check('the CEO can never write, even with the grant', (await ceo.call('POST', '/accounts', { name: 'X' })).status, 403);
  check('a seller cannot open settings', (await seller.call('GET', '/settings')).status, 403);

  // First use, at the same moment
  await Promise.all(Array.from({ length: 6 }, () => admin.call('GET', '/setup')));
  check('one default pipeline and one settings record', [await CrmPipeline.countDocuments(), await CrmSettings.countDocuments()], [1, 1]);
  check('owners are the people who can write', (await admin.call('GET', '/setup')).data.owners.map((o: any) => o.name).sort(), ['Admin T', 'Seller T']);

  // Import from the ERP
  const guard = await ServiceRole.create({ roleCode: 'GRD', roleName: 'Guard', defaultMonthlyRate: 12000, multiplier: 3, allowRateOverride: true } as any);
  const camera = await ServiceRole.create({ roleCode: 'CAM', roleName: 'Camera', category: 'ELECTRONIC', defaultMonthlyRate: 5000, multiplier: 1 } as any);
  const big = await Company.create({ name: 'Big Client PLC', code: 'CMP-1', status: 'ACTIVE', agreementEndDate: ahead(20) } as any);
  await Site.create({ siteName: 'Big HQ', siteCode: 'VSP-T7', companyId: big._id, location: 'Bole', siteType: 'COMMERCIAL', agreedManpower: 10, actualManpower: 6 } as any);
  const client = await ProformaCompany.create({ name: 'Big Client', tin: 'T1', address: 'a', city: 'Addis Ababa', primaryPhone: '0911000000', primaryEmail: 'a@b.et', contacts: [{ fullName: 'Hana', isPrimary: true }] } as any);
  await ProformaCompany.create({ name: 'Other', tin: 'T2', address: 'a', city: 'Adama', primaryPhone: '0911000001', primaryEmail: 'o@b.et' } as any);
  const preview = await admin.call('GET', '/import'); check('the same client in two ERP lists is one row', preview.data.total, 2);
  await Promise.all([admin.call('POST', '/import'), admin.call('POST', '/import')]);
  check('importing twice at once makes no duplicates', await CrmAccount.countDocuments({ archivedAt: null }), 2);
  const bigAcc = (await CrmAccount.findOne({ companyId: big._id }))!; check('linked to both ERP records, as a customer', [String(bigAcc.proformaCompanyId), bigAcc.status], [String(client._id), 'CUSTOMER']);
  const view = (await seller.call('GET', `/accounts/${bigAcc._id}`)).data; check('client health explains itself', [view.health.short, view.health.daysLeft <= 20, view.health.reasons.length, view.health.score], [4, true, 2, 43]);

  // Clients and duplicates
  const made = await seller.call('POST', '/accounts', { name: 'ሐበሻ ሆቴል', phone: '0922 11 22 33', industry: 'Hotel' }); check('a client is created', made.status, 201);
  check('a duplicate in another spelling is caught', (await seller.call('POST', '/accounts', { name: 'ሀበሻ ሆቴል' })).status, 409);
  check('a script link is refused as website', (await seller.call('PUT', `/accounts/${made.data._id}`, { website: 'javascript:alert(1)' })).status, 400);
  check('an object is refused where text belongs', (await seller.call('PUT', `/accounts/${made.data._id}`, { name: { $ne: 1 } })).status, 400);
  check('someone without the CRM cannot own a client', (await seller.call('PUT', `/accounts/${made.data._id}`, { ownerId: hr.id })).status, 400);

  // Deals
  const deal = (await seller.call('POST', '/deals', { accountId: made.data._id, title: 'Hotel guards', expectedCloseDate: ahead(5) })).data;
  check('a deal starts in the first stage with a number', [deal.stage, deal.code], ['new', 'D-0001']);
  check('a proposal needs a value', (await seller.call('POST', `/deals/${deal._id}/move`, { stage: 'proposal', from: 'new' })).message, 'Before "Proforma sent", add the monthly value');
  const priced = (await seller.call('PUT', `/deals/${deal._id}`, { needs: [{ roleId: guard._id, posts: 2, monthlyRate: 11000 }, { roleId: camera._id, posts: 1, monthlyRate: 1 }], siteName: 'Main hotel', contractMonths: 12 })).data;
  check('posts are priced like a proforma, fixed rates stay fixed', [priced.monthlyValue, priced.value], [71000, 852000]);
  check('negative posts are refused', (await seller.call('PUT', `/deals/${deal._id}`, { needs: [{ roleId: guard._id, posts: -1 }] })).status, 400);
  const race = await Promise.all(['qualified', 'survey', 'qualified'].map((stage) => seller.call('POST', `/deals/${deal._id}/move`, { stage, from: 'new' })));
  check('two people moving one card: one wins', race.map((r) => r.status).sort(), [200, 409, 409]);
  const codes = await Promise.all(Array.from({ length: 8 }, (_, i) => seller.call('POST', '/deals', { accountId: bigAcc._id, title: `Bulk ${i}`, monthlyValue: 1000 }))); check('deal numbers never repeat', new Set(codes.map((c) => c.data.code)).size, 8);
  for (const c of codes) await admin.call('DELETE', `/deals/${c.data._id}`);

  // Staffing and margin
  await Employee.create(['a', 'b', 'c'].map((x) => ({ employeeCode: `G-${x}`, firstName: x, lastName: 'G', category: 'GUARD', status: 'ACTIVE' })) as any);
  await GuardSiteCompensation.create({ siteId: (await Site.findOne())!._id, role: 'GUARD_MALE', compensationAmount: 8000, effectiveFrom: ago(30), isCurrent: true } as any);
  const room = (await admin.call('GET', `/deals/${deal._id}`)).data; check('staffing check', [room.staffing.needed, room.staffing.free, room.staffing.toHire], [6, 3, 3]);
  check('cameras are not counted as guards or guard income', [room.staffing.margin.income, room.staffing.margin.cost, room.staffing.margin.percent], [66000, 48000, 27]);
  const sellerRoom = (await user('OPERATIONS', 'Ops', ['crm'], ['payroll'])); const opsView = (await sellerRoom.call('GET', `/deals/${deal._id}`)).data;
  check('guard pay is hidden without payroll access', opsView.staffing.margin, null);

  // Timeline
  await seller.call('POST', '/activities', { type: 'CALL', dealId: deal._id, subject: 'Pricing call', body: 'They asked about pricing', at: ahead(3), direction: 'OUT' });
  check('a future date never counts as contact in the future', (await CrmDeal.findById(deal._id))!.lastActivityAt! <= new Date(), true);
  check('ask: search the timeline', (await seller.call('POST', '/ask', { text: 'what was said about pricing?' })).data.activities.length, 1);
  check('ask: strange characters are safe', (await seller.call('POST', '/ask', { text: 'search (.*+?[' })).status, 200);
  check('ask: filter', (await seller.call('POST', '/ask', { text: 'my deals over 500k' })).data.deals.map((d: any) => d.code), ['D-0001']);
  check('system entries cannot be written by hand', (await seller.call('POST', '/activities', { type: 'SYSTEM', dealId: deal._id, subject: 'x' })).status, 400);
  const saved = await seller.call('POST', '/capture/save', { company: 'Sunrise Hotel', contact: 'Dawit', phone: '0933445566', guards: 12, nextStep: 'Send proforma', nextStepAt: ahead(1), text: 'note', type: 'CALL' }); check('a note becomes a client, contact and deal', [saved.status, saved.data.newDeal, saved.data.existing], [201, true, false]);
  const again = await seller.call('POST', '/capture/save', { company: 'SUNRISE HOTEL PLC', contact: 'dawit', text: 'second note', type: 'CALL' }); check('a second note joins the same deal', [again.data.dealId, again.data.newDeal], [saved.data.dealId, false]);

  // Agents
  await CrmDeal.updateOne({ _id: saved.data.dealId }, { ownerId: null, nextStep: '', lastActivityAt: ago(30) }, { timestamps: false } as any);
  const dup = (await seller.call('POST', '/accounts', { name: 'Sunrise Hotel S.C.', phone: '0944000000', allowDuplicate: true })).data;
  const runs = await Promise.all([runAgents({ permissions: [] }), runAgents({ permissions: [] })]);
  check('agents run without errors', runs.flatMap((r) => r.errors), []);
  const queue: any[] = (await seller.call('GET', '/actions')).data; const kinds = (k: string) => queue.filter((a) => a.kind === k);
  check('two runs at once propose everything once', new Set(queue.map((a) => a.dedupeKey)).size, queue.length);
  check('agents found the owner, follow-up, duplicate, renewal and missing guards', [kinds('ASSIGN_OWNER').length, kinds('DRAFT_MESSAGE').length >= 1, kinds('MERGE_ACCOUNTS').length, kinds('CREATE_RENEWAL_DEAL').length, queue.some((a) => a.dedupeKey.startsWith('short:'))], [1, true, 1, 1, true]);
  check('every suggestion says why, in both languages', queue.every((a) => a.why.en && a.why.am && a.title.am), true);
  check('merging needs a manager', (await seller.call('POST', `/actions/${kinds('MERGE_ACCOUNTS')[0]._id}/approve`)).status, 403);
  check('...and the suggestion is still waiting', (await CrmAgentAction.findById(kinds('MERGE_ACCOUNTS')[0]._id))!.status, 'PROPOSED');
  check('a manager can merge', (await admin.call('POST', `/actions/${kinds('MERGE_ACCOUNTS')[0]._id}/approve`)).status, 200);
  const gone = await CrmAccount.find({ _id: { $in: [dup._id, saved.data.accountId] }, archivedAt: null }); check('merged: one client left, the deal kept', [gone.length, String((await CrmDeal.findById(saved.data.dealId))!.accountId) === String(gone[0]._id)], [1, true]);
  const renew = kinds('CREATE_RENEWAL_DEAL')[0]; const twice = await Promise.all([seller.call('POST', `/actions/${renew._id}/approve`), seller.call('POST', `/actions/${renew._id}/approve`)]);
  check('approving twice runs once', [twice.map((r) => r.status).sort(), await CrmDeal.countDocuments({ kind: 'RENEWAL' })], [[200, 409], 1]);
  const follow = kinds('DRAFT_MESSAGE').find((a) => String(a.dealId) === saved.data.dealId); await seller.call('POST', `/actions/${follow._id}/approve`);
  const drafts = (await seller.call('GET', '/drafts')).data; check('an approved follow-up is a draft, not a sent message', [drafts.length, drafts[0].type, (await CrmDeal.findById(saved.data.dealId))!.lastActivityAt! < ago(20)], [1, 'DRAFT', true]);
  await seller.call('PUT', `/activities/${drafts[0]._id}`, { sent: true }); check('marking it sent counts as contact', (await CrmDeal.findById(saved.data.dealId))!.lastActivityAt! > ago(1), true);
  const owner = (await CrmAgentAction.findOne({ kind: 'ASSIGN_OWNER', status: 'PROPOSED' }))!; await seller.call('POST', `/actions/${owner._id}/dismiss`); await runAgents({ permissions: [] });
  check('a dismissed suggestion stays away', await CrmAgentAction.countDocuments({ dedupeKey: owner.dedupeKey, status: 'PROPOSED' }), 0);
  await admin.call('PUT', '/settings', { autonomy: Object.fromEntries(['QUALIFIER', 'DATA_STEWARD', 'FOLLOW_UP', 'DEAL_RISK', 'QUOTE', 'RENEWAL'].map((a) => [a, 'AUTO'])) });
  await seller.call('POST', '/accounts', { name: 'Twin A', phone: '0955000000' }); await seller.call('POST', '/accounts', { name: 'Twin B', phone: '0955000000', allowDuplicate: true });
  const stale = (await seller.call('POST', '/deals', { accountId: made.data._id, title: 'Stale' })).data; await CrmDeal.collection.updateOne({ _id: new mongoose.Types.ObjectId(stale._id) }, { $set: { createdAt: ago(12) } }); await runAgents({ permissions: [] });
  check('Automatic never does high-risk work', [await CrmAgentAction.countDocuments({ auto: true, risk: 'HIGH' }), await CrmAgentAction.countDocuments({ kind: 'MERGE_ACCOUNTS', status: 'PROPOSED' }), await CrmAgentAction.countDocuments({ auto: true, status: 'EXECUTED' }) > 0], [0, 1, true]);
  await admin.call('PUT', '/settings', { autonomy: { QUALIFIER: 'SUGGEST', DATA_STEWARD: 'SUGGEST', FOLLOW_UP: 'OFF', DEAL_RISK: 'SUGGEST', QUOTE: 'SUGGEST', RENEWAL: 'SUGGEST' } });
  check('an unknown autonomy level is refused', (await admin.call('PUT', '/settings', { autonomy: { QUOTE: 'GOD' } })).status, 400);
  await CrmSettings.updateOne({}, { lastAgentRunAt: ago(1) }); const sched = await Promise.all([scheduledRun(), scheduledRun(), scheduledRun()]); check('only one server does the scheduled run', sched.filter(Boolean).length, 1);

  // Do not contact
  const quietAcc = (await seller.call('POST', '/accounts', { name: 'Quiet Co', phone: '0966000000' })).data; await seller.call('POST', '/contacts', { accountId: quietAcc._id, name: 'No', phone: '0966000000', doNotContact: true });
  const quietDeal = (await seller.call('POST', '/deals', { accountId: quietAcc._id, title: 'Quiet', monthlyValue: 10 })).data; check('no draft for someone who asked not to be contacted', (await seller.call('POST', `/deals/${quietDeal._id}/draft`, {})).status, 400);

  // Rules
  await admin.call('POST', '/automations', { name: 'Quiet', trigger: 'DEAL_IDLE', idleDays: 5, action: 'CREATE_TASK', text: 'Check {deal}' }); await admin.call('POST', '/automations', { name: 'Won', trigger: 'DEAL_WON', action: 'NOTIFY_OWNER', text: 'Won {code}' });
  await CrmDeal.collection.updateOne({ _id: new mongoose.Types.ObjectId(quietDeal._id) }, { $set: { createdAt: ago(9) } }); await fireIdle(); await fireIdle(); check('a quiet-deal rule speaks once', await CrmActivity.countDocuments({ dealId: quietDeal._id, subject: 'Check Quiet' }), 1);

  // Proforma
  const noTin = await admin.call('POST', `/deals/${deal._id}/quote`, {}); check('a proforma needs a registered client', noTin.status, 400);
  check('a seller without proforma permission cannot quote', (await sellerRoom.call('POST', `/deals/${deal._id}/quote`, {})).status, 403);
  const quote = await admin.call('POST', `/deals/${deal._id}/quote`, { company: { tin: 'T9', address: 'Bole', city: 'Addis Ababa', primaryPhone: '0922112233', primaryEmail: 'h@h.et' } });
  check('one click makes the proforma at the deal value', [quote.status, quote.data?.subtotal, quote.data?.status], [201, 71000, 'DRAFT']);
  check('a second draft is refused', (await admin.call('POST', `/deals/${deal._id}/quote`, {})).status, 409);
  const mk = (path: string, body: unknown = {}) => fetch(`${base}/api/marketing/proformas/${quote.data._id}/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${jwt.sign({ userId: admin.id, email: 'admin@t.test', role: 'SUPER_ADMIN' }, config.jwtSecret)}` }, body: JSON.stringify(body) });
  await mk('issue'); check('issuing the proforma moves the deal', await until(async () => (await CrmDeal.findById(deal._id))!.stage === 'proposal'), true);
  await mk('status', { status: 'ACCEPTED' }); check('the owner hears that it was accepted', await until(async () => (await Notification.countDocuments({ userId: seller.id, title: 'Proforma accepted' })) === 1), true);
  const scored = (await seller.call('GET', `/deals/${deal._id}`)).data.deal; check('an accepted proforma lifts the chance', scored.chance > 80, true);

  // Won, lost, handover
  check('losing needs a reason', (await seller.call('POST', `/deals/${quietDeal._id}/lose`, {})).status, 400);
  check('an open deal cannot be handed over', (await admin.call('POST', `/deals/${deal._id}/handoff`, {})).status, 400);
  check('win', (await seller.call('POST', `/deals/${deal._id}/win`, {})).data.status, 'WON'); check('winning twice is refused', (await seller.call('POST', `/deals/${deal._id}/win`, {})).status, 400);
  check('the won rule told the owner', await until(async () => (await Notification.countDocuments({ message: 'Won D-0001' })) === 1), true);
  check('Operations needs a person to call', (await admin.call('POST', `/deals/${deal._id}/handoff`, { start: new Date(), locations: [{ siteName: 'Main hotel', location: 'Bole', guards: 6 }] })).message, 'Operations still needs: A person at the client, with a phone or email');
  await seller.call('POST', '/contacts', { accountId: made.data._id, name: 'Abel', phone: '0922112234', role: 'DECISION_MAKER' });
  const place = { siteName: 'Main hotel', location: 'Bole', siteType: 'COMMERCIAL', guards: 6 };
  const sentOver = await admin.call('POST', `/deals/${deal._id}/handoff`, { start: new Date(), locations: [place] }); check('Sales sends the deal to Operations: nothing is created yet', [sentOver.status, sentOver.data?.state, await Company.countDocuments(), await Site.countDocuments()], [200, 'PENDING', 1, 1]);
  check('sending it twice is refused', (await admin.call('POST', `/deals/${deal._id}/handoff`, { start: new Date(), locations: [place] })).status, 409);
  const keyOf = sentOver.data.package.locations[0].key;
  check('a used site code is refused before anything is created', [(await admin.call('POST', `/handovers/${deal._id}/accept`, { locations: [{ key: keyOf, siteCode: 'VSP-T7' }] })).status, await Company.countDocuments()], [409, 1]);
  const hand = await Promise.all([1, 2, 3].map(() => admin.call('POST', `/handovers/${deal._id}/accept`, {})));
  check('accepting at the same time runs once', [hand.filter((h) => h.status === 200).length, await Company.countDocuments(), await Site.countDocuments()], [1, 2, 2]);
  const site = (await Site.findOne({ siteCode: 'VSP-T8' }))!; check('the site carries the agreed guards and dates', [site.agreedManpower, site.actualManpower, !!site.agreementEndDate], [6, 0, true]);
  check('the proforma is converted', (await Proforma.findById(quote.data._id))!.status, 'CONVERTED'); check('a handed-over deal cannot be reopened', (await seller.call('POST', `/deals/${deal._id}/reopen`, { why: 'x' })).status, 400);

  // Leads from the website
  const web = as(''); check('no key, no lead', (await web('POST', '/inbound/lead', { company: 'W', phone: '0977000000' })).status, 401);
  const key = (await admin.call('POST', '/settings/inbound-key', {})).data.key; const h = { 'x-crm-key': key };
  const lead = await web('POST', '/inbound/lead', { company: 'Web Co', name: 'Sara', phone: '0977000000', message: 'Need guards' }, h); check('a website lead arrives', [lead.status, lead.data.new], [201, true]);
  const lead2 = await web('POST', '/inbound/lead', { company: 'Web Co PLC', phone: '+251977000000', message: 'Hello again' }, h); check('the same person again joins the same deal', [lead2.data.reference, lead2.data.new], [lead.data.reference, false]);
  check('an object in a lead is ignored safely', (await web('POST', '/inbound/lead', { company: { $gt: '' }, phone: '0911' }, h)).status, 400);
  check('the key is never readable again', JSON.stringify((await admin.call('GET', '/settings')).data).includes('inboundKeyHash'), false);
  await admin.call('POST', '/settings/inbound-key', { off: true }); check('turning the key off stops leads', (await web('POST', '/inbound/lead', { company: 'W', phone: '0977000000' }, h)).status, 401);
  let last = 0; for (let i = 0; i < 40; i++) last = (await web('POST', '/inbound/lead', {}, h)).status; check('too many tries are blocked', last, 429);

  // Pipeline and custom fields
  const pipe = (await admin.call('GET', '/setup')).data.pipeline; check('a stage with deals cannot be removed', (await admin.call('PUT', '/pipeline', { stages: pipe.stages.filter((s: any) => s.key !== 'new') })).status, 400);
  const fields = (await admin.call('PUT', '/settings', { fields: [{ label: 'Weapons', entity: 'deal', type: 'yesno' }, { label: 'Tier', entity: 'deal', type: 'select', options: ['Gold', 'Silver'] }] })).data.fields;
  const custom = await seller.call('PUT', `/deals/${quietDeal._id}`, { custom: { [fields[0].key]: true, [fields[1].key]: 'Gold', hack: 1 } }); check('custom fields are kept, unknown ones are not', [custom.data.custom[fields[0].key], custom.data.custom[fields[1].key], 'hack' in custom.data.custom], [true, 'Gold', false]);
  check('a wrong choice is refused', (await seller.call('PUT', `/deals/${quietDeal._id}`, { custom: { [fields[1].key]: 'Iron' } })).status, 400);

  await seller.call('POST', `/deals/${quietDeal._id}/lose`, { reason: 'Price', competitor: 'Rival' });
  const ins = (await ceo.call('GET', '/insights')).data; check('insights', [ins.year.won, ins.year.lost, ins.year.winRate, ins.reasons[0].reason, ins.forecast.length], [1, 1, 50, 'Price', 6]);
  const today = (await ceo.call('GET', '/today')).data; check('today', [today.month.won, Array.isArray(today.actions), today.clients >= 2], [852000, true, true]);
  for (const p of ['/pulse', `/deals/${deal._id}/brief`, '/accounts?search=hotel&page=1', '/deals?status=WON', '/actions?log=1']) check(`GET ${p.split('?')[0]}`, (await ceo.call('GET', p)).status, 200);
  check('a bad id is a clear 400', (await seller.call('GET', '/deals/abc')).status, 400);
  await aiWriting(seller, admin);
  server.close(); (server as any).closeAllConnections?.();
}
main().catch((e) => { failures++; console.error(e); }).finally(async () => {
  if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
  await mongoose.disconnect(); console.log(failures ? `${failures} OF ${checks} CHECKS FAILED` : `ALL ${checks} CHECKS PASSED`); process.exit(failures ? 1 : 0);
});
