"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.GuardPayrollRunService = void 0;
const mongoose_1 = __importDefault(require("mongoose"));
const node_crypto_1 = require("node:crypto");
const GuardSiteCompensation_1 = require("../../models/GuardSiteCompensation");
const EmployeeDeduction_1 = require("../../models/EmployeeDeduction");
const assignmentTimeline_1 = require("./assignmentTimeline");
const payrollTransaction_1 = require("./payrollTransaction");
const GuardPayrollRun_1 = require("../../models/GuardPayrollRun");
const GuardPayrollRecord_1 = require("../../models/GuardPayrollRecord");
const Employee_1 = require("../../models/Employee");
const Contract_1 = require("../../models/Contract");
const PrimarySiteAssignment_1 = require("../../models/PrimarySiteAssignment");
const User_1 = require("../../models/User");
const monthlyHours_service_1 = require("../hr/guardAttendance/monthlyHours.service");
const guardPayrollConfig_service_1 = require("./guardPayrollConfig.service");
const siteCompensation_service_1 = require("./siteCompensation.service");
const guardPayrollLock_service_1 = require("./guardPayrollLock.service");
const guardPayrollEngine_1 = require("./guardPayrollEngine");
const statutory_service_1 = require("../payrollCommon/statutory.service");
const deductions_service_1 = require("../payrollCommon/deductions.service");
const ApiError_1 = require("../../common/ApiError");
const AuditService_1 = require("../../core/audit/AuditService");
const types_1 = require("../../types");
const EDITABLE_STATUSES = [types_1.PayrollRecordStatus.DRAFT, types_1.PayrollRecordStatus.CALCULATED, types_1.PayrollRecordStatus.RETURNED];
const APPROVED_EXPORT_STATUSES = [types_1.PayrollRecordStatus.APPROVED, types_1.PayrollRecordStatus.PAID];
const ZERO_HOURS = { normalHours: 0, sundayHours: 0, otHours: 0 };
const emptyTotals = () => ({
    guards: 0, grossEarnings: 0, employeePension: 0, employerPension: 0,
    incomeTax: 0, totalDeductions: 0, netPay: 0,
});
const STATUS_RANK = {
    DRAFT: 0,
    RETURNED: 1,
    CALCULATED: 2,
    SUBMITTED: 3,
    CHECKED: 4,
    APPROVED: 5,
    PAYMENT_PROCESSING: 6,
    PAID: 7,
    CANCELLED: 8,
};
const siteIdOf = (value) => {
    if (!value)
        return '';
    const raw = value._id ? value._id : value;
    return String(raw);
};
const workflowTotals = (records) => ({
    guards: records.length,
    grossEarnings: (0, guardPayrollEngine_1.round2)(records.reduce((s, r) => s + (r.grossEarnings || 0), 0)),
    employeePension: (0, guardPayrollEngine_1.round2)(records.reduce((s, r) => s + (r.employeePension || 0), 0)),
    employerPension: (0, guardPayrollEngine_1.round2)(records.reduce((s, r) => s + (r.employerPension || 0), 0)),
    incomeTax: (0, guardPayrollEngine_1.round2)(records.reduce((s, r) => s + (r.incomeTax || 0), 0)),
    totalDeductions: (0, guardPayrollEngine_1.round2)(records.reduce((s, r) => s + (r.totalDeductions || 0), 0)),
    netPay: (0, guardPayrollEngine_1.round2)(records.reduce((s, r) => s + (r.netPay || 0), 0)),
});
function monthWindow(periodKey) {
    if (!/^\d{4}-\d{2}$/.test(periodKey))
        throw ApiError_1.ApiError.badRequest('periodKey must be in YYYY-MM format');
    const [year, month] = periodKey.split('-').map(Number);
    if (month < 1 || month > 12)
        throw ApiError_1.ApiError.badRequest('periodKey month must be between 01 and 12');
    if (year < 2000 || year > 2100)
        throw ApiError_1.ApiError.badRequest('periodKey year must be a realistic payroll year (2000–2100)');
    return {
        year,
        month,
        start: new Date(Date.UTC(year, month - 1, 1)),
        end: new Date(Date.UTC(year, month, 0, 23, 59, 59, 999)),
    };
}
/**
 * GUARD PAYROLL RUN SERVICE — high-performance, batch-calculated orchestrator.
 */
