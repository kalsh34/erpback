/**
 * Completes the guard paperwork and attendance for the 5 sample guards, using
 * the running API only (same validation, audit trail and payroll feed as the UI):
 *
 *   1. one site (VSP-S001)                      POST /sites
 *   2. every guard assigned to it (primary)     POST /guards/assign-site
 *   3. one active contract per guard            POST /contracts
 *   4. one verified person guarantor per guard  POST /guarantors + PUT /guarantors/:id/verify
 *      -> contract + verified guarantor flip the guard to ACTIVE
 *   5. daily attendance 01–30 Nov 2026          POST /attendance/day
 *
 * Usage: node scripts-contracts-guarantors-attendance.cjs [YYYY-MM]
 */
const BASE = process.env.API_BASE || 'http://127.0.0.1:5000/api';

const SITE = {
  siteCode: 'VSP-S001',
  siteName: 'Bole Commercial Center',
  location: 'Bole Sub-City, Woreda 03, Addis Ababa',
  siteType: 'COMMERCIAL',
  client: 'Bole Commercial Center PLC',
  city: 'Addis Ababa',
  subCity: 'Bole',
  branch: 'Head Office',
  agreedManpower: 5,
  actualManpower: 5,
  numberOfEmployees: 5,
  paymentPrice: 45000,
  agreementStartDate: '2026-11-01',
  agreementEndDate: '2027-10-31',
  contactPerson: 'Ato Bekele Tadesse',
  contactPhone: '0911555010',
};

// Guarantor per guard (family member, person type).
const GUARANTORS = {
  'Getachew Wolde': { fullName: 'Wolde Kebede', phone: '0912100301', relationship: 'Father', occupation: 'Farmer', idNumber: 'ID-GT-2001', address: 'Debre Birhan, Amhara' },
  'Tesfaye Abebe': { fullName: 'Abebe Girma', phone: '0912100302', relationship: 'Brother', occupation: 'Shop Owner', idNumber: 'ID-GT-2002', address: 'Adama, Oromia' },
  'Biruk Haile': { fullName: 'Haile Desta', phone: '0912100303', relationship: 'Uncle', occupation: 'Teacher', idNumber: 'ID-GT-2003', address: 'Hawassa, Sidama' },
  'Solomon Desta': { fullName: 'Desta Alemu', phone: '0912100304', relationship: 'Father', occupation: 'Civil Servant', idNumber: 'ID-GT-2004', address: 'Gondar, Amhara' },
  'Kebede Assefa': { fullName: 'Assefa Mulu', phone: '0912100305', relationship: 'Brother', occupation: 'Driver', idNumber: 'ID-GT-2005', address: 'Addis Ababa, Kolfe' },
};

const MONTH_ARG = (process.argv[2] || '2026-11').match(/^(\d{4})-(\d{2})$/) ? process.argv[2] || '2026-11' : '2026-11';
const MONTH = MONTH_ARG.match(/^(\d{4})-(\d{2})$/)
  ? { year: Number(MONTH_ARG.slice(0, 4)), month: Number(MONTH_ARG.slice(5, 7)) }
  : { year: 2026, month: 11 };

