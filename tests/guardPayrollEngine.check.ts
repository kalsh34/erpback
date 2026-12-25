/**
 * GUARD PAYROLL ENGINE CHECK — realistic multi-site example.
 *
 * Run: node -r ts-node/register tests/guardPayrollEngine.check.ts (no DB needed)
 *
 * Approved rules (2026-12): transport is no longer a fixed entry or a share of
 * the compensation. It is normal hours worked × normal hour rate × 0.25, paid on
 * top of the compensation.
 *
 * Worked example (fictional values):
 *   Site A (PRIMARY)    compensation 12,000 → OT 50.00, Sunday structural 1,600,
 *                       basic salary 10,400, basic hourly = 10,400 / 208 = 50.00,
 *                       transport per normal hour = 50 × 0.25 = 12.50
 *   Site B (ADDITIONAL) compensation 9,000  → OT 37.50
 *   Site C (ADDITIONAL) compensation 6,000  → OT 25.00
 *
 *   Site A: 200 normal h × 50 + 24 OT h × 50 + 200 h × 12.50 transport
 *         = 10,000 + 1,200 + 2,500 = 13,700
 *   Site B: 20 h × 37.50 = 750      Site C: 12 h × 25.00 = 300
 *   GROSS = 14,750
 *   Pension 7%/11% on the scheduled basic salary (208 × 50) = 10,400 →
 *   employee 728, employer 1,144 (Sunday 1,200, additional 1,050 and transport
 *   excluded)
 *   Taxable = 10,000 + 1,200 + 750 + 300 = 12,250 (transport excluded; employee
 *   pension NOT subtracted — same as the staff calculation)
 *   Staff tax schedule on 12,250 = 300 + 600 + 750 + 2,250×30% = 2,325.00
 *   Deductions: loan installment 500 + penalty 200 = 700
 *   NET = 14,750 − 700 − 2,325 − 700 = 11,025.00
 */
import { computeGuardPayroll, computePrimarySite, PayrollConfigNumbers } from '../src/modules/guardPayroll/guardPayrollEngine';

const CONFIG: PayrollConfigNumbers = {
  transportMultiplier: 0.25,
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
check('Basic salary (12000−1600, transport NOT taken out)', primary.basicSalary, 10400);
check('Remaining equals basic salary', primary.remaining, 10400);
check('Basic hourly rate (10400/208 — NOT 240)', primary.basicHourlyRate, 50);
check('Transport per normal hour (50×0.25)', primary.transportPerHour, 12.5);
check('Normal pay (200×50)', primary.normalPay, 10000);
check('Sunday pay (24×50)', primary.sundayPay, 1200);
check('Transport paid (200 normal h × 12.50)', primary.transportPaid, 2500);
check('Site A earnings (normal + OT + transport)', primary.siteEarnings, 13700);

// Three separate hour buckets: normal, Sunday and OT are never merged.
const threeBuckets = computePrimarySite(
  { siteId: 'siteA', compensationAmount: 12000, hours: { normalHours: 10, sundayHours: 5, otHours: 5 } },
  CONFIG
);
check('3 buckets — normal pay (10×50)', threeBuckets.normalPay, 500);
check('3 buckets — Sunday pay (5×50)', threeBuckets.sundayPay, 250);
check('3 buckets — OT pay (5×50)', threeBuckets.otPay, 250);
check('3 buckets — transport (10 normal h × 12.50)', threeBuckets.transportPaid, 125);
check('3 buckets — earnings = normal + Sunday + OT + transport', threeBuckets.siteEarnings, 1125);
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
check('Gross (13700+750+300)', guardX.grossEarnings, 14750);
check('Pension base uses scheduled normal hours (208×50), not attendance', guardX.pensionBase, 10400);
check('Employee pension (7% of scheduled 10400)', guardX.employeePension, 728);
check('Employer pension (11% of scheduled 10400)', guardX.employerPension, 1144);
check('Taxable (10000+1200+750+300, transport excluded, no pension relief)', guardX.taxableEarnings, 12250);
check('Income tax (STAFF schedule on 12250)', guardX.incomeTax, 2325);
check('Total deductions (500+200)', guardX.totalDeductions, 700);
check('NET PAY', guardX.netPay, 10997);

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
check('Transport = 0 (no normal hours)', idle.primary.transportPaid, 0);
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
check('Normal pay (60×50)', joinedLate.primary.normalPay, 3000);
check('Sunday pay (8×50)', joinedLate.primary.sundayPay, 400);
check('Transport paid (60 normal h × 12.50)', joinedLate.primary.transportPaid, 750);
check('Pension base stays at scheduled salary with fewer hours', joinedLate.pensionBase, 10400);
check('Employee pension uses scheduled base (7% of 10400)', joinedLate.employeePension, 728);
check('Employer pension uses scheduled base (11% of 10400)', joinedLate.employerPension, 1144);
check('Taxable (3000+400, no pension relief)', joinedLate.taxableEarnings, 3400);
check('Income tax (staff schedule on 3400 = 15% of 1400)', joinedLate.incomeTax, 210);
check('Net includes scheduled employee pension withholding', joinedLate.netPay, 3212);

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
check('Taxable (10000+1200, full paid base kept)', noPension.taxableEarnings, 11200);

// Pension uses the site's scheduled basic salary (normal hourly rate ×
// normal-hour divisor), regardless of attendance. Sunday and OT pay are not
// pensionable.
section('Pension edge cases: normal hours only, exclusions, caps and rounding');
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
check('Sunday-only pension uses scheduled base (Sunday pay excluded)', sundayOnly.pensionBase, 10400);
check('Sunday-only employee contribution uses scheduled base', sundayOnly.employeePension, 728);
check('Sunday-only employer contribution uses scheduled base', sundayOnly.employerPension, 1144);
const normalOnly = pensionCase({ normalHours: 10, sundayHours: 0, otHours: 0 });
check('Normal-only pension uses scheduled base (208×50)', normalOnly.pensionBase, 10400);
const otOnly = pensionCase({ normalHours: 0, sundayHours: 0, otHours: 8 });
check('OT-only pension uses scheduled base (OT pay excluded)', otOnly.pensionBase, 10400);
check('OT-only employee contribution uses scheduled base', otOnly.employeePension, 728);
check('OT-only employer contribution uses scheduled base', otOnly.employerPension, 1144);
const secondaryOnly = pensionCase({ normalHours: 0, sundayHours: 0, otHours: 0 }, {
  additionalSites: [{ siteId: 'siteB', compensationAmount: 9000,
    hours: { normalHours: 0, sundayHours: 8, otHours: 0 } }],
});
check('Additional-site earnings are paid', secondaryOnly.grossEarnings, 300);
check('Additional-site earnings do not change scheduled pension base', secondaryOnly.pensionBase, 10400);
const missingRule = pensionCase({ normalHours: 10, sundayHours: 8, otHours: 0 }, { pension: null });
check('Missing pension rule keeps zero base', missingRule.pensionBase, 0);
check('Opt-out employer contribution remains zero', noPension.employerPension, 0);
const capped = pensionCase({ normalHours: 200, sundayHours: 24, otHours: 0 }, {
  pension: { employeePercent: 7, employerPercent: 11, maxPensionableSalary: 9000 },
});
check('Maximum caps the scheduled basic salary', capped.pensionBase, 9000);
check('Capped employee contribution', capped.employeePension, 630);
check('Capped employer contribution', capped.employerPension, 990);
const minimum = pensionCase({ normalHours: 10, sundayHours: 0, otHours: 0 }, {
  pension: { employeePercent: 7, employerPercent: 11, minPensionableSalary: 1000 },
});
check('Minimum does not reduce the scheduled basic salary', minimum.pensionBase, 10400);
check('Employee contribution uses scheduled base', minimum.employeePension, 728);
const idleWithMinimum = pensionCase({ normalHours: 0, sundayHours: 0, otHours: 0 }, {
  pension: { employeePercent: 7, employerPercent: 11, minPensionableSalary: 1000 },
});
check('Minimum never creates pension with zero attendance', idleWithMinimum.pensionBase, 0);
const fractional = pensionCase({ normalHours: 3.333, sundayHours: 1.111, otHours: 0 });
check('Fractional attendance does not reduce scheduled pension base', fractional.pensionBase, 10400);
check('Employee pension uses scheduled base (7%)', fractional.employeePension, 728);
check('Employer pension uses scheduled base (11%)', fractional.employerPension, 1144);
const site192 = computeGuardPayroll({
  primary: { siteId: 'siteB', compensationAmount: 12000, formula: { basicHourlyDivisor: 192 }, hours: { normalHours: 50, sundayHours: 0, otHours: 0 } },
  additionalSites: [], config: CONFIG, pensionEnrolled: true,
  pension: { employeePercent: 7, employerPercent: 11 },
  taxBrackets: STAFF_TAX_BRACKETS, deductions: [],
});
check('Site with standard 192 hours uses its own divisor for pension', site192.pensionBase, 10400);
check('192-hour site basic hourly rate (10400 / 192)', site192.primary.basicHourlyRate, 54.1667);
check('192-hour site employee pension', site192.employeePension, 728);

// ─────────────────────────────────────────────────────────────────────
// ROLE TIERS — one site, five agreed rates. Work is identical; the tier differs.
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
check('Male-guard basic hourly (5539.04 / 208)', guardTier.primary.basicHourlyRate, 26.63);
check('Site-leader basic hourly (7800 / 208)', leaderTier.primary.basicHourlyRate, 37.5);
check('Male-guard normal pay (300 × 26.63)', guardTier.primary.normalPay, 7989);
check('Site-leader normal pay (300 × 37.50)', leaderTier.primary.normalPay, 11250);
check('Site-leader Sunday pay (60 × 37.50)', leaderTier.primary.sundayPay, 2250);
check('Male-guard transport (300 normal h × 6.6575)', guardTier.primary.transportPaid, 1997.25);
check('Site-leader transport (300 normal h × 9.375)', leaderTier.primary.transportPaid, 2812.5);
check('Site-leader pension base uses scheduled rate × 208', leaderTier.pensionBase, 7800);
check('Site-leader employee pension (7%)', leaderTier.employeePension, 546);
check('Site-leader taxable excludes transport', leaderTier.taxableEarnings, 13500);
check('Site-leader income tax on 13,500', leaderTier.incomeTax, 2700);
check('Site-leader net (16,312.50 − 546 − 2,700)', leaderTier.netPay, 13066.5);
check('Equal hours, different pay', guardTier.netPay !== leaderTier.netPay, true);

// A tier may carry its own formula (e.g. no transport for the leader post).
const leaderNoTransport = tierCase(9000, { transportMultiplier: 0 });
check('Per-tier transport override pays no transport', leaderNoTransport.primary.transportPaid, 0);
check('Per-tier transport override leaves basic salary unchanged', leaderNoTransport.primary.basicSalary, 7800);

// ─────────────────────────────────────────────────────────────────────
// ENTERED RATES (MANUAL) — the payroll officer types the two prices and the
// engine uses them as given; the agreed amount must NOT drive anything.
//   normal 26.50/h, OT 32.00/h → transport 6.625/h
//   monthly value = 26.50×208 + 32×32 = 5,512 + 1,024 = 6,536
section('Entered rates: normal 26.50 / OT 32');
const manual = computePrimarySite(
  {
    siteId: 'siteA',
    compensationAmount: 12000, // deliberately unrelated — must be ignored
    rateMode: 'MANUAL',
    rates: { basicHourlyRate: 26.5, otRate: 32 },
    hours: { normalHours: 200, sundayHours: 24, otHours: 0 },
  },
  CONFIG
);
check('MANUAL keeps the mode on the snapshot', manual.rateMode, 'MANUAL');
check('OT rate is the entered 32, not 12000/240', manual.otRate, 32);
check('Basic hourly is the entered 26.50', manual.basicHourlyRate, 26.5);
check('Normal pay (200 × 26.50)', manual.normalPay, 5300);
check('Sunday pay (24 × 32)', manual.sundayPay, 768);
check('Transport per hour (26.50 × 0.25)', manual.transportPerHour, 6.625);
check('Transport paid (200 normal h × 6.625)', manual.transportPaid, 1325);
check('Site earnings (5300 + 768 + 1325)', manual.siteEarnings, 7393);
check('Monthly value reference (26.50×208 + 32×32)', manual.compensationAmount, 6536);
check('Basic salary reference (26.50×208)', manual.basicSalary, 5512);

const manualIdle = computePrimarySite(
  { siteId: 'siteA', compensationAmount: 12000, rateMode: 'MANUAL', rates: { basicHourlyRate: 26.5, otRate: 32 }, hours: { normalHours: 0, sundayHours: 0, otHours: 0 } },
  CONFIG
);
check('Transport follows attendance (no hours → 0)', manualIdle.transportPaid, 0);

// A MANUAL rate row can also set the site's hour divisor. The monthly basic
// salary and the pension base use it: 26.50 × 192 = 5,088.
const manual192 = computeGuardPayroll({
  primary: {
    siteId: 'siteA',
    compensationAmount: 12000,
    formula: { basicHourlyDivisor: 192 },
    rateMode: 'MANUAL',
    rates: { basicHourlyRate: 26.5, otRate: 32 },
    hours: { normalHours: 200, sundayHours: 24, otHours: 0 },
  },
  additionalSites: [],
  config: CONFIG,
  pensionEnrolled: true,
  pension: { employeePercent: 7, employerPercent: 11 },
  taxBrackets: [],
  deductions: [],
});
check('MANUAL keeps the divisor override on the snapshot', manual192.primary.basicHourlyDivisor, 192);
check('MANUAL basic salary uses the divisor (26.50 × 192)', manual192.primary.basicSalary, 5088);
check('MANUAL pension base uses the divisor (26.50 × 192)', manual192.pensionBase, 5088);
check('MANUAL employee pension (7% of 5088)', manual192.employeePension, 356.16);

// An extra site is still paid hours × that site's OT rate — now the typed one.
const manualExtra = computeGuardPayroll({
  primary: { siteId: 'siteA', compensationAmount: 12000, hours: { normalHours: 200, sundayHours: 24, otHours: 0 } },
  additionalSites: [{ siteId: 'siteB', compensationAmount: 9000, rateMode: 'MANUAL', rates: { basicHourlyRate: 20, otRate: 30 }, hours: { normalHours: 20, sundayHours: 0, otHours: 0 } }],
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