class GuardPayrollRunService {
    // ───────────────────────────────────────────────────────────────────
    // Calculation
    // ───────────────────────────────────────────────────────────────────
    /**
     * Create or recalculate the run for a month using batch queries and bulk insert.
     */
    static async calculate(periodKey, userId, auditCtx, opts) {
        return (0, payrollTransaction_1.payrollTransaction)(() => this.calculateTransactional(periodKey, userId, auditCtx, opts));
    }
    static async calculateTransactional(periodKey, userId, auditCtx, opts) {
        const { year, month, start, end } = monthWindow(periodKey);
        // Scope is resolved before touching the run so a single-site calculation can
        // use its own workflow without changing any other site's status or records.
        const requestedScope = (opts?.siteIds?.length ? opts.siteIds : opts?.siteId && opts.siteId !== 'ALL' ? [opts.siteId] : [])
            .map((s) => String(s).trim())
            .filter((s) => s && s !== 'ALL');
        const scopeSiteIds = new Set();
        for (const raw of requestedScope) {
            if (!mongoose_1.default.Types.ObjectId.isValid(raw))
                throw ApiError_1.ApiError.badRequest(`Invalid siteId scope: "${raw}"`);
            scopeSiteIds.add(raw);
        }
        const scopeSiteId = scopeSiteIds.size === 1 ? new mongoose_1.default.Types.ObjectId([...scopeSiteIds][0]) : null;
        const scopedSiteId = scopeSiteId ? scopeSiteId.toString() : null;
        const mode = opts?.mode === 'remaining' ? 'remaining' : 'full';
        if (scopedSiteId) {
            const siteExists = await Employee_1.Employee.db.model('Site').exists({ _id: scopeSiteId });
            if (!siteExists)
                throw ApiError_1.ApiError.notFound('Selected site not found');
        }
        let run = await GuardPayrollRun_1.GuardPayrollRun.findOne({ periodKey });
        if (!run) {
            // Concurrent calculations race on the unique periodKey index: the loser
            // gets a duplicate-key error instead of the wrong message. Re-find and
            // continue with the winner's run when it is still editable.
            try {
                run = await GuardPayrollRun_1.GuardPayrollRun.create({ periodKey, status: types_1.PayrollRecordStatus.DRAFT });
            }
            catch (err) {
                if (err?.code === 11000) {
                    run = await GuardPayrollRun_1.GuardPayrollRun.findOne({ periodKey });
                    if (!run)
                        throw err;
                }
                else {
                    throw err;
                }
            }
        }
        let workflow;
        if (scopedSiteId) {
            if (run.siteWorkflows.length === 0) {
                if (!EDITABLE_STATUSES.includes(run.status)) {
                    throw ApiError_1.ApiError.conflict(`Payroll for ${periodKey} is ${run.status}. RETURN it for correction before recalculating a site.`);
                }
                // Convert an editable whole-period run once, copying each site's existing
                // snapshot totals/status. Old fingerprints force a recalc before submit.
                await this.initializeSiteWorkflows(run);
            }
            workflow = run.siteWorkflows.find((w) => siteIdOf(w.siteId) === scopedSiteId);
            if (workflow && !EDITABLE_STATUSES.includes(workflow.status)) {
                throw ApiError_1.ApiError.conflict(`Payroll for this site in ${periodKey} is ${workflow.status}. RETURN it for correction before recalculating.`);
            }
            if (!workflow) {
                const siteDoc = await Employee_1.Employee.db.model('Site').findById(scopeSiteId).select('siteName').lean();
                run.siteWorkflows.push({
                    siteId: scopeSiteId,
                    siteName: siteDoc?.siteName || '',
                    status: types_1.PayrollRecordStatus.DRAFT,
                    problems: [],
                    returnHistory: [],
                    totals: emptyTotals(),
                });
                workflow = run.siteWorkflows[run.siteWorkflows.length - 1];
            }
        }
        else {
            if (run.siteWorkflows.length > 0) {
                throw ApiError_1.ApiError.conflict('This payroll month uses separate site workflows. Select one site to calculate or recalculate.');
            }
            if (!EDITABLE_STATUSES.includes(run.status)) {
                throw ApiError_1.ApiError.conflict(`Payroll for ${periodKey} is ${run.status}. RETURN it for correction before recalculating.`);
            }
        }
        const wasReturned = scopedSiteId ? workflow.status === types_1.PayrollRecordStatus.RETURNED : run.status === types_1.PayrollRecordStatus.RETURNED;
        const inputFingerprint = scopedSiteId
            ? await this.inputFingerprint(periodKey, [scopedSiteId])
            : await this.inputFingerprint(periodKey);
        const config = await guardPayrollConfig_service_1.GuardPayrollConfigService.getNumbers();
        const [pensionRule, taxTable] = await Promise.all([
            statutory_service_1.StatutoryService.getPensionRuleForPeriod(start),
            statutory_service_1.StatutoryService.getTaxTableForPeriod(start),
        ]);
        const taxBrackets = taxTable?.brackets?.length ? taxTable.brackets : [];
        if (!taxBrackets.length)
            throw ApiError_1.ApiError.badRequest('Configure the Guard income tax table for this period before calculating payroll.');
        // Run-level blocker: the pension rule applies to every enrolled guard, so a
        // missing rule would corrupt every payslip — never produce one.
        if (!pensionRule)
            throw ApiError_1.ApiError.badRequest('Configure an effective Guard pension rule for this period before calculating payroll.');
        const guards = await Employee_1.Employee.find({
            category: types_1.EmployeeCategory.GUARD,
            status: { $in: [types_1.EmployeeStatus.ACTIVE, types_1.EmployeeStatus.CONTRACTED] },
        }).sort({ employeeCode: 1 });
        const hoursFeed = await monthlyHours_service_1.GuardMonthlyHoursService.getPayrollHours(year, month);
        const hoursByGuard = new Map(hoursFeed.guards.map((g) => [g.guardId, g]));
        const guardIds = guards.map((g) => g._id);
        // Batch fetch assignments, contracts, compensations, and deductions in parallel
        const [assignments, contracts, deductionsMap] = await Promise.all([
            PrimarySiteAssignment_1.PrimarySiteAssignment.find({
                guardId: { $in: guardIds },
                effectiveFrom: { $lte: end },
                $or: [{ effectiveTo: null }, { effectiveTo: { $exists: false } }, { effectiveTo: { $gte: start } }],
            }).populate('siteId', 'siteName siteCode status'),
            Contract_1.Contract.find({
                employeeId: { $in: guardIds },
                status: 'ACTIVE',
                contractStartDate: { $lte: end },
                $or: [{ contractEndDate: null }, { contractEndDate: { $exists: false } }, { contractEndDate: { $gte: start } }],
            }).sort({ contractStartDate: -1 }),
            deductions_service_1.DeductionsService.listForPeriodBatch(guardIds, periodKey),
        ]);
        const assignmentsByGuard = new Map();
        for (const a of assignments) {
            const key = a.guardId.toString();
            if (!assignmentsByGuard.has(key))
                assignmentsByGuard.set(key, []);
            assignmentsByGuard.get(key).push(a);
        }
        const contractsByGuard = new Map();
        for (const c of contracts) {
            const key = c.employeeId.toString();
            if (!contractsByGuard.has(key))
                contractsByGuard.set(key, c);
        }
        // ── Scope resolution ─────────────────────────────────────────────
        // The run's scope is a primary site: only guards whose effective primary
        // site in the period is that site belong to the workflow when scoped.
        /** Guards in the active scope, keyed by id, with their resolved primary. */
        const scopePrimary = new Map();
        let scopedGuards;
        if (scopeSiteIds.size) {
            for (const guard of guards) {
                const guardAssignments = assignmentsByGuard.get(guard._id.toString()) || [];
                const resolution = (0, assignmentTimeline_1.resolveMonthlyPrimary)(guardAssignments, start, end);
                const primarySite = resolution.assignment?.siteId;
                const pid = primarySite ? (primarySite._id || primarySite).toString() : null;
                if (pid && scopeSiteIds.has(pid))
                    scopePrimary.set(guard._id.toString(), resolution.assignment);
            }
            scopedGuards = guards.filter((g) => scopePrimary.has(g._id.toString()));
        }
        else {
            scopedGuards = guards;
        }
        // Existing records: 'remaining' mode must never touch or duplicate them.
        const existingRecords = await GuardPayrollRecord_1.GuardPayrollRecord.find({ runId: run._id }).select('employeeId').lean();
        const existingIds = new Set(existingRecords.map((r) => String(r.employeeId)));
        const relevantSiteIds = new Set();
        for (const a of assignments) {
            if (a.siteId?._id)
                relevantSiteIds.add(a.siteId._id.toString());
        }
        for (const g of hoursFeed.guards) {
            for (const s of g.sites)
                relevantSiteIds.add(s.siteId);
        }
        const [compensations, siteMetaDocs] = await Promise.all([
            siteCompensation_service_1.SiteCompensationService.getForSites(Array.from(relevantSiteIds), start, end),
            Employee_1.Employee.db.model('Site').find({ _id: { $in: Array.from(relevantSiteIds) } }).select('siteName siteCode status taxCenter pensionSite').lean(),
        ]);
        const siteMeta = new Map(siteMetaDocs.map((s) => [s._id.toString(), s]));
        const problems = [];
        const guardWarnings = [];
        const recordDocs = [];
        for (const guard of scopedGuards) {
            const guardKey = guard._id.toString();
            // Incremental re-run: never touch or duplicate an existing record.
            if (mode === 'remaining' && existingIds.has(guardKey))
                continue;
            const guardName = [guard.firstName, guard.middleName, guard.lastName].filter(Boolean).join(' ');
            const guardAssignments = assignmentsByGuard.get(guardKey) || [];
            if (guardAssignments.length === 0) {
                problems.push({
                    employeeId: guard._id,
                    employeeCode: guard.employeeCode,
                    guardName,
                    code: 'NO_PRIMARY_SITE',
                    message: 'No primary site assignment active for this period',
                });
                continue;
            }
            const resolution = (0, assignmentTimeline_1.resolveMonthlyPrimary)(guardAssignments, start, end);
            if (!resolution.assignment) {
                problems.push({ employeeId: guard._id, employeeCode: guard.employeeCode, guardName,
                    code: resolution.code, message: resolution.message });
                continue;
            }
            const primaryAssignment = resolution.assignment;
            const additionalAssignments = guardAssignments.filter((a) => !a.isPrimary);
            const primarySite = primaryAssignment.siteId;
            const primarySiteId = (primarySite?._id || primarySite).toString();
            // The agreed amount is priced per (site, POST). The assignment picks the
            // post; the guard's gender picks which of the two guard tiers pays.
            const primaryTier = siteCompensation_service_1.SiteCompensationService.pickTier(primaryAssignment.role, guard.gender, compensations, primarySiteId);
            if (!primaryTier.compensation || !primaryTier.role) {
                problems.push({
                    employeeId: guard._id,
                    employeeCode: guard.employeeCode,
                    guardName,
                    code: 'NO_SITE_COMPENSATION',
                    message: `No rate is configured for primary site "${primarySite?.siteName || primarySiteId}" as ${(0, siteCompensation_service_1.normalizePost)(primaryAssignment.role) === 'GUARD' ? 'guard' : (0, siteCompensation_service_1.normalizePost)(primaryAssignment.role).replace('_', ' ').toLowerCase()}. Configure the ${(0, siteCompensation_service_1.tierLabel)((0, siteCompensation_service_1.normalizePost)(primaryAssignment.role) === 'GUARD' ? (guard.gender === 'FEMALE' ? 'GUARD_FEMALE' : 'GUARD_MALE') : (0, siteCompensation_service_1.normalizePost)(primaryAssignment.role))}.`,
                });
                continue;
            }
            const primaryRole = primaryTier.role;
            const primaryCompensation = primaryTier.compensation;
            const guardHours = hoursByGuard.get(guardKey);
            const hoursBySiteId = new Map(guardHours?.sites.map((s) => [s.siteId, s]) || []);
            const missingAttendance = guardAssignments.filter((a) => !hoursBySiteId.has((a.siteId?._id || a.siteId).toString()));
            if (missingAttendance.length) {
                problems.push({ employeeId: guard._id, employeeCode: guard.employeeCode, guardName,
                    code: 'MISSING_ATTENDANCE', message: `Missing attendance for ${missingAttendance.map(a => a.siteId?.siteName || a.siteId).join(', ')} in ${periodKey}. Enter monthly hours or daily attendance before calculating.` });
                continue;
            }
            const hoursForSite = (siteId) => {
                const found = hoursBySiteId.get(siteId);
                if (!found)
                    return ZERO_HOURS;
                return {
                    normalHours: found.normalHours || 0,
                    sundayHours: found.sundayHours || 0,
                    otHours: found.otHours || 0,
                };
            };
            const additionalSiteIds = new Set(additionalAssignments.map((a) => (a.siteId?._id || a.siteId).toString()));
            const additionalPostBySite = new Map(additionalAssignments.map((a) => [(a.siteId?._id || a.siteId).toString(), a.role]));
            const additionalRoleBySite = new Map();
            const additionalSites = [];
            const warnings2 = [];
            let missingCompForAdditional = false;
            // Sources for billable additional sites: hours actually worked at any
            // non-primary site, PLUS current secondary assignments (even with 0 h).
            const secondaryEntries = [
                ...(guardHours?.sites || []).filter((s) => s.siteId !== primarySiteId),
                ...additionalAssignments.map((a) => ({
                    siteId: (a.siteId?._id || a.siteId).toString(),
                    normalHours: 0,
                    sundayHours: 0,
                    otHours: 0,
                })),
            ];
            const seenSecondary = new Set();
            for (const siteEntry of secondaryEntries) {
                if (seenSecondary.has(siteEntry.siteId))
                    continue;
                seenSecondary.add(siteEntry.siteId);
                const entryHours = hoursBySiteId.get(siteEntry.siteId);
                const hours = {
                    normalHours: entryHours?.normalHours || 0,
                    sundayHours: entryHours?.sundayHours || 0,
                    otHours: entryHours?.otHours || 0,
                };
                if (hours.normalHours + hours.sundayHours + hours.otHours === 0)
                    continue;
                // Hours-only sites carry no assignment row, so they fall back to the guard post.
                const entryTier = siteCompensation_service_1.SiteCompensationService.pickTier(additionalPostBySite.get(siteEntry.siteId) || 'GUARD', guard.gender, compensations, siteEntry.siteId);
                if (!entryTier.compensation || !entryTier.role) {
                    // Warn but keep the guard: they still have a primary-site record to
                    // pay. Previously this dropped the ENTIRE record and, since submit
                    // blocks on any problem, left the whole run stuck with no way to see
                    // the guard's pay at all.
                    missingCompForAdditional = true;
                    warnings2.push({
                        employeeId: guard._id,
                        employeeCode: guard.employeeCode,
                        guardName,
                        code: 'NO_ADDITIONAL_SITE_COMPENSATION',
                        message: `No rate for additional site "${siteMeta.get(siteEntry.siteId)?.siteName || siteEntry.siteId}" — hours at this site are NOT paid. Configure the rate, then recalculate.`,
                    });
                    continue;
                }
                const comp = entryTier.compensation;
                const entryRole = entryTier.role;
                additionalRoleBySite.set(siteEntry.siteId, entryRole);
                if (entryTier.warning)
                    warnings2.push({
                        employeeId: guard._id,
                        employeeCode: guard.employeeCode,
                        guardName,
                        code: 'SITE_RATE_FALLBACK',
                        message: `Additional site "${siteMeta.get(siteEntry.siteId)?.siteName || siteEntry.siteId}": ${entryTier.warning}`,
                    });
                additionalSites.push({
                    siteId: siteEntry.siteId,
                    role: entryRole,
                    compensationAmount: comp.compensationAmount,
                    formula: comp.formula,
                    rateMode: (0, siteCompensation_service_1.normalizeRateMode)(comp.rateMode),
                    rates: comp.rates ?? null,
                    hours,
                });
            }
            guardWarnings.push(...warnings2);
            if (missingCompForAdditional)
                continue;
            if (primaryTier.warning)
                warnings2.push({
                    employeeId: guard._id,
                    employeeCode: guard.employeeCode,
                    guardName,
                    code: 'SITE_RATE_FALLBACK',
                    message: `Primary site: ${primaryTier.warning}`,
                });
            // A missing or incomplete contract no longer blocks pay. The guard is
            // calculated without pension, and the run shows a warning so the missing
            // contract and the lost pension can be fixed and the run recalculated.
            const contract = contractsByGuard.get(guardKey);
            if (!contract || typeof contract.pensionEnrolled !== 'boolean' || (contract.pensionEnrolled && !pensionRule)) {
                guardWarnings.push({ employeeId: guard._id, employeeCode: guard.employeeCode, guardName,
                    code: 'MISSING_PENSION_ENROLLMENT', level: 'WARNING',
                    message: 'No effective contract with pension enrollment for this period — the guard is paid with PENSION NOT APPLIED. Add or correct the contract, then recalculate to add pension.' });
            }
            const warnings = [];
            if (!contract) {
                warnings.push('No active contract found for this period — pension was not applied.');
            }
            if (!pensionRule)
                warnings.push('No pension rule is configured for this period — pension was not applied.');
            if (!taxBrackets.length)
                warnings.push('No income tax table is configured for this period — income tax was not applied.');
            // O(1) in-memory lookup from pre-fetched batch map
            const deductions = deductionsMap.get(guardKey) || [];
            const result = (0, guardPayrollEngine_1.computeGuardPayroll)({
                primary: {
                    siteId: primarySiteId,
                    compensationAmount: primaryCompensation.compensationAmount,
                    formula: primaryCompensation.formula,
                    // MANUAL: the entered prices price the hours; the amount is a reference.
                    rateMode: (0, siteCompensation_service_1.normalizeRateMode)(primaryCompensation.rateMode),
                    rates: primaryCompensation.rates ?? null,
                    // The site's transport choice: calculated per normal hour, or fixed per month.
                    transportMode: (0, siteCompensation_service_1.normalizeTransportMode)(primaryCompensation.transportMode),
                    transportFixedAmount: primaryCompensation.transportFixedAmount ?? null,
                    hours: hoursForSite(primarySiteId),
                },
                additionalSites,
                config,
                pensionEnrolled: contract?.pensionEnrolled ?? false,
                pension: pensionRule
                    ? {
                        employeePercent: pensionRule.employeePercent,
                        employerPercent: pensionRule.employerPercent,
                        minPensionableSalary: pensionRule.minPensionableSalary,
                        maxPensionableSalary: pensionRule.maxPensionableSalary,
                    }
                    : null,
                taxBrackets,
                deductions,
            });
            recordDocs.push({
                runId: run._id,
                periodKey,
                employeeId: guard._id,
                snapshot: {
                    employeeCode: guard.employeeCode,
                    fullName: guardName,
                    bankName: guard.bankName,
                    accountNumber: guard.accountNumber,
                    pensionEnrolled: contract?.pensionEnrolled ?? false,
                    contractType: contract?.contractType,
                    contractWage: contract?.wage,
                },
                primarySite: {
                    siteId: primarySiteId,
                    siteName: primarySite?.siteName || '',
                    role: primaryRole,
                    siteCode: primarySite?.siteCode,
                    taxCenter: siteMeta.get(primarySiteId)?.taxCenter || '',
                    pensionCenter: siteMeta.get(primarySiteId)?.pensionSite || '',
                    ...result.primary,
                    standardMonthlyHours: result.primary.standardMonthlyHours ?? config.standardMonthlyHours,
                    sundayStructuralHours: result.primary.sundayStructuralHours ?? config.sundayStructuralHours,
                    basicHourlyDivisor: result.primary.basicHourlyDivisor ?? config.basicHourlyDivisor,
                },
                additionalSites: result.additionalSites.map((site) => ({
                    siteId: site.siteId,
                    siteName: siteMeta.get(site.siteId)?.siteName || '',
                    siteCode: siteMeta.get(site.siteId)?.siteCode,
                    role: (additionalRoleBySite.get(site.siteId) || GuardSiteCompensation_1.DEFAULT_COMPENSATION_ROLE),
                    compensationAmount: site.compensationAmount,
                    otRate: site.otRate,
                    normalHours: site.normalHours,
                    sundayHours: site.sundayHours,
                    otHours: site.otHours,
                    totalHours: site.totalHours,
                    siteEarnings: site.siteEarnings,
                })),
                grossEarnings: result.grossEarnings,
                pensionBase: result.pensionBase,
                taxableEarnings: result.taxableEarnings,
                employeePension: result.employeePension,
                employerPension: result.employerPension,
                incomeTax: result.incomeTax,
                deductions: result.deductions.map((d) => ({ ...d, deductionId: d.deductionId })),
                totalDeductions: result.totalDeductions,
                netPay: result.netPay,
                warnings,
            });
        }
        // Atomically wipe previous calculation (only within the scope) and insert
        // all calculated records in bulk. 'remaining' never deletes: it only adds.
        if (mode === 'full') {
            await GuardPayrollRecord_1.GuardPayrollRecord.deleteMany(scopeSiteIds.size ? { runId: run._id, employeeId: { $in: scopedGuards.map((g) => g._id) } } : { runId: run._id });
        }
        const records = recordDocs.length > 0 ? await GuardPayrollRecord_1.GuardPayrollRecord.insertMany(recordDocs, { ordered: false }) : [];
        // Merge problems: per-scope results replace prior problems for scoped
        // guards; other sites' previously recorded problems are preserved.
        const scopedIds = new Set(scopedGuards.map((g) => String(g._id)));
        const preservedProblems = run.problems.filter((p) => !scopedIds.has(String(p.employeeId)));
        // Totals always reflect the whole monthly run (all records, not just this pass).
        const allRecords = await GuardPayrollRecord_1.GuardPayrollRecord.find({ runId: run._id })
            .select('primarySite.siteId grossEarnings employeePension employerPension incomeTax totalDeductions netPay')
            .lean();
        const totals = workflowTotals(allRecords);
        const siteProblems = [...problems, ...guardWarnings.map((w) => ({ ...w, level: 'WARNING' }))];
        // Final guard right before the records/totals are committed: a run or site
        // workflow that became non-editable while this long calculation ran must not
        // be overwritten.
        const freshStatus = await GuardPayrollRun_1.GuardPayrollRun.findById(run._id).select('status siteWorkflows').lean();
        if (scopedSiteId) {
            const freshWorkflow = freshStatus?.siteWorkflows?.find((w) => siteIdOf(w.siteId) === scopedSiteId);
            if (freshWorkflow && !EDITABLE_STATUSES.includes(freshWorkflow.status)) {
                throw ApiError_1.ApiError.conflict(`Payroll for this site in ${periodKey} moved to ${freshWorkflow.status} during calculation; recalculating was aborted. RETURN it for correction first.`);
            }
            if (!freshWorkflow && freshStatus && !(freshStatus.siteWorkflows?.length) && !EDITABLE_STATUSES.includes(freshStatus.status)) {
                throw ApiError_1.ApiError.conflict(`Payroll for ${periodKey} moved to ${freshStatus.status} during calculation; recalculating was aborted. RETURN it for correction first.`);
            }
        }
        else if (freshStatus && !EDITABLE_STATUSES.includes(freshStatus.status)) {
            throw ApiError_1.ApiError.conflict(`Payroll for ${periodKey} moved to ${freshStatus.status} during calculation; recalculating was aborted. RETURN it for correction first.`);
        }
        const scopeNames = scopeSiteIds.size
            ? (await Employee_1.Employee.db.model('Site').find({ _id: { $in: [...scopeSiteIds] } }).select('siteName').lean())
                .map((s) => s.siteName)
                .sort()
            : [];
        if (scopedSiteId && workflow) {
            const siteRecords = allRecords.filter((r) => siteIdOf(r.primarySite?.siteId) === scopedSiteId);
            workflow.siteName = scopeNames.join(', ') || workflow.siteName || '';
            workflow.status = types_1.PayrollRecordStatus.CALCULATED;
            workflow.calculatedBy = userId;
            workflow.calculatedAt = new Date();
            workflow.inputFingerprint = inputFingerprint;
            workflow.problems = siteProblems;
            workflow.totals = workflowTotals(siteRecords);
            run.problems = [...preservedProblems, ...siteProblems];
            run.status = this.summarizeSiteStatus(run.siteWorkflows);
            run.scopeSiteId = scopeSiteId;
            run.scopeSiteIds = [scopeSiteId];
            run.scopeSiteName = scopeNames.join(', ');
            run.markModified('siteWorkflows');
        }
        else {
            run.status = types_1.PayrollRecordStatus.CALCULATED;
            run.calculatedBy = userId;
            run.calculatedAt = new Date();
            run.inputFingerprint = inputFingerprint;
            // Merge the per-guard warnings collected during the loop so they are
            // visible on the run (not swallowed).
            run.problems = [...preservedProblems, ...siteProblems];
            run.scopeSiteId = scopeSiteId;
            run.scopeSiteIds = [...scopeSiteIds].map((id) => new mongoose_1.default.Types.ObjectId(id));
            run.scopeSiteName = scopeNames.join(', ');
        }
        run.lastCalcMode = mode;
        run.totals = totals;
        await run.save();
        await AuditService_1.AuditService.log({
            userId,
            action: wasReturned ? 'GUARD_PAYROLL_RECALCULATE' : 'GUARD_PAYROLL_CALCULATE',
            entity: 'GuardPayrollRun',
            entityId: run._id.toString(),
            newValues: { periodKey, status: workflow?.status || run.status, guards: totals.guards, netPay: totals.netPay, problems: siteProblems.length, scope: scopeNames.join(', ') || 'ALL', mode, ...(scopedSiteId ? { siteId: scopedSiteId, siteNetPay: workflow?.totals.netPay } : {}) },
            ipAddress: auditCtx?.ip,
            userAgent: auditCtx?.ua,
        });
        return this.getRun(run._id.toString(), scopedSiteId || undefined);
    }
    /** One status for the monthly run container while each site keeps its own workflow status. */
    static summarizeSiteStatus(workflows) {
        if (!workflows.length)
            return types_1.PayrollRecordStatus.DRAFT;
        return workflows.reduce((best, wf) => {
            const rank = STATUS_RANK[wf.status] ?? 0;
            const bestRank = STATUS_RANK[best] ?? 0;
            return rank > bestRank ? wf.status : best;
        }, workflows[0].status);
    }
    /** Convert a legacy editable whole-period run into per-site workflows, without touching records. */
    static async initializeSiteWorkflows(run) {
        const records = await GuardPayrollRecord_1.GuardPayrollRecord.find({ runId: run._id })
            .select('employeeId primarySite.siteId primarySite.siteName snapshot.employeeCode grossEarnings employeePension employerPension incomeTax totalDeductions netPay')
            .lean();
        const bySite = new Map();
        for (const rec of records) {
            const rawId = rec.primarySite?.siteId;
            const key = siteIdOf(rawId);
            if (!key || !mongoose_1.default.Types.ObjectId.isValid(key))
                continue;
            if (!bySite.has(key)) {
                bySite.set(key, {
                    siteId: new mongoose_1.default.Types.ObjectId(key),
                    siteName: rec.primarySite?.siteName || '',
                    records: [],
                    employeeIds: new Set(),
                });
            }
            const group = bySite.get(key);
            group.records.push(rec);
            if (rec.employeeId)
                group.employeeIds.add(String(rec.employeeId));
        }
        const problems = run.problems || [];
        run.siteWorkflows = Array.from(bySite.values()).map((group) => ({
            siteId: group.siteId,
            siteName: group.siteName,
            status: run.status,
            calculatedBy: run.calculatedBy,
            calculatedAt: run.calculatedAt,
            inputFingerprint: run.inputFingerprint,
            submittedBy: run.submittedBy,
            submittedAt: run.submittedAt,
            checkedBy: run.checkedBy,
            checkedAt: run.checkedAt,
            approvedBy: run.approvedBy,
            approvedAt: run.approvedAt,
            paidBy: run.paidBy,
            paidAt: run.paidAt,
            paymentRef: run.paymentRef,
            problems: problems.filter((p) => group.employeeIds.has(String(p.employeeId))),
            returnHistory: (run.returnHistory || []).map((h) => ({ ...h })),
            totals: workflowTotals(group.records),
        }));
        run.markModified('siteWorkflows');
    }
    /** Find one site workflow, converting an editable legacy run if necessary. */
    static async resolveSiteWorkflow(run, siteId, action) {
        if (!siteId || !mongoose_1.default.Types.ObjectId.isValid(siteId)) {
            throw ApiError_1.ApiError.badRequest(`Select a valid site before you ${action}.`);
        }
        if (run.siteWorkflows.length === 0) {
            if (!EDITABLE_STATUSES.includes(run.status)) {
                throw ApiError_1.ApiError.conflict(`Cannot ${action}: payroll for ${run.periodKey} is ${run.status}. Select a site from an editable run first.`);
            }
            await this.initializeSiteWorkflows(run);
        }
        const workflow = run.siteWorkflows.find((w) => siteIdOf(w.siteId) === String(siteId));
        if (!workflow) {
            throw ApiError_1.ApiError.badRequest(`No payroll calculation exists for the selected site in ${run.periodKey}. Calculate this site first.`);
        }
        return workflow;
    }
    /** Stable digest of authoritative inputs; an editable calculation may become stale. */
    static async inputFingerprint(periodKey, siteIds) {
        const { year, month, start, end } = monthWindow(periodKey);
        const allGuards = await Employee_1.Employee.find({ category: types_1.EmployeeCategory.GUARD, status: { $in: [types_1.EmployeeStatus.ACTIVE, types_1.EmployeeStatus.CONTRACTED] } })
            .select('employeeCode firstName middleName lastName bankName accountNumber status').sort({ _id: 1 }).lean();
        const scope = (siteIds || []).map(String).filter((id) => mongoose_1.default.Types.ObjectId.isValid(id));
        const scoped = scope.length > 0;
        // Resolve primary-site scope first so changes to another site's guards do
        // not make this site's calculation appear stale.
        const allAssignments = scoped
            ? await PrimarySiteAssignment_1.PrimarySiteAssignment.find({
                guardId: { $in: allGuards.map((g) => g._id) },
                effectiveFrom: { $lte: end },
                $or: [{ effectiveTo: null }, { effectiveTo: { $exists: false } }, { effectiveTo: { $gte: start } }],
            }).select('guardId siteId role isPrimary effectiveFrom effectiveTo').sort({ _id: 1 }).lean()
            : [];
        const scopeSet = new Set(scope);
        const assignmentsByGuard = new Map();
        for (const a of allAssignments) {
            const key = String(a.guardId);
            if (!assignmentsByGuard.has(key))
                assignmentsByGuard.set(key, []);
            assignmentsByGuard.get(key).push(a);
        }
        const guards = scoped
            ? allGuards.filter((g) => {
                const resolution = (0, assignmentTimeline_1.resolveMonthlyPrimary)(assignmentsByGuard.get(String(g._id)) || [], start, end);
                const primaryId = resolution.assignment ? siteIdOf(resolution.assignment.siteId) : '';
                return !!primaryId && scopeSet.has(primaryId);
            })
            : allGuards;
        const ids = guards.map((g) => g._id);
        const [hours, assignments, contracts, allRates, deductions, config, tax, pension] = await Promise.all([
            monthlyHours_service_1.GuardMonthlyHoursService.getPayrollHours(year, month),
            PrimarySiteAssignment_1.PrimarySiteAssignment.find({ guardId: { $in: ids }, effectiveFrom: { $lte: end }, $or: [{ effectiveTo: null }, { effectiveTo: { $exists: false } }, { effectiveTo: { $gte: start } }] }).select('guardId siteId role isPrimary effectiveFrom effectiveTo').sort({ _id: 1 }).lean(),
            Contract_1.Contract.find({ employeeId: { $in: ids }, status: 'ACTIVE', contractStartDate: { $lte: end }, $or: [{ contractEndDate: null }, { contractEndDate: { $exists: false } }, { contractEndDate: { $gte: start } }] }).select('employeeId contractStartDate contractEndDate pensionEnrolled contractType wage').sort({ _id: 1 }).lean(),
            GuardSiteCompensation_1.GuardSiteCompensation.find({ effectiveFrom: { $lte: end }, $or: [{ effectiveTo: null }, { effectiveTo: { $exists: false } }, { effectiveTo: { $gte: start } }] }).select('siteId role compensationAmount formula rateMode rates transportMode transportFixedAmount effectiveFrom effectiveTo').sort({ _id: 1 }).lean(),
            EmployeeDeduction_1.EmployeeDeduction.find({ employeeId: { $in: ids }, status: 'ACTIVE' }).sort({ _id: 1 }).lean(),
            guardPayrollConfig_service_1.GuardPayrollConfigService.getNumbers(), statutory_service_1.StatutoryService.getTaxTableForPeriod(start), statutory_service_1.StatutoryService.getPensionRuleForPeriod(start),
        ]);
        const scopedGuardIds = new Set(guards.map((g) => String(g._id)));
        let rates = allRates;
        if (scoped) {
            const relevantSites = new Set();
            for (const a of assignments)
                relevantSites.add(siteIdOf(a.siteId));
            for (const g of hours.guards) {
                if (!scopedGuardIds.has(String(g.guardId)))
                    continue;
                for (const s of g.sites)
                    relevantSites.add(String(s.siteId));
            }
            rates = rates.filter((r) => relevantSites.has(siteIdOf(r.siteId)));
        }
        const scopedHours = scoped ? hours.guards.filter((g) => scopedGuardIds.has(String(g.guardId))) : hours.guards;
        const canonicalHours = scopedHours.sort((a, b) => a.guardId.localeCompare(b.guardId)).map(g => ({ guardId: g.guardId, sites: g.sites.sort((a, b) => a.siteId.localeCompare(b.siteId)) }));
        return (0, node_crypto_1.createHash)('sha256').update(JSON.stringify({ guards, hours: canonicalHours, assignments, contracts, rates, deductions, config, tax: tax?.toObject(), pension: pension?.toObject() })).digest('hex');
    }
    /** Read-only period preflight, using the same canonical site-hours and effective rates as calculation. */
    static async readiness(periodKey, options = {}) {
        const { year, month, start, end } = monthWindow(periodKey);
        const scopeIds = (options.siteIds || []).map((id) => String(id)).filter((id) => mongoose_1.default.Types.ObjectId.isValid(id));
        const scoped = scopeIds.length > 0;
        const scopeSet = new Set(scopeIds);
        const allGuards = await Employee_1.Employee.find({ category: types_1.EmployeeCategory.GUARD, status: { $in: [types_1.EmployeeStatus.ACTIVE, types_1.EmployeeStatus.CONTRACTED] } }).sort({ employeeCode: 1 });
        const ids = allGuards.map(g => g._id);
        const [assignments, contracts, feed, tax, pension, lock] = await Promise.all([
            PrimarySiteAssignment_1.PrimarySiteAssignment.find({ guardId: { $in: ids }, effectiveFrom: { $lte: end }, $or: [{ effectiveTo: null }, { effectiveTo: { $gte: start } }] }).populate('siteId', 'siteName siteCode'),
            Contract_1.Contract.find({ employeeId: { $in: ids }, status: 'ACTIVE', contractStartDate: { $lte: end }, $or: [{ contractEndDate: null }, { contractEndDate: { $gte: start } }] }).sort({ contractStartDate: -1 }),
            monthlyHours_service_1.GuardMonthlyHoursService.getPayrollHours(year, month), statutory_service_1.StatutoryService.getTaxTableForPeriod(start), statutory_service_1.StatutoryService.getPensionRuleForPeriod(start), guardPayrollLock_service_1.GuardPayrollLockService.getLockInfo(periodKey, scopeIds.length === 1 ? scopeIds[0] : undefined),
        ]);
        // Scope matches calculation: only guards whose effective PRIMARY site is
        // selected belong to this site's payroll. Additional-site work stays in the
        // guard's primary-site record and is never paid twice.
        const guards = scoped
            ? allGuards.filter((g) => {
                const owned = assignments.filter((a) => a.guardId.toString() === g._id.toString());
                const resolution = (0, assignmentTimeline_1.resolveMonthlyPrimary)(owned, start, end);
                const primaryId = resolution.assignment ? siteIdOf(resolution.assignment.siteId) : '';
                return !!primaryId && scopeSet.has(primaryId);
            })
            : allGuards;
        const issues = [];
        const warnings = [];
        if (!guards.length)
            issues.push({ code: 'NO_GUARDS', message: scoped
                    ? `No guard has a primary site assignment for the selected site in ${periodKey}. Assign guards to this site with an effective date on or before ${start.toISOString().slice(0, 10)}.`
                    : 'Register guards and complete their effective contracts before preparing payroll.' });
        if (!tax?.brackets.length)
            issues.push({ code: 'MISSING_STATUTORY_CONFIG', message: 'Configure an effective Guard income tax table in Payroll Settings.' });
        if (!pension)
            issues.push({ code: 'MISSING_PENSION_RULE', message: 'Configure an effective Guard pension rule in Payroll Settings.' });
        const hello = await mongoose_1.default.connection.db.admin().command({ hello: 1 });
        // A standalone mongod cannot host transactions; payroll writes then run without
        // a session (see payrollTransaction). Only strict mode blocks the run.
        if (!hello.setName && hello.msg !== 'isdbgrid' && process.env.PAYROLL_REQUIRE_TRANSACTIONS === 'true') {
            issues.push({ code: 'DATABASE_TRANSACTIONS', message: 'Payroll requires a MongoDB replica set for safe transactions. Ask your administrator to configure it.' });
        }
        let rates = new Map();
        try {
            rates = await siteCompensation_service_1.SiteCompensationService.getForSites([...new Set(assignments.map(a => (a.siteId?._id || a.siteId).toString()))], start, end);
        }
        catch (e) {
            issues.push({ code: 'SITE_COMPENSATION_HISTORY', message: e.message });
        }
        const rows = guards.map(g => {
            const id = g._id.toString(), owned = assignments.filter(a => a.guardId.toString() === id);
            const resolution = (0, assignmentTimeline_1.resolveMonthlyPrimary)(owned, start, end);
            if (!resolution.assignment)
                issues.push({ code: resolution.code || 'NO_PRIMARY_SITE', employeeCode: g.employeeCode, message: resolution.message || 'Select exactly one primary site for this period.' });
            const contract = contracts.find(c => c.employeeId.toString() === id);
            // Missing contract or unknown pension enrollment does not skip the guard:
            // the guard is calculated with pension not applied and is still ready.
            if (!contract || typeof contract.pensionEnrolled !== 'boolean')
                warnings.push({ code: 'MISSING_PENSION_ENROLLMENT', employeeCode: g.employeeCode, message: 'No effective contract with pension enrollment — this guard is paid with pension not applied.' });
            else if (contract.pensionEnrolled && !pension)
                warnings.push({ code: 'MISSING_STATUTORY_CONFIG', employeeCode: g.employeeCode, message: 'Pension is enrolled but no Guard pension rule is effective — pension will not be applied.' });
            const hours = feed.guards.find(h => h.guardId === id);
            const sites = owned.map(a => {
                const site = a.siteId, sid = (site?._id || site).toString(), h = hours?.sites.find(s => s.siteId === sid);
                const tier = siteCompensation_service_1.SiteCompensationService.pickTier(a.role, g.gender, rates, sid);
                const role = tier.role || (0, siteCompensation_service_1.normalizeCompensationRole)(a.role);
                const rate = tier.compensation;
                if (!h)
                    issues.push({ code: 'MISSING_ATTENDANCE', employeeCode: g.employeeCode, message: `Enter attendance for ${site?.siteName || sid} in ${periodKey}.` });
                if (!rate)
                    issues.push({ code: 'NO_SITE_COMPENSATION', employeeCode: g.employeeCode, message: `Configure the ${(0, siteCompensation_service_1.tierLabel)((0, siteCompensation_service_1.normalizePost)(a.role) === 'GUARD' ? (g.gender === 'FEMALE' ? 'GUARD_FEMALE' : 'GUARD_MALE') : (0, siteCompensation_service_1.normalizePost)(a.role))} for ${site?.siteName || sid}.` });
                return { siteId: sid, siteName: site?.siteName || sid, siteCode: site?.siteCode, role, isPrimary: !!a.isPrimary, compensationAmount: rate?.compensationAmount ?? null,
                    normalHours: h?.normalHours ?? 0, sundayHours: h?.sundayHours ?? 0, otHours: h?.otHours ?? 0, source: h?.source || 'MISSING' };
            });
            return { employeeId: id, employeeCode: g.employeeCode, guardName: [g.firstName, g.middleName, g.lastName].filter(Boolean).join(' '), sites };
        });
        // ── Blocker classification ─────────────────────────────────────
        // Run-level blockers make every calculation wrong (config, database);
        // per-guard blockers mean THAT guard is skipped while the rest proceed.
        const runLevel = issues.filter((i) => !i.employeeCode);
        const perGuardIssues = issues.filter((i) => i.employeeCode);
        const blockedGuards = new Set(perGuardIssues.map((i) => i.employeeCode));
        // Group by code and exact message, so a site-specific reason stays specific.
        const grouped = new Map();
        for (const i of perGuardIssues) {
            const key = `${i.code}::${i.message}`;
            const g = grouped.get(key);
            if (g) {
                g.count += 1;
                g.guards.push({ employeeCode: i.employeeCode, message: i.message });
            }
            else
                grouped.set(key, { code: i.code, message: i.message, count: 1, guards: [{ employeeCode: i.employeeCode, message: i.message }] });
        }
        const guardIssues = Array.from(grouped.values()).sort((a, b) => b.count - a.count);
        // One row per blocked guard, listing every reason, so the user can fix
        // one guard at a time instead of reading grouped counts.
        const guardIssueRows = guards
            .filter((g) => blockedGuards.has(g.employeeCode))
            .map((g) => ({
            employeeCode: g.employeeCode,
            guardName: [g.firstName, g.middleName, g.lastName].filter(Boolean).join(' '),
            messages: Array.from(new Set(perGuardIssues.filter((i) => i.employeeCode === g.employeeCode).map((i) => i.message))),
        }));
        return {
            periodKey,
            ready: !issues.length,
            guardCount: guards.length,
            issues,
            lock,
            // New Part-2 fields: how many guards can be calculated right now, and
            // exactly which blockers stop the whole run vs skip individual guards.
            readyCount: blockedGuards.size ? guards.length - blockedGuards.size : guards.length,
            runLevel: runLevel.map((i) => ({ code: i.code, message: i.message })),
            warnings: warnings.map((i) => ({ code: i.code, employeeCode: i.employeeCode, message: i.message })),
            guardIssues: guardIssues.map((g) => ({
                code: g.code,
                message: g.message.split('.')[0],
                count: g.count,
                guards: g.guards,
            })),
            guardIssueRows,
            scoped,
            scopeSiteIds: scopeIds,
            rows,
        };
    }
    // ───────────────────────────────────────────────────────────────────
    // Reads
    // ───────────────────────────────────────────────────────────────────
    /** Status-guarded recalculation of one site workflow, or a legacy whole-period run. */
    static async recalculate(runId, userId, auditCtx, siteId) {
        const run = await this.loadRun(runId);
        const requestedSite = siteId && siteId !== 'ALL' ? String(siteId) : null;
        if (requestedSite) {
            if (!mongoose_1.default.Types.ObjectId.isValid(requestedSite))
                throw ApiError_1.ApiError.badRequest(`Invalid siteId: "${requestedSite}"`);
            if (run.siteWorkflows.length > 0) {
                const workflow = run.siteWorkflows.find((w) => siteIdOf(w.siteId) === requestedSite);
                if (!workflow)
                    throw ApiError_1.ApiError.badRequest(`No payroll calculation exists for this site in ${run.periodKey}. Calculate this site first.`);
                if (!EDITABLE_STATUSES.includes(workflow.status)) {
                    throw ApiError_1.ApiError.conflict(`Payroll for this site in ${run.periodKey} is ${workflow.status}. RETURN it for correction before recalculating.`);
                }
            }
            else if (!EDITABLE_STATUSES.includes(run.status)) {
                throw ApiError_1.ApiError.conflict(`Payroll for ${run.periodKey} is ${run.status}. RETURN it for correction before recalculating a site.`);
            }
            return this.calculate(run.periodKey, userId, auditCtx, { siteIds: [requestedSite], mode: 'full' });
        }
        if (run.siteWorkflows.length > 0) {
            throw ApiError_1.ApiError.badRequest('Select a site to recalculate; this payroll contains separate site workflows.');
        }
        if (!EDITABLE_STATUSES.includes(run.status)) {
            throw ApiError_1.ApiError.conflict(`Payroll for ${run.periodKey} is ${run.status}. RETURN it for correction before recalculating.`);
        }
        const scopeIds = (run.scopeSiteIds || []).map((id) => String(id));
        return this.calculate(run.periodKey, userId, auditCtx, {
            siteIds: scopeIds.length ? scopeIds : run.scopeSiteId ? [run.scopeSiteId.toString()] : null,
            mode: 'full',
        });
    }
    static async listRuns(filters = {}) {
        const query = {};
        if (filters.periodKey)
            query.periodKey = filters.periodKey;
        if (filters.status)
            query.status = filters.status;
        return GuardPayrollRun_1.GuardPayrollRun.find(query).sort({ periodKey: -1 }).limit(120);
    }
    static async getRun(runId, siteId) {
        const run = await GuardPayrollRun_1.GuardPayrollRun.findById(runId);
        if (!run)
            throw ApiError_1.ApiError.notFound('Guard payroll run not found');
        const requestedSite = siteId && siteId !== 'ALL' ? String(siteId) : null;
        if (requestedSite && !mongoose_1.default.Types.ObjectId.isValid(requestedSite)) {
            throw ApiError_1.ApiError.badRequest(`Invalid siteId: "${requestedSite}"`);
        }
        const allRecords = await GuardPayrollRecord_1.GuardPayrollRecord.find({ runId: run._id }).sort({ 'snapshot.employeeCode': 1 });
        // Sites available in this monthly run (from records and site workflows).
        const availableSitesMap = new Map();
        for (const rec of allRecords) {
            const sid = siteIdOf(rec.primarySite?.siteId);
            if (!sid)
                continue;
            if (!availableSitesMap.has(sid))
                availableSitesMap.set(sid, { siteId: sid, siteName: rec.primarySite?.siteName || sid });
        }
        for (const wf of run.siteWorkflows || []) {
            const sid = siteIdOf(wf.siteId);
            if (!sid)
                continue;
            if (!availableSitesMap.has(sid))
                availableSitesMap.set(sid, { siteId: sid, siteName: wf.siteName || sid });
        }
        const availableSites = Array.from(availableSitesMap.values());
        const records = requestedSite
            ? allRecords.filter((r) => siteIdOf(r.primarySite?.siteId) === requestedSite)
            : allRecords;
        const partial = await this.computePartial(run, requestedSite);
        const attendance = { periodKey: run.periodKey, daysInMonth: new Date(Date.UTC(Number(run.periodKey.slice(0, 4)), Number(run.periodKey.slice(5)), 0)).getUTCDate(),
            kind: 'GUARD', rows: records.map((r) => {
                const saved = r.toObject();
                const sites = [{ ...saved.primarySite, isPrimary: true }, ...saved.additionalSites.map((s) => ({ ...s, isPrimary: false }))];
                const normalHours = (0, guardPayrollEngine_1.round2)(sites.reduce((n, s) => n + s.normalHours, 0));
                const sundayHours = (0, guardPayrollEngine_1.round2)(sites.reduce((n, s) => n + s.sundayHours, 0));
                const otHours = (0, guardPayrollEngine_1.round2)(sites.reduce((n, s) => n + (s.otHours || 0), 0));
                const primaryHours = r.primarySite.normalHours + r.primarySite.sundayHours + (r.primarySite.otHours || 0);
                return { employeeId: r.employeeId.toString(), source: 'SNAPSHOT', sites,
                    normalHours, sundayHours, otHours, totalHours: (0, guardPayrollEngine_1.round2)(normalHours + sundayHours + otHours),
                    standardMonthlyHours: r.primarySite.standardMonthlyHours,
                    percentageOfStandard: (0, guardPayrollEngine_1.round2)(primaryHours / r.primarySite.standardMonthlyHours * 100),
                    hasAttendance: normalHours + sundayHours + otHours > 0, suggestedAmount: null };
            }) };
        let runView = run;
        if (requestedSite) {
            const workflow = (run.siteWorkflows || []).find((w) => siteIdOf(w.siteId) === requestedSite);
            const siteName = workflow?.siteName || availableSitesMap.get(requestedSite)?.siteName || run.scopeSiteName || '';
            const base = run.toObject();
            if (workflow) {
                runView = {
                    ...base,
                    status: workflow.status,
                    calculatedBy: workflow.calculatedBy,
                    calculatedAt: workflow.calculatedAt,
                    submittedBy: workflow.submittedBy,
                    submittedAt: workflow.submittedAt,
                    checkedBy: workflow.checkedBy,
                    checkedAt: workflow.checkedAt,
                    approvedBy: workflow.approvedBy,
                    approvedAt: workflow.approvedAt,
                    paidBy: workflow.paidBy,
                    paidAt: workflow.paidAt,
                    paymentRef: workflow.paymentRef,
                    problems: workflow.problems,
                    returnHistory: workflow.returnHistory,
                    totals: workflowTotals(records),
                    scopeSiteId: requestedSite,
                    scopeSiteName: siteName,
                    siteWorkflow: workflow,
                };
            }
            else if ((run.siteWorkflows || []).length > 0) {
                // Site not calculated yet in a month that already uses site workflows.
                runView = {
                    ...base,
                    status: types_1.PayrollRecordStatus.DRAFT,
                    submittedBy: undefined, submittedAt: undefined,
                    checkedBy: undefined, checkedAt: undefined,
                    approvedBy: undefined, approvedAt: undefined,
                    paidBy: undefined, paidAt: undefined, paymentRef: undefined,
                    problems: [],
                    returnHistory: [],
                    totals: workflowTotals(records),
                    scopeSiteId: requestedSite,
                    scopeSiteName: siteName,
                };
            }
            else {
                // Legacy whole-period run: keep run status, expose only this site's rows.
                const siteEmployeeIds = new Set(records.map((r) => String(r.employeeId)));
                runView = {
                    ...base,
                    problems: (run.problems || []).filter((p) => siteEmployeeIds.has(String(p.employeeId))),
                    totals: workflowTotals(records),
                    scopeSiteId: requestedSite,
                    scopeSiteName: siteName,
                };
            }
        }
        const displayRecords = await this.recordsWithCurrentFullNames(records);
        return { run: runView, records: displayRecords, attendance, partial, skipped: runView.problems || [], availableSites };
    }
    /** Older snapshots saved only first + last name; show all current name parts without changing saved payroll documents. */
    static async recordsWithCurrentFullNames(records) {
        const ids = Array.from(new Set(records.map((r) => String(r.employeeId)).filter((id) => mongoose_1.default.Types.ObjectId.isValid(id))));
        if (!ids.length)
            return records;
        const employees = await Employee_1.Employee.find({ _id: { $in: ids } }).select('firstName middleName lastName').lean();
        const names = new Map();
        for (const employee of employees) {
            const fullName = [employee.firstName, employee.middleName, employee.lastName].filter(Boolean).join(' ').trim();
            if (fullName)
                names.set(String(employee._id), fullName);
        }
        return records.map((record) => {
            const fullName = names.get(String(record.employeeId));
            if (!fullName)
                return record;
            const copy = typeof record.toObject === 'function' ? record.toObject() : { ...record };
            copy.snapshot = { ...(copy.snapshot || {}), fullName };
            return copy;
        });
    }
    /**
     * Partial-run census for the run detail view: how many guards belong to the
     * run or site scope, how many are calculated, how many are missing. Read-only.
     */
    static async computePartial(run, siteId) {
        const { start, end } = monthWindow(run.periodKey);
        const guards = await Employee_1.Employee.find({ category: types_1.EmployeeCategory.GUARD, status: { $in: [types_1.EmployeeStatus.ACTIVE, types_1.EmployeeStatus.CONTRACTED] } }).select('_id').lean();
        const ids = guards.map((g) => g._id);
        const assignments = await PrimarySiteAssignment_1.PrimarySiteAssignment.find({ guardId: { $in: ids }, effectiveFrom: { $lte: end }, $or: [{ effectiveTo: null }, { effectiveTo: { $gte: start } }] }).select('guardId siteId isPrimary effectiveFrom effectiveTo').lean();
        const scopeKeys = siteId ? new Set([String(siteId)]) : new Set((run.scopeSiteIds || []).map((id) => String(id)));
        if (!siteId && run.scopeSiteId)
            scopeKeys.add(String(run.scopeSiteId));
        const workflow = siteId ? (run.siteWorkflows || []).find((w) => siteIdOf(w.siteId) === String(siteId)) : null;
        const inScope = new Set();
        const byGuard = new Map();
        for (const a of assignments) {
            const key = String(a.guardId);
            if (!byGuard.has(key))
                byGuard.set(key, []);
            byGuard.get(key).push(a);
        }
        for (const g of guards) {
            const owned = byGuard.get(String(g._id)) || [];
            if (scopeKeys.size) {
                const resolution = (0, assignmentTimeline_1.resolveMonthlyPrimary)(owned, start, end);
                const primaryId = resolution.assignment ? siteIdOf(resolution.assignment.siteId) : '';
                if (primaryId && scopeKeys.has(primaryId))
                    inScope.add(String(g._id));
            }
            else {
                inScope.add(String(g._id));
            }
        }
        const allRecords = await GuardPayrollRecord_1.GuardPayrollRecord.find({ runId: run._id }).select('employeeId').lean();
        const recordIds = new Set(allRecords.map((r) => String(r.employeeId)));
        let calculated = 0;
        let missing = 0;
        for (const id of inScope) {
            if (recordIds.has(id))
                calculated += 1;
            else
                missing += 1;
        }
        const skippedProblems = workflow ? workflow.problems : run.problems;
        const skipped = skippedProblems.filter((p) => inScope.has(String(p.employeeId))).length;
        const resolvedSiteId = siteId || (run.scopeSiteIds?.length === 1 ? String(run.scopeSiteIds[0]) : run.scopeSiteId ? String(run.scopeSiteId) : null);
        const scopeSiteName = siteId
            ? (workflow?.siteName || run.scopeSiteName || '')
            : (run.scopeSiteName || '');
        return {
            scopeSiteId: resolvedSiteId,
            scopeSiteName,
            guardsInScope: inScope.size,
            calculated,
            skipped,
            missing,
            partial: missing > 0,
        };
    }
    static async getRecord(recordId) {
        if (!recordId || !mongoose_1.default.Types.ObjectId.isValid(recordId)) {
            throw ApiError_1.ApiError.badRequest(`Invalid record ID: "${recordId}"`);
        }
        const record = await GuardPayrollRecord_1.GuardPayrollRecord.findById(recordId);
        if (!record)
            throw ApiError_1.ApiError.notFound('Guard payroll record not found');
        return record;
    }
    /** Guard self-service: the signed-in user's own payroll history. */
    static async myPayroll(userId, periodKey) {
        const user = await User_1.User.findById(userId);
        if (!user?.employeeId)
            throw ApiError_1.ApiError.badRequest('Your account is not linked to an employee record');
        const query = { employeeId: user.employeeId };
        if (periodKey)
            query.periodKey = periodKey;
        return GuardPayrollRecord_1.GuardPayrollRecord.find(query).sort({ periodKey: -1 }).limit(36);
    }
    /** Attendance lock state for the UI (Operations/HR attendance pages). */
    static async getAttendanceLock(periodKey) {
        monthWindow(periodKey);
        return guardPayrollLock_service_1.GuardPayrollLockService.getLockInfo(periodKey);
    }
    // ───────────────────────────────────────────────────────────────────
    // Lifecycle
    // ───────────────────────────────────────────────────────────────────
    static async loadRun(runId) {
        if (!runId || !mongoose_1.default.Types.ObjectId.isValid(runId)) {
            throw ApiError_1.ApiError.badRequest(`Invalid run ID: "${runId}"`);
        }
        const run = await GuardPayrollRun_1.GuardPayrollRun.findById(runId);
        if (!run)
            throw ApiError_1.ApiError.notFound('Guard payroll run not found');
        return run;
    }
    static assertStatus(run, allowed, action, subject = 'payroll') {
        if (!allowed.includes(run.status)) {
            throw ApiError_1.ApiError.conflict(`Cannot ${action}: ${subject} is ${run.status} (expected ${allowed.join(' or ')}).`);
        }
    }
    /**
     * Re-check the run's status AFTER any async work at the exact moment of the
     * state-changing save.
     */
    static async assertStatusAtSave(runId, allowed, action) {
        const fresh = await GuardPayrollRun_1.GuardPayrollRun.findById(runId).select('status').lean();
        if (!fresh)
            throw ApiError_1.ApiError.notFound('Guard payroll run not found');
        if (!allowed.includes(fresh.status)) {
            throw ApiError_1.ApiError.conflict(`Cannot ${action}: payroll moved to ${fresh.status} while the operation was in progress.`);
        }
    }
    /** Re-check one site workflow's status at save time (standalone + race guard). */
    static async assertWorkflowStatusAtSave(runId, siteId, allowed, action) {
        const fresh = await GuardPayrollRun_1.GuardPayrollRun.findById(runId).select('siteWorkflows').lean();
        if (!fresh)
            throw ApiError_1.ApiError.notFound('Guard payroll run not found');
        const wf = (fresh.siteWorkflows || []).find((w) => siteIdOf(w.siteId) === String(siteId));
        if (!wf)
            return; // legacy run conversion is saved by this operation
        if (!allowed.includes(wf.status)) {
            throw ApiError_1.ApiError.conflict(`Cannot ${action}: site payroll moved to ${wf.status} while the operation was in progress.`);
        }
    }
    /** CALCULATED → SUBMITTED. Locks attendance for the month. */
    static async submit(runId, userId, auditCtx, siteId) {
        return (0, payrollTransaction_1.payrollTransaction)(() => this.submitTransactional(runId, userId, auditCtx, siteId));
    }
    static async submitTransactional(runId, userId, auditCtx, siteId) {
        const run = await this.loadRun(runId);
        const requestedSite = siteId && siteId !== 'ALL' ? String(siteId) : null;
        if (requestedSite) {
            const workflow = await this.resolveSiteWorkflow(run, requestedSite, 'submit');
            this.assertStatus(workflow, [types_1.PayrollRecordStatus.CALCULATED], 'submit', 'site payroll');
            // Per-guard blockers are the saved skipped list; they do not block a partial run.
            workflow.problems = workflow.problems.filter((p) => !String(p.code).startsWith('NO_ADDITIONAL_SITE_COMPENSATION'));
            if (!workflow.totals.guards)
                throw ApiError_1.ApiError.badRequest('No guard payroll records to submit for this site. Complete setup and attendance, then calculate this site.');
            const currentFingerprint = await this.inputFingerprint(run.periodKey, [requestedSite]);
            if (!workflow.inputFingerprint || workflow.inputFingerprint !== currentFingerprint) {
                throw ApiError_1.ApiError.conflict('Payroll inputs for this site changed since calculation. Review attendance, assignments, rates and deductions, then recalculate this site before submitting.');
            }
            await this.assertWorkflowStatusAtSave(runId, requestedSite, [types_1.PayrollRecordStatus.CALCULATED], 'submit');
            workflow.status = types_1.PayrollRecordStatus.SUBMITTED;
            workflow.submittedBy = userId;
            workflow.submittedAt = new Date();
            run.status = this.summarizeSiteStatus(run.siteWorkflows);
            run.markModified('siteWorkflows');
            await run.save();
            await this.log(userId, 'GUARD_PAYROLL_SUBMIT', run, auditCtx, undefined, { siteId: requestedSite, siteName: workflow.siteName, siteNetPay: workflow.totals.netPay });
            return this.getRun(runId, requestedSite);
        }
        if (run.siteWorkflows.length > 0) {
            throw ApiError_1.ApiError.conflict('This payroll month uses separate site workflows. Select a site to submit.');
        }
        this.assertStatus(run, [types_1.PayrollRecordStatus.CALCULATED], 'submit');
        run.problems = run.problems.filter((p) => !String(p.code).startsWith('NO_ADDITIONAL_SITE_COMPENSATION'));
        if (!run.totals.guards)
            throw ApiError_1.ApiError.badRequest('No guard payroll records to submit. Complete setup and attendance, then calculate payroll.');
        if (!run.inputFingerprint || run.inputFingerprint !== await this.inputFingerprint(run.periodKey)) {
            throw ApiError_1.ApiError.conflict('Payroll inputs changed since calculation. Review attendance, assignments, rates and deductions, then recalculate before submitting.');
        }
        await this.assertStatusAtSave(runId, [types_1.PayrollRecordStatus.CALCULATED], 'submit');
        run.status = types_1.PayrollRecordStatus.SUBMITTED;
        run.submittedBy = userId;
        run.submittedAt = new Date();
        await run.save();
        await this.log(userId, 'GUARD_PAYROLL_SUBMIT', run, auditCtx);
        return this.getRun(runId);
    }
    /** SUBMITTED → CHECKED. */
    static async check(runId, userId, auditCtx, siteId) {
        return (0, payrollTransaction_1.payrollTransaction)(() => this.checkTransactional(runId, userId, auditCtx, siteId));
    }
    static async checkTransactional(runId, userId, auditCtx, siteId) {
        const run = await this.loadRun(runId);
        const requestedSite = siteId && siteId !== 'ALL' ? String(siteId) : null;
        if (requestedSite) {
            const workflow = await this.resolveSiteWorkflow(run, requestedSite, 'check');
            this.assertStatus(workflow, [types_1.PayrollRecordStatus.SUBMITTED], 'check', 'site payroll');
            await this.assertWorkflowStatusAtSave(runId, requestedSite, [types_1.PayrollRecordStatus.SUBMITTED], 'check');
            workflow.status = types_1.PayrollRecordStatus.CHECKED;
            workflow.checkedBy = userId;
            workflow.checkedAt = new Date();
            run.status = this.summarizeSiteStatus(run.siteWorkflows);
            run.markModified('siteWorkflows');
            await run.save();
            await this.log(userId, 'GUARD_PAYROLL_CHECK', run, auditCtx, undefined, { siteId: requestedSite, siteName: workflow.siteName });
            return this.getRun(runId, requestedSite);
        }
        if (run.siteWorkflows.length > 0)
            throw ApiError_1.ApiError.conflict('This payroll month uses separate site workflows. Select a site to check.');
        this.assertStatus(run, [types_1.PayrollRecordStatus.SUBMITTED], 'check');
        await this.assertStatusAtSave(runId, [types_1.PayrollRecordStatus.SUBMITTED], 'check');
        run.status = types_1.PayrollRecordStatus.CHECKED;
        run.checkedBy = userId;
        run.checkedAt = new Date();
        await run.save();
        await this.log(userId, 'GUARD_PAYROLL_CHECK', run, auditCtx);
        return this.getRun(runId);
    }
    /** CHECKED → APPROVED. Settles loan/advance balances for the deductions taken. */
    static async approve(runId, userId, auditCtx, siteId) {
        return (0, payrollTransaction_1.payrollTransaction)(() => this.approveTransactional(runId, userId, auditCtx, siteId));
    }
    static async approveTransactional(runId, userId, auditCtx, siteId) {
        const run = await this.loadRun(runId);
        const requestedSite = siteId && siteId !== 'ALL' ? String(siteId) : null;
        if (requestedSite) {
            const workflow = await this.resolveSiteWorkflow(run, requestedSite, 'approve');
            this.assertStatus(workflow, [types_1.PayrollRecordStatus.CHECKED], 'approve', 'site payroll');
            await this.assertWorkflowStatusAtSave(runId, requestedSite, [types_1.PayrollRecordStatus.CHECKED], 'approve');
            workflow.status = types_1.PayrollRecordStatus.APPROVED;
            workflow.approvedBy = userId;
            workflow.approvedAt = new Date();
            run.status = this.summarizeSiteStatus(run.siteWorkflows);
            run.markModified('siteWorkflows');
            await run.save();
            const records = await GuardPayrollRecord_1.GuardPayrollRecord.find({ runId: run._id, 'primarySite.siteId': workflow.siteId });
            await deductions_service_1.DeductionsService.settleRun(records);
            await this.log(userId, 'GUARD_PAYROLL_APPROVE', run, auditCtx, undefined, { siteId: requestedSite, siteName: workflow.siteName, siteNetPay: workflow.totals.netPay });
            return this.getRun(runId, requestedSite);
        }
        if (run.siteWorkflows.length > 0)
            throw ApiError_1.ApiError.conflict('This payroll month uses separate site workflows. Select a site to approve.');
        this.assertStatus(run, [types_1.PayrollRecordStatus.CHECKED], 'approve');
        await this.assertStatusAtSave(runId, [types_1.PayrollRecordStatus.CHECKED], 'approve');
        run.status = types_1.PayrollRecordStatus.APPROVED;
        run.approvedBy = userId;
        run.approvedAt = new Date();
        await run.save();
        const records = await GuardPayrollRecord_1.GuardPayrollRecord.find({ runId: run._id });
        await deductions_service_1.DeductionsService.settleRun(records);
        await this.log(userId, 'GUARD_PAYROLL_APPROVE', run, auditCtx);
        return this.getRun(runId);
    }
    /**
     * SUBMITTED / CHECKED / APPROVED → RETURNED.
     * If returned after approval, loan settlements are safely rolled back to prevent double deduction.
     */
    static async returnForCorrection(runId, reason, userId, auditCtx, siteId) {
        return (0, payrollTransaction_1.payrollTransaction)(() => this.returnTransactional(runId, reason, userId, auditCtx, siteId));
    }
    static async returnTransactional(runId, reason, userId, auditCtx, siteId) {
        const run = await this.loadRun(runId);
        if (!reason || !reason.trim())
            throw ApiError_1.ApiError.badRequest('A reason is required to return payroll for correction');
        const requestedSite = siteId && siteId !== 'ALL' ? String(siteId) : null;
        if (requestedSite) {
            const workflow = await this.resolveSiteWorkflow(run, requestedSite, 'return');
            this.assertStatus(workflow, [types_1.PayrollRecordStatus.SUBMITTED, types_1.PayrollRecordStatus.CHECKED, types_1.PayrollRecordStatus.APPROVED], 'return', 'site payroll');
            const wasApproved = workflow.status === types_1.PayrollRecordStatus.APPROVED;
            await this.assertWorkflowStatusAtSave(runId, requestedSite, [types_1.PayrollRecordStatus.SUBMITTED, types_1.PayrollRecordStatus.CHECKED, types_1.PayrollRecordStatus.APPROVED], 'return');
            workflow.status = types_1.PayrollRecordStatus.RETURNED;
            const entry = { reason: reason.trim(), returnedBy: userId, returnedAt: new Date() };
            workflow.returnHistory.push(entry);
            run.returnHistory.push(entry);
            run.status = this.summarizeSiteStatus(run.siteWorkflows);
            run.markModified('siteWorkflows');
            await run.save();
            if (wasApproved) {
                const records = await GuardPayrollRecord_1.GuardPayrollRecord.find({ runId: run._id, 'primarySite.siteId': workflow.siteId });
                await deductions_service_1.DeductionsService.revertRun(records);
            }
            await this.log(userId, 'GUARD_PAYROLL_RETURN', run, auditCtx, reason.trim(), { siteId: requestedSite, siteName: workflow.siteName });
            return this.getRun(runId, requestedSite);
        }
        if (run.siteWorkflows.length > 0)
            throw ApiError_1.ApiError.conflict('This payroll month uses separate site workflows. Select a site to return.');
        this.assertStatus(run, [types_1.PayrollRecordStatus.SUBMITTED, types_1.PayrollRecordStatus.CHECKED, types_1.PayrollRecordStatus.APPROVED], 'return');
        const wasApproved = run.status === types_1.PayrollRecordStatus.APPROVED;
        run.status = types_1.PayrollRecordStatus.RETURNED;
        run.returnHistory.push({ reason: reason.trim(), returnedBy: userId, returnedAt: new Date() });
        await run.save();
        if (wasApproved) {
            const records = await GuardPayrollRecord_1.GuardPayrollRecord.find({ runId: run._id });
            await deductions_service_1.DeductionsService.revertRun(records);
        }
        await this.log(userId, 'GUARD_PAYROLL_RETURN', run, auditCtx, reason.trim());
        return this.getRun(runId);
    }
    /**
     * Delete a wrongly made calculation. Only an editable run/site workflow may
     * be deleted. Deleting one site never removes another site's records or workflow.
     */
    static async deleteRun(runId, userId, auditCtx, reason, siteId) {
        return (0, payrollTransaction_1.payrollTransaction)(() => this.deleteRunTransactional(runId, userId, auditCtx, reason, siteId));
    }
    static async deleteRunTransactional(runId, userId, auditCtx, reason, siteId) {
        const run = await this.loadRun(runId);
        const requestedSite = siteId && siteId !== 'ALL' ? String(siteId) : null;
        if (requestedSite) {
            const workflow = await this.resolveSiteWorkflow(run, requestedSite, 'delete');
            this.assertStatus(workflow, EDITABLE_STATUSES, 'delete', 'site payroll');
            await this.assertWorkflowStatusAtSave(runId, requestedSite, EDITABLE_STATUSES, 'delete');
            const siteRecords = await GuardPayrollRecord_1.GuardPayrollRecord.find({ runId: run._id, 'primarySite.siteId': workflow.siteId }).select('employeeId').lean();
            const siteEmployeeIds = new Set(siteRecords.map((r) => String(r.employeeId)));
            await this.log(userId, 'GUARD_PAYROLL_DELETE', run, auditCtx, reason?.trim() || `Deleted editable ${workflow.status} site payroll for ${workflow.siteName || requestedSite} with ${siteRecords.length} guard record(s).`, { siteId: requestedSite, siteName: workflow.siteName, siteNetPay: workflow.totals.netPay });
            await GuardPayrollRecord_1.GuardPayrollRecord.deleteMany({ runId: run._id, 'primarySite.siteId': workflow.siteId });
            run.siteWorkflows = run.siteWorkflows.filter((w) => siteIdOf(w.siteId) !== requestedSite);
            run.problems = run.problems.filter((p) => !siteEmployeeIds.has(String(p.employeeId)));
            const remaining = await GuardPayrollRecord_1.GuardPayrollRecord.find({ runId: run._id })
                .select('primarySite.siteId grossEarnings employeePension employerPension incomeTax totalDeductions netPay').lean();
            if (remaining.length === 0) {
                await GuardPayrollRun_1.GuardPayrollRun.deleteOne({ _id: run._id });
                return { deleted: true, periodKey: run.periodKey, status: workflow.status, records: siteRecords.length, siteId: requestedSite };
            }
            run.totals = workflowTotals(remaining);
            run.status = this.summarizeSiteStatus(run.siteWorkflows);
            run.markModified('siteWorkflows');
            await run.save();
            return { deleted: true, periodKey: run.periodKey, status: workflow.status, records: siteRecords.length, siteId: requestedSite };
        }
        if (run.siteWorkflows.length > 0)
            throw ApiError_1.ApiError.conflict('This payroll month uses separate site workflows. Select a site to delete.');
        this.assertStatus(run, EDITABLE_STATUSES, 'delete');
        await this.assertStatusAtSave(runId, EDITABLE_STATUSES, 'delete');
        const records = await GuardPayrollRecord_1.GuardPayrollRecord.countDocuments({ runId: run._id });
        await this.log(userId, 'GUARD_PAYROLL_DELETE', run, auditCtx, reason?.trim() || `Deleted an editable ${run.status} run with ${records} guard record(s).`);
        await GuardPayrollRecord_1.GuardPayrollRecord.deleteMany({ runId: run._id });
        await GuardPayrollRun_1.GuardPayrollRun.deleteOne({ _id: run._id });
        return { deleted: true, periodKey: run.periodKey, status: run.status, records };
    }
    /** APPROVED → PAID. Final — the run/site is never re-opened after payment. */
    static async markPaid(runId, paymentRef, userId, auditCtx, siteId) {
        const requestedSite = siteId && siteId !== 'ALL' ? String(siteId) : null;
        if (requestedSite) {
            return (0, payrollTransaction_1.payrollTransaction)(() => this.markPaidSiteTransactional(runId, paymentRef, userId, auditCtx, requestedSite));
        }
        const run = await this.loadRun(runId);
        if (run.siteWorkflows.length > 0)
            throw ApiError_1.ApiError.conflict('This payroll month uses separate site workflows. Select a site to record payment.');
        this.assertStatus(run, [types_1.PayrollRecordStatus.APPROVED], 'mark paid');
        if (!paymentRef?.trim())
            throw ApiError_1.ApiError.badRequest('A bank confirmation or reconciled payment reference is required. Exporting instructions does not confirm payment.');
        const paid = await GuardPayrollRun_1.GuardPayrollRun.findOneAndUpdate({ _id: runId, status: types_1.PayrollRecordStatus.APPROVED }, {
            $set: {
                status: types_1.PayrollRecordStatus.PAID,
                paidBy: userId,
                paidAt: new Date(),
                ...(paymentRef ? { paymentRef } : {}),
            },
        }, { new: true });
        if (!paid) {
            throw ApiError_1.ApiError.conflict(`Cannot mark paid: payroll is no longer APPROVED (concurrent change detected).`);
        }
        await this.log(userId, 'GUARD_PAYROLL_PAY', paid, auditCtx);
        return this.getRun(runId);
    }
    static async markPaidSiteTransactional(runId, paymentRef, userId, auditCtx, siteId) {
        const run = await this.loadRun(runId);
        const workflow = await this.resolveSiteWorkflow(run, siteId, 'mark paid');
        this.assertStatus(workflow, [types_1.PayrollRecordStatus.APPROVED], 'mark paid', 'site payroll');
        if (!paymentRef?.trim())
            throw ApiError_1.ApiError.badRequest('A bank confirmation or reconciled payment reference is required. Exporting instructions does not confirm payment.');
        await this.assertWorkflowStatusAtSave(runId, siteId, [types_1.PayrollRecordStatus.APPROVED], 'mark paid');
        workflow.status = types_1.PayrollRecordStatus.PAID;
        workflow.paidBy = userId;
        workflow.paidAt = new Date();
        workflow.paymentRef = paymentRef.trim();
        run.status = this.summarizeSiteStatus(run.siteWorkflows);
        run.markModified('siteWorkflows');
        await run.save();
        await this.log(userId, 'GUARD_PAYROLL_PAY', run, auditCtx, undefined, { siteId, siteName: workflow.siteName, siteNetPay: workflow.totals.netPay });
        return this.getRun(runId, siteId);
    }
    // ───────────────────────────────────────────────────────────────────
    // Exports & Payslips
    // ───────────────────────────────────────────────────────────────────
    /** Banks actually used by this month's guard snapshots (optionally one primary site). */
    static async listBanksInUse(periodKey, siteId) {
        const q = periodKey ? { periodKey } : {};
        if (siteId && siteId !== 'ALL') {
            if (!mongoose_1.default.Types.ObjectId.isValid(siteId))
                throw ApiError_1.ApiError.badRequest(`Invalid siteId: "${siteId}"`);
            q['primarySite.siteId'] = new mongoose_1.default.Types.ObjectId(siteId);
        }
        const guards = await GuardPayrollRecord_1.GuardPayrollRecord.find(q).select('snapshot.bankName').lean();
        const counts = new Map();
        for (const doc of guards) {
            const bank = doc.snapshot?.bankName?.trim() || 'CBE';
            counts.set(bank, (counts.get(bank) || 0) + 1);
        }
        return Array.from(counts.entries())
            .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
            .map(([bank, count]) => ({ bank, count }));
    }
    /**
     * Resolve the approved site/run scope for an export. A site export requires
     * that site's own workflow to be APPROVED or PAID. A whole-run export of a
     * site-workflow month requires every included site to be APPROVED or PAID.
     */
    static async exportContext(runId, reportName, siteId) {
        const run = await GuardPayrollRun_1.GuardPayrollRun.findById(runId);
        if (!run)
            throw ApiError_1.ApiError.notFound('Guard payroll run not found');
        const siteKey = siteId && siteId !== 'ALL' ? String(siteId) : null;
        if (siteKey && !mongoose_1.default.Types.ObjectId.isValid(siteKey))
            throw ApiError_1.ApiError.badRequest(`Invalid siteId: "${siteKey}"`);
        let status = run.status;
        let scopeLabel = 'payroll';
        if (siteKey) {
            const workflow = (run.siteWorkflows || []).find((w) => siteIdOf(w.siteId) === siteKey);
            if (workflow) {
                status = workflow.status;
                scopeLabel = `payroll for ${workflow.siteName || 'the selected site'}`;
            }
            else if ((run.siteWorkflows || []).length > 0) {
                throw ApiError_1.ApiError.conflict(`Cannot export ${reportName}: no payroll calculation exists for the selected site in ${run.periodKey}. Calculate this site first.`);
            }
            else {
                scopeLabel = 'payroll for the selected site';
            }
        }
        else if ((run.siteWorkflows || []).length > 0) {
            const pending = run.siteWorkflows.filter((w) => !APPROVED_EXPORT_STATUSES.includes(w.status));
            if (pending.length) {
                throw ApiError_1.ApiError.conflict(`Cannot export ${reportName} for all sites: ${pending.map((w) => `${w.siteName || siteIdOf(w.siteId)} is ${w.status}`).join('; ')}. Approve every included site or select one approved site.`);
            }
            status = types_1.PayrollRecordStatus.APPROVED;
        }
        if (!APPROVED_EXPORT_STATUSES.includes(status)) {
            throw ApiError_1.ApiError.conflict(`Cannot export ${reportName}: ${scopeLabel} is ${status}. The payroll must be APPROVED or PAID before export. Complete submit, check and approval first.`);
        }
        const all = await GuardPayrollRecord_1.GuardPayrollRecord.find({ runId: run._id }).sort({ 'snapshot.employeeCode': 1 });
        const records = siteKey ? all.filter((r) => siteIdOf(r.primarySite?.siteId) === siteKey) : all;
        if (!records.length) {
            throw ApiError_1.ApiError.badRequest(`No guard payroll records found for ${siteKey ? 'the selected site' : 'this payroll'} in ${run.periodKey}.`);
        }
        return { run, records, siteKey, status };
    }
    /** Export bank disbursement batch CSV for an approved run/site. */
    static async exportBankDisbursement(runId, bankFilter, siteId) {
        const { run, records, siteKey } = await this.exportContext(runId, 'bank payment instructions', siteId);
        const filtered = bankFilter && bankFilter !== 'ALL'
            ? records.filter((r) => (r.snapshot.bankName || '').toLowerCase().includes(bankFilter.toLowerCase()))
            : records;
        if (!filtered.length) {
            throw ApiError_1.ApiError.badRequest(`No approved guard payroll records match bank "${bankFilter}"${siteKey ? ' at the selected site' : ''} in ${run.periodKey}.`);
        }
        const invalid = filtered.filter((r) => !r.snapshot.bankName?.trim() || !r.snapshot.accountNumber?.trim() || !Number.isFinite(r.netPay) || r.netPay < 0);
        if (invalid.length)
            throw ApiError_1.ApiError.badRequest(`Correct bank details or invalid payable amounts before exporting: ${invalid.map((r) => r.snapshot.employeeCode).join(', ')}`);
        if (new Set(filtered.map((r) => r.employeeId.toString())).size !== filtered.length)
            throw ApiError_1.ApiError.conflict('Duplicate guard records detected in bank instructions.');
        const csvCell = (value) => `"${value.replace(/"/g, '""')}"`;
        const headers = ['Employee Code', 'Beneficiary Full Name', 'Bank Name', 'Account Number', 'Net Pay (ETB)', 'Reference', 'Narration'];
        const rows = filtered.map((r) => [
            csvCell(r.snapshot.employeeCode || ''),
            csvCell(r.snapshot.fullName || ''),
            csvCell(r.snapshot.bankName || ''),
            csvCell(r.snapshot.accountNumber || ''),
            r.netPay.toFixed(2),
            `"PAY-${run.periodKey}-${r.snapshot.employeeCode || ''}"`,
            `"Vital Security Guard Salary ${run.periodKey}"`,
        ]);
        return {
            filename: `guard-bank-disbursement-${run.periodKey}${siteKey ? `-site-${siteKey}` : ''}${bankFilter ? `-${bankFilter}` : ''}.csv`,
            csv: [headers.join(','), ...rows.map((row) => row.join(','))].join('\n'),
        };
    }
    /** Statutory income tax schedule export — approved run/site, optional tax center filter. */
    static async exportTaxReport(runId, taxBranch, siteId) {
        if (taxBranch === 'STAFF')
            throw ApiError_1.ApiError.badRequest('Use Staff Payroll for the staff income tax report; this run contains guards only.');
        const { run, records, siteKey } = await this.exportContext(runId, 'income tax report', siteId);
        let scoped = records;
        if (taxBranch && !['GUARD', 'ALL'].includes(taxBranch)) {
            scoped = scoped.filter((r) => r.primarySite.taxCenter === taxBranch);
        }
        if (!scoped.length) {
            throw ApiError_1.ApiError.badRequest(`No approved guard payroll records match tax center "${taxBranch}"${siteKey ? ' at the selected site' : ''} in ${run.periodKey}.`);
        }
        const branchLabel = 'GUARD (Private Org Income Tax)';
        const headers = [
            'Tax Branch',
            'Employee Code',
            'Full Name',
            'Gross Salary (ETB)',
            'Non-Taxable Transport (ETB)',
            'Taxable Earnings (ETB)',
            'Tax Withheld (ETB)',
            'Period',
        ];
        const rows = scoped.map((r) => [
            `"${(r.primarySite.taxCenter || branchLabel).replace(/"/g, '""')}"`,
            r.snapshot.employeeCode || '',
            `"${(r.snapshot.fullName || '').replace(/"/g, '""')}"`,
            r.grossEarnings.toFixed(2),
            (r.primarySite.transportPaid || 0).toFixed(2),
            r.taxableEarnings.toFixed(2),
            r.incomeTax.toFixed(2),
            run.periodKey,
        ]);
        return {
            filename: `guard-tax-declaration-${taxBranch || 'ALL'}-${run.periodKey}${siteKey ? `-site-${siteKey}` : ''}.csv`,
            csv: [headers.join(','), ...rows.map((row) => row.join(','))].join('\n'),
        };
    }
    /** Statutory pension schedule export — approved run/site, optional pension center filter. */
    static async exportPensionReport(runId, pensionCenter, siteId) {
        if (pensionCenter === 'STAFF')
            throw ApiError_1.ApiError.badRequest('Use Staff Payroll for the staff pension report; this run contains guards only.');
        const { run, records, siteKey } = await this.exportContext(runId, 'pension report', siteId);
        let scoped = records;
        if (pensionCenter && !['GUARD', 'ALL'].includes(pensionCenter)) {
            scoped = scoped.filter((r) => r.primarySite.pensionCenter === pensionCenter);
        }
        if (!scoped.length) {
            throw ApiError_1.ApiError.badRequest(`No approved guard payroll records match pension center "${pensionCenter}"${siteKey ? ' at the selected site' : ''} in ${run.periodKey}.`);
        }
        const centerLabel = 'POESSA Private Organization (Guards)';
        const headers = [
            'Pension Center',
            'Employee Code',
            'Full Name',
            'Pension Enrolled',
            'Pension Base (ETB)',
            'Employee Contribution (ETB)',
            'Employer Contribution (ETB)',
            'Total Pension Remittance (ETB)',
            'Period',
        ];
        const rows = scoped.map((r) => [
            `"${(r.primarySite.pensionCenter || centerLabel).replace(/"/g, '""')}"`,
            r.snapshot.employeeCode || '',
            `"${(r.snapshot.fullName || '').replace(/"/g, '""')}"`,
            r.snapshot.pensionEnrolled ? 'YES' : 'NO',
            r.pensionBase.toFixed(2),
            r.employeePension.toFixed(2),
            r.employerPension.toFixed(2),
            (0, guardPayrollEngine_1.round2)(r.employeePension + r.employerPension).toFixed(2),
            run.periodKey,
        ]);
        return {
            filename: `guard-pension-${pensionCenter || 'ALL'}-${run.periodKey}${siteKey ? `-site-${siteKey}` : ''}.csv`,
            csv: [headers.join(','), ...rows.map((row) => row.join(','))].join('\n'),
        };
    }
    /** Formatted Official Payslip Document Data. */
    static async getPayslip(recordId) {
        const record = await this.getRecord(recordId);
        const run = await GuardPayrollRun_1.GuardPayrollRun.findById(record.runId);
        const liveEmployee = await Employee_1.Employee.findById(record.employeeId).select('firstName middleName lastName').lean();
        const fullName = liveEmployee
            ? [liveEmployee.firstName, liveEmployee.middleName, liveEmployee.lastName].filter(Boolean).join(' ').trim()
            : '';
        const saved = record.toObject();
        return {
            company: {
                name: 'VITAL SECURITY SERVICES PLC',
                address: 'Bole Sub-City, Addis Ababa, Ethiopia',
                department: 'Security Guard Patrol & Operations',
            },
            period: record.periodKey,
            status: run?.status || 'CALCULATED',
            employee: {
                id: record.employeeId,
                code: record.snapshot.employeeCode,
                fullName: fullName || record.snapshot.fullName,
                bankName: record.snapshot.bankName,
                accountNumber: record.snapshot.accountNumber,
                pensionEnrolled: record.snapshot.pensionEnrolled,
            },
            earnings: {
                primarySite: {
                    ...saved.primarySite,
                    name: record.primarySite.siteName,
                    code: record.primarySite.siteCode,
                    normalHours: record.primarySite.normalHours,
                    normalPay: record.primarySite.normalPay,
                    sundayHours: record.primarySite.sundayHours,
                    sundayPay: record.primarySite.sundayPay,
                    transportPaid: record.primarySite.transportPaid,
                },
                additionalSites: saved.additionalSites.map((s) => ({
                    ...s,
                    name: s.siteName,
                    code: s.siteCode,
                    totalHours: s.totalHours,
                    siteEarnings: s.siteEarnings,
                })),
                grossEarnings: record.grossEarnings,
            },
            deductions: {
                employeePension: record.employeePension,
                employerPension: record.employerPension,
                incomeTax: record.incomeTax,
                otherDeductions: record.deductions,
                totalDeductions: (0, guardPayrollEngine_1.round2)(record.totalDeductions + record.employeePension + record.incomeTax),
            },
            taxableEarnings: record.taxableEarnings,
            pensionBase: record.pensionBase,
            paymentRef: run?.paymentRef,
            netPay: record.netPay,
            generatedAt: new Date().toISOString(),
            watermark: `VTL-SEC-${record._id.toString().slice(-8).toUpperCase()}`,
        };
    }
    static async log(userId, action, run, auditCtx, reason, extra) {
        await AuditService_1.AuditService.log({
            userId,
            action,
            entity: 'GuardPayrollRun',
            entityId: run._id.toString(),
            newValues: { periodKey: run.periodKey, status: run.status, guards: run.totals.guards, netPay: run.totals.netPay, ...(extra || {}) },
            reason,
            ipAddress: auditCtx?.ip,
            userAgent: auditCtx?.ua,
        });
    }
}
exports.GuardPayrollRunService = GuardPayrollRunService;
//# sourceMappingURL=guardPayrollRun.service.js.map