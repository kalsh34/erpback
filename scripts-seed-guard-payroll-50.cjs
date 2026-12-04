/**
 * SEED — 50 guards across 10 sites, 5 primary guards per site, each guard also
 * assigned to 4 OTHER sites (5 sites per guard), with 2026-12 monthly hours.
 *
 * Run from erpback:  node scripts-seed-guard-payroll-50.cjs
 *
 * Amounts: erpback/.qa-50-amounts.json  ({ "VSP-T01": 6000, ... }) overrides the
 * placeholder defaults below, so the real compensation values can be applied by
 * editing that file and re-running this script (idempotent — it amends the
 * current rate for the same effective date instead of duplicating it).
 *
 * Everything is written through the real HTTP API as the admin user, so the same
 * validation, audit trail and assignment rules the product uses are exercised.
 * Writes erpback/.qa-50-fixture.json for the QA script.
 */
require('dotenv').config({ quiet: true });
const fs = require('fs');
const path = require('path');

const BASE = (process.env.QA_BASE || 'http://127.0.0.1:5000').replace(/\/+$/, '');
const ADMIN = {
  email: process.env.QA_ADMIN_EMAIL || 'admin@vitalpayroll.com',
  password: process.env.QA_ADMIN_PASSWORD || 'password123',
};
const PERIOD = '2026-12';
const YEAR = 2026;
const MONTH = 12;
const FROM = '2026-12-01';
const SITE_COUNT = 10;
const GUARDS_PER_SITE = 5;
const ADDITIONAL_SITES = 4;
const GUARD_COUNT = SITE_COUNT * GUARDS_PER_SITE;
const SITE_CODES = Array.from({ length: SITE_COUNT }, (_, i) => `VSP-T${String(i + 1).padStart(2, '0')}`);
const DEFAULT_AMOUNTS = [6000, 6500, 7000, 7500, 8000, 8500, 9000, 9500, 10000, 12000];
const AMOUNTS_FILE = path.join(__dirname, '.qa-50-amounts.json');
const FIXTURE_FILE = path.join(__dirname, '.qa-50-fixture.json');

const FIRST_NAMES = ['Abebe', 'Bekele', 'Chala', 'Dawit', 'Elias', 'Fikru', 'Girma', 'Haile', 'Isayas', 'Jemal'];
const LAST_NAMES = ['Tesfaye', 'Alemu', 'Kebede', 'Mekonnen', 'Gebre', 'Wolde', 'Assefa', 'Hailu', 'Desta', 'Tadesse'];

function amounts() {
  const defaults = Object.fromEntries(SITE_CODES.map((code, i) => [code, DEFAULT_AMOUNTS[i]]));
  if (!fs.existsSync(AMOUNTS_FILE)) return defaults;
  const raw = JSON.parse(fs.readFileSync(AMOUNTS_FILE, 'utf8'));
  const merged = { ...defaults };
  for (const [code, value] of Object.entries(raw)) {
    if (SITE_CODES.includes(code) && Number.isFinite(Number(value)) && Number(value) > 0) merged[code] = Math.round(Number(value) * 100) / 100;
  }
  return merged;
}

