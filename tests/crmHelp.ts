import http from 'http';
import jwt from 'jsonwebtoken';
import mongoose from 'mongoose';
import app from '../src/app';
import { config } from '../src/config/env';
import { User } from '../src/models/User';
import { ACTIONS, PRESETS } from '../src/core/access/catalog';
import { registerCorePermissions } from '../src/core/permissions/core.permissions';
import { registerHRPermissions } from '../src/modules/hr/permissions/hr.permissions';
import { registerPayrollPermissions } from '../src/modules/hr/permissions/payroll.permissions';
import { listenToErp, registerCrmPermissions } from '../src/modules/sales-crm/crm.setup';

/** Shared by the crm*.check.ts files. Each one runs on its own throwaway database and deletes it. */
export const DAY = 86_400_000; export const ago = (d: number) => new Date(Date.now() - d * DAY); export const ahead = (d: number) => new Date(Date.now() + d * DAY);
export type Res = { status: number; data: any; message: string; raw: Buffer; type: string };
let base = ''; let failures = 0; let checks = 0;
export function check(name: string, actual: unknown, expected: unknown = true) {
  checks++; const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (!ok) { failures++; console.error(`FAIL ${name}: got ${JSON.stringify(actual)?.slice(0, 700)}, expected ${JSON.stringify(expected)}`); } else console.log(`PASS ${name}`);
}
export const until = async (fn: () => Promise<boolean>) => { for (let i = 0; i < 60; i++) { if (await fn()) return true; await new Promise((r) => setTimeout(r, 50)); } return false; };
export const call = (token = '') => async (method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<Res> => {
  const form = body instanceof FormData;
  const r = await fetch(`${base}/api${path}`, { method, headers: { ...(form ? {} : { 'Content-Type': 'application/json' }), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...headers }, ...(body === undefined ? {} : { body: form ? (body as any) : typeof body === 'string' ? body : JSON.stringify(body) }) });
  const raw = Buffer.from(await r.arrayBuffer()); const type = r.headers.get('content-type') ?? ''; let j: any = {}; if (type.includes('json')) j = JSON.parse(raw.toString());
  return { status: r.status, data: j.data, message: j.message ?? '', raw, type };
};
/** An account that holds exactly these ticks, the way the access page makes one. */
export async function person(first: string, actions: string[], role = 'HEAD') {
  const wrong = actions.filter((a) => !ACTIONS.has(a)); if (wrong.length) throw new Error(`No such tick: ${wrong.join(', ')}`);
  const mods = [...new Set(actions.map((a) => ACTIONS.get(a)?.module).filter(Boolean))];
  const u = await User.create({ email: `${first}@t.test`.toLowerCase(), password: 'x', firstName: first, lastName: 'T', role, accessSet: true, accessActions: actions, accessModules: mods, isActive: true } as any);
  return { id: String(u._id), name: `${first} T`, call: call(jwt.sign({ userId: String(u._id), email: u.email, role }, config.jwtSecret)) };
}
export async function admin() {
  const u = await User.create({ email: 'admin@t.test', password: 'x', firstName: 'Admin', lastName: 'T', role: 'SUPER_ADMIN', isActive: true } as any);
  return { id: String(u._id), name: 'Admin T', call: call(jwt.sign({ userId: String(u._id), email: u.email, role: 'SUPER_ADMIN' }, config.jwtSecret)) };
}
export const preset = (key: string) => [...(PRESETS.find((p) => p.key === key)!.actions as string[])];
export async function run(name: string, main: () => Promise<void>) {
  const uri = `${process.env.CRM_CHECK_MONGO || 'mongodb://127.0.0.1:27017'}/crm_check_${name}_${Date.now()}`; let server: http.Server | null = null;
  try {
    config.ai.apiKey = ''; await mongoose.connect(uri); await Promise.all(Object.values(mongoose.models).filter((m) => /^Crm|^Proforma|^Access/.test(m.modelName)).map((m) => m.init()));
    registerCorePermissions(); registerHRPermissions(); registerPayrollPermissions(); registerCrmPermissions(); listenToErp();
    server = http.createServer(app); await new Promise<void>((r) => server!.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${(server.address() as any).port}`;
    await main();
  } catch (e) { failures++; console.error('FAIL stopped early:', e); }
  server?.close(); (server as any)?.closeAllConnections?.();
  if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase(); await mongoose.disconnect();
  console.log(failures ? `${failures} OF ${checks} CHECKS FAILED` : `ALL ${checks} CHECKS PASSED`); process.exit(failures ? 1 : 0);
}
