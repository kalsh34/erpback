/**
 * ACCOUNT ACCESS — module first, then every action on its own.
 *
 * Runs the real API on a throwaway database (ACCESS_CHECK_MONGO chooses the
 * server, host only) and drops it afterwards. It walks every route the app has,
 * so a new route without a permission, or a tick on the page that opens nothing,
 * fails here.
 */
process.env.AI_API_KEY = ''; process.env.ZAI_API_KEY = '';
process.env.JWT_SECRET = process.env.JWT_SECRET || 'account-access-check-secret-0123456789';
import http from 'node:http';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import app from '../src/app';
import { config } from '../src/config/env';
import { ACCESS_CATALOG, ACTIONS, ASSISTANT_TOPICS, CONFLICTS, lockedFor, PORTAL_PERMISSIONS, PRESETS, resolveActions } from '../src/core/access/catalog';
import { registerCorePermissions } from '../src/core/permissions/core.permissions';
import { computeEffectivePermissions } from '../src/middleware/rbac';
import { AuditLog } from '../src/models/AuditLog';
import { Employee } from '../src/models/Employee';
import { GuardPayrollRun } from '../src/models/GuardPayrollRun';
import { Rotation } from '../src/models/Rotation';
import { Site } from '../src/models/Site';
import { StaffPayrollRun } from '../src/models/StaffPayrollRun';
import { User } from '../src/models/User';
import { registerFleetPermissions } from '../src/modules/fleet/fleet.permissions';
import { FuelLog } from '../src/modules/fleet/fleet.models';
import { registerHRPermissions } from '../src/modules/hr/permissions/hr.permissions';
import { registerPayrollPermissions } from '../src/modules/hr/permissions/payroll.permissions';
import { registerCrmPermissions } from '../src/modules/sales-crm/crm.setup';
import { PERMISSIONS as P, UserRole as R } from '../src/types';

const uri = `${process.env.ACCESS_CHECK_MONGO || 'mongodb://127.0.0.1:27017'}/account_access_check_${Date.now()}`;
let passed = 0, failed = 0;
function check(name: string, got: unknown, want: unknown = true) {
  if (JSON.stringify(got) === JSON.stringify(want)) { passed++; return; }
  failed++; console.error(`FAIL: ${name}\n  got  ${JSON.stringify(got)?.slice(0, 900)}\n  want ${JSON.stringify(want)?.slice(0, 900)}`);
}

// ── every route of the app, with the permissions it asks for ────────────────
interface Route { method: string; path: string; needs: string[][] }
function allRoutes(): Route[] {
  const out: Route[] = [];
  const walk = (stack: any[], base: string, before: string[][]) => {
    const guards = [...before];
    for (const l of stack) {
      if (l.route) for (const method of Object.keys(l.route.methods)) {
        out.push({ method: method.toUpperCase(), path: `${base}${l.route.path}`.replace(/\/$/, ''), needs: [...guards, ...l.route.stack.filter((x: any) => x.handle.needs).map((x: any) => x.handle.needs)] });
      } else if (l.name === 'router') {
        const mount = l.regexp.fast_slash ? '' : l.regexp.source.replace('\\/?(?=\\/|$)', '').replace(/^\^/, '').replace(/\\(.)/g, '$1');
        walk(l.handle.stack, base + mount, guards);
      } else if (l.handle.needs) guards.push(l.handle.needs);
    }
  };
  walk((app as any)._router.stack, '', []);
  return out;
}
/** Needs no grant: signing in, one's own profile and notices, and placeholders. */
const OPEN = [/^\/api\/health$/, /^\/api\/auth\/(login|me|change-password|profile|avatar)$/, /^\/api\/notifications/, /^\/api\/v2\/(inventory|manufacturing|projects)/, /^\/api\/crm\/inbound\/lead$/, /^\/api\/crm\/mail\/(unsubscribe\/:token|events)$/, /^\/api\/assistant\/(status|suggestions)$/];
/** Not a GET, but only reads. */
const READS = ['/api/assistant/ask', '/api/crm/ask', '/api/crm/views', '/api/crm/views/:id', '/api/employees/duplicates/check', '/api/employees/duplicates/check-guarantor', '/api/rotations/:id/validate'];
/** Decided inside a handler, not at the route. */
const INSIDE = new Set<string>([P.GUARD_ATTENDANCE_FUTURE, P.FLEET_FUEL_OVERRIDE, P.SETTINGS_READ, P.ASSISTANT_USE, P.REPORT_READ, P.CRM_TEAM, P.CRM_MARGIN, P.CRM_ASSIGN, P.CRM_CONFIDENTIAL, ...Object.keys(ASSISTANT_TOPICS)]);

