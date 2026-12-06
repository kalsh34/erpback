/**
 * GUARD PAYROLL ENGINE CHECK — realistic multi-site example.
 *
 * Run: node -r ts-node/register tests/guardPayrollEngine.check.ts (no DB needed)
 *
 * Worked example (fictional values, approved business rules):
 *   Site A (PRIMARY)    compensation 12,000 → OT 50.00, Sunday structural 1,600,
 *                       remaining 10,400, transport 20% = 2,080, basic 8,320,
 *                       basic hourly = 8,320 / 208 = 40.00
 *   Site B (ADDITIONAL) compensation 9,000 → OT 37.50
 *   Site C (ADDITIONAL) compensation 6,000 → OT 25.00
 *
 *   Site A: 200 normal h × 40 + 24 OT h × 50 + transport
 *         = 8,000 + 1,200 + 2,080 = 11,280
 *   Site B: 20 h × 37.50 = 750      Site C: 12 h × 25.00 = 300
 *   GROSS = 12,330
 *   Pension 7%/11% on primary normal 8,000 + OT 1,200 = 9,200 → employee 644,
 *   employer 1,012 (additional 1,050 + transport excluded)
 *   Taxable = 8,000 + 1,200 + 750 + 300 = 10,250 (all paid work, transport
 *   excluded; employee pension NOT subtracted — same as the staff calculation)
 *   Staff tax schedule on 10,250 = 300 + 600 + 750 + 250×30% = 1,725.00
 *   Deductions: loan installment 500 + penalty 200 = 700
 *   NET = 12,330 − 644 − 1,725 − 700 = 9,261.00
 */
import { computeGuardPayroll, computePrimarySite, PayrollConfigNumbers } from '../src/modules/guardPayroll/guardPayrollEngine';

const CONFIG: PayrollConfigNumbers = {
  transportPercent: 20,
  standardMonthlyHours: 240,
  sundayStructuralHours: 32,
  basicHourlyDivisor: 208,
};

/** Staff income tax schedule — guards now use the SAME schedule as staff (2026-10). */
const STAFF_TAX_BRACKETS = [
  { min: 0, max: 2000, rate: 0 },
  { min: 2000, max: 4000, rate: 15 },
  { min: 4000, max: 7000, rate: 20 },
  { min: 7000, max: 10000, rate: 25 },
  { min: 10000, max: 14000, rate: 30 },
  { min: 14000, max: null, rate: 35 },
];

let failures = 0;

function check(name: string, actual: number | string | boolean, expected: number | string | boolean) {
  const ok =
    typeof expected === 'number'
      ? typeof actual === 'number' && Math.abs(actual - expected) < 0.005
      : actual === expected;
  if (ok) {
    console.log(`  PASS  ${name} = ${actual}`);
  } else {
    failures++;
    console.error(`  FAIL  ${name}: expected ${expected}, got ${actual}`);
  }
}

function section(title: string) {
  console.log(`\n== ${title} ==`);
}

// ─────────────────────────────────────────────────────────────────────
section('Primary site decomposition (compensation 12,000)');
const primary = computeGuardPayroll({
  primary: { siteId: 'siteA', compensationAmount: 12000, hours: { normalHours: 200, sundayHours: 24, otHours: 0 } },
  additionalSites: [],
  config: CONFIG,
  pensionEnrolled: false,
  pension: null,
  taxBrackets: [],
  deductions: [],
}).primary;
check('OT Rate (12000/240)', primary.otRate, 50);
check('Sunday structural (50×32)', primary.sundayStructuralAllocation, 1600);
check('Remaining (12000−1600)', primary.remaining, 10400);
check('Transport (10400×20%)', primary.transportFull, 2080);
check('Basic salary (10400−2080)', primary.basicSalary, 8320);
check('Basic hourly rate (8320/208 — NOT 240)', primary.basicHourlyRate, 40);
check('Normal pay (200×40)', primary.normalPay, 8000);
check('OT pay (24×50)', primary.sundayPay, 1200);
check('Site A earnings (normal + OT + transport)', primary.siteEarnings, 11280);