async function api(token, method, endpoint, body) {
  const res = await fetch(`${BASE}${endpoint}`, {
    method,
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  let json = {};
  try { json = await res.json(); } catch { /* empty body */ }
  return { status: res.status, json };
}

async function login() {
  const r = await api(null, 'POST', '/api/auth/login', ADMIN);
  const token = r.json?.data?.accessToken || r.json?.data?.token;
  if (!token) throw new Error(`admin login failed (${r.status}): ${JSON.stringify(r.json).slice(0, 200)}`);
  return token;
}

/** Page through a list endpoint that returns { data: [], pagination: { totalPages } }. */
async function listAll(token, endpoint) {
  const rows = [];
  for (let page = 1; page <= 20; page += 1) {
    const sep = endpoint.includes('?') ? '&' : '?';
    const r = await api(token, 'GET', `${endpoint}${sep}limit=100&page=${page}`);
    if (r.status !== 200) throw new Error(`GET ${endpoint} failed (${r.status}): ${JSON.stringify(r.json).slice(0, 200)}`);
    const batch = Array.isArray(r.json.data) ? r.json.data : [];
    rows.push(...batch);
    const totalPages = r.json.pagination?.totalPages || 1;
    if (page >= totalPages || batch.length === 0) break;
  }
  return rows;
}

function hoursFor(guardIndex, siteIndex) {
  const within = Math.floor(guardIndex / SITE_COUNT); // 0..4 position inside the site
  if (siteIndex === 0) {
    return {
      normalHours: 208 + within * 4,
      sundayHours: 4 + (within % 3) * 2,
      holidayHours: within === 0 ? 8 : 0,
    };
  }
  // One guard works a single hour at one extra site (the smallest payable sheet;
  // a 0/0/0 sheet is rejected by the monthly-hours validation on purpose).
  if (guardIndex === 7 && siteIndex === 4) return { normalHours: 1, sundayHours: 0, holidayHours: 0 };
  return {
    normalHours: 8 + ((guardIndex + siteIndex * 3) % 5) * 4,
    sundayHours: siteIndex === 2 ? 2 : 0,
    holidayHours: siteIndex === 3 && within === 2 ? 4 : 0,
  };
}

const round2 = (n) => Math.round(n * 100) / 100;

async function main() {
  const token = await login();
  console.log(`[seed] logged in ${ADMIN.email} -> ${BASE}`);
  const rate = amounts();
  const summary = { sites: { created: 0, existing: 0 }, guards: { created: 0, existing: 0 }, contracts: { created: 0, existing: 0 }, assignments: { created: 0, existing: 0 }, compensations: { created: 0, amended: 0, kept: 0, failed: 0 }, hours: { saved: 0, failed: 0, demo: 0 } };

  // ── 1. Sites ────────────────────────────────────────────────────────
  const existingSites = await listAll(token, '/api/sites');
  const siteByCode = new Map(existingSites.map((s) => [s.siteCode, s]));
  const sites = [];
  for (let i = 0; i < SITE_COUNT; i += 1) {
    const code = SITE_CODES[i];
    let site = siteByCode.get(code);
    if (!site) {
      const r = await api(token, 'POST', '/api/sites', {
        siteCode: code,
        siteName: `Vital Test Site ${code.slice(-2)}`,
        location: 'Addis Ababa, Bole',
        siteType: 'COMMERCIAL',
        status: 'ACTIVE',
        agreedManpower: GUARDS_PER_SITE,
        actualManpower: GUARDS_PER_SITE,
        city: 'Addis Ababa',
      });
      if (![200, 201].includes(r.status)) throw new Error(`site ${code} create failed (${r.status}): ${JSON.stringify(r.json).slice(0, 300)}`);
      site = r.json.data;
      summary.sites.created += 1;
    } else {
      summary.sites.existing += 1;
    }
    sites.push({ code, id: site._id, name: site.siteName, compensationAmount: rate[code] });
  }
  const siteByKey = new Map(sites.map((s) => [s.code, s]));
  console.log(`[seed] sites ready: ${sites.length} (created ${summary.sites.created})`);

  // ── 2. Guards ───────────────────────────────────────────────────────
  const existingGuards = await listAll(token, '/api/employees?category=GUARD');
  const guardByCode = new Map(existingGuards.map((g) => [g.employeeCode, g]));
  const guards = [];
  for (let i = 0; i < GUARD_COUNT; i += 1) {
    const code = `VSP-G${101 + i}`;
    const primary = siteByKey.get(SITE_CODES[i % SITE_COUNT]);
    let guard = guardByCode.get(code);
    if (!guard) {
      const r = await api(token, 'POST', '/api/employees', {
        employeeCode: code,
        firstName: FIRST_NAMES[i % FIRST_NAMES.length],
        lastName: LAST_NAMES[Math.floor(i / SITE_COUNT) % LAST_NAMES.length],
        category: 'GUARD',
        gender: i % 2 === 0 ? 'MALE' : 'FEMALE',
        phone: `09${String(10000000 + i)}`,
        hireDate: FROM,
        homeSiteId: primary.id,
        guardInfo: { employmentType: 'CONTRACT' },
      });
      if (![200, 201].includes(r.status)) throw new Error(`guard ${code} create failed (${r.status}): ${JSON.stringify(r.json).slice(0, 300)}`);
      guard = r.json.data;
      summary.guards.created += 1;
      guardByCode.set(code, guard);
    } else {
      summary.guards.existing += 1;
    }
    guards.push({ code, id: guard._id, primarySite: primary.code });
  }
  console.log(`[seed] guards ready: ${guards.length} (created ${summary.guards.created})`);

  // ── 3. Contracts (payroll needs pensionEnrolled) ────────────────────
  for (const guard of guards) {
    const current = await api(token, 'GET', `/api/contracts/employee/${guard.id}`);
    const contract = current.json?.data;
    if (contract && contract.status === 'ACTIVE' && contract.pensionEnrolled === true) {
      summary.contracts.existing += 1;
      continue;
    }
    if (contract && contract.status === 'ACTIVE') {
      // Existing active contract without pension enrollment — confirm it.
      const upd = await api(token, 'PUT', `/api/contracts/${contract._id}`, { pensionEnrolled: true });
      if (![200, 201].includes(upd.status)) throw new Error(`contract update ${guard.code} failed (${upd.status}): ${JSON.stringify(upd.json).slice(0, 200)}`);
      summary.contracts.created += 1;
      continue;
    }
    const r = await api(token, 'POST', '/api/contracts', {
      employeeId: guard.id,
      contractStartDate: FROM,
      contractType: 'Full-Time',
      wage: 7000,
      pensionEnrolled: true,
      status: 'ACTIVE',
    });
    if (![200, 201].includes(r.status)) throw new Error(`contract ${guard.code} failed (${r.status}): ${JSON.stringify(r.json).slice(0, 300)}`);
    summary.contracts.created += 1;
  }
  console.log(`[seed] contracts ready (created ${summary.contracts.created})`);

  // ── 4. Assignments: primary first, then 4 additional sites ──────────
  for (let i = 0; i < guards.length; i += 1) {
    const guard = guards[i];
    const current = await api(token, 'GET', `/api/guards/${guard.id}/sites`);
    const rows = Array.isArray(current.json?.data) ? current.json.data : [];
    const currentSiteIds = new Set(rows.filter((a) => a.isCurrent).map((a) => String(a.siteId?._id || a.siteId)));
    // Primary site first (the first assignment becomes primary), then the four
    // rotating extra sites so every site ends up with 5 primary + 20 additional.
    const additionalCodes = Array.from({ length: ADDITIONAL_SITES }, (_, k) => SITE_CODES[(i % SITE_COUNT + k + 1) % SITE_COUNT]);
    guard.additionalSites = additionalCodes;
    for (const siteCode of [guard.primarySite, ...additionalCodes]) {
      const site = siteByKey.get(siteCode);
      if (currentSiteIds.has(String(site.id))) {
        summary.assignments.existing += 1;
        continue;
      }
      const r = await api(token, 'POST', '/api/guards/assign-site', { guardId: guard.id, siteId: site.id, effectiveFrom: FROM, role: 'GUARD' });
      if (![200, 201].includes(r.status)) throw new Error(`assign ${guard.code} -> ${siteCode} failed (${r.status}): ${JSON.stringify(r.json).slice(0, 300)}`);
      summary.assignments.created += 1;
    }
  }
  console.log(`[seed] assignments ready (created ${summary.assignments.created}, existing ${summary.assignments.existing})`);

  // ── 5. Site compensation (guard tier, 2026-12) ─────────────────────
  for (const site of sites) {
    const list = await api(token, 'GET', `/api/guard-payroll/compensations?siteId=${site.id}`);
    const rows = Array.isArray(list.json?.data) ? list.json.data : [];
    const current = rows.find((r) => (r.role || 'GUARD') === 'GUARD' && r.isCurrent);
    if (!current) {
      const r = await api(token, 'POST', '/api/guard-payroll/compensations', {
        siteId: site.id, role: 'GUARD', compensationAmount: site.compensationAmount, effectiveFrom: FROM,
      });
      if (r.status !== 201) { summary.compensations.failed += 1; console.warn(`  ! compensation ${site.code} failed (${r.status}): ${JSON.stringify(r.json).slice(0, 200)}`); continue; }
      summary.compensations.created += 1;
      continue;
    }
    if (Math.abs(current.compensationAmount - site.compensationAmount) < 0.005) { summary.compensations.kept += 1; continue; }
    // Same-day amendment keeps the effective-dated history intact.
    const r = await api(token, 'POST', '/api/guard-payroll/compensations', {
      siteId: site.id, role: 'GUARD', compensationAmount: site.compensationAmount, effectiveFrom: FROM, reason: 'Payroll scenario seed update',
    });
    if (r.status !== 201) { summary.compensations.failed += 1; console.warn(`  ! compensation amend ${site.code} failed (${r.status}): ${JSON.stringify(r.json).slice(0, 200)}`); continue; }
    summary.compensations.amended += 1;
  }
  console.log(`[seed] compensations: created ${summary.compensations.created}, amended ${summary.compensations.amended}, kept ${summary.compensations.kept}, failed ${summary.compensations.failed}`);

  // ── 6. Monthly hours for 2026-12 (all guard+site pairs) ────────────
  const existingSheet = await api(token, 'GET', `/api/attendance/monthly-sheet?year=${YEAR}&month=${MONTH}`);
  const sheetRows = Array.isArray(existingSheet.json?.data) ? existingSheet.json.data : [];
  const sheetKey = (guardId, siteId) => `${guardId}:${siteId}`;
  const sheetExists = new Set(sheetRows.map((r) => sheetKey(String(r.guardId?._id || r.guardId), String(r.siteId?._id || r.siteId))));

  const entries = [];
  for (let i = 0; i < guards.length; i += 1) {
    const guard = guards[i];
    const order = [guard.primarySite, ...guard.additionalSites];
    guard.hours = {};
    order.forEach((siteCode, k) => {
      const site = siteByKey.get(siteCode);
      const h = hoursFor(i, k);
      guard.hours[siteCode] = h;
      if (!sheetExists.has(sheetKey(guard.id, site.id))) entries.push({ guardId: guard.id, siteId: site.id, ...h });
    });
  }
  // Demo guards (not part of the 50): give them December hours too so the whole
  // 2026-12 run can be calculated without missing-attendance blockers.
  const testIds = new Set(guards.map((g) => g.id));
  for (const employee of existingGuards) {
    if (testIds.has(employee._id)) continue;
    const current = await api(token, 'GET', `/api/guards/${employee._id}/sites`);
    const rows = (Array.isArray(current.json?.data) ? current.json.data : []).filter((a) => a.isCurrent);
    for (const a of rows) {
      const siteId = String(a.siteId?._id || a.siteId);
      if (sheetExists.has(sheetKey(employee._id, siteId))) continue;
      entries.push({ guardId: employee._id, siteId, normalHours: 208, sundayHours: 4, holidayHours: 0 });
      summary.hours.demo += 1;
    }
  }

  for (let i = 0; i < entries.length; i += 50) {
    const chunk = entries.slice(i, i + 50);
    const r = await api(token, 'POST', '/api/attendance/monthly-sheet', { year: YEAR, month: MONTH, entries: chunk });
    if (![200, 201, 207].includes(r.status)) throw new Error(`monthly sheet chunk ${i / 50 + 1} failed (${r.status}): ${JSON.stringify(r.json).slice(0, 300)}`);
    const saved = r.json?.data?.saved?.length || 0;
    const failed = r.json?.data?.failed || [];
    summary.hours.saved += saved;
    summary.hours.failed += failed.length;
    for (const f of failed.slice(0, 3)) console.warn(`  ! hours ${f.guardId}@${f.siteId}: ${f.message}`);
  }
  console.log(`[seed] monthly hours saved ${summary.hours.saved}, failed ${summary.hours.failed}, demo-guard sheets ${summary.hours.demo}`);

  const fixture = {
    generatedAt: new Date().toISOString(),
    base: BASE,
    periodKey: PERIOD,
    effectiveFrom: FROM,
    config: { transportPercent: 20, standardMonthlyHours: 240, sundayStructuralHours: 32, basicHourlyDivisor: 208 },
    sites: sites.map((s) => ({ code: s.code, id: s.id, name: s.name, compensationAmount: s.compensationAmount })),
    guards: guards.map((g) => ({
      code: g.code,
      id: g.id,
      primarySite: g.primarySite,
      additionalSites: g.additionalSites,
      sites: [g.primarySite, ...g.additionalSites].map((code) => ({ code, id: siteByKey.get(code).id, hours: g.hours[code] })),
    })),
    summary,
  };
  fs.writeFileSync(FIXTURE_FILE, JSON.stringify(fixture, null, 2));
  console.log(`[seed] fixture -> ${FIXTURE_FILE}`);
  console.log(`[seed] DONE  sites ${sites.length}  guards ${guards.length}  assignments/guard ${1 + ADDITIONAL_SITES}`);
}

main().catch((err) => { console.error('[seed] FAILED:', err.message); process.exit(1); });