let base = '';
type Reply = { status: number; data: any; message: string };
const as = (token: string) => async (method: string, route: string, body?: unknown): Promise<Reply> => {
  const res = await fetch(`${base}/api${route}`, { method, headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` }, ...(method === 'GET' || method === 'HEAD' ? {} : { body: JSON.stringify(body ?? {}) }), signal: AbortSignal.timeout(20000) });
  const json: any = await res.json().catch(() => ({}));
  return { status: res.status, data: json.data, message: json.message ?? '' };
};
const sign = (u: any, iat?: number) => jwt.sign({ userId: String(u._id), email: u.email, role: u.role, ...(iat ? { iat } : {}) }, config.jwtSecret);
let n = 0;
/** An account set up on the page: modules follow from the actions unless given. */
async function account(role: R, actions: string[] | null, more: Record<string, unknown> = {}) {
  const u = await User.create({
    email: `a${++n}@access.invalid`, password: 'x', firstName: `Person${n}`, lastName: 'Test', role,
    ...(actions ? { accessSet: true, accessActions: actions, accessModules: [...new Set(actions.map((x) => ACTIONS.get(x)!.module))] } : {}), ...more,
  } as any);
  return { id: String(u._id), user: u, call: as(sign(u)) };
}
const preset = (key: string) => PRESETS.find((p) => p.key === key)!.actions as string[];
const oid = () => new mongoose.Types.ObjectId();

function rules() {
  const keys = ACCESS_CATALOG.flatMap((m) => m.groups.flatMap((g) => g.actions.map((x) => x.key as string)));
  check('every action is listed once', keys.length, new Set(keys).size);
  check('every module, page and action is named in both languages', ACCESS_CATALOG.flatMap((m) => [m, ...m.groups, ...m.groups.flatMap((g) => g.actions)]).filter((x) => !x.en || !/[\u1200-\u137f]/.test(x.am) && x.am !== 'QR').map((x) => x.key), []);
  check('what an action rests on is in the list', [...ACTIONS.values()].flatMap((x) => [...(x.needs ?? []), ...(x.needsAny ?? [])]).filter((k) => !ACTIONS.has(k)), []);
  for (const p of PRESETS) {
    const mods = [...new Set(p.actions.map((x) => ACTIONS.get(x)!.module))];
    check(`ready-made choice "${p.en}" works as it stands`, [...resolveActions(R.OPERATIONS, mods, p.actions)].sort(), [...new Set(p.actions)].sort());
    check(`"${p.en}" never prepares and approves the same thing`, CONFLICTS.filter((c) => c.prepare.some((x) => p.actions.includes(x)) && c.approve.some((x) => p.actions.includes(x))).map((c) => c.key), []);
  }
  check('"Read only" holds nothing that changes data', preset('read-only').filter((x) => ACTIONS.get(x)!.kind !== 'view'), []);

  check('an action without its module counts for nothing', resolveActions(R.HR_ADMIN, [], [P.EMPLOYEE_READ]), []);
  check('an action without the right to open the page counts for nothing', resolveActions(R.HR_ADMIN, ['hr'], [P.EMPLOYEE_DELETE]), []);
  check('module and action together count', resolveActions(R.HR_ADMIN, ['hr'], [P.EMPLOYEE_READ, P.EMPLOYEE_DELETE]), [P.EMPLOYEE_READ, P.EMPLOYEE_DELETE]);
  check('the role adds nothing once access is set', computeEffectivePermissions({ role: R.HR_ADMIN, accessSet: true, accessModules: ['reports'], accessActions: [P.REPORT_READ] }).filter((x) => ACTIONS.has(x)), [P.REPORT_READ]);
  check('an empty account holds no action', computeEffectivePermissions({ role: R.FINANCE_OFFICER, accessSet: true }).filter((x) => ACTIONS.has(x)), []);
  check('a Super Admin always has everything', [...ACTIONS.values()].filter((x) => x.module !== 'portal' && !computeEffectivePermissions({ role: R.SUPER_ADMIN, accessSet: true }).includes(x.key)).map((x) => x.key), []);
  check('a guard only ever holds the guard portal', computeEffectivePermissions({ role: R.GUARD, moduleGrants: ['payroll', 'hr'] }).sort(), [...PORTAL_PERMISSIONS].sort());
  check('locked actions stay locked however they are given', computeEffectivePermissions({ role: R.CEO, accessSet: true, accessModules: ['crm', 'marketing'], accessActions: [P.CRM_READ, P.CRM_WRITE, P.CRM_DEAL, P.SERVICE_READ, P.PROFORMA_ISSUE, P.PROFORMA_WRITE] }).filter((x) => ACTIONS.has(x)), [P.CRM_READ, P.SERVICE_READ]);
  check('HR and Finance can never delete a company', [R.HR_ADMIN, R.FINANCE_OFFICER].map((r) => lockedFor(r).has(P.COMPANY_DELETE)), [true, true]);
  // An account nobody has set up yet keeps every separate button of what it had.
  const legacy = new Set<string>(computeEffectivePermissions({ role: R.FINANCE_OFFICER }));
  check('an account not set up yet keeps its buttons', [P.GUARD_PAYROLL_SUBMIT, P.GUARD_PAYROLL_DELETE, P.GUARD_PAYROLL_EXPORT, P.PAYROLL_TAX, P.BILL_PAY, P.CONTRACT_DELETE, P.REPORT_PAYROLL].filter((x) => !legacy.has(x)), []);
  check('and gains none', [P.GUARD_PAYROLL_APPROVE, P.EMPLOYEE_DELETE, P.USER_ACCESS, P.REPORT_HR, P.COMPANY_DELETE].filter((x) => legacy.has(x)), []);
  check('a denied module is still gone', computeEffectivePermissions({ role: R.FINANCE_OFFICER, moduleDenies: ['payroll'] }).filter((x) => x.includes('payroll.') && !x.startsWith('report') && !x.startsWith('assistant')), []);
}

function coverage(routes: Route[]) {
  const guarded = routes.filter((r) => !OPEN.some((o) => o.test(r.path)));
  check('every other route asks for a permission', guarded.filter((r) => !r.needs.length).map((r) => `${r.method} ${r.path}`), []);
  const asked = new Set(routes.flatMap((r) => r.needs.flat()));
  check('every tick on the page opens something', [...ACTIONS.keys()].filter((k) => !asked.has(k) && !INSIDE.has(k)), []);
  // A permission nobody can tick would lock that route for every account set up on the page.
  check('every route can be opened by a tick', guarded.filter((r) => r.needs.some((any) => !any.some((p) => ACTIONS.has(p)))).map((r) => `${r.method} ${r.path}`), []);
  // The button's own permission is enough, together with what the page needs to open.
  return guarded;
}

async function sweep(guarded: Route[]) {
  const url = (r: Route) => r.path.replace('/api', '').replace(/:(\w+)/g, (_m, k) => (k === 'periodKey' ? '2026-01' : String(oid())));
  const each = async (who: { call: ReturnType<typeof as> }, list: Route[]) => {
    const got: string[] = [];
    for (let i = 0; i < list.length; i += 12) await Promise.all(list.slice(i, i + 12).map(async (r) => { const res = await who.call(r.method, url(r)); if (res.status !== 403) got.push(`${r.method} ${r.path} → ${res.status}`); }));
    return got;
  };
  const none = await account(R.HR_ADMIN, []);
  check('an account with nothing granted is refused everywhere', await each(none, guarded), []);
  const reader = await account(R.OPERATIONS, preset('read-only'));
  const writes = guarded.filter((r) => r.method !== 'GET' && !READS.includes(r.path));
  check('there are many buttons to try', writes.length > 150);
  check('a read-only account is refused by every button that changes something', await each(reader, writes), []);
  const reads = guarded.filter((r) => r.method === 'GET' && !/^\/api\/(users|audit-logs|sos|staff-attendance|attendance\/shifts)|module-reports\/(users|audit)|export|leave-cover|guards\/bank-accounts|employees\/import|crm\/(import|settings|handovers|campaigns|segments)|settings$|guard-payroll\/my$/.test(r.path));
  const refused: string[] = [];
  for (let i = 0; i < reads.length; i += 12) await Promise.all(reads.slice(i, i + 12).map(async (r) => { if ((await reader.call('GET', url(r))).status === 403) refused.push(r.path); }));
  check('but it can open every page', refused, []);
  check('it can ask Ask Vital', (await reader.call('POST', '/assistant/ask', { question: 'How many active guards do we have?' })).status, 200);
  check('and read a report', (await reader.call('GET', '/module-reports/hr')).status, 200);
  return reader;
}

async function main() {
  await mongoose.connect(uri);
  registerCorePermissions(); registerHRPermissions(); registerPayrollPermissions(); registerFleetPermissions(); registerCrmPermissions();
  rules();
  const routes = allRoutes(); const guarded = coverage(routes);
  const server = http.createServer(app); await new Promise<void>((r) => server.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${(server.address() as any).port}`;
  const boss = await account(R.SUPER_ADMIN, null);
  await sweep(guarded);

  // ── data the next checks look at ─────────────────────────────────────────
  const staff: any = await Employee.create({ employeeCode: 'ST-1', firstName: 'Office', lastName: 'Person', category: 'OFFICE_STAFF', phone: '0911000000', salary: 9000, bankName: 'CBE', accountNumber: '1000' } as any);
  const guards: any[] = await Employee.create([{ employeeCode: 'G-1', firstName: 'Guard', lastName: 'One', category: 'GUARD', salary: 5000 }, { employeeCode: 'G-2', firstName: 'Guard', lastName: 'Two', category: 'GUARD' }] as any);
  const site: any = await Site.create({ siteName: 'Bole', siteCode: 'S-1', location: 'Bole', siteType: 'COMMERCIAL', agreedManpower: 2, actualManpower: 2, paymentPrice: 70000 } as any);

  // ── payroll: one prepares, another approves ───────────────────────────────
  const prep = await account(R.FINANCE_OFFICER, preset('payroll-prepare')), appr = await account(R.HEAD, preset('payroll-approve')), pay = await account(R.FINANCE_OFFICER, preset('payroll-pay'));
  const id = String(oid()); const steps = ['recalculate', 'submit', 'check', 'approve', 'return', 'pay'];
  const may = async (who: { call: ReturnType<typeof as> }, area: string) => (await Promise.all(steps.map(async (s) => [s, (await who.call('POST', `/${area}/runs/${id}/${s}`)).status !== 403] as const))).filter(([, yes]) => yes).map(([s]) => s);
  for (const area of ['staff-payroll', 'guard-payroll']) {
    check(`${area}: the preparer calculates and submits, nothing else`, await may(prep, area), ['recalculate', 'submit']);
    check(`${area}: the approver checks, approves or returns, nothing else`, await may(appr, area), ['check', 'approve', 'return']);
    check(`${area}: the payer only pays`, await may(pay, area), ['pay']);
  }
  check('the preparer cannot delete a calculation or change the settings', [(await prep.call('DELETE', `/guard-payroll/runs/${id}`)).status, (await prep.call('PUT', '/guard-payroll/config')).status, (await prep.call('PUT', '/staff-payroll/config')).status, (await prep.call('POST', '/payroll-common/tax-brackets')).status], [403, 403, 403, 403]);
  check('payroll pages still get their pick lists', [(await prep.call('GET', '/sites')).data[0].siteName, (await prep.call('GET', '/employees?limit=50')).data.length], ['Bole', 3]);
  const names = await prep.call('GET', '/employees?limit=50'), siteNames = await prep.call('GET', '/sites');
  check('but only names: no salary, phone, bank or price', [names.data.some((e: any) => 'salary' in e || 'phone' in e || 'accountNumber' in e), siteNames.data.some((s: any) => 'paymentPrice' in s)], [false, false]);
  check('and cannot open the registers', [(await prep.call('GET', `/employees/${staff._id}/detail`)).status, (await prep.call('GET', `/sites/${site._id}`)).status], [403, 403]);

  // ── the two-person rule ───────────────────────────────────────────────────
  const both = await account(R.FINANCE_OFFICER, [...new Set([...preset('payroll-prepare'), ...preset('payroll-approve'), ...ofModule('procurement'), ...ofModule('fleet'), ...ofModule('operations')])]);
  const other = await account(R.HEAD, both.user.accessActions);
  const staffRun: any = await StaffPayrollRun.collection.insertOne({ periodKey: '2026-01', status: 'SUBMITTED', calculatedBy: new mongoose.Types.ObjectId(both.id), submittedBy: new mongoose.Types.ObjectId(both.id), problems: [], returnHistory: [] } as any);
  const guardRun: any = await GuardPayrollRun.collection.insertOne({ periodKey: '2026-01', status: 'CHECKED', siteWorkflows: [{ siteId: site._id, siteName: 'Bole', status: 'CHECKED', calculatedBy: new mongoose.Types.ObjectId(both.id) }, { siteId: oid(), siteName: 'X', status: 'CHECKED', calculatedBy: new mongoose.Types.ObjectId(other.id) }] } as any);
  const fuel: any = await FuelLog.collection.insertOne({ status: 'SUBMITTED', createdBy: new mongoose.Types.ObjectId(both.id) } as any);
  const rota: any = await Rotation.collection.insertOne({ name: 'R', status: 'REVIEW', createdBy: oid(), changeLog: [{ at: new Date(), by: new mongoose.Types.ObjectId(both.id), action: 'GENERATE' }] } as any);
  const [po, rfq] = [oid(), oid()];
  await AuditLog.create([{ userId: both.id, action: 'PO_CREATE', entity: 'PurchaseOrder', entityId: po }, { userId: both.id, action: 'RFQ_SUBMIT', entity: 'RFQ', entityId: rfq }] as any);
  const approvals: [string, string, unknown?][] = [
    ['staff payroll check', `/staff-payroll/runs/${staffRun.insertedId}/check`], ['staff payroll approve', `/staff-payroll/runs/${staffRun.insertedId}/approve`],
    ['guard payroll approve', `/guard-payroll/runs/${guardRun.insertedId}/approve`, { siteId: String(site._id) }],
    ['order', `/v2/procurement/orders/${po}/approve`], ['quotation', `/v2/procurement/rfqs/${rfq}/approve`], ['fuel', `/v2/fleet/fuel/logs/${fuel.insertedId}/approve`], ['rotation', `/rotations/${rota.insertedId}/approve`],
  ];
  const own = (m: string) => /^You prepared this/.test(m);
  for (const [name, route, body] of approvals) {
    const mine = await both.call('POST', route, body);
    check(`${name}: whoever prepared it cannot approve it, even with the right`, [mine.status, own(mine.message)], [403, true]);
    check(`${name}: somebody else can`, own((await other.call('POST', route, body)).message), false);
  }
  await StaffPayrollRun.collection.updateOne({ _id: staffRun.insertedId }, { $set: { status: 'SUBMITTED', calculatedBy: new mongoose.Types.ObjectId(boss.id), submittedBy: new mongoose.Types.ObjectId(boss.id) } });
  check('the rule holds for a Super Admin too', (await boss.call('POST', `/staff-payroll/runs/${staffRun.insertedId}/check`)).status, 403);
  const admin = await account(R.SYSTEM_ADMIN, null);
  check('only a Super Admin can switch the rule off', [(await admin.call('PUT', '/users/access-policy', { twoPersonRule: false })).status, (await boss.call('PUT', '/users/access-policy', { twoPersonRule: 'no' })).status, (await boss.call('PUT', '/users/access-policy', { twoPersonRule: false })).status], [403, 400, 200]);
  check('switched off, one person can do both', (await boss.call('POST', `/staff-payroll/runs/${staffRun.insertedId}/check`)).status, 200);
  check('the page is told', (await boss.call('GET', '/auth/me')).data.twoPersonRule, false);
  await boss.call('PUT', '/users/access-policy', { twoPersonRule: true });

  // ── one tick at a time ───────────────────────────────────────────────────
  const editor = await account(R.HR_ADMIN, [P.EMPLOYEE_READ, P.EMPLOYEE_UPDATE]);
  const seen = await editor.call('GET', `/employees/${staff._id}/detail`);
  check('pay stays hidden without the contracts tick', [seen.status, seen.data.employee.salary ?? null, seen.data.contract, (await editor.call('GET', '/employees?limit=50')).data.some((e: any) => e.salary !== undefined)], [200, null, null, false]);
  check('saving the form does not wipe the pay it could not see', [(await editor.call('PUT', `/employees/${staff._id}`, { firstName: 'Officer', salary: 0, accountNumber: '' })).status, (await Employee.findById(staff._id).lean() as any).accountNumber === '1000' && (await Employee.findById(staff._id).lean() as any).salary, (await Employee.findById(staff._id).lean() as any).firstName], [200, 9000, 'Officer']);
  check('editing is not deleting, importing, exporting or changing status', [(await editor.call('DELETE', `/employees/${staff._id}`)).status, (await editor.call('POST', '/imports/preview')).status, (await editor.call('GET', '/employees/export')).status, (await editor.call('PUT', `/employees/${staff._id}/status`)).status], [403, 403, 403, 403]);
  const sites = await account(R.OPERATIONS, [P.SITE_READ, P.SITE_UPDATE]);
  check('a site cannot be closed through the edit form', [(await sites.call('PUT', `/sites/${site._id}`, { siteName: 'Bole 2', status: 'ACTIVE' })).status, (await sites.call('PUT', `/sites/${site._id}`, { status: 'INACTIVE' })).status, (await sites.call('DELETE', `/sites/${site._id}`)).status, (await Site.findById(site._id).lean() as any).status], [200, 403, 403, 'ACTIVE']);
  const guardUser = await account(R.GUARD, null, { employeeId: guards[0]._id });
  check('a guard opens their own record and nobody else\'s', [(await guardUser.call('GET', `/guards/${guards[0]._id}`)).status, (await guardUser.call('GET', `/guards/${guards[1]._id}`)).status, (await guardUser.call('GET', '/employees')).status, (await guardUser.call('GET', '/sites')).status], [200, 403, 403, 403]);

  // ── Ask Vital answers only about what was ticked ─────────────────────────
  const asker = await account(R.HR_ADMIN, [P.ASSISTANT_USE, P.ASSISTANT_SITES]);
  const ask = async (who: typeof asker, question: string) => JSON.stringify((await who.call('POST', '/assistant/ask', { question })).data ?? {});
  const listed = await ask(asker, 'List the active sites'); check('it answers about a ticked topic', /Bole/.test(listed) || listed);
  check('and not about payroll or people', [/9000|5000/.test(await ask(asker, 'What is the salary of Officer Person?')), /Officer|Guard One/.test(await ask(asker, 'List all employees'))], [false, false]);
  const payAsker = await account(R.HR_ADMIN, [P.ASSISTANT_USE, P.ASSISTANT_PEOPLE, P.ASSISTANT_SITES, P.ASSISTANT_PAYROLL]);
  check('a payroll tick works for a role that never had it', (await payAsker.call('POST', '/assistant/ask', { question: 'Total net pay of the latest guard payroll' })).status, 200);
  check('Reports: only the ticked one', [(await (await account(R.HR_ADMIN, [P.REPORT_READ, P.REPORT_PAYROLL])).call('GET', '/module-reports/payroll')).status, (await (await account(R.HR_ADMIN, [P.REPORT_READ, P.REPORT_PAYROLL])).call('GET', '/module-reports/hr')).status], [200, 403]);

  await accounts(boss, admin);
  server.close(); (server as any).closeAllConnections?.();
}
const ofModule = (key: string) => [...ACTIONS.values()].filter((x) => x.module === key).map((x) => x.key as string);

async function accounts(boss: Awaited<ReturnType<typeof account>>, admin: Awaited<ReturnType<typeof account>>) {
  const give = (who: typeof boss, id: string, role: R, actions: string[], more: Record<string, unknown> = {}) => who.call('PUT', `/users/${id}/access`, { role, modules: [...new Set(actions.map((x) => ACTIONS.get(x)?.module ?? 'hr'))], actions, ...more });
  const made = await boss.call('POST', '/users', { email: 'New.Person@access.invalid', password: 'Long-enough-1', firstName: ' New ', lastName: 'Person', role: 'HR_ADMIN' });
  check('a new account starts with nothing', [made.status, made.data.email, made.data.firstName, made.data.access.set, made.data.access.actions, 'password' in made.data], [201, 'new.person@access.invalid', 'New', true, [], false]);
  const login = async (password: string) => as('')('POST', '/auth/login', { email: 'new.person@access.invalid', password });
  const first = await login('Long-enough-1'); check('it can sign in', first.status, 200);
  const mine = as(first.data.token); check('and is refused everywhere', (await mine('GET', '/employees')).status, 403);

  const set = await give(boss, made.data._id, R.HR_ADMIN, [P.EMPLOYEE_READ, P.EMPLOYEE_EXPORT, P.REPORT_READ, P.REPORT_HR]);
  check('access given on the page', [set.status, set.data.access.modules, set.data.access.actions], [200, ['hr', 'reports'], [P.EMPLOYEE_READ, P.EMPLOYEE_EXPORT, P.REPORT_READ, P.REPORT_HR]]);
  check('works at once, without signing in again', [(await mine('GET', '/employees')).status, (await mine('POST', '/employees')).status, (await mine('GET', '/contracts')).status], [200, 403, 403]);
  const off = await boss.call('PUT', `/users/${made.data._id}/access`, { modules: ['reports'], actions: [P.EMPLOYEE_READ, P.REPORT_READ] });
  check('taking the module away takes its actions away', [off.data.access.actions, (await mine('GET', '/employees')).status], [[P.REPORT_READ], 403]);
  check('unknown access is refused', (await give(boss, made.data._id, R.HR_ADMIN, ['everything'])).status, 400);
  check('a locked action is refused with its name', await give(boss, made.data._id, R.CEO, [P.CRM_READ, P.CRM_WRITE]).then((x) => [x.status, /Add or edit clients/.test(x.message)]), [400, true]);
  check('two administrators at once: the second is told', (await give(boss, made.data._id, R.HR_ADMIN, [P.EMPLOYEE_READ], { seen: '2020-01-01T00:00:00.000Z' })).status, 409);

  const hist = await boss.call('GET', `/users/${made.data._id}/history`);
  check('every change is in the history', [hist.data.map((h: any) => h.action), hist.data[0].newValues.added, hist.data[0].oldValues.removed.includes(P.EMPLOYEE_EXPORT), hist.data[0].userId.firstName], [['USER_ACCESS', 'USER_ACCESS', 'USER_CREATE'], [], true, boss.user.firstName]);

  // Nobody lifts themself, or anybody else, above their own access
  check('nobody changes their own access', [(await give(boss, boss.id, R.SUPER_ADMIN, [])).status, (await give(admin, admin.id, R.SYSTEM_ADMIN, [P.EMPLOYEE_READ])).status], [403, 403]);
  check('an administrator cannot give what they do not have', (await give(admin, made.data._id, R.FINANCE_OFFICER, [P.OFFICE_PAYROLL_READ, P.OFFICE_PAYROLL_APPROVE])).status, 403);
  check('but can give what they have', (await give(admin, made.data._id, R.HR_ADMIN, [P.EMPLOYEE_READ, P.EMPLOYEE_CREATE])).status, 200);
  await give(boss, made.data._id, R.HR_ADMIN, [P.OFFICE_PAYROLL_READ, P.EMPLOYEE_READ]);
  check('and may leave in place what somebody else gave', (await give(admin, made.data._id, R.HR_ADMIN, [P.OFFICE_PAYROLL_READ, P.EMPLOYEE_READ, P.EMPLOYEE_CREATE])).status, 200);
  check('only a Super Admin makes a Super Admin', [(await give(admin, made.data._id, R.SUPER_ADMIN, [])).status, (await admin.call('POST', '/users', { email: 'x@access.invalid', password: 'Long-enough-1', firstName: 'X', lastName: 'Y', role: 'SUPER_ADMIN' })).status, (await admin.call('POST', '/auth/register', { email: 'y@access.invalid', password: 'Long-enough-1', firstName: 'X', lastName: 'Y', role: 'SUPER_ADMIN' })).status], [403, 403, 403]);
  check('and only a Super Admin touches one', [(await admin.call('PUT', `/users/${boss.id}`, { firstName: 'Z' })).status, (await admin.call('PUT', `/users/${boss.id}/deactivate`)).status, (await admin.call('PUT', `/users/${boss.id}/password`, { password: 'Long-enough-9' })).status], [403, 403, 403]);
  const second = await account(R.SUPER_ADMIN, null);
  check('with two Super Admins one can go', (await boss.call('PUT', `/users/${second.id}/deactivate`)).status, 200);
  check('the last one cannot switch off, demote or delete themself', [(await boss.call('PUT', `/users/${boss.id}/deactivate`)).status, (await boss.call('PUT', `/users/${boss.id}`, { role: 'HR_ADMIN' })).status, (await boss.call('DELETE', `/users/${boss.id}`)).status, (await User.countDocuments({ role: 'SUPER_ADMIN', isActive: true }))], [403, 403, 403, 1]);
  check('a deactivated account is out at once', (await second.call('GET', '/auth/me')).status, 403);

  // Name, email and password
  check('name and email can be edited, not blanked or doubled', [(await boss.call('PUT', `/users/${made.data._id}`, { firstName: 'Newer' })).data.firstName, (await boss.call('PUT', `/users/${made.data._id}`, { firstName: ' ' })).status, (await boss.call('PUT', `/users/${made.data._id}`, { email: boss.user.email })).status, (await boss.call('PUT', `/users/${made.data._id}`, { email: 'nope' })).status], ['Newer', 400, 409, 400]);
  const names = await account(R.SYSTEM_ADMIN, [P.USER_READ, P.USER_UPDATE]);
  check('editing a name is not giving access, a password or a status', [(await names.call('PUT', `/users/${made.data._id}`, { lastName: 'Q' })).status, (await names.call('PUT', `/users/${admin.id}`, { role: 'CEO' })).status, (await give(names, made.data._id, R.HR_ADMIN, [])).status, (await names.call('PUT', `/users/${made.data._id}/password`, { password: 'Long-enough-2' })).status, (await names.call('PUT', `/users/${made.data._id}/deactivate`)).status, (await names.call('DELETE', `/users/${made.data._id}`)).status], [200, 403, 403, 403, 403, 403]);
  check('a short password is refused', (await boss.call('PUT', `/users/${made.data._id}/password`, { password: 'short' })).status, 400);
  check('an administrator cannot reset the password of somebody with more access', (await admin.call('PUT', `/users/${made.data._id}/password`, { password: 'Long-enough-2' })).status, 403);
  const old = as(sign(await User.findById(made.data._id), Math.floor(Date.now() / 1000) - 60));
  check('a reset signs the person out and the new password works', [(await old('GET', '/auth/me')).status, (await boss.call('PUT', `/users/${made.data._id}/password`, { password: 'Long-enough-2' })).status, (await old('GET', '/auth/me')).status, (await login('Long-enough-1')).status, (await login('Long-enough-2')).status], [200, 200, 401, 401, 200]);
  check('no password is ever written to the history', /Long-enough|\$2[aby]\$/.test(JSON.stringify(await AuditLog.find({ entity: 'User' }).lean())), false);

  // Accounts from before this page
  const older = await account(R.OPERATIONS, null, { moduleGrants: ['payroll'], moduleDenies: ['fleet'] });
  const row = (await boss.call('GET', '/users?limit=500')).data.find((u: any) => u._id === older.id);
  check('an older account shows what it can really do', [row.access.set, row.access.actions.includes(P.GUARD_PAYROLL_APPROVE), row.access.actions.includes(P.FLEET_READ)], [false, true, false]);
  check('saving it exactly as shown changes nothing it could do', await give(boss, older.id, R.OPERATIONS, row.access.actions).then((x) => [x.status, [...x.data.access.actions].sort()]), [200, [...row.access.actions].sort()]);
  check('the list is not cut at twenty', [(await boss.call('GET', '/users?limit=500')).data.length, await User.countDocuments()].reduce((a, b) => a - b), 0);
  check('the page gets its catalog', await boss.call('GET', '/users/access-catalog').then((x) => [x.data.modules.length, x.data.mine.length > 100, x.data.twoPersonRule]), [ACCESS_CATALOG.length, true, true]);
  check('an account can be deleted by a Super Admin', (await boss.call('DELETE', `/users/${older.id}`)).status, 200);
}

main().catch((e) => { failed++; console.error(e); }).finally(async () => {
  await mongoose.connection.dropDatabase().catch(() => {}); await mongoose.disconnect();
  console.log(`\n${failed ? 'FAILED' : 'ACCOUNT ACCESS CHECK PASSED'} — ${passed} ok, ${failed} failed`); process.exit(failed ? 1 : 0);
});