// Three separate hour buckets: normal, Sunday and OT are never merged.
const threeBuckets = computePrimarySite(
  { siteId: 'siteA', compensationAmount: 12000, hours: { normalHours: 10, sundayHours: 5, otHours: 5 } },
  CONFIG
);
check('3 buckets — normal pay (10×40)', threeBuckets.normalPay, 400);
check('3 buckets — Sunday pay (5×50)', threeBuckets.sundayPay, 250);
check('3 buckets — OT pay (5×50)', threeBuckets.otPay, 250);
check('3 buckets — earnings = normal + Sunday + OT + transport', threeBuckets.siteEarnings, 2980);
check('3 buckets — Sunday and OT hours stay separate on the snapshot', threeBuckets.sundayHours !== threeBuckets.otHours, false);

// ─────────────────────────────────────────────────────────────────────
section('Multi-site guard X (primary A + additional B & C)');
const guardX = computeGuardPayroll({
  primary: { siteId: 'siteA', compensationAmount: 12000, hours: { normalHours: 200, sundayHours: 24, otHours: 0 } },
  additionalSites: [
    { siteId: 'siteB', compensationAmount: 9000, hours: { normalHours: 20, sundayHours: 0, otHours: 0 } },
    { siteId: 'siteC', compensationAmount: 6000, hours: { normalHours: 12, sundayHours: 0, otHours: 0 } },
  ],
  config: CONFIG,
  pensionEnrolled: true,
  pension: { employeePercent: 7, employerPercent: 11 },
  taxBrackets: STAFF_TAX_BRACKETS,
  deductions: [
    { deductionId: 'd1', type: 'LOAN', label: 'Loan installment', amount: 500 },
    { deductionId: 'd2', type: 'PENALTY', label: 'Uniform penalty', amount: 200 },
  ],
});
check('Site B OT uses Site B compensation (9000/240)', guardX.additionalSites[0].otRate, 37.5);
check('Site C OT uses Site C compensation (6000/240)', guardX.additionalSites[1].otRate, 25);
check('Site B earnings (20×37.50)', guardX.additionalSites[0].siteEarnings, 750);
check('Site C earnings (12×25.00)', guardX.additionalSites[1].siteEarnings, 300);
check('Gross (11280+750+300)', guardX.grossEarnings, 12330);
check('Pension base = primary normal + actual Sunday pay (8000+1200)', guardX.pensionBase, 9200);
check('Employee pension (7% of 9200)', guardX.employeePension, 644);
check('Employer pension (11% of 9200)', guardX.employerPension, 1012);
check('Taxable (8000+1200+750+300, transport excluded, no pension relief)', guardX.taxableEarnings, 10250);
check('Income tax (STAFF schedule on 10250)', guardX.incomeTax, 1725);
check('Total deductions (500+200)', guardX.totalDeductions, 700);
check('NET PAY', guardX.netPay, 9261);

// ─────────────────────────────────────────────────────────────────────
section('Attendance-driven: zero hours earn zero (no auto full-month pay)');
const idle = computeGuardPayroll({
  primary: { siteId: 'siteA', compensationAmount: 12000, hours: { normalHours: 0, sundayHours: 0, otHours: 0 } },
  additionalSites: [{ siteId: 'siteB', compensationAmount: 9000, hours: { normalHours: 0, sundayHours: 0, otHours: 0 } }],
  config: CONFIG,
  pensionEnrolled: true,
  pension: { employeePercent: 7, employerPercent: 11 },
  taxBrackets: STAFF_TAX_BRACKETS,
  deductions: [],
});
check('Gross = 0 (no proration, no automatic transport)', idle.grossEarnings, 0);
check('Pension base = 0', idle.pensionBase, 0);
check('Taxable = 0', idle.taxableEarnings, 0);
check('Net = 0', idle.netPay, 0);

// ─────────────────────────────────────────────────────────────────────
section('Mid-month join: fewer hours → proportionally less, same formula');
const joinedLate = computeGuardPayroll({
  primary: { siteId: 'siteA', compensationAmount: 12000, hours: { normalHours: 60, sundayHours: 8, otHours: 0 } },
  additionalSites: [],
  config: CONFIG,
  pensionEnrolled: true,
  pension: { employeePercent: 7, employerPercent: 11 },
  taxBrackets: STAFF_TAX_BRACKETS,
  deductions: [],
});
check('Normal pay (60×40)', joinedLate.primary.normalPay, 2400);
check('Sunday pay (8×50)', joinedLate.primary.sundayPay, 400);
check('Transport paid (worked this month)', joinedLate.primary.transportPaid, 2080);
check('Pension base = normal + Sunday pay (2400+400)', joinedLate.pensionBase, 2800);
check('Employee pension (7% of 2800)', joinedLate.employeePension, 196);
check('Employer pension (11% of 2800)', joinedLate.employerPension, 308);
check('Taxable (2400+400, no pension relief)', joinedLate.taxableEarnings, 2800);
check('Income tax (staff schedule on 2800 = 15% of 800)', joinedLate.incomeTax, 120);
check('Net (4880 − 196 − 120)', joinedLate.netPay, 4564);

// ─────────────────────────────────────────────────────────────────────
section('Not pension-enrolled: no pension, taxable keeps full salary base');
const noPension = computeGuardPayroll({
  primary: { siteId: 'siteA', compensationAmount: 12000, hours: { normalHours: 200, sundayHours: 24, otHours: 0 } },
  additionalSites: [],
  config: CONFIG,
  pensionEnrolled: false,
  pension: { employeePercent: 7, employerPercent: 11 },
  taxBrackets: STAFF_TAX_BRACKETS,
  deductions: [],
});
check('Pension base = 0', noPension.pensionBase, 0);
check('Employee pension = 0', noPension.employeePension, 0);
check('Taxable (8000+1200, full paid base kept)', noPension.taxableEarnings, 9200);

