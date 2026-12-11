/**
 * QA — GUARD PAYROLL, 50 guards on 5 sites each (primary + 4 additional).
 *
 * Run from erpback (after scripts-seed-guard-payroll-50.cjs):
 *   node scripts-qa-guard-payroll-50.cjs
 *
 * Checks
 *   1. readiness 2026-12: every seeded guard has 5 site rows, each with a rate
 *      and hours, and no per-guard blocker.
 *   2. calculate the run: one record per seeded guard, no duplicates/problems.
 *   3. independent recomputation of every record from the engine's documented
 *      rules (primary decomposition, each additional site at its own OT rate,
 *      pension 7% of primary normal pay (basic salary of the worked normal
 *      hours), GUARD tax table, net).
 *   4. multi-site assertions: additional hours are paid at THAT site's OT rate,
 *      which differs from the primary basic hourly rate.
 *   5. rate sensitivity: amend one site's current rate (same effective date),
 *      recalculate, prove only the guards touching that site moved; restore.
 *   6. run totals equal the sum of records, audit rows exist, no duplicates.
 *
 * Evidence -> .qa-artifacts/guard-payroll-50.json
 */
require('dotenv').config({ quiet: true });
const fs = require('fs');
const path = require('path');
const mongoose = require('mongoose');

const BASE = (process.env.QA_BASE || 'http://127.0.0.1:5000').replace(/\/+$/, '');
const ADMIN = {
  email: process.env.QA_ADMIN_EMAIL || 'admin@vitalpayroll.com',
  password: process.env.QA_ADMIN_PASSWORD || 'password123',
};
const PERIOD = '2026-12';
const FROM = '2026-12-01';
const FIXTURE_FILE = path.join(__dirname, '.qa-50-fixture.json');
const EVIDENCE_FILE = path.join(__dirname, '..', '.qa-artifacts', 'guard-payroll-50.json');

const round2 = (n) => Math.round(n * 100) / 100;
const round4 = (n) => Math.round(n * 10000) / 10000;
const results = [];
const ev = (id, name, expected, actual) => {
  const pass = String(expected) === String(actual);
  results.push({ caseId: id, name, expected: String(expected).slice(0, 90), actual: String(actual).slice(0, 90), status: pass ? 'PASS' : 'FAIL' });
  return pass;
};
const info = (id, name, actual) => results.push({ caseId: id, name, expected: '', actual: String(actual).slice(0, 160), status: 'INFO' });

