"use strict";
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
Object.defineProperty(exports, "__esModule", { value: true });
exports.round4 = exports.round2 = void 0;
exports.computePrimarySite = computePrimarySite;
exports.computeAdditionalSite = computeAdditionalSite;
exports.computeGuardPayroll = computeGuardPayroll;
const round2 = (n) => Math.round(n * 100) / 100;
exports.round2 = round2;
const round4 = (n) => Math.round(n * 10000) / 10000;
exports.round4 = round4;
/** Merge per-site formula values over the global config. Read each field
explicitly: a Mongoose subdocument hides its fields behind internal keys, so
spreading it silently falls back to the global config. */
function resolveConfig(config, formula) {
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
function computePrimarySite(input, config) {
    const cfg = resolveConfig(config, input.formula);
    const hours = {
        normalHours: input.hours.normalHours || 0,
        sundayHours: input.hours.sundayHours || 0,
        otHours: input.hours.otHours || 0,
    };
    const manualRates = input.rateMode === 'MANUAL' && input.rates ? input.rates : null;
    let compensationAmount;
    let otRate;
    let sundayStructuralAllocation;
    let remaining;
    let basicSalary;
    let basicHourlyRate;
    if (manualRates) {
        // Entered prices win. The structural/remaining/basic figures are rebuilt
        // from them only so screens and snapshots keep the monthly view.
        otRate = (0, exports.round4)(manualRates.otRate);
        basicHourlyRate = (0, exports.round4)(manualRates.basicHourlyRate);
        sundayStructuralAllocation = (0, exports.round2)(otRate * cfg.sundayStructuralHours);
        basicSalary = (0, exports.round2)(basicHourlyRate * cfg.basicHourlyDivisor);
        remaining = basicSalary;
        compensationAmount = (0, exports.round2)(remaining + sundayStructuralAllocation);
    }
    else {
        compensationAmount = input.compensationAmount;
        otRate = (0, exports.round4)(compensationAmount / cfg.standardMonthlyHours);
        sundayStructuralAllocation = (0, exports.round2)(otRate * cfg.sundayStructuralHours);
        // Transport is paid on top of the compensation, so it is NOT subtracted here.
        remaining = (0, exports.round2)(compensationAmount - sundayStructuralAllocation);
        basicSalary = remaining;
        basicHourlyRate = (0, exports.round4)(basicSalary / cfg.basicHourlyDivisor);
    }
    // Transport is driven by the normal hours actually worked at this rate,
    // unless the site pays one fixed monthly amount instead.
    const transportMode = input.transportMode === 'FIXED' ? 'FIXED' : 'CALCULATED';
    const transportFixedAmount = transportMode === 'FIXED' && Number(input.transportFixedAmount) > 0
        ? (0, exports.round2)(Number(input.transportFixedAmount))
        : null;
    const transportMultiplier = cfg.transportMultiplier ?? 0;
    const transportPerHour = transportMode === 'FIXED' ? 0 : (0, exports.round4)(basicHourlyRate * transportMultiplier);
    const normalPay = (0, exports.round2)(hours.normalHours * basicHourlyRate);
    // Sunday and OT hours are both paid at the site's OT rate.
    const sundayPay = (0, exports.round2)(hours.sundayHours * otRate);
    const otPay = (0, exports.round2)(hours.otHours * otRate);
    const primaryTaxable = (0, exports.round2)(normalPay + sundayPay + otPay);
    // Transport belongs to the primary site and follows attendance: zero hours → zero earnings.
    const hasHours = hours.normalHours + hours.sundayHours + hours.otHours > 0;
    const transportPaid = !hasHours
        ? 0
        : transportMode === 'FIXED'
            ? (transportFixedAmount ?? 0)
            : (0, exports.round2)(hours.normalHours * transportPerHour);
    // Reference figure only (a full divisor of normal hours, or the fixed amount):
    // snapshots and screens.
    const transportFull = transportMode === 'FIXED'
        ? (transportFixedAmount ?? 0)
        : (0, exports.round2)(transportPerHour * cfg.basicHourlyDivisor);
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
        siteEarnings: (0, exports.round2)(primaryTaxable + transportPaid),
    };
}
/** One additional site — hours × THAT site's OT rate. No basic, no transport.
 *  A per-site formula (input.formula) overrides the global config for this site. */
function computeAdditionalSite(input, config) {
    const cfg = resolveConfig(config, input.formula);
    const hours = {
        normalHours: input.hours.normalHours || 0,
        sundayHours: input.hours.sundayHours || 0,
        otHours: input.hours.otHours || 0,
    };
    // Entered rates (MANUAL) price the hours exactly; otherwise the site's agreed
    // amount is divided by the standard monthly hours.
    const otRate = input.rateMode === 'MANUAL' && input.rates
        ? (0, exports.round4)(input.rates.otRate)
        : (0, exports.round4)(input.compensationAmount / cfg.standardMonthlyHours);
    // An additional site is paid at that site's OT rate.
    const paidHours = (0, exports.round2)(hours.normalHours + hours.sundayHours + hours.otHours);
    return {
        siteId: input.siteId,
        compensationAmount: input.compensationAmount,
        otRate,
        ...hours,
        totalHours: paidHours,
        siteEarnings: (0, exports.round2)(paidHours * otRate),
    };
}
function computeGuardPayroll(input) {
    const primary = computePrimarySite(input.primary, input.config);
    const additionalSites = (input.additionalSites || []).map((site) => computeAdditionalSite(site, input.config));
    const additionalTotal = (0, exports.round2)(additionalSites.reduce((sum, s) => sum + s.siteEarnings, 0));
    const grossEarnings = (0, exports.round2)(primary.siteEarnings + additionalTotal);
    // Pension uses the site's scheduled basic salary, not attendance-driven pay:
    // normal hourly rate × the site's standard normal-hour divisor (usually 208,
    // or 192 where configured). Sunday/OT pay, transport, and additional-site
    // earnings are excluded. Zero attendance still produces no pension. Existing
    // enrollment and statutory limits still apply.
    const hasAttendance = primary.normalHours + primary.sundayHours + primary.otHours
        + additionalSites.reduce((n, s) => n + s.normalHours + s.sundayHours + s.otHours, 0) > 0;
    const scheduledPensionablePay = (0, exports.round2)(primary.basicSalary);
    const pensionBase = input.pensionEnrolled && input.pension && hasAttendance && scheduledPensionablePay > 0
        ? (0, exports.round2)(Math.min(Math.max(scheduledPensionablePay, input.pension.minPensionableSalary ?? 0), input.pension.maxPensionableSalary ?? Infinity))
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
    const taxableEarnings = (0, exports.round2)(primary.normalPay + primary.sundayPay + primary.otPay + additionalTotal);
    const incomeTax = (0, exports.round2)(computeProgressiveTax(taxableEarnings, input.taxBrackets));
    const deductions = (input.deductions || []).map((d) => ({ ...d, amount: (0, exports.round2)(d.amount) }));
    const totalDeductions = (0, exports.round2)(deductions.reduce((sum, d) => sum + d.amount, 0));
    const netPay = (0, exports.round2)(grossEarnings - employeePension - incomeTax - totalDeductions);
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
function roundPension(base, rule) {
    let pensionable = base;
    if (rule.minPensionableSalary !== null && rule.minPensionableSalary !== undefined) {
        pensionable = Math.max(pensionable, rule.minPensionableSalary);
    }
    if (rule.maxPensionableSalary !== null && rule.maxPensionableSalary !== undefined) {
        pensionable = Math.min(pensionable, rule.maxPensionableSalary);
    }
    return {
        employee: (0, exports.round2)((pensionable * rule.employeePercent) / 100),
        employer: (0, exports.round2)((pensionable * rule.employerPercent) / 100),
    };
}
function computeProgressiveTax(taxable, brackets) {
    if (!Number.isFinite(taxable) || taxable <= 0 || !brackets?.length)
        return 0;
    const sorted = [...brackets].sort((a, b) => a.min - b.min);
    let tax = 0;
    for (const bracket of sorted) {
        const upper = bracket.max === null || bracket.max === undefined ? Infinity : bracket.max;
        const portion = Math.min(taxable, upper) - bracket.min;
        if (portion > 0)
            tax += (portion * bracket.rate) / 100;
        if (taxable <= upper)
            break;
    }
    return tax;
}
//# sourceMappingURL=guardPayrollEngine.js.map