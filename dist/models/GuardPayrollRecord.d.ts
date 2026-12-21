import mongoose, { Document } from 'mongoose';
/**
 * GUARD PAYROLL RECORD — the immutable monthly snapshot for ONE guard.
 *
 * Every value used by the calculation is copied in here (site, primary /
 * additional status, compensation, transport %, OT rate, basic salary,
 * basic hourly rate, normal / Sunday / OT hours, site earnings, pension
 * base, taxable earnings, tax, deductions, net pay). Finalized payroll NEVER
 * changes when contracts, assignments, compensations or attendance change
 * later — the record is the historical evidence.
 *
 * One record per guard per run (unique runId + employeeId).
 */
export type CompensationRoleSnapshot = 'GUARD_MALE' | 'GUARD_FEMALE' | 'SITE_LEADER' | 'SHIFT_LEADER' | 'SUPERVISOR'
/** Legacy rows only: priced the guard post before the gender split. */
 | 'GUARD';
export interface IPrimarySiteSnapshot {
    siteId: mongoose.Types.ObjectId;
    siteName: string;
    siteCode?: string;
    /** Which agreed rate tier priced this guard (five tiers per site). */
    role?: CompensationRoleSnapshot;
    taxCenter?: string;
    pensionCenter?: string;
    compensationAmount: number;
    /** How this record was priced: derived from the amount, or entered directly. */
    rateMode?: 'FORMULA' | 'MANUAL';
    /** Prices the payroll officer entered (MANUAL mode) — kept for the audit trail. */
    rates?: {
        basicHourlyRate: number;
        otRate: number;
        transportAmount?: number;
    } | null;
    /** Deprecated: the old transport % of the remaining amount. */
    transportPercent?: number | null;
    /** CALCULATED pays per normal hour; FIXED pays one monthly amount. */
    transportMode?: 'CALCULATED' | 'FIXED';
    /** ETB per month when transportMode is FIXED. */
    transportFixedAmount?: number | null;
    /** Transport per normal hour = basic hourly rate × this factor (0.25). */
    transportMultiplier?: number;
    /** ETB paid per normal hour worked, for transport. */
    transportPerHour?: number;
    standardMonthlyHours: number;
    sundayStructuralHours: number;
    basicHourlyDivisor: number;
    otRate: number;
    sundayStructuralAllocation: number;
    remaining: number;
    transportFull: number;
    basicSalary: number;
    basicHourlyRate: number;
    normalHours: number;
    sundayHours: number;
    otHours: number;
    normalPay: number;
    sundayPay: number;
    otPay: number;
    transportPaid: number;
    siteEarnings: number;
}
export interface IAdditionalSiteSnapshot {
    siteId: mongoose.Types.ObjectId;
    siteName: string;
    siteCode?: string;
    role?: CompensationRoleSnapshot;
    taxCenter?: string;
    pensionCenter?: string;
    compensationAmount: number;
    otRate: number;
    normalHours: number;
    sundayHours: number;
    otHours: number;
    totalHours: number;
    siteEarnings: number;
}
export interface IGuardPayrollRecord extends Document {
    runId: mongoose.Types.ObjectId;
    periodKey: string;
    employeeId: mongoose.Types.ObjectId;
    snapshot: {
        employeeCode: string;
        fullName: string;
        bankName?: string;
        accountNumber?: string;
        pensionEnrolled: boolean;
        contractType?: string;
        contractWage?: number;
    };
    primarySite: IPrimarySiteSnapshot;
    additionalSites: IAdditionalSiteSnapshot[];
    /** Primary + all additional site earnings, before any deduction. */
    grossEarnings: number;
    /** Basic salary of the primary normal hours worked, subject to pension limits;
     *  Sunday and OT pay, transport and additional sites are excluded. */
    pensionBase: number;
    /** All sites, transport excluded; employee pension is deducted separately. */
    taxableEarnings: number;
    employeePension: number;
    employerPension: number;
    incomeTax: number;
    deductions: {
        deductionId: mongoose.Types.ObjectId;
        type: string;
        label: string;
        amount: number;
    }[];
    totalDeductions: number;
    netPay: number;
    /** Non-blocking notes (missing contract, additional site without rate, …). */
    warnings: string[];
    createdAt: Date;
    updatedAt: Date;
}
export declare const GuardPayrollRecord: mongoose.Model<IGuardPayrollRecord, {}, {}, {}, mongoose.Document<unknown, {}, IGuardPayrollRecord, {}, {}> & IGuardPayrollRecord & Required<{
    _id: mongoose.Types.ObjectId;
}> & {
    __v: number;
}, any>;
//# sourceMappingURL=GuardPayrollRecord.d.ts.map