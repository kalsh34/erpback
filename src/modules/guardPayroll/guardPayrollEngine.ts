/**
 * GUARD PAYROLL ENGINE — pure calculation functions (no DB access).
 *
 * Approved business rules (2026-12):
 *
 * PRIMARY SITE (full Guard Site Compensation, from the site's effective-dated
 * compensation amount C):
 *   OT Rate                = C / standardMonthlyHours (240)
 *   Sunday Structural      = OT Rate × sundayStructuralHours (32)
 *   Basic Salary           = C − Sunday Structural
 *   Basic Hourly Rate      = Basic Salary / basicHourlyDivisor (208, NOT 240)
 *   Transport per hour     = Basic Hourly Rate × transportMultiplier (0.25)
 *   Transport paid         = normal hours worked × transport per hour
 *
 *   OR the site pays FIXED transport: one ETB amount per month, paid once when
 *   the guard has primary-site attendance (no hours → nothing).
 *
 *   Normal Pay             = Mon–Sat hours × Basic Hourly Rate
 *   OT Pay                 = OT hours (formerly "Sunday hours") × OT Rate
 *
 * The transport is paid ON TOP of the compensation: it is no longer cut out of
 * the agreed amount, and it is no longer a fixed monthly entry. Transport is
 * paid only for the primary site, follows attendance (zero hours → zero), and
 * is never taxable.
 *
 * ADDITIONAL SITES (no basic salary, no transport, never the primary rate):
 *   Additional Site Pay    = normal + OT hours at that site × THAT site's OT Rate
 *
 *   Each site is calculated independently, then aggregated.
 *
 * PENSION: the primary site's scheduled basic salary (normal hourly rate ×
 * the site's standard normal-hour divisor) is the base, even when fewer hours
 * were worked. Additional-site earnings and transport are excluded.
 *
 * INCOME TAX (user rule 2026-10): every pay from the primary site (normal +
 * OT) and all additional sites, transport excluded — the
 * STAFF tax schedule is applied, exactly like the staff salary calculation.
 * The employee pension is NOT subtracted from the tax base (like staff); it is
 * withheld as a separate deduction.
 *
 * Everything is attendance-driven: no proration, joining/leaving mid-month
 * simply means the guard has fewer hours that month.
 */

export interface PayrollConfigNumbers {
  /** Transport per normal hour = basic hourly rate × this factor (0.25). */
  transportMultiplier: number;
  standardMonthlyHours: number;
  sundayStructuralHours: number;
  basicHourlyDivisor: number;
}

export interface SiteHoursBuckets {
  otHours: number;
  normalHours: number;

  sundayHours: number;
}

/** How a post's prices are established: derived from the agreed amount, or entered. */
export type SiteRateMode = 'FORMULA' | 'MANUAL';

/** How transport is paid: per normal hour from the formula, or one fixed monthly amount. */
export type TransportPayMode = 'CALCULATED' | 'FIXED';

/** Prices the payroll officer typed for a post (MANUAL mode). */
export interface SiteDirectRates {
  basicHourlyRate: number;
  otRate: number;
  /** Deprecated: transport follows normal hours now. */
  transportAmount?: number;
}

export interface EngineSiteInput {
  siteId: string;
  compensationAmount: number;
  hours: SiteHoursBuckets;
  /** Optional per-site formula overrides (fall back to the global config values). */
  formula?: Partial<PayrollConfigNumbers>;
  /** MANUAL pricing: `rates` are used exactly as entered, not derived. */
  rateMode?: SiteRateMode;
  rates?: SiteDirectRates | null;
  /** CALCULATED (default) pays per normal hour; FIXED pays one monthly amount. */
  transportMode?: TransportPayMode;
  /** ETB per month when transportMode is FIXED. */
  transportFixedAmount?: number | null;
}

export interface EngineDeductionInput {
  deductionId: string;
  type: string;
  label: string;
  amount: number;
}

export interface EnginePensionInput {
  employeePercent: number;
  employerPercent: number;
  minPensionableSalary?: number | null;
  maxPensionableSalary?: number | null;
}