// Sunday attendance is pensionable even without any normal hours. The fixed
// 32-hour structural allocation must not replace the Sunday hours actually worked.
section('Pension edge cases: Sunday-only, exclusions, caps and rounding');
function pensionCase(hours: { normalHours: number; sundayHours: number; otHours: number },
  overrides: Partial<Parameters<typeof computeGuardPayroll>[0]> = {}) {
  return computeGuardPayroll({
    primary: { siteId: 'siteA', compensationAmount: 12000, hours },
    additionalSites: [], config: CONFIG, pensionEnrolled: true,
    pension: { employeePercent: 7, employerPercent: 11 },
    taxBrackets: STAFF_TAX_BRACKETS, deductions: [], ...overrides,
  });
}
const sundayOnly = pensionCase({ normalHours: 0, sundayHours: 8, otHours: 0 });
check('Sunday-only base = actual 8×50 (not structural 32×50)', sundayOnly.pensionBase, 400);
check('Sunday-only employee contribution', sundayOnly.employeePension, 28);
check('Sunday-only employer contribution', sundayOnly.employerPension, 44);
const normalOnly = pensionCase({ normalHours: 10, sundayHours: 0, otHours: 0 });
check('Normal-only base remains unchanged', normalOnly.pensionBase, 400);
const otOnly = pensionCase({ normalHours: 0, sundayHours: 0, otHours: 8 });
check('OT-only base = actual 8×50', otOnly.pensionBase, 400);
check('OT-only employee contribution', otOnly.employeePension, 28);
check('OT-only employer contribution', otOnly.employerPension, 44);
const secondaryOnly = pensionCase({ normalHours: 0, sundayHours: 0, otHours: 0 }, {
  additionalSites: [{ siteId: 'siteB', compensationAmount: 9000,
    hours: { normalHours: 0, sundayHours: 8, otHours: 0 } }],
});
check('Additional-site earnings are paid', secondaryOnly.grossEarnings, 300);
check('Additional-site earnings are not pensionable', secondaryOnly.pensionBase, 0);
const missingRule = pensionCase({ normalHours: 10, sundayHours: 8, otHours: 0 }, { pension: null });
check('Missing pension rule keeps zero base', missingRule.pensionBase, 0);
check('Opt-out employer contribution remains zero', noPension.employerPension, 0);
const capped = pensionCase({ normalHours: 200, sundayHours: 24, otHours: 0 }, {
  pension: { employeePercent: 7, employerPercent: 11, maxPensionableSalary: 9000 },
});
check('Maximum applies to combined normal + Sunday pay', capped.pensionBase, 9000);
check('Capped employee contribution', capped.employeePension, 630);
check('Capped employer contribution', capped.employerPension, 990);
const minimum = pensionCase({ normalHours: 0, sundayHours: 8, otHours: 0 }, {
  pension: { employeePercent: 7, employerPercent: 11, minPensionableSalary: 1000 },
});
check('Minimum applies to Sunday-only earnings', minimum.pensionBase, 1000);
check('Minimum employee contribution', minimum.employeePension, 70);
const idleWithMinimum = pensionCase({ normalHours: 0, sundayHours: 0, otHours: 0 }, {
  pension: { employeePercent: 7, employerPercent: 11, minPensionableSalary: 1000 },
});
check('Minimum never creates pension with zero pensionable attendance', idleWithMinimum.pensionBase, 0);
const fractional = pensionCase({ normalHours: 3.333, sundayHours: 1.111, otHours: 0 });
check('Base sums rounded pay components', fractional.pensionBase, 188.87);
check('Employee pension rounds to cents', fractional.employeePension, 13.22);
check('Employer pension rounds to cents', fractional.employerPension, 20.78);

// ─────────────────────────────────────────────────────────────────────
// ROLE TIERS — one site, two agreed amounts. A normal guard and its site
// leader work the SAME 300 normal + 60 Sunday hours; the agreed rate tier is
// what differs, so payroll must price each from its own row.
section('Role tiers: equal hours, different agreed site compensation');
function tierCase(compensationAmount: number, formula?: Partial<PayrollConfigNumbers>) {
  return computeGuardPayroll({
    primary: { siteId: 'siteA', compensationAmount, formula, hours: { normalHours: 300, sundayHours: 60, otHours: 0 } },
    additionalSites: [],
    config: CONFIG,
    pensionEnrolled: true,
    pension: { employeePercent: 7, employerPercent: 11 },
    taxBrackets: STAFF_TAX_BRACKETS,
    deductions: [],
  });
}
const guardTier = tierCase(6391.2);
const leaderTier = tierCase(9000);
check('Same normal hours on both tiers', guardTier.primary.normalHours, leaderTier.primary.normalHours);
check('Guard basic hourly (4431.23 / 208)', guardTier.primary.basicHourlyRate, 21.304);
check('Site-leader basic hourly (6240 / 208)', leaderTier.primary.basicHourlyRate, 30);
check('Guard normal pay (300 × 21.304)', guardTier.primary.normalPay, 6391.2);
check('Site-leader normal pay (300 × 30)', leaderTier.primary.normalPay, 9000);
check('Site-leader Sunday pay (60 × 37.50)', leaderTier.primary.sundayPay, 2250);
check('Site-leader transport = 20% of remaining 7,800', leaderTier.primary.transportPaid, 1560);
check('Site-leader pension base = normal + Sunday (transport excluded)', leaderTier.pensionBase, 11250);
check('Site-leader employee pension (7%)', leaderTier.employeePension, 787.5);
check('Site-leader taxable excludes transport', leaderTier.taxableEarnings, 11250);
check('Site-leader income tax on 11,250', leaderTier.incomeTax, 2025);
check('Site-leader net (12,810 − 787.50 − 2,025)', leaderTier.netPay, 9997.5);
check('Equal hours, different pay', guardTier.netPay !== leaderTier.netPay, true);