async function call(method, path, body, token) {
  const res = await fetch(`${BASE}${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json;
  try { json = JSON.parse(text); } catch { json = { raw: text }; }
  if (!res.ok || json.success === false) {
    throw new Error(`${method} ${path} -> ${res.status}: ${json.message || text.slice(0, 300)}`);
  }
  return json;
}

const ymd = (d) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const daysInMonth = (y, m) => new Date(y, m, 0).getDate();
const money = (n) => Math.round(n * 100) / 100;

(async () => {
  const login = await call('POST', '/auth/login', { email: 'admin@vitalpayroll.com', password: 'password123' });
  const token = login.data.token || login.data.accessToken;
  if (!token) throw new Error('No token in login response');

  // ── guards ────────────────────────────────────────────────────────────────
  const guardList = await call('GET', '/guards', undefined, token);
  const guards = (guardList.data || []).map((r) => ({
    id: r.employee._id,
    code: r.employee.employeeCode,
    name: `${r.employee.firstName} ${r.employee.lastName}`,
    rate: r.profile?.rate || 26.63,
    transport: r.profile?.transportAllowance || 0,
    status: r.employee.status,
  }));
  if (guards.length === 0) throw new Error('No guards found — run scripts-register-sample-people.cjs first');
  console.log(`guards: ${guards.map((g) => `${g.code} ${g.name} (${g.status})`).join(', ')}`);

  // ── 1. site ───────────────────────────────────────────────────────────────
  const sites = await call('GET', '/sites?page=1&limit=100', undefined, token);
  let site = (sites.data || []).find((s) => s.siteCode === SITE.siteCode);
  if (site) {
    console.log(`site exists: ${site.siteCode} ${site.siteName} (${site.status})`);
  } else {
    site = (await call('POST', '/sites', SITE, token)).data;
    console.log(`site created: ${site.siteCode} ${site.siteName} (${site.status})`);
  }
  const siteId = site._id;

  // ── 2. assignments (first assignment of a guard becomes its primary site) ──
  const periodStart = `${MONTH.year}-${String(MONTH.month).padStart(2, '0')}-01`;
  for (const g of guards) {
    try {
      const detail = await call('GET', `/guards/${g.id}/sites`, undefined, token);
      const existing = (detail.data || []).find((a) => (a.siteId?._id || a.siteId) === siteId);
      if (existing) {
        console.log(`assignment exists ${g.code}: ${periodStart} → ${existing.effectiveTo ? String(existing.effectiveTo).slice(0, 10) : 'open'} primary=${existing.isPrimary}`);
      } else {
        const a = (await call('POST', '/guards/assign-site', {
          guardId: g.id, siteId, role: 'GUARD', effectiveFrom: periodStart,
        }, token)).data;
        console.log(`assigned ${g.code} to ${site.siteCode} from ${periodStart} primary=${a.isPrimary} rate=${a.hourlyRate}`);
      }
    } catch (e) {
      console.log(`ASSIGN FAILED ${g.code}: ${e.message}`);
    }
  }

  // ── 3. contracts ──────────────────────────────────────────────────────────
  for (const g of guards) {
    try {
      const current = await call('GET', `/contracts/employee/${g.id}`, undefined, token);
      if (current.data) {
        console.log(`contract exists ${g.code}: ${current.data.contractType} wage=${current.data.wage} ${current.data.status}`);
        continue;
      }
      const c = (await call('POST', '/contracts', {
        employeeId: g.id,
        contractStartDate: periodStart,
        contractEndDate: '2027-10-31',
        contractType: 'Full-Time',
        jobPosition: 'Security Guard',
        department: 'Operations',
        wage: money(g.rate * 240),
        responsibilityAllowance: 0,
        teleAllowance: 0,
        taxableTransport: 0,
        nonTaxableAllowance: 0,
        transportAllowance: g.transport,
        pensionEnrolled: false,
        notes: 'Sample guard contract — 240 standard hours per month',
        status: 'ACTIVE',
      }, token)).data;
      console.log(`contract created ${g.code}: wage=${c.wage} transport=${c.transportAllowance} status=${c.status}`);
    } catch (e) {
      console.log(`CONTRACT FAILED ${g.code}: ${e.message}`);
    }
  }

  // ── 4. guarantors (create + verify) ───────────────────────────────────────
  for (const g of guards) {
    try {
      const existing = await call('GET', `/guarantors/employee/${g.id}`, undefined, token);
      const verified = (existing.data || []).find((x) => x.verificationStatus === 'VERIFIED');
      if (verified) {
        console.log(`guarantor exists ${g.code}: ${verified.fullName} (${verified.verificationStatus})`);
        continue;
      }
      const info = GUARANTORS[g.name] || {
        fullName: `${g.name} Guarantor`, phone: '0912100399', relationship: 'Family',
        occupation: 'Self employed', idNumber: `ID-GT-${g.code}`, address: 'Addis Ababa',
      };
      let row = (existing.data || [])[0];
      if (!row) {
        row = (await call('POST', '/guarantors', {
          employeeId: g.id,
          guarantorType: 'PERSON',
          ...info,
          notes: 'Sample guarantor for the demo dataset',
        }, token)).data;
      }
      const v = (await call('PUT', `/guarantors/${row._id}/verify`, {}, token)).data;
      console.log(`guarantor verified ${g.code}: ${v.fullName} by ${v.verifiedById} (${v.verificationStatus})`);
    } catch (e) {
      console.log(`GUARANTOR FAILED ${g.code}: ${e.message}`);
    }
  }

  // ── status after paperwork ────────────────────────────────────────────────
  const afterDocs = await call('GET', '/guards', undefined, token);
  for (const r of afterDocs.data || []) {
    console.log(`status ${r.employee.employeeCode} ${r.employee.firstName} ${r.employee.lastName}: ${r.employee.status}`);
  }

  // ── 5. daily attendance for the whole month ───────────────────────────────
  const total = daysInMonth(MONTH.year, MONTH.month);
  let savedDays = 0;
  const failures = [];
  for (let day = 1; day <= total; day += 1) {
    const date = `${MONTH.year}-${String(MONTH.month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    try {
      const r = await call('POST', '/attendance/day', {
        siteId,
        date,
        entries: guards.map((g) => ({
          guardId: g.id,
          hoursWorked: 12, // 12-hour guard shift
          isHoliday: false,
          notes: 'Sample daily roster',
        })),
      }, token);
      savedDays += 1;
      for (const f of r.data.failed || []) failures.push(`${date} ${f.guardId}: ${f.message}`);
    } catch (e) {
      failures.push(`${date}: ${e.message}`);
    }
  }
  console.log(`attendance: ${savedDays}/${total} days saved, ${failures.length} failure(s)`);
  failures.slice(0, 10).forEach((f) => console.log(`  ! ${f}`));

  // ── verification summaries ────────────────────────────────────────────────
  const month = await call('GET', `/attendance/monthly?year=${MONTH.year}&month=${MONTH.month}`, undefined, token);
  console.log(`monthly ${month.data.periodKey}: grandTotal=${month.data.grandTotal}h`);
  for (const row of month.data.rows || []) {
    const sites = (row.sites || []).map((s) => `${s.siteName} normal=${s.normalHours} sunday=${s.sundayHours} holiday=${s.holidayHours}`).join(' | ');
    console.log(`  ${row.guard.employeeCode} ${row.guard.firstName} ${row.guard.lastName}: ${row.totalHours}h — ${sites || 'no hours'}`);
  }
  const sheet = await call('GET', `/attendance/monthly-sheet?year=${MONTH.year}&month=${MONTH.month}`, undefined, token);
  console.log(`monthly sheet rows=${sheet.data.rows.length} guardsWithDaily=${sheet.data.stats.guardsWithDaily}`);
  const records = await call('GET', `/attendance/records?from=${periodStart}&to=${MONTH.year}-${String(MONTH.month).padStart(2, '0')}-${total}&limit=500`, undefined, token);
  console.log(`attendance records: ${(records.data || []).length}`);
})().catch((e) => { console.error('FAILED:', e.message); process.exit(1); });
