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
export declare const round2: (n: number) => number;
export declare const round4: (n: number) => number;
/** One primary site's pay. FORMULA derives every rate from the agreed amount;
 *  MANUAL uses the prices the payroll officer entered, exactly as typed.
 *  A per-site formula (input.formula) overrides the global config for this site. */
export declare function computePrimarySite(input: EngineSiteInput, config: PayrollConfigNumbers): PrimarySiteCalculation;
/** One additional site — hours × THAT site's OT rate. No basic, no transport.
 *  A per-site formula (input.formula) overrides the global config for this site. */
export declare function computeAdditionalSite(input: EngineSiteInput, config: PayrollConfigNumbers): AdditionalSiteCalculation;
export declare function computeGuardPayroll(input: {
    primary: EngineSiteInput;
    additionalSites: EngineSiteInput[];
    config: PayrollConfigNumbers;
    pensionEnrolled: boolean;
    pension: EnginePensionInput | null;
    taxBrackets: EngineTaxLine[];
    deductions: EngineDeductionInput[];
}): EngineOutput;
//# sourceMappingURL=guardPayrollEngine.d.ts.map