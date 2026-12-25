import mongoose from 'mongoose';
import { CompensationRole } from '../../models/GuardSiteCompensation';
import { IGuardPayrollRun } from '../../models/GuardPayrollRun';
import { PayrollRecordStatus } from '../../types';
interface AuditCtx {
    ip?: string;
    ua?: string;
}
/** Calculate-options: optional primary-site scope and add-only ('remaining') mode. */
export interface CalculateOptions {
    /** Only calculate guards whose primary site is this site ('ALL'/null = every site). */
    siteId?: string | null;
    /** Only calculate guards whose primary site is one of these sites. Empty = every site. */
    siteIds?: string[] | null;
    /** full = replace scoped records; remaining = insert only guards with no record yet. */
    mode?: 'full' | 'remaining';
}
/**
 * GUARD PAYROLL RUN SERVICE — high-performance, batch-calculated orchestrator.
 */
export declare class GuardPayrollRunService {
    /**
     * Create or recalculate the run for a month using batch queries and bulk insert.
     */
    static calculate(periodKey: string, userId: string, auditCtx?: AuditCtx, opts?: CalculateOptions): Promise<{
        run: any;
        records: any[];
        attendance: {
            periodKey: string;
            daysInMonth: number;
            kind: "GUARD";
            rows: {
                employeeId: string;
                source: string;
                sites: ({
                    isPrimary: boolean;
                    siteId: mongoose.Types.ObjectId;
                    siteName: string;
                    siteCode?: string;
                    role?: import("../../models/GuardPayrollRecord").CompensationRoleSnapshot;
                    taxCenter?: string;
                    pensionCenter?: string;
                    compensationAmount: number;
                    otRate: number;
                    normalHours: number;
                    sundayHours: number;
                    otHours: number;
                    totalHours: number;
                    siteEarnings: number;
                } | {
                    isPrimary: boolean;
                    siteId: mongoose.Types.ObjectId;
                    siteName: string;
                    siteCode?: string;
                    role?: import("../../models/GuardPayrollRecord").CompensationRoleSnapshot;
                    taxCenter?: string;
                    pensionCenter?: string;
                    compensationAmount: number;
                    rateMode?: "FORMULA" | "MANUAL";
                    rates?: {
                        basicHourlyRate: number;
                        otRate: number;
                        transportAmount?: number;
                    } | null;
                    transportPercent?: number | null;
                    transportMode?: "CALCULATED" | "FIXED";
                    transportFixedAmount?: number | null;
                    transportMultiplier?: number;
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
                })[];
                normalHours: number;
                sundayHours: number;
                otHours: number;
                totalHours: number;
                standardMonthlyHours: number;
                percentageOfStandard: number;
                hasAttendance: boolean;
                suggestedAmount: null;
            }[];
        };
        partial: {
            scopeSiteId: string | null;
            scopeSiteName: string;
            guardsInScope: number;
            calculated: number;
            skipped: number;
            missing: number;
            partial: boolean;
        };
        skipped: any;
        availableSites: {
            siteId: string;
            siteName: string;
        }[];
    }>;
    private static calculateTransactional;
    /** One status for the monthly run container while each site keeps its own workflow status. */
    private static summarizeSiteStatus;
    /** Convert a legacy editable whole-period run into per-site workflows, without touching records. */
    private static initializeSiteWorkflows;
    /** Find one site workflow, converting an editable legacy run if necessary. */
    private static resolveSiteWorkflow;
    /** Stable digest of authoritative inputs; an editable calculation may become stale. */
    private static inputFingerprint;
    /** Read-only period preflight, using the same canonical site-hours and effective rates as calculation. */
    static readiness(periodKey: string, options?: {
        siteIds?: string[];
    }): Promise<{
        periodKey: string;
        ready: boolean;
        guardCount: number;
        issues: {
            code: string;
            employeeCode?: string;
            message: string;
        }[];
        lock: {
            locked: boolean;
            runId: string | null;
            runStatus: PayrollRecordStatus | null;
        };
        readyCount: number;
        runLevel: {
            code: string;
            message: string;
        }[];
        warnings: {
            code: string;
            employeeCode: string | undefined;
            message: string;
        }[];
        guardIssues: {
            code: string;
            message: string;
            count: number;
            guards: {
                employeeCode: string;
                message: string;
            }[];
        }[];
        guardIssueRows: {
            employeeCode: string;
            guardName: string;
            messages: string[];
        }[];
        scoped: boolean;
        scopeSiteIds: string[];
        rows: {
            employeeId: string;
            employeeCode: string;
            guardName: string;
            sites: {
                siteId: any;
                siteName: any;
                siteCode: any;
                role: CompensationRole;
                isPrimary: boolean;
                compensationAmount: number | null;
                normalHours: number;
                sundayHours: number;
                otHours: number;
                source: string;
            }[];
        }[];
    }>;
    /** Status-guarded recalculation of one site workflow, or a legacy whole-period run. */
    static recalculate(runId: string, userId: string, auditCtx?: AuditCtx, siteId?: string | null): Promise<{
        run: any;
        records: any[];
        attendance: {
            periodKey: string;
            daysInMonth: number;
            kind: "GUARD";
            rows: {
                employeeId: string;
                source: string;
                sites: ({
                    isPrimary: boolean;
                    siteId: mongoose.Types.ObjectId;
                    siteName: string;
                    siteCode?: string;
                    role?: import("../../models/GuardPayrollRecord").CompensationRoleSnapshot;
                    taxCenter?: string;
                    pensionCenter?: string;
                    compensationAmount: number;
                    otRate: number;
                    normalHours: number;
                    sundayHours: number;
                    otHours: number;
                    totalHours: number;
                    siteEarnings: number;
                } | {
                    isPrimary: boolean;
                    siteId: mongoose.Types.ObjectId;
                    siteName: string;
                    siteCode?: string;
                    role?: import("../../models/GuardPayrollRecord").CompensationRoleSnapshot;
                    taxCenter?: string;
                    pensionCenter?: string;
                    compensationAmount: number;
                    rateMode?: "FORMULA" | "MANUAL";
                    rates?: {
                        basicHourlyRate: number;
                        otRate: number;
                        transportAmount?: number;
                    } | null;
                    transportPercent?: number | null;
                    transportMode?: "CALCULATED" | "FIXED";
                    transportFixedAmount?: number | null;
                    transportMultiplier?: number;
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
                })[];
                normalHours: number;
                sundayHours: number;
                otHours: number;
                totalHours: number;
                standardMonthlyHours: number;
                percentageOfStandard: number;
                hasAttendance: boolean;
                suggestedAmount: null;
            }[];
        };
        partial: {
            scopeSiteId: string | null;
            scopeSiteName: string;
            guardsInScope: number;
            calculated: number;
            skipped: number;
            missing: number;
            partial: boolean;
        };
        skipped: any;
        availableSites: {
            siteId: string;
            siteName: string;
        }[];
    }>;
    static listRuns(filters?: {
        periodKey?: string;
        status?: string;
    }): Promise<(mongoose.Document<unknown, {}, IGuardPayrollRun, {}, {}> & IGuardPayrollRun & Required<{
        _id: mongoose.Types.ObjectId;
    }> & {
        __v: number;
    })[]>;
    static getRun(runId: string, siteId?: string): Promise<{
        run: any;
        records: any[];
        attendance: {
            periodKey: string;
            daysInMonth: number;
            kind: "GUARD";
            rows: {
                employeeId: string;
                source: string;
                sites: ({
                    isPrimary: boolean;
                    siteId: mongoose.Types.ObjectId;
                    siteName: string;
                    siteCode?: string;
                    role?: import("../../models/GuardPayrollRecord").CompensationRoleSnapshot;
                    taxCenter?: string;
                    pensionCenter?: string;
                    compensationAmount: number;
                    otRate: number;
                    normalHours: number;
                    sundayHours: number;
                    otHours: number;
                    totalHours: number;
                    siteEarnings: number;
                } | {
                    isPrimary: boolean;
                    siteId: mongoose.Types.ObjectId;
                    siteName: string;
                    siteCode?: string;
                    role?: import("../../models/GuardPayrollRecord").CompensationRoleSnapshot;
                    taxCenter?: string;
                    pensionCenter?: string;
                    compensationAmount: number;
                    rateMode?: "FORMULA" | "MANUAL";
                    rates?: {
                        basicHourlyRate: number;
                        otRate: number;
                        transportAmount?: number;
                    } | null;
                    transportPercent?: number | null;
                    transportMode?: "CALCULATED" | "FIXED";
                    transportFixedAmount?: number | null;
                    transportMultiplier?: number;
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
                })[];
                normalHours: number;
                sundayHours: number;
                otHours: number;
                totalHours: number;
                standardMonthlyHours: number;
                percentageOfStandard: number;
                hasAttendance: boolean;
                suggestedAmount: null;
            }[];
        };
        partial: {
            scopeSiteId: string | null;
            scopeSiteName: string;
            guardsInScope: number;
            calculated: number;
            skipped: number;
            missing: number;
            partial: boolean;
        };
        skipped: any;
        availableSites: {
            siteId: string;
            siteName: string;
        }[];
    }>;
    /** Older snapshots saved only first + last name; show all current name parts without changing saved payroll documents. */
    private static recordsWithCurrentFullNames;
    /**
     * Partial-run census for the run detail view: how many guards belong to the
     * run or site scope, how many are calculated, how many are missing. Read-only.
     */
    private static computePartial;
    static getRecord(recordId: string): Promise<mongoose.Document<unknown, {}, import("../../models/GuardPayrollRecord").IGuardPayrollRecord, {}, {}> & import("../../models/GuardPayrollRecord").IGuardPayrollRecord & Required<{
        _id: mongoose.Types.ObjectId;
    }> & {
        __v: number;
    }>;
    /** Guard self-service: the signed-in user's own payroll history. */
    static myPayroll(userId: string, periodKey?: string): Promise<(mongoose.Document<unknown, {}, import("../../models/GuardPayrollRecord").IGuardPayrollRecord, {}, {}> & import("../../models/GuardPayrollRecord").IGuardPayrollRecord & Required<{
        _id: mongoose.Types.ObjectId;
    }> & {
        __v: number;
    })[]>;
    /** Attendance lock state for the UI (Operations/HR attendance pages). */
    static getAttendanceLock(periodKey: string): Promise<{
        locked: boolean;
        runId: string | null;
        runStatus: PayrollRecordStatus | null;
    }>;
    private static loadRun;
    private static assertStatus;
    /**
     * Re-check the run's status AFTER any async work at the exact moment of the
     * state-changing save.
     */
    private static assertStatusAtSave;
    /** Re-check one site workflow's status at save time (standalone + race guard). */
    private static assertWorkflowStatusAtSave;
    /** CALCULATED → SUBMITTED. Locks attendance for the month. */
    static submit(runId: string, userId: string, auditCtx?: AuditCtx, siteId?: string | null): Promise<{
        run: any;
        records: any[];
        attendance: {
            periodKey: string;
            daysInMonth: number;
            kind: "GUARD";
            rows: {
                employeeId: string;
                source: string;
                sites: ({
                    isPrimary: boolean;
                    siteId: mongoose.Types.ObjectId;
                    siteName: string;
                    siteCode?: string;
                    role?: import("../../models/GuardPayrollRecord").CompensationRoleSnapshot;
                    taxCenter?: string;
                    pensionCenter?: string;
                    compensationAmount: number;
                    otRate: number;
                    normalHours: number;
                    sundayHours: number;
                    otHours: number;
                    totalHours: number;
                    siteEarnings: number;
                } | {
                    isPrimary: boolean;
                    siteId: mongoose.Types.ObjectId;
                    siteName: string;
                    siteCode?: string;
                    role?: import("../../models/GuardPayrollRecord").CompensationRoleSnapshot;
                    taxCenter?: string;
                    pensionCenter?: string;
                    compensationAmount: number;
                    rateMode?: "FORMULA" | "MANUAL";
                    rates?: {
                        basicHourlyRate: number;
                        otRate: number;
                        transportAmount?: number;
                    } | null;
                    transportPercent?: number | null;
                    transportMode?: "CALCULATED" | "FIXED";
                    transportFixedAmount?: number | null;
                    transportMultiplier?: number;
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
                })[];
                normalHours: number;
                sundayHours: number;
                otHours: number;
                totalHours: number;
                standardMonthlyHours: number;
                percentageOfStandard: number;
                hasAttendance: boolean;
                suggestedAmount: null;
            }[];
        };
        partial: {
            scopeSiteId: string | null;
            scopeSiteName: string;
            guardsInScope: number;
            calculated: number;
            skipped: number;
            missing: number;
            partial: boolean;
        };
        skipped: any;
        availableSites: {
            siteId: string;
            siteName: string;
        }[];
    }>;
    private static submitTransactional;
    /** SUBMITTED → CHECKED. */
    static check(runId: string, userId: string, auditCtx?: AuditCtx, siteId?: string | null): Promise<{
        run: any;
        records: any[];
        attendance: {
            periodKey: string;
            daysInMonth: number;
            kind: "GUARD";
            rows: {
                employeeId: string;
                source: string;
                sites: ({
                    isPrimary: boolean;
                    siteId: mongoose.Types.ObjectId;
                    siteName: string;
                    siteCode?: string;
                    role?: import("../../models/GuardPayrollRecord").CompensationRoleSnapshot;
                    taxCenter?: string;
                    pensionCenter?: string;
                    compensationAmount: number;
                    otRate: number;
                    normalHours: number;
                    sundayHours: number;
                    otHours: number;
                    totalHours: number;
                    siteEarnings: number;
                } | {
                    isPrimary: boolean;
                    siteId: mongoose.Types.ObjectId;
                    siteName: string;
                    siteCode?: string;
                    role?: import("../../models/GuardPayrollRecord").CompensationRoleSnapshot;
                    taxCenter?: string;
                    pensionCenter?: string;
                    compensationAmount: number;
                    rateMode?: "FORMULA" | "MANUAL";
                    rates?: {
                        basicHourlyRate: number;
                        otRate: number;
                        transportAmount?: number;
                    } | null;
                    transportPercent?: number | null;
                    transportMode?: "CALCULATED" | "FIXED";
                    transportFixedAmount?: number | null;
                    transportMultiplier?: number;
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
                })[];
                normalHours: number;
                sundayHours: number;
                otHours: number;
                totalHours: number;
                standardMonthlyHours: number;
                percentageOfStandard: number;
                hasAttendance: boolean;
                suggestedAmount: null;
            }[];
        };
        partial: {
            scopeSiteId: string | null;
            scopeSiteName: string;
            guardsInScope: number;
            calculated: number;
            skipped: number;
            missing: number;
            partial: boolean;
        };
        skipped: any;
        availableSites: {
            siteId: string;
            siteName: string;
        }[];
    }>;
    private static checkTransactional;
    /** CHECKED → APPROVED. Settles loan/advance balances for the deductions taken. */
    static approve(runId: string, userId: string, auditCtx?: AuditCtx, siteId?: string | null): Promise<{
        run: any;
        records: any[];
        attendance: {
            periodKey: string;
            daysInMonth: number;
            kind: "GUARD";
            rows: {
                employeeId: string;
                source: string;
                sites: ({
                    isPrimary: boolean;
                    siteId: mongoose.Types.ObjectId;
                    siteName: string;
                    siteCode?: string;
                    role?: import("../../models/GuardPayrollRecord").CompensationRoleSnapshot;
                    taxCenter?: string;
                    pensionCenter?: string;
                    compensationAmount: number;
                    otRate: number;
                    normalHours: number;
                    sundayHours: number;
                    otHours: number;
                    totalHours: number;
                    siteEarnings: number;
                } | {
                    isPrimary: boolean;
                    siteId: mongoose.Types.ObjectId;
                    siteName: string;
                    siteCode?: string;
                    role?: import("../../models/GuardPayrollRecord").CompensationRoleSnapshot;
                    taxCenter?: string;
                    pensionCenter?: string;
                    compensationAmount: number;
                    rateMode?: "FORMULA" | "MANUAL";
                    rates?: {
                        basicHourlyRate: number;
                        otRate: number;
                        transportAmount?: number;
                    } | null;
                    transportPercent?: number | null;
                    transportMode?: "CALCULATED" | "FIXED";
                    transportFixedAmount?: number | null;
                    transportMultiplier?: number;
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
                })[];
                normalHours: number;
                sundayHours: number;
                otHours: number;
                totalHours: number;
                standardMonthlyHours: number;
                percentageOfStandard: number;
                hasAttendance: boolean;
                suggestedAmount: null;
            }[];
        };
        partial: {
            scopeSiteId: string | null;
            scopeSiteName: string;
            guardsInScope: number;
            calculated: number;
            skipped: number;
            missing: number;
            partial: boolean;
        };
        skipped: any;
        availableSites: {
            siteId: string;
            siteName: string;
        }[];
    }>;
    private static approveTransactional;
    /**
     * SUBMITTED / CHECKED / APPROVED → RETURNED.
     * If returned after approval, loan settlements are safely rolled back to prevent double deduction.
     */
    static returnForCorrection(runId: string, reason: string, userId: string, auditCtx?: AuditCtx, siteId?: string | null): Promise<{
        run: any;
        records: any[];
        attendance: {
            periodKey: string;
            daysInMonth: number;
            kind: "GUARD";
            rows: {
                employeeId: string;
                source: string;
                sites: ({
                    isPrimary: boolean;
                    siteId: mongoose.Types.ObjectId;
                    siteName: string;
                    siteCode?: string;
                    role?: import("../../models/GuardPayrollRecord").CompensationRoleSnapshot;
                    taxCenter?: string;
                    pensionCenter?: string;
                    compensationAmount: number;
                    otRate: number;
                    normalHours: number;
                    sundayHours: number;
                    otHours: number;
                    totalHours: number;
                    siteEarnings: number;
                } | {
                    isPrimary: boolean;
                    siteId: mongoose.Types.ObjectId;
                    siteName: string;
                    siteCode?: string;
                    role?: import("../../models/GuardPayrollRecord").CompensationRoleSnapshot;
                    taxCenter?: string;
                    pensionCenter?: string;
                    compensationAmount: number;
                    rateMode?: "FORMULA" | "MANUAL";
                    rates?: {
                        basicHourlyRate: number;
                        otRate: number;
                        transportAmount?: number;
                    } | null;
                    transportPercent?: number | null;
                    transportMode?: "CALCULATED" | "FIXED";
                    transportFixedAmount?: number | null;
                    transportMultiplier?: number;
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
                })[];
                normalHours: number;
                sundayHours: number;
                otHours: number;
                totalHours: number;
                standardMonthlyHours: number;
                percentageOfStandard: number;
                hasAttendance: boolean;
                suggestedAmount: null;
            }[];
        };
        partial: {
            scopeSiteId: string | null;
            scopeSiteName: string;
            guardsInScope: number;
            calculated: number;
            skipped: number;
            missing: number;
            partial: boolean;
        };
        skipped: any;
        availableSites: {
            siteId: string;
            siteName: string;
        }[];
    }>;
    private static returnTransactional;
    /**
     * Delete a wrongly made calculation. Only an editable run/site workflow may
     * be deleted. Deleting one site never removes another site's records or workflow.
     */
    static deleteRun(runId: string, userId: string, auditCtx?: AuditCtx, reason?: string, siteId?: string | null): Promise<{
        deleted: boolean;
        periodKey: string;
        status: PayrollRecordStatus;
        records: number;
        siteId: string;
    } | {
        deleted: boolean;
        periodKey: string;
        status: PayrollRecordStatus;
        records: number;
        siteId?: undefined;
    }>;
    private static deleteRunTransactional;
    /** APPROVED → PAID. Final — the run/site is never re-opened after payment. */
    static markPaid(runId: string, paymentRef: string | undefined, userId: string, auditCtx?: AuditCtx, siteId?: string | null): Promise<{
        run: any;
        records: any[];
        attendance: {
            periodKey: string;
            daysInMonth: number;
            kind: "GUARD";
            rows: {
                employeeId: string;
                source: string;
                sites: ({
                    isPrimary: boolean;
                    siteId: mongoose.Types.ObjectId;
                    siteName: string;
                    siteCode?: string;
                    role?: import("../../models/GuardPayrollRecord").CompensationRoleSnapshot;
                    taxCenter?: string;
                    pensionCenter?: string;
                    compensationAmount: number;
                    otRate: number;
                    normalHours: number;
                    sundayHours: number;
                    otHours: number;
                    totalHours: number;
                    siteEarnings: number;
                } | {
                    isPrimary: boolean;
                    siteId: mongoose.Types.ObjectId;
                    siteName: string;
                    siteCode?: string;
                    role?: import("../../models/GuardPayrollRecord").CompensationRoleSnapshot;
                    taxCenter?: string;
                    pensionCenter?: string;
                    compensationAmount: number;
                    rateMode?: "FORMULA" | "MANUAL";
                    rates?: {
                        basicHourlyRate: number;
                        otRate: number;
                        transportAmount?: number;
                    } | null;
                    transportPercent?: number | null;
                    transportMode?: "CALCULATED" | "FIXED";
                    transportFixedAmount?: number | null;
                    transportMultiplier?: number;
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
                })[];
                normalHours: number;
                sundayHours: number;
                otHours: number;
                totalHours: number;
                standardMonthlyHours: number;
                percentageOfStandard: number;
                hasAttendance: boolean;
                suggestedAmount: null;
            }[];
        };
        partial: {
            scopeSiteId: string | null;
            scopeSiteName: string;
            guardsInScope: number;
            calculated: number;
            skipped: number;
            missing: number;
            partial: boolean;
        };
        skipped: any;
        availableSites: {
            siteId: string;
            siteName: string;
        }[];
    }>;
    private static markPaidSiteTransactional;
    /** Banks actually used by this month's guard snapshots (optionally one primary site). */
    static listBanksInUse(periodKey?: string, siteId?: string): Promise<{
        bank: string;
        count: number;
    }[]>;
    /**
     * Resolve the approved site/run scope for an export. A site export requires
     * that site's own workflow to be APPROVED or PAID. A whole-run export of a
     * site-workflow month requires every included site to be APPROVED or PAID.
     */
    private static exportContext;
    /** Export bank disbursement batch CSV for an approved run/site. */
    static exportBankDisbursement(runId: string, bankFilter?: string, siteId?: string): Promise<{
        filename: string;
        csv: string;
    }>;
    /** Statutory income tax schedule export — approved run/site, optional tax center filter. */
    static exportTaxReport(runId: string, taxBranch?: string, siteId?: string): Promise<{
        filename: string;
        csv: string;
    }>;
    /** Statutory pension schedule export — approved run/site, optional pension center filter. */
    static exportPensionReport(runId: string, pensionCenter?: string, siteId?: string): Promise<{
        filename: string;
        csv: string;
    }>;
    /** Formatted Official Payslip Document Data. */
    static getPayslip(recordId: string): Promise<{
        company: {
            name: string;
            address: string;
            department: string;
        };
        period: string;
        status: string;
        employee: {
            id: mongoose.Types.ObjectId;
            code: string;
            fullName: string;
            bankName: string | undefined;
            accountNumber: string | undefined;
            pensionEnrolled: boolean;
        };
        earnings: {
            primarySite: {
                name: string;
                code: string | undefined;
                normalHours: number;
                normalPay: number;
                sundayHours: number;
                sundayPay: number;
                transportPaid: number;
                siteId: mongoose.Types.ObjectId;
                siteName: string;
                siteCode?: string;
                role?: import("../../models/GuardPayrollRecord").CompensationRoleSnapshot;
                taxCenter?: string;
                pensionCenter?: string;
                compensationAmount: number;
                rateMode?: "FORMULA" | "MANUAL";
                rates?: {
                    basicHourlyRate: number;
                    otRate: number;
                    transportAmount?: number;
                } | null;
                transportPercent?: number | null;
                transportMode?: "CALCULATED" | "FIXED";
                transportFixedAmount?: number | null;
                transportMultiplier?: number;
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
                otHours: number;
                otPay: number;
                siteEarnings: number;
            };
            additionalSites: {
                name: string;
                code: string | undefined;
                totalHours: number;
                siteEarnings: number;
                siteId: mongoose.Types.ObjectId;
                siteName: string;
                siteCode?: string;
                role?: import("../../models/GuardPayrollRecord").CompensationRoleSnapshot;
                taxCenter?: string;
                pensionCenter?: string;
                compensationAmount: number;
                otRate: number;
                normalHours: number;
                sundayHours: number;
                otHours: number;
            }[];
            grossEarnings: number;
        };
        deductions: {
            employeePension: number;
            employerPension: number;
            incomeTax: number;
            otherDeductions: {
                deductionId: mongoose.Types.ObjectId;
                type: string;
                label: string;
                amount: number;
            }[];
            totalDeductions: number;
        };
        taxableEarnings: number;
        pensionBase: number;
        paymentRef: string | undefined;
        netPay: number;
        generatedAt: string;
        watermark: string;
    }>;
    private static log;
}
export {};
//# sourceMappingURL=guardPayrollRun.service.d.ts.map