export interface EngineTaxLine {
  min: number;
  max: number | null;
  rate: number;
}

export interface PrimarySiteCalculation extends SiteHoursBuckets {
  compensationAmount: number;
  /** How this site was priced; MANUAL keeps the entered rates on the snapshot. */
  rateMode: SiteRateMode;
  rates?: SiteDirectRates | null;
  transportMultiplier: number;
  /** How transport was paid on this record. */
  transportMode: TransportPayMode;
  /** ETB per month when transportMode is FIXED (null when calculated). */
  transportFixedAmount: number | null;
  /** Formula numbers actually used for this site (global or per-site overrides). */
  standardMonthlyHours: number;
  sundayStructuralHours: number;
  basicHourlyDivisor: number;
  otRate: number;
  sundayStructuralAllocation: number;
  remaining: number;
  /** ETB per normal hour that transport pays. */
  transportPerHour: number;
  /** Reference monthly transport (full basic hourly divisor × transport per hour). */
  transportFull: number;
  basicSalary: number;
  basicHourlyRate: number;
  normalPay: number;

  sundayPay: number;
  otPay: number;
  transportPaid: number;
  siteEarnings: number;
}

export interface AdditionalSiteCalculation extends SiteHoursBuckets {
  siteId: string;
  compensationAmount: number;
  otRate: number;
  totalHours: number;
  siteEarnings: number;
}

export interface EngineOutput {
  primary: PrimarySiteCalculation;
  additionalSites: AdditionalSiteCalculation[];
  grossEarnings: number;
  pensionBase: number;
  taxableEarnings: number;
  employeePension: number;
  employerPension: number;
  incomeTax: number;
  deductions: EngineDeductionInput[];
  totalDeductions: number;
  netPay: number;
}

export const round2 = (n: number) => Math.round(n * 100) / 100;
export const round4 = (n: number) => Math.round(n * 10000) / 10000;

/** Merge per-site formula values over the global config. Read each field
explicitly: a Mongoose subdocument hides its fields behind internal keys, so
spreading it silently falls back to the global config. */
function resolveConfig(config: PayrollConfigNumbers, formula?: Partial<PayrollConfigNumbers> | null): PayrollConfigNumbers {
  return {
    transportMultiplier: formula?.transportMultiplier ?? config.transportMultiplier,
    standardMonthlyHours: formula?.standardMonthlyHours ?? config.standardMonthlyHours,
    sundayStructuralHours: formula?.sundayStructuralHours ?? config.sundayStructuralHours,
    basicHourlyDivisor: formula?.basicHourlyDivisor ?? config.basicHourlyDivisor,
  };
}

/** One primary site's pay. FORMULA derives every rate from the agreed amount;
 *  MANUAL uses the prices the payroll officer entered, exactly as typed.
 *  A per-site formula (input.formula) overrides the global config for this site. */
export function computePrimarySite(input: EngineSiteInput, config: PayrollConfigNumbers): PrimarySiteCalculation {
  const cfg = resolveConfig(config, input.formula);
  const hours = {
    normalHours: input.hours.normalHours || 0,

    sundayHours: input.hours.sundayHours || 0,
    otHours: input.hours.otHours || 0,
  };

  const manualRates = input.rateMode === 'MANUAL' && input.rates ? input.rates : null;

  let compensationAmount: number;
  let otRate: number;
  let sundayStructuralAllocation: number;
  let remaining: number;
  let basicSalary: number;
  let basicHourlyRate: number;

  if (manualRates) {
    // Entered prices win. The structural/remaining/basic figures are rebuilt
    // from them only so screens and snapshots keep the monthly view.
    otRate = round4(manualRates.otRate);
    basicHourlyRate = round4(manualRates.basicHourlyRate);
    sundayStructuralAllocation = round2(otRate * cfg.sundayStructuralHours);
    basicSalary = round2(basicHourlyRate * cfg.basicHourlyDivisor);
    remaining = basicSalary;
    compensationAmount = round2(remaining + sundayStructuralAllocation);
  } else {
    compensationAmount = input.compensationAmount;
    otRate = round4(compensationAmount / cfg.standardMonthlyHours);
    sundayStructuralAllocation = round2(otRate * cfg.sundayStructuralHours);
    // Transport is paid on top of the compensation, so it is NOT subtracted here.
    remaining = round2(compensationAmount - sundayStructuralAllocation);
    basicSalary = remaining;
    basicHourlyRate = round4(basicSalary / cfg.basicHourlyDivisor);
  }

  // Transport is driven by the normal hours actually worked at this rate,
  // unless the site pays one fixed monthly amount instead.
  const transportMode: TransportPayMode = input.transportMode === 'FIXED' ? 'FIXED' : 'CALCULATED';
  const transportFixedAmount = transportMode === 'FIXED' && Number(input.transportFixedAmount) > 0
    ? round2(Number(input.transportFixedAmount))
    : null;
  const transportMultiplier = cfg.transportMultiplier ?? 0;
  const transportPerHour = transportMode === 'FIXED' ? 0 : round4(basicHourlyRate * transportMultiplier);

  const normalPay = round2(hours.normalHours * basicHourlyRate);

  // Sunday and OT hours are both paid at the site's OT rate.
  const sundayPay = round2(hours.sundayHours * otRate);
  const otPay = round2(hours.otHours * otRate);
  const primaryTaxable = round2(normalPay + sundayPay + otPay);

  // Transport belongs to the primary site and follows attendance: zero hours → zero earnings.
  const hasHours = hours.normalHours + hours.sundayHours + hours.otHours > 0;
  const transportPaid = !hasHours
    ? 0
    : transportMode === 'FIXED'
      ? (transportFixedAmount ?? 0)
      : round2(hours.normalHours * transportPerHour);
  // Reference figure only (a full divisor of normal hours, or the fixed amount):
  // snapshots and screens.
  const transportFull = transportMode === 'FIXED'
    ? (transportFixedAmount ?? 0)
    : round2(transportPerHour * cfg.basicHourlyDivisor);

  return {
    ...hours,
    compensationAmount,
    rateMode: manualRates ? 'MANUAL' : 'FORMULA',
    rates: manualRates,
    transportMultiplier,
    transportMode,
    transportFixedAmount,
    standardMonthlyHours: cfg.standardMonthlyHours,
    sundayStructuralHours: cfg.sundayStructuralHours,
    basicHourlyDivisor: cfg.basicHourlyDivisor,
    otRate,
    sundayStructuralAllocation,
    remaining,
    transportPerHour,
    transportFull,
    basicSalary,
    basicHourlyRate,
    normalPay,

    sundayPay,
    otPay,
    transportPaid,
    siteEarnings: round2(primaryTaxable + transportPaid),
  };
}

/** One additional site — hours × THAT site's OT rate. No basic, no transport.
 *  A per-site formula (input.formula) overrides the global config for this site. */
export function computeAdditionalSite(input: EngineSiteInput, config: PayrollConfigNumbers): AdditionalSiteCalculation {
  const cfg = resolveConfig(config, input.formula);
  const hours = {
    normalHours: input.hours.normalHours || 0,

    sundayHours: input.hours.sundayHours || 0,
    otHours: input.hours.otHours || 0,
  };
  // Entered rates (MANUAL) price the hours exactly; otherwise the site's agreed
  // amount is divided by the standard monthly hours.
  const otRate = input.rateMode === 'MANUAL' && input.rates
    ? round4(input.rates.otRate)
    : round4(input.compensationAmount / cfg.standardMonthlyHours);
  // An additional site is paid at that site's OT rate.

  const paidHours = round2(hours.normalHours + hours.sundayHours + hours.otHours);
  return {
    siteId: input.siteId,
    compensationAmount: input.compensationAmount,
    otRate,
    ...hours,
    totalHours: paidHours,
    siteEarnings: round2(paidHours * otRate),
  };
}

export function computeGuardPayroll(input: {
  primary: EngineSiteInput;
  additionalSites: EngineSiteInput[];
  config: PayrollConfigNumbers;
  pensionEnrolled: boolean;
  pension: EnginePensionInput | null;
  taxBrackets: EngineTaxLine[];
  deductions: EngineDeductionInput[];
}): EngineOutput {
  const primary = computePrimarySite(input.primary, input.config);
  const additionalSites = (input.additionalSites || []).map((site) => computeAdditionalSite(site, input.config));

  const additionalTotal = round2(additionalSites.reduce((sum, s) => sum + s.siteEarnings, 0));
  const grossEarnings = round2(primary.siteEarnings + additionalTotal);

  // Pension uses the site's scheduled basic salary, not attendance-driven pay:
  // normal hourly rate × the site's standard normal-hour divisor (usually 208,
  // or 192 where configured). Sunday/OT pay, transport, and additional-site
  // earnings are excluded. Zero attendance still produces no pension. Existing
  // enrollment and statutory limits still apply.
  const hasAttendance = primary.normalHours + primary.sundayHours + primary.otHours
    + additionalSites.reduce((n, s) => n + s.normalHours + s.sundayHours + s.otHours, 0) > 0;
  const scheduledPensionablePay = round2(primary.basicSalary);
  const pensionBase = input.pensionEnrolled && input.pension && hasAttendance && scheduledPensionablePay > 0
    ? round2(Math.min(Math.max(scheduledPensionablePay, input.pension.minPensionableSalary ?? 0), input.pension.maxPensionableSalary ?? Infinity))
    : 0;

  let employeePension = 0;
  let employerPension = 0;
  if (input.pensionEnrolled && input.pension && pensionBase > 0) {
    const pension = roundPension(pensionBase, input.pension);
    employeePension = pension.employee;
    employerPension = pension.employer;
  }

  // Taxable = every pay from the primary site (normal + OT) and all additional
  // sites — transport excluded. Like the staff calculation,
  // the employee pension is NOT subtracted from the tax base (it is withheld
  // separately as a deduction).
  const taxableEarnings = round2(primary.normalPay + primary.sundayPay + primary.otPay + additionalTotal);
  const incomeTax = round2(computeProgressiveTax(taxableEarnings, input.taxBrackets));

  const deductions = (input.deductions || []).map((d) => ({ ...d, amount: round2(d.amount) }));
  const totalDeductions = round2(deductions.reduce((sum, d) => sum + d.amount, 0));

  const netPay = round2(grossEarnings - employeePension - incomeTax - totalDeductions);

  return {
    primary,
    additionalSites,
    grossEarnings,
    pensionBase,
    taxableEarnings,
    employeePension,
    employerPension,
    incomeTax,
    deductions,
    totalDeductions,
    netPay,
  };
}

function roundPension(base: number, rule: EnginePensionInput) {
  let pensionable = base;
  if (rule.minPensionableSalary !== null && rule.minPensionableSalary !== undefined) {
    pensionable = Math.max(pensionable, rule.minPensionableSalary);
  }
  if (rule.maxPensionableSalary !== null && rule.maxPensionableSalary !== undefined) {
    pensionable = Math.min(pensionable, rule.maxPensionableSalary);
  }
  return {
    employee: round2((pensionable * rule.employeePercent) / 100),
    employer: round2((pensionable * rule.employerPercent) / 100),
  };
}

function computeProgressiveTax(taxable: number, brackets: EngineTaxLine[]): number {
  if (!Number.isFinite(taxable) || taxable <= 0 || !brackets?.length) return 0;
  const sorted = [...brackets].sort((a, b) => a.min - b.min);
  let tax = 0;
  for (const bracket of sorted) {
    const upper = bracket.max === null || bracket.max === undefined ? Infinity : bracket.max;
    const portion = Math.min(taxable, upper) - bracket.min;
    if (portion > 0) tax += (portion * bracket.rate) / 100;
    if (taxable <= upper) break;
  }
  return tax;
}