async function api(token, method, endpoint, body) {
  const res = await fetch(`${BASE}${endpoint}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = {};
  try { json = await res.json(); } catch { /* empty */ }
  return { status: res.status, json };
}

function taxOn(taxable, brackets) {
  if (!(taxable > 0) || !brackets.length) return 0;
  let tax = 0;
  for (const b of [...brackets].sort((x, y) => x.min - y.min)) {
    const upper = b.max === null || b.max === undefined ? Infinity : b.max;
    const portion = Math.min(taxable, upper) - b.min;
    if (portion > 0) tax += (portion * b.rate) / 100;
    if (taxable <= upper) break;
  }
  return round2(tax);
}

/** Expected record for one guard from the engine's documented rules. */
function expectedPay(primaryC, primaryHours, additional, config, taxBrackets, pension) {
  const otRate = round4(primaryC / config.standardMonthlyHours);
  const sundayStructural = round2(otRate * config.sundayStructuralHours);
  const remaining = round2(primaryC - sundayStructural);
  const transportFull = round2((remaining * config.transportPercent) / 100);
  const basicSalary = round2(remaining - transportFull);
  const basicHourlyRate = round4(basicSalary / config.basicHourlyDivisor);

  const normalPay = round2(primaryHours.normalHours * basicHourlyRate);
  const sundayPay = round2(primaryHours.sundayHours * otRate);
  const holidayPay = round2(primaryHours.holidayHours * otRate);
  const hasHours = primaryHours.normalHours + primaryHours.sundayHours + primaryHours.holidayHours > 0;
  const transportPaid = hasHours ? transportFull : 0;

  const additionalSites = additional.map((a) => {
    const siteOt = round4(a.compensationAmount / config.standardMonthlyHours);
    const totalHours = round2(a.hours.normalHours + a.hours.sundayHours + a.hours.holidayHours);
    return { siteId: a.siteId, compensationAmount: a.compensationAmount, otRate: siteOt, totalHours, siteEarnings: round2(totalHours * siteOt) };
  });
  const additionalTotal = round2(additionalSites.reduce((s, a) => s + a.siteEarnings, 0));

  const grossEarnings = round2(normalPay + sundayPay + holidayPay + transportPaid + additionalTotal);
  const rawPensionBase = round2(normalPay);
  let pensionBase = rawPensionBase;
  if (pension) {
    if (pension.minPensionableSalary != null) pensionBase = Math.max(pensionBase, pension.minPensionableSalary);
    if (pension.maxPensionableSalary != null) pensionBase = Math.min(pensionBase, pension.maxPensionableSalary);
  }
  const employeePension = pension ? round2((pensionBase * pension.employeePercent) / 100) : 0;
  const employerPension = pension ? round2((pensionBase * pension.employerPercent) / 100) : 0;
  const taxableEarnings = round2(normalPay + sundayPay + holidayPay + additionalTotal);
  const incomeTax = taxOn(taxableEarnings, taxBrackets);
  const netPay = round2(grossEarnings - employeePension - incomeTax);

  return {
    otRate, basicHourlyRate, normalPay, sundayPay, holidayPay, transportPaid,
    additionalSites, grossEarnings, pensionBase, employeePension, employerPension,
    incomeTax, netPay, taxableEarnings,
  };
}

async function main() {
  if (!fs.existsSync(FIXTURE_FILE)) throw new Error(`Run scripts-seed-guard-payroll-50.cjs first (${FIXTURE_FILE} missing)`);
  const fixture = JSON.parse(fs.readFileSync(FIXTURE_FILE, 'utf8'));
  const testCodes = fixture.guards.map((g) => g.code);
  const testSet = new Set(testCodes);
  const siteByCode = new Map(fixture.sites.map((s) => [s.code, s]));

  const login = await api(null, 'POST', '/api/auth/login', ADMIN);
  const token = login.json?.data?.accessToken || login.json?.data?.token;
  if (!token) throw new Error(`admin login failed (${login.status})`);

  // ── config + statutory inputs ──────────────────────────────────────
  const cfgRes = await api(token, 'GET', '/api/guard-payroll/config');
  const config = {
    transportPercent: cfgRes.json?.data?.transportPercent,
    standardMonthlyHours: cfgRes.json?.data?.standardMonthlyHours,
    sundayStructuralHours: cfgRes.json?.data?.sundayStructuralHours,
    basicHourlyDivisor: cfgRes.json?.data?.basicHourlyDivisor,
  };
  ev('GP50-CFG', 'engine config 20/240/32/208', '20/240/32/208', `${config.transportPercent}/${config.standardMonthlyHours}/${config.sundayStructuralHours}/${config.basicHourlyDivisor}`);

  const uri = process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/vitalpayroll';
  await mongoose.connect(uri);
  const db = mongoose.connection.db;
  const periodStart = new Date(`${FROM}T00:00:00.000Z`);
  const taxDocs = await db.collection('taxbrackets').find({ kind: { $in: ['GUARD', null] }, effectiveFrom: { $lte: periodStart } }).sort({ effectiveFrom: -1 }).limit(1).toArray();
  const pensionDocs = await db.collection('pensionrules').find({ kind: { $in: ['GUARD', null] }, effectiveFrom: { $lte: periodStart } }).sort({ effectiveFrom: -1 }).limit(1).toArray();
  const taxBrackets = (taxDocs[0]?.brackets || []).map((b) => ({ min: b.min, max: b.max ?? null, rate: b.rate }));
  const pension = pensionDocs[0]
    ? { employeePercent: pensionDocs[0].employeePercent, employerPercent: pensionDocs[0].employerPercent, minPensionableSalary: pensionDocs[0].minPensionableSalary ?? null, maxPensionableSalary: pensionDocs[0].maxPensionableSalary ?? null }
    : null;
  ev('GP50-STAT', 'GUARD tax + pension rule effective for 2026-12', true, taxBrackets.length > 0 && !!pension);
  info('GP50-STATi', 'statutory inputs', `${taxBrackets.length} tax brackets / pension ${pension ? `${pension.employeePercent}% employee, ${pension.employerPercent}% employer` : 'missing'}`);

  // ── 1. readiness ───────────────────────────────────────────────────
  const rdRes = await api(token, 'GET', `/api/guard-payroll/readiness?periodKey=${PERIOD}`);
  const rd = rdRes.json?.data;
  if (!rd) throw new Error(`readiness failed (${rdRes.status}): ${JSON.stringify(rdRes.json).slice(0, 300)}`);
  const rowByCode = new Map((rd.rows || []).map((r) => [r.employeeCode, r]));
  ev('GP50-R1', 'readiness has no run-level blockers', '0', (rd.runLevel || []).length);
  ev('GP50-R2', 'every seeded guard is listed', fixture.guards.length, fixture.guards.filter((g) => rowByCode.has(g.code)).length);

  let siteRows = 0;
  let missingRates = 0;
  let missingHours = 0;
  const multiSiteMismatch = [];
  for (const guard of fixture.guards) {
    const row = rowByCode.get(guard.code);
    if (!row) continue;
    siteRows += (row.sites || []).length;
    if (!row.sites || row.sites.length !== 5) multiSiteMismatch.push(`${guard.code}:${row.sites?.length}`);
    for (const site of row.sites || []) {
      if (site.compensationAmount == null) missingRates += 1;
      if (site.source === 'MISSING') missingHours += 1;
    }
  }
  ev('GP50-R3', 'each seeded guard has 5 site rows', 0, multiSiteMismatch.length);
  if (multiSiteMismatch.length) info('GP50-R3s', 'guards without 5 site rows', multiSiteMismatch.slice(0, 5).join(','));
  ev('GP50-R4', 'every site row has a compensation rate', 0, missingRates);
  ev('GP50-R5', 'every site row has hours', 0, missingHours);
  info('GP50-R6', 'readiness rows', `${siteRows} site rows for ${fixture.guards.length} guards; ready ${rd.readyCount}/${rd.guardCount}`);

  const blockedCodes = new Set((rd.guardIssues || []).flatMap((i) => i.guards.map((g) => g.employeeCode)));
  const blockedTest = testCodes.filter((c) => blockedCodes.has(c));
  ev('GP50-R7', 'no seeded guard has a readiness blocker', 0, blockedTest.length);
  const demoBlocked = [...blockedCodes].filter((c) => !testSet.has(c));
  info('GP50-R8', 'demo guards with blockers (not part of the test)', demoBlocked.length ? demoBlocked.join(',') : 'none');

  // ── 2. calculate ───────────────────────────────────────────────────
  const gen = await api(token, 'POST', `/api/guard-payroll/generate/${PERIOD}`);
  ev('GP50-G1', 'guard payroll calculated', true, [200, 201].includes(gen.status));
  if (![200, 201].includes(gen.status)) throw new Error(`generate failed (${gen.status}): ${JSON.stringify(gen.json).slice(0, 400)}`);

  const runs = await api(token, 'GET', `/api/guard-payroll/runs?periodKey=${PERIOD}`);
  const run = (runs.json?.data || []).find((r) => r.periodKey === PERIOD);
  if (!run) throw new Error('run for 2026-12 not found after calculation');
  const detail = await api(token, 'GET', `/api/guard-payroll/runs/${run._id}`);
  const snapshot = detail.json?.data;
  const allRecords = snapshot?.records || [];
  const recordByCode = new Map(allRecords.map((r) => [r.snapshot?.employeeCode, r]));
  const missingRecords = testCodes.filter((c) => !recordByCode.has(c));
  ev('GP50-G2', 'one record per seeded guard', fixture.guards.length, fixture.guards.length - missingRecords.length);
  if (missingRecords.length) info('GP50-G2m', 'guards without a record', missingRecords.slice(0, 8).join(','));
  ev('GP50-G3', 'no duplicate record per guard', allRecords.length, new Set(allRecords.map((r) => String(r.employeeId))).size);

  const problemCodes = new Set((snapshot?.run?.problems || []).map((p) => p.employeeCode));
  ev('GP50-G4', 'no seeded guard in run problems', 0, testCodes.filter((c) => problemCodes.has(c)).length);

  // ── 3. independent recomputation ───────────────────────────────────
  let mismatches = 0;
  let checkedFields = 0;
  const mismatchSamples = [];
  for (const guard of fixture.guards) {
    const rec = recordByCode.get(guard.code);
    if (!rec) continue;
    const primarySite = siteByCode.get(guard.primarySite);
    const primaryHours = guard.sites.find((s) => s.code === guard.primarySite).hours;
    const additional = guard.additionalSites.map((code) => ({
      siteId: siteByCode.get(code).id,
      compensationAmount: siteByCode.get(code).compensationAmount,
      hours: guard.sites.find((s) => s.code === code).hours,
    }));
    const exp = expectedPay(primarySite.compensationAmount, primaryHours, additional, config, taxBrackets, pension);
    const act = rec;

    const checks = [
      ['otRate', exp.otRate, act.primarySite?.otRate],
      ['basicHourlyRate', exp.basicHourlyRate, act.primarySite?.basicHourlyRate],
      ['normalPay', exp.normalPay, act.primarySite?.normalPay],
      ['sundayPay', exp.sundayPay, act.primarySite?.sundayPay],
      ['holidayPay', exp.holidayPay, act.primarySite?.holidayPay],
      ['transportPaid', exp.transportPaid, act.primarySite?.transportPaid],
      ['grossEarnings', exp.grossEarnings, act.grossEarnings],
      ['pensionBase', exp.pensionBase, act.pensionBase],
      ['employeePension', exp.employeePension, act.employeePension],
      ['employerPension', exp.employerPension, act.employerPension],
      ['incomeTax', exp.incomeTax, act.incomeTax],
      ['netPay', exp.netPay, act.netPay],
    ];
    for (const [name, expected, actual] of checks) {
      checkedFields += 1;
      if (actual == null || Math.abs(expected - Number(actual)) > 0.05) {
        mismatches += 1;
        if (mismatchSamples.length < 6) mismatchSamples.push(`${guard.code}.${name} exp ${expected} got ${actual}`);
      }
    }

    // advanced: each additional site's own rate and hours
    const actualAdditional = new Map((act.additionalSites || []).map((s) => [String(s.siteId?._id || s.siteId), s]));
    if (actualAdditional.size !== exp.additionalSites.length) {
      mismatches += 1;
      if (mismatchSamples.length < 6) mismatchSamples.push(`${guard.code}.additionalCount exp ${exp.additionalSites.length} got ${actualAdditional.size}`);
    }
    for (const e of exp.additionalSites) {
      const a = actualAdditional.get(String(e.siteId));
      checkedFields += 4;
      if (!a || Math.abs(e.otRate - Number(a.otRate)) > 0.0001 || Math.abs(e.siteEarnings - Number(a.siteEarnings)) > 0.05 || Math.abs(e.totalHours - Number(a.totalHours)) > 0.05) {
        mismatches += 1;
        if (mismatchSamples.length < 6) mismatchSamples.push(`${guard.code}.add.${e.siteId} exp ${e.siteEarnings}/${e.otRate}/${e.totalHours} got ${a?.siteEarnings}/${a?.otRate}/${a?.totalHours}`);
      }
    }
  }
  ev('GP50-V1', `all independent calculations match (${checkedFields} fields)`, 0, mismatches);
  if (mismatchSamples.length) info('GP50-V1s', 'first mismatches', mismatchSamples.join(' | '));

  // ── 4. multi-site behaviour ────────────────────────────────────────
  const extraRateOk = fixture.guards.every((guard) => {
    const rec = recordByCode.get(guard.code);
    if (!rec) return false;
    const rates = (rec.additionalSites || []).map((s) => Number(s.compensationAmount));
    return rates.length === 4 && new Set(rates).size === 4;
  });
  ev('GP50-M1', '4 additional sites, each at its own rate', true, extraRateOk);

  const sampleGuard = fixture.guards[0];
  const sampleRec = recordByCode.get(sampleGuard.code);
  const sampleBasic = Number(sampleRec?.primarySite?.basicHourlyRate || 0);
  const sampleOt = Number(sampleRec?.primarySite?.otRate || 0);
  ev('GP50-M2', 'normal hour rate differs from additional-hour (OT) rate', true, sampleBasic !== sampleOt);
  info('GP50-M3', `${sampleGuard.code} rates`, `basic ${sampleBasic}/h, OT ${sampleOt}/h, additional ${(sampleRec?.additionalSites || []).map((s) => `${s.siteCode || s.siteId} ${s.otRate}/h`).join(', ')}`);

  // Same hour pattern, different sites -> different pay.
  const g0 = recordByCode.get(fixture.guards[0].code);
  const g10 = recordByCode.get(fixture.guards[10]?.code);
  ev('GP50-M4', 'equal hours at different sites pay differently', true, !!g0 && !!g10 && Math.abs(Number(g0.primarySite?.normalPay) - Number(g10.primarySite?.normalPay)) > 0.01);

  // ── 5. rate sensitivity ────────────────────────────────────────────
  const targetSite = siteByCode.get('VSP-T05');
  const originalAmount = targetSite.compensationAmount;
  const beforeNet = new Map(allRecords.map((r) => [r.snapshot.employeeCode, Number(r.netPay)]));
  const touches = new Set(fixture.guards.filter((g) => g.sites.some((s) => s.code === 'VSP-T05')).map((g) => g.code));
  const unaffected = fixture.guards.filter((g) => !touches.has(g.code)).map((g) => g.code);

  const amend = await api(token, 'POST', '/api/guard-payroll/compensations', {
    siteId: targetSite.id, role: 'GUARD', compensationAmount: round2(originalAmount + 500), effectiveFrom: FROM, reason: 'QA rate sensitivity',
  });
  ev('GP50-S1', 'amend one site rate (same effective date)', 201, amend.status);
  const recalc1 = await api(token, 'POST', `/api/guard-payroll/runs/${run._id}/recalculate`);
  ev('GP50-S2', 'recalculate after rate change', true, [200, 201].includes(recalc1.status));
  const after1 = (await api(token, 'GET', `/api/guard-payroll/runs/${run._id}`)).json?.data?.records || [];
  const after1ByCode = new Map(after1.map((r) => [r.snapshot.employeeCode, Number(r.netPay)]));
  const affectedChanged = [...touches].filter((c) => Math.abs((after1ByCode.get(c) ?? 0) - (beforeNet.get(c) ?? 0)) > 0.01).length;
  const unaffectedSame = unaffected.filter((c) => Math.abs((after1ByCode.get(c) ?? 0) - (beforeNet.get(c) ?? 0)) <= 0.01).length;
  ev('GP50-S3', 'every guard touching VSP-T05 changed', touches.size, affectedChanged);
  ev('GP50-S4', 'guards not touching VSP-T05 unchanged', unaffected.length, unaffectedSame);
  info('GP50-S5', 'guards affected by the VSP-T05 rate change', `${touches.size} of ${fixture.guards.length}`);

  const restore = await api(token, 'POST', '/api/guard-payroll/compensations', {
    siteId: targetSite.id, role: 'GUARD', compensationAmount: originalAmount, effectiveFrom: FROM, reason: 'QA restore original rate',
  });
  ev('GP50-S6', 'restore original rate', 201, restore.status);
  await api(token, 'POST', `/api/guard-payroll/runs/${run._id}/recalculate`);
  const restored = (await api(token, 'GET', `/api/guard-payroll/runs/${run._id}`)).json?.data?.records || [];
  let restoreMismatch = 0;
  for (const rec of restored) {
    const before = beforeNet.get(rec.snapshot.employeeCode);
    if (before != null && Math.abs(before - Number(rec.netPay)) > 0.05) restoreMismatch += 1;
  }
  ev('GP50-S7', 'recalculation restores the original amounts', 0, restoreMismatch);

  // ── 6. totals + audit ──────────────────────────────────────────────
  const finalDetail = (await api(token, 'GET', `/api/guard-payroll/runs/${run._id}`)).json?.data;
  const finalRecords = finalDetail.records || [];
  const totals = finalDetail.run?.totals || {};
  const sumNet = round2(finalRecords.reduce((s, r) => s + Number(r.netPay || 0), 0));
  const sumGross = round2(finalRecords.reduce((s, r) => s + Number(r.grossEarnings || 0), 0));
  ev('GP50-T1', 'run netPay total equals the sum of records', sumNet, round2(Number(totals.netPay || 0)));
  ev('GP50-T2', 'run gross total equals the sum of records', sumGross, round2(Number(totals.grossEarnings || 0)));
  ev('GP50-T3', 'run guard count equals records', finalRecords.length, Number(totals.guards || 0));

  const auditCount = await db.collection('auditlogs').countDocuments({ action: { $in: ['GUARD_PAYROLL_CALCULATE', 'GUARD_PAYROLL_RECALCULATE'] } });
  ev('GP50-T4', 'calculation audited', true, auditCount > 0);
  info('GP50-T5', 'audit rows for calculation/recalculation', auditCount);
  await mongoose.disconnect();

  // ── summary tables ─────────────────────────────────────────────────
  const perSite = fixture.sites.map((site) => {
    const primaryGuards = fixture.guards.filter((g) => g.primarySite === site.code);
    const extraPay = round2(finalRecords.reduce((sum, rec) => {
      const entry = (rec.additionalSites || []).find((s) => String(s.siteId?._id || s.siteId) === String(site.id));
      return sum + Number(entry?.siteEarnings || 0);
    }, 0));
    return {
      siteCode: site.code,
      compensationAmount: site.compensationAmount,
      primaryGuards: primaryGuards.length,
      otRate: round4(site.compensationAmount / config.standardMonthlyHours),
      additionalSitePay: extraPay,
    };
  });
  const sample = fixture.guards.slice(0, 5).map((g) => {
    const rec = recordByCode.get(g.code);
    return {
      guard: g.code,
      primary: g.primarySite,
      primaryRate: rec?.primarySite?.compensationAmount,
      normalHours: rec?.primarySite?.normalHours,
      normalPay: rec?.primarySite?.normalPay,
      sundayPay: rec?.primarySite?.sundayPay,
      additionalSites: rec?.additionalSites?.length,
      additionalPay: round2((rec?.additionalSites || []).reduce((s, x) => s + Number(x.siteEarnings || 0), 0)),
      gross: rec?.grossEarnings,
      pension: rec?.employeePension,
      tax: rec?.incomeTax,
      net: rec?.netPay,
    };
  });

  fs.mkdirSync(path.dirname(EVIDENCE_FILE), { recursive: true });
  fs.writeFileSync(EVIDENCE_FILE, JSON.stringify({ generatedAt: new Date().toISOString(), periodKey: PERIOD, runId: String(run._id), results, perSite, sample }, null, 2));

  const pass = results.filter((r) => r.status === 'PASS').length;
  const fail = results.filter((r) => r.status === 'FAIL').length;
  console.log(`GUARD PAYROLL 50: ${pass} pass / ${fail} fail (+${results.filter((r) => r.status === 'INFO').length} info)`);
  for (const r of results.filter((x) => x.status === 'FAIL')) console.log(`  FAIL ${r.caseId} ${r.name}: expected ${r.expected}, got ${r.actual}`);
  console.log('\nPer-site:');
  for (const s of perSite) console.log(`  ${s.siteCode} C=${s.compensationAmount} OT/h=${s.otRate} primaryGuards=${s.primaryGuards} additionalPay=${s.additionalSitePay}`);
  console.log('\nSample guards:');
  for (const s of sample) console.log(`  ${s.guard} @${s.primary} normal ${s.normalHours}h=${s.normalPay} sun=${s.sundayPay} add(${s.additionalSites})=${s.additionalPay} gross=${s.gross} pen=${s.pension} tax=${s.tax} net=${s.net}`);
  console.log(`\nEvidence -> ${EVIDENCE_FILE}`);
  if (fail > 0) process.exitCode = 1;
}

main().catch(async (err) => {
  console.error('GUARD PAYROLL 50 FAILED:', err.message);
  try { await mongoose.disconnect(); } catch { /* ignore */ }
  process.exit(1);
});