// A tier may carry its own formula (e.g. no transport for the leader post).
const leaderNoTransport = tierCase(9000, { transportPercent: 0 });
check('Per-tier transport override pays no transport', leaderNoTransport.primary.transportPaid, 0);
check('Per-tier transport override leaves basic salary at remaining', leaderNoTransport.primary.basicSalary, 7800);

// ─────────────────────────────────────────────────────────────────────
// ENTERED RATES (MANUAL) — the payroll officer types the three prices and the
// engine uses them as given; the agreed amount must NOT drive anything.
//   normal 26.50/h, OT 32.00/h, transport 800/month
//   monthly value = 26.50×208 + 800 + 32×32 = 5,512 + 800 + 1,024 = 7,336
section('Entered rates: normal 26.50 / OT 32 / transport 800');
const manual = computePrimarySite(
  {
    siteId: 'siteA',
    compensationAmount: 12000, // deliberately unrelated — must be ignored
    rateMode: 'MANUAL',
    rates: { basicHourlyRate: 26.5, otRate: 32, transportAmount: 800 },
    hours: { normalHours: 200, sundayHours: 24, otHours: 0 },
  },
  CONFIG
);
check('MANUAL keeps the mode on the snapshot', manual.rateMode, 'MANUAL');
check('OT rate is the entered 32, not 12000/240', manual.otRate, 32);
check('Basic hourly is the entered 26.50', manual.basicHourlyRate, 26.5);
check('Normal pay (200 × 26.50)', manual.normalPay, 5300);
check('Sunday pay (24 × 32)', manual.sundayPay, 768);
check('Transport is the entered 800', manual.transportPaid, 800);
check('Site earnings (5300 + 768 + 800)', manual.siteEarnings, 6868);
check('Monthly value reference (26.50×208 + 800 + 32×32)', manual.compensationAmount, 7336);
check('Basic salary reference (26.50×208)', manual.basicSalary, 5512);
check('Remaining reference (5512 + 800)', manual.remaining, 6312);

const manualIdle = computePrimarySite(
  { siteId: 'siteA', compensationAmount: 12000, rateMode: 'MANUAL', rates: { basicHourlyRate: 26.5, otRate: 32, transportAmount: 800 }, hours: { normalHours: 0, sundayHours: 0, otHours: 0 } },
  CONFIG
);
check('Entered transport still follows attendance (no hours → 0)', manualIdle.transportPaid, 0);

// An extra site is still paid hours × that site's OT rate — now the typed one.
const manualExtra = computeGuardPayroll({
  primary: { siteId: 'siteA', compensationAmount: 12000, hours: { normalHours: 200, sundayHours: 24, otHours: 0 } },
  additionalSites: [{ siteId: 'siteB', compensationAmount: 9000, rateMode: 'MANUAL', rates: { basicHourlyRate: 20, otRate: 30, transportAmount: 0 }, hours: { normalHours: 20, sundayHours: 0, otHours: 0 } }],
  config: CONFIG,
  pensionEnrolled: false,
  pension: null,
  taxBrackets: [],
  deductions: [],
});
check('Additional site uses the entered OT rate (30, not 9000/240)', manualExtra.additionalSites[0].otRate, 30);
check('Additional site earnings (20 × 30)', manualExtra.additionalSites[0].siteEarnings, 600);

console.log(failures === 0 ? '\nALL CHECKS PASSED' : `\n${failures} CHECK(S) FAILED`);
process.exit(failures === 0 ? 0 : 1);
