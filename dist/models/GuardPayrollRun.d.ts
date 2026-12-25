import mongoose, { Document } from 'mongoose';
import { PayrollRecordStatus } from '../types';
/**
 * GUARD PAYROLL RUN — one payroll cycle for one calendar month (periodKey).
 * One run per month (unique index). The run carries the approval lifecycle;
 * the per-guard money lives in GuardPayrollRecord snapshots.
 *
 * Lifecycle: DRAFT → CALCULATED → SUBMITTED → CHECKED → APPROVED → PAID
 * (RETURNED re-opens a submitted run for correction and unlocks attendance).
 *
 * Locking rule: while the run is SUBMITTED or beyond, guard attendance for
 * that periodKey is locked — see GuardPayrollLockService.
 */
export interface IGuardPayrollProblem {
    employeeId: mongoose.Types.ObjectId;
    employeeCode?: string;
    guardName?: string;
    code: string;
    message: string;
    level?: 'BLOCKER' | 'WARNING';
}
export interface IGuardPayrollReturn {
    reason: string;
    returnedBy: mongoose.Types.ObjectId;
    returnedAt: Date;
}
/** One site's independent calculation and approval lifecycle inside the monthly run container. */
export interface IGuardPayrollSiteWorkflow {
    _id?: mongoose.Types.ObjectId;
    siteId: mongoose.Types.ObjectId;
    siteName: string;
    status: PayrollRecordStatus;
    calculatedBy?: mongoose.Types.ObjectId;
    calculatedAt?: Date;
    inputFingerprint?: string;
    submittedBy?: mongoose.Types.ObjectId;
    submittedAt?: Date;
    checkedBy?: mongoose.Types.ObjectId;
    checkedAt?: Date;
    approvedBy?: mongoose.Types.ObjectId;
    approvedAt?: Date;
    paidBy?: mongoose.Types.ObjectId;
    paidAt?: Date;
    paymentRef?: string;
    problems: IGuardPayrollProblem[];
    returnHistory: IGuardPayrollReturn[];
    totals: {
        guards: number;
        grossEarnings: number;
        employeePension: number;
        employerPension: number;
        incomeTax: number;
        totalDeductions: number;
        netPay: number;
    };
}
export interface IGuardPayrollRun extends Document {
    periodKey: string;
    status: PayrollRecordStatus;
    calculatedBy?: mongoose.Types.ObjectId;
    calculatedAt?: Date;
    inputFingerprint?: string;
    /** Primary-site scope the run was calculated for (null = all sites). */
    scopeSiteId?: mongoose.Types.ObjectId | null;
    /** Every primary site in the scope (empty = all sites). */
    scopeSiteIds?: mongoose.Types.ObjectId[];
    scopeSiteName?: string;
    /** How the last calculation treated existing records: replace (full) or add-only (remaining). */
    lastCalcMode?: 'full' | 'remaining';
    /** Independent per-site workflows; empty means a legacy whole-period run. */
    siteWorkflows: IGuardPayrollSiteWorkflow[];
    submittedBy?: mongoose.Types.ObjectId;
    submittedAt?: Date;
    checkedBy?: mongoose.Types.ObjectId;
    checkedAt?: Date;
    approvedBy?: mongoose.Types.ObjectId;
    approvedAt?: Date;
    paidBy?: mongoose.Types.ObjectId;
    paidAt?: Date;
    paymentRef?: string;
    /** Guards that could not be calculated, with the reason (e.g. no primary site).
     *  WARNING entries were calculated anyway (e.g. no contract, pension not applied). */
    problems: IGuardPayrollProblem[];
    /** Audit trail of RETURN-for-correction actions. */
    returnHistory: IGuardPayrollReturn[];
    totals: {
        guards: number;
        grossEarnings: number;
        employeePension: number;
        employerPension: number;
        incomeTax: number;
        totalDeductions: number;
        netPay: number;
    };
    createdAt: Date;
    updatedAt: Date;
}
export declare const GuardPayrollRun: mongoose.Model<IGuardPayrollRun, {}, {}, {}, mongoose.Document<unknown, {}, IGuardPayrollRun, {}, {}> & IGuardPayrollRun & Required<{
    _id: mongoose.Types.ObjectId;
}> & {
    __v: number;
}, any>;
//# sourceMappingURL=GuardPayrollRun.d.ts.map