import mongoose from 'mongoose';
import { createHash } from 'node:crypto';
import { GuardSiteCompensation, ISiteFormulaOverride, ISiteDirectRates, CompensationRole, RateMode, DEFAULT_COMPENSATION_ROLE } from '../../models/GuardSiteCompensation';
import { EmployeeDeduction } from '../../models/EmployeeDeduction';
import { resolveMonthlyPrimary } from './assignmentTimeline';
import { payrollTransaction } from './payrollTransaction';
import { GuardPayrollRun, IGuardPayrollRun, IGuardPayrollSiteWorkflow, IGuardPayrollProblem } from '../../models/GuardPayrollRun';
import { GuardPayrollRecord } from '../../models/GuardPayrollRecord';
import { Employee } from '../../models/Employee';
import { Contract } from '../../models/Contract';
import { PrimarySiteAssignment } from '../../models/PrimarySiteAssignment';
import { User } from '../../models/User';
import { GuardMonthlyHoursService } from '../hr/guardAttendance/monthlyHours.service';
import { GuardPayrollConfigService } from './guardPayrollConfig.service';
import { SiteCompensationService, compensationKey, normalizeCompensationRole, normalizeRateMode, normalizeTransportMode, normalizePost, tierLabel } from './siteCompensation.service';
import { GuardPayrollLockService } from './guardPayrollLock.service';
import { computeGuardPayroll, round2, SiteHoursBuckets } from './guardPayrollEngine';
import { StatutoryService } from '../payrollCommon/statutory.service';
import { DeductionsService } from '../payrollCommon/deductions.service';
import { AttendanceSummaryService } from '../payrollCommon/attendanceSummary.service';
import { ApiError } from '../../common/ApiError';
import { AuditService } from '../../core/audit/AuditService';
import { EmployeeCategory, EmployeeStatus, PayrollRecordStatus } from '../../types';

interface AuditCtx { ip?: string; ua?: string }

/** Calculate-options: optional primary-site scope and add-only ('remaining') mode. */
export interface CalculateOptions {
  /** Only calculate guards whose primary site is this site ('ALL'/null = every site). */
  siteId?: string | null;
  /** Only calculate guards whose primary site is one of these sites. Empty = every site. */
  siteIds?: string[] | null;
  /** full = replace scoped records; remaining = insert only guards with no record yet. */
  mode?: 'full' | 'remaining';
}

const EDITABLE_STATUSES = [PayrollRecordStatus.DRAFT, PayrollRecordStatus.CALCULATED, PayrollRecordStatus.RETURNED];
const APPROVED_EXPORT_STATUSES = [PayrollRecordStatus.APPROVED, PayrollRecordStatus.PAID];
/** The guard worked an extra site that has no rate: paid for the rest, but the run cannot be submitted. */
const UNPAID_SITE_CODE = 'NO_ADDITIONAL_SITE_COMPENSATION';

/** Refuse to submit while any guard has worked hours that nothing prices. */
function assertNoUnpaidSites(problems: IGuardPayrollProblem[]) {
  const unpaid = problems.filter((p) => p.code === UNPAID_SITE_CODE);
  if (!unpaid.length) return;
  const names = [...new Set(unpaid.map((p) => p.guardName || p.employeeCode || 'Unknown guard'))];
  const listed = names.slice(0, 5).join(', ') + (names.length > 5 ? ` and ${names.length - 5} more` : '');
  throw ApiError.badRequest(
    `Cannot submit: hours at an additional site have no rate for ${listed}. Configure the missing site rate, then recalculate.`
  );
}

const ZERO_HOURS: SiteHoursBuckets = { normalHours: 0, sundayHours: 0, otHours: 0 };

type RunTotals = IGuardPayrollRun['totals'];

const emptyTotals = (): RunTotals => ({
  guards: 0, grossEarnings: 0, employeePension: 0, employerPension: 0,
  incomeTax: 0, totalDeductions: 0, netPay: 0,
});

const STATUS_RANK: Partial<Record<PayrollRecordStatus, number>> = {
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

const siteIdOf = (value: any): string => {
  if (!value) return '';
  const raw = value._id ? value._id : value;
  return String(raw);
};

const workflowTotals = (records: any[]): RunTotals => ({
  guards: records.length,
  grossEarnings: round2(records.reduce((s, r) => s + (r.grossEarnings || 0), 0)),
  employeePension: round2(records.reduce((s, r) => s + (r.employeePension || 0), 0)),
  employerPension: round2(records.reduce((s, r) => s + (r.employerPension || 0), 0)),
  incomeTax: round2(records.reduce((s, r) => s + (r.incomeTax || 0), 0)),
  totalDeductions: round2(records.reduce((s, r) => s + (r.totalDeductions || 0), 0)),
  netPay: round2(records.reduce((s, r) => s + (r.netPay || 0), 0)),
});

function monthWindow(periodKey: string) {
  if (!/^\d{4}-\d{2}$/.test(periodKey)) throw ApiError.badRequest('periodKey must be in YYYY-MM format');
  const [year, month] = periodKey.split('-').map(Number);
  if (month < 1 || month > 12) throw ApiError.badRequest('periodKey month must be between 01 and 12');
  if (year < 2000 || year > 2100) throw ApiError.badRequest('periodKey year must be a realistic payroll year (2000–2100)');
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
export class GuardPayrollRunService {
  // ───────────────────────────────────────────────────────────────────
  // Calculation
  // ───────────────────────────────────────────────────────────────────

  /**
   * Create or recalculate the run for a month using batch queries and bulk insert.
   */
  static async calculate(periodKey: string, userId: string, auditCtx?: AuditCtx, opts?: CalculateOptions) {
    return payrollTransaction(() => this.calculateTransactional(periodKey, userId, auditCtx, opts));
  }

  private static async calculateTransactional(periodKey: string, userId: string, auditCtx?: AuditCtx, opts?: CalculateOptions) {
    const { year, month, start, end } = monthWindow(periodKey);

    // Scope is resolved before touching the run so a single-site calculation can
    // use its own workflow without changing any other site's status or records.
    const requestedScope = (opts?.siteIds?.length ? opts.siteIds : opts?.siteId && opts.siteId !== 'ALL' ? [opts.siteId] : [])
      .map((s) => String(s).trim())
      .filter((s) => s && s !== 'ALL');
    const scopeSiteIds = new Set<string>();
    for (const raw of requestedScope) {
      if (!mongoose.Types.ObjectId.isValid(raw)) throw ApiError.badRequest(`Invalid siteId scope: "${raw}"`);
      scopeSiteIds.add(raw);
    }
    const scopeSiteId = scopeSiteIds.size === 1 ? new mongoose.Types.ObjectId([...scopeSiteIds][0]) : null;
    const scopedSiteId = scopeSiteId ? scopeSiteId.toString() : null;
    const mode = opts?.mode === 'remaining' ? 'remaining' : 'full';
    if (scopedSiteId) {
      const siteExists = await Employee.db.model('Site').exists({ _id: scopeSiteId });
      if (!siteExists) throw ApiError.notFound('Selected site not found');
    }

    let run = await GuardPayrollRun.findOne({ periodKey });
    if (!run) {
      // Concurrent calculations race on the unique periodKey index: the loser
      // gets a duplicate-key error instead of the wrong message. Re-find and
      // continue with the winner's run when it is still editable.
      try {
        run = await GuardPayrollRun.create({ periodKey, status: PayrollRecordStatus.DRAFT });
      } catch (err: any) {
        if (err?.code === 11000) {
          run = await GuardPayrollRun.findOne({ periodKey });
          if (!run) throw err;
        } else {
          throw err;
        }
      }
    }

    let workflow: IGuardPayrollSiteWorkflow | undefined;
    if (scopedSiteId) {
      if (run.siteWorkflows.length === 0) {
        if (!EDITABLE_STATUSES.includes(run.status)) {
          throw ApiError.conflict(
            `Payroll for ${periodKey} is ${run.status}. RETURN it for correction before recalculating a site.`
          );
        }
        // Convert an editable whole-period run once, copying each site's existing
        // snapshot totals/status. Old fingerprints force a recalc before submit.
        await this.initializeSiteWorkflows(run);
      }
      workflow = run.siteWorkflows.find((w) => siteIdOf(w.siteId) === scopedSiteId);
      if (workflow && !EDITABLE_STATUSES.includes(workflow.status)) {
        throw ApiError.conflict(
          `Payroll for this site in ${periodKey} is ${workflow.status}. RETURN it for correction before recalculating.`
        );
      }
      if (!workflow) {
        const siteDoc: any = await Employee.db.model('Site').findById(scopeSiteId).select('siteName').lean();
        run.siteWorkflows.push({
          siteId: scopeSiteId,
          siteName: siteDoc?.siteName || '',
          status: PayrollRecordStatus.DRAFT,
          problems: [],
          returnHistory: [],
          totals: emptyTotals(),
        } as any);
        workflow = run.siteWorkflows[run.siteWorkflows.length - 1];
      }
    } else {
      if (run.siteWorkflows.length > 0) {
        throw ApiError.conflict('This payroll month uses separate site workflows. Select one site to calculate or recalculate.');
      }
      if (!EDITABLE_STATUSES.includes(run.status)) {
        throw ApiError.conflict(
          `Payroll for ${periodKey} is ${run.status}. RETURN it for correction before recalculating.`
        );
      }
    }
    const wasReturned = scopedSiteId ? workflow!.status === PayrollRecordStatus.RETURNED : run.status === PayrollRecordStatus.RETURNED;

    const inputFingerprint = scopedSiteId
      ? await this.inputFingerprint(periodKey, [scopedSiteId])
      : await this.inputFingerprint(periodKey);
    const config = await GuardPayrollConfigService.getNumbers();
    const [pensionRule, taxTable] = await Promise.all([
      StatutoryService.getPensionRuleForPeriod(start),
      StatutoryService.getTaxTableForPeriod(start),
    ]);
    const taxBrackets = taxTable?.brackets?.length ? taxTable.brackets : [];
    if (!taxBrackets.length) throw ApiError.badRequest('Configure the Guard income tax table for this period before calculating payroll.');
    // Run-level blocker: the pension rule applies to every enrolled guard, so a
    // missing rule would corrupt every payslip — never produce one.
    if (!pensionRule) throw ApiError.badRequest('Configure an effective Guard pension rule for this period before calculating payroll.');

    const guards = await Employee.find({
      category: EmployeeCategory.GUARD,
      status: { $in: [EmployeeStatus.ACTIVE, EmployeeStatus.CONTRACTED] },
    }).sort({ employeeCode: 1 });

    const hoursFeed = await GuardMonthlyHoursService.getPayrollHours(year, month);
    const hoursByGuard = new Map(hoursFeed.guards.map((g) => [g.guardId, g]));

    const guardIds = guards.map((g) => g._id);

    // Batch fetch assignments, contracts, compensations, and deductions in parallel
    const [assignments, contracts, deductionsMap] = await Promise.all([
      PrimarySiteAssignment.find({
        guardId: { $in: guardIds },
        effectiveFrom: { $lte: end },
        $or: [{ effectiveTo: null }, { effectiveTo: { $exists: false } }, { effectiveTo: { $gte: start } }],
      }).populate('siteId', 'siteName siteCode status'),
      Contract.find({
        employeeId: { $in: guardIds },
        status: 'ACTIVE',
        contractStartDate: { $lte: end },
        $or: [{ contractEndDate: null }, { contractEndDate: { $exists: false } }, { contractEndDate: { $gte: start } }],
      }).sort({ contractStartDate: -1 }),
      DeductionsService.listForPeriodBatch(guardIds, periodKey),
    ]);

    const assignmentsByGuard = new Map<string, any[]>();
    for (const a of assignments) {
      const key = a.guardId.toString();
      if (!assignmentsByGuard.has(key)) assignmentsByGuard.set(key, []);
      assignmentsByGuard.get(key)!.push(a);
    }

    const contractsByGuard = new Map<string, any>();
    for (const c of contracts) {
      const key = c.employeeId.toString();
      if (!contractsByGuard.has(key)) contractsByGuard.set(key, c);
    }

    // ── Scope resolution ─────────────────────────────────────────────
    // The run's scope is a primary site: only guards whose effective primary
    // site in the period is that site belong to the workflow when scoped.

    /** Guards in the active scope, keyed by id, with their resolved primary. */
    const scopePrimary = new Map<string, any>();
    let scopedGuards: typeof guards;
    if (scopeSiteIds.size) {
      for (const guard of guards) {
        const guardAssignments = assignmentsByGuard.get(guard._id.toString()) || [];
        const resolution = resolveMonthlyPrimary(guardAssignments, start, end);
        const primarySite = resolution.assignment?.siteId;
        const pid = primarySite ? ((primarySite as any)._id || primarySite).toString() : null;
        if (pid && scopeSiteIds.has(pid)) scopePrimary.set(guard._id.toString(), resolution.assignment);
      }
      scopedGuards = guards.filter((g) => scopePrimary.has(g._id.toString()));
    } else {
      scopedGuards = guards;
    }

    // Existing records: 'remaining' mode must never touch or duplicate them.
    // Exception: a record with unpaid additional-site hours is incomplete, so it
    // is calculated again (otherwise its problem would be dropped unresolved).
    const incompleteIds = new Set(run.problems.filter((p) => p.code === UNPAID_SITE_CODE).map((p) => String(p.employeeId)));
    const existingRecords = await GuardPayrollRecord.find({ runId: run._id }).select('employeeId').lean();
    const existingIds = new Set(existingRecords.map((r) => String(r.employeeId)).filter((id) => !incompleteIds.has(id)));

    const relevantSiteIds = new Set<string>();
    for (const a of assignments) {
      if (a.siteId?._id) relevantSiteIds.add(a.siteId._id.toString());
    }
    for (const g of hoursFeed.guards) {
      for (const s of g.sites) relevantSiteIds.add(s.siteId);
    }

    const [compensations, siteMetaDocs] = await Promise.all([
      SiteCompensationService.getForSites(Array.from(relevantSiteIds), start, end),
      Employee.db.model('Site').find({ _id: { $in: Array.from(relevantSiteIds) } }).select('siteName siteCode status taxCenter pensionSite').lean(),
    ]);
    const siteMeta = new Map<string, any>((siteMetaDocs as any[]).map((s: any) => [s._id.toString(), s]));

    const problems: IGuardPayrollRun['problems'] = [];
    const guardWarnings: IGuardPayrollRun['problems'] = [];

    const recordDocs: any[] = [];

    for (const guard of scopedGuards) {
      const guardKey = guard._id.toString();
      // Incremental re-run: never touch or duplicate an existing record.
      if (mode === 'remaining' && existingIds.has(guardKey)) continue;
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
      const resolution = resolveMonthlyPrimary(guardAssignments, start, end);
      if (!resolution.assignment) {
        problems.push({ employeeId: guard._id, employeeCode: guard.employeeCode, guardName,
          code: resolution.code!, message: resolution.message! });
        continue;
      }
      const primaryAssignment = resolution.assignment;
      const additionalAssignments = guardAssignments.filter((a) => !a.isPrimary);
      const primarySite = primaryAssignment.siteId;
      const primarySiteId = (primarySite?._id || primarySite).toString();

      // The agreed amount is priced per (site, POST). The assignment picks the
      // post; the guard's gender picks which of the two guard tiers pays.
      const primaryTier = SiteCompensationService.pickTier(
        primaryAssignment.role,
        guard.gender,
        compensations,
        primarySiteId
      );
      if (!primaryTier.compensation || !primaryTier.role) {
        problems.push({
          employeeId: guard._id,
          employeeCode: guard.employeeCode,
          guardName,
          code: 'NO_SITE_COMPENSATION',
          message: `No rate is configured for primary site "${primarySite?.siteName || primarySiteId}" as ${normalizePost(primaryAssignment.role) === 'GUARD' ? 'guard' : normalizePost(primaryAssignment.role).replace('_', ' ').toLowerCase()}. Configure the ${tierLabel(normalizePost(primaryAssignment.role) === 'GUARD' ? (guard.gender === 'FEMALE' ? 'GUARD_FEMALE' : 'GUARD_MALE') : normalizePost(primaryAssignment.role) as any)}.`,
        });
        continue;
      }
      const primaryRole = primaryTier.role;
      const primaryCompensation = primaryTier.compensation;

      const guardHours = hoursByGuard.get(guardKey);
      const hoursBySiteId = new Map(guardHours?.sites.map((s) => [s.siteId, s]) || []);
      const missingAttendance = guardAssignments.filter((a) => !hoursBySiteId.has(((a.siteId as any)?._id || a.siteId).toString()));
      if (missingAttendance.length) {
        problems.push({ employeeId: guard._id, employeeCode: guard.employeeCode, guardName,
          code: 'MISSING_ATTENDANCE', message: `Missing attendance for ${missingAttendance.map(a => (a.siteId as any)?.siteName || a.siteId).join(', ')} in ${periodKey}. Enter monthly hours or daily attendance before calculating.` });
        continue;
      }

      const hoursForSite = (siteId: string): SiteHoursBuckets => {
        const found = hoursBySiteId.get(siteId);
        if (!found) return ZERO_HOURS;
        return {
          normalHours: found.normalHours || 0,

          sundayHours: found.sundayHours || 0,
          otHours: found.otHours || 0,
        };
      };

      const additionalSiteIds = new Set(additionalAssignments.map((a) => ((a.siteId as any)?._id || a.siteId).toString()));
      const additionalPostBySite = new Map<string, string>(
        additionalAssignments.map((a) => [((a.siteId as any)?._id || a.siteId).toString(), a.role])
      );
      const additionalRoleBySite = new Map<string, CompensationRole>();
      const additionalSites: { siteId: string; role: CompensationRole; compensationAmount: number; formula?: ISiteFormulaOverride; rateMode?: RateMode; rates?: ISiteDirectRates | null; hours: SiteHoursBuckets }[] = [];
      const warnings2: IGuardPayrollRun['problems'] = [];

      // Sources for billable additional sites: hours actually worked at any
      // non-primary site, PLUS current secondary assignments (even with 0 h).
      const secondaryEntries = [
        ...(guardHours?.sites || []).filter((s) => s.siteId !== primarySiteId),
        ...additionalAssignments.map((a) => ({
          siteId: ((a.siteId as any)?._id || a.siteId).toString(),
          normalHours: 0 as number,

          sundayHours: 0 as number,
          otHours: 0 as number,
        })),
        ];
      const seenSecondary = new Set<string>();
      for (const siteEntry of secondaryEntries) {
        if (seenSecondary.has(siteEntry.siteId)) continue;
        seenSecondary.add(siteEntry.siteId);
        const entryHours = hoursBySiteId.get(siteEntry.siteId);
        const hours = {
          normalHours: entryHours?.normalHours || 0,

          sundayHours: entryHours?.sundayHours || 0,
          otHours: entryHours?.otHours || 0,
        };
        if (hours.normalHours + hours.sundayHours + hours.otHours === 0) continue;
        // Hours-only sites carry no assignment row, so they fall back to the guard post.
        const entryTier = SiteCompensationService.pickTier(
          additionalPostBySite.get(siteEntry.siteId) || 'GUARD',
          guard.gender,
          compensations,
          siteEntry.siteId
        );
        if (!entryTier.compensation || !entryTier.role) {
          // Keep the guard: the primary site and any priced sites are still
          // calculated. Submission is refused until this rate exists
          // (assertNoUnpaidSites), so the hours can never go unpaid silently.
          warnings2.push({
            employeeId: guard._id,
            employeeCode: guard.employeeCode,
            guardName,
            code: UNPAID_SITE_CODE,
            message: `No rate for additional site "${siteMeta.get(siteEntry.siteId)?.siteName || siteEntry.siteId}" — hours at this site are NOT paid yet, and payroll cannot be submitted. Configure the rate, then recalculate.`,
          });
          continue;
        }
        const comp = entryTier.compensation;
        const entryRole = entryTier.role;
        additionalRoleBySite.set(siteEntry.siteId, entryRole);
        if (entryTier.warning) warnings2.push({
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
          rateMode: normalizeRateMode(comp.rateMode),
          rates: (comp.rates as ISiteDirectRates | null) ?? null,
          hours,
        });
      }
      guardWarnings.push(...warnings2);
      if (primaryTier.warning) warnings2.push({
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
      const warnings: string[] = [];
      if (!contract) {
        warnings.push('No active contract found for this period — pension was not applied.');
      }
      if (!pensionRule) warnings.push('No pension rule is configured for this period — pension was not applied.');
      if (!taxBrackets.length) warnings.push('No income tax table is configured for this period — income tax was not applied.');

      // O(1) in-memory lookup from pre-fetched batch map
      const deductions = deductionsMap.get(guardKey) || [];

      const result = computeGuardPayroll({
        primary: {
          siteId: primarySiteId,
          compensationAmount: primaryCompensation.compensationAmount,
          formula: primaryCompensation.formula,
          // MANUAL: the entered prices price the hours; the amount is a reference.
          rateMode: normalizeRateMode(primaryCompensation.rateMode),
          rates: (primaryCompensation.rates as ISiteDirectRates | null) ?? null,
          // The site's transport choice: calculated per normal hour, or fixed per month.
          transportMode: normalizeTransportMode(primaryCompensation.transportMode as string | null),
          transportFixedAmount: (primaryCompensation.transportFixedAmount as number | null) ?? null,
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
          role: (additionalRoleBySite.get(site.siteId) || DEFAULT_COMPENSATION_ROLE) as any,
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
    // all calculated records in bulk. 'remaining' only adds, or replaces
    // records that were left incomplete by a missing additional-site rate.
    if (mode === 'full') {
      await GuardPayrollRecord.deleteMany(scopeSiteIds.size ? { runId: run._id, employeeId: { $in: scopedGuards.map((g) => g._id) } } : { runId: run._id });
    } else if (incompleteIds.size) {
      // Replace only the incomplete records of guards in this pass.
      await GuardPayrollRecord.deleteMany({ runId: run._id, employeeId: { $in: scopedGuards.map((g) => g._id).filter((id) => incompleteIds.has(String(id))) } });
    }
    const records = recordDocs.length > 0 ? await GuardPayrollRecord.insertMany(recordDocs, { ordered: false }) : [];

    // Merge problems: per-scope results replace prior problems for scoped
    // guards; other sites' previously recorded problems are preserved.
    const scopedIds = new Set(scopedGuards.map((g) => String(g._id)));
    // A full recalculation of every site starts clean, so a guard who has left
    // cannot keep an old problem on the run and block its submission.
    const preservedProblems = scopeSiteIds.size || mode === 'remaining'
      ? run.problems.filter((p) => !scopedIds.has(String(p.employeeId)))
      : [];

    // Totals always reflect the whole monthly run (all records, not just this pass).
    const allRecords: any[] = await GuardPayrollRecord.find({ runId: run._id })
      .select('primarySite.siteId grossEarnings employeePension employerPension incomeTax totalDeductions netPay')
      .lean();
    const totals = workflowTotals(allRecords);
    const siteProblems = [...problems, ...guardWarnings.map((w) => ({ ...w, level: 'WARNING' as const }))] as IGuardPayrollProblem[];

    // Final guard right before the records/totals are committed: a run or site
    // workflow that became non-editable while this long calculation ran must not
    // be overwritten.
    const freshStatus: any = await GuardPayrollRun.findById(run._id).select('status siteWorkflows').lean();
    if (scopedSiteId) {
      const freshWorkflow = freshStatus?.siteWorkflows?.find((w: any) => siteIdOf(w.siteId) === scopedSiteId);
      if (freshWorkflow && !EDITABLE_STATUSES.includes(freshWorkflow.status)) {
        throw ApiError.conflict(
          `Payroll for this site in ${periodKey} moved to ${freshWorkflow.status} during calculation; recalculating was aborted. RETURN it for correction first.`
        );
      }
      if (!freshWorkflow && freshStatus && !(freshStatus.siteWorkflows?.length) && !EDITABLE_STATUSES.includes(freshStatus.status)) {
        throw ApiError.conflict(
          `Payroll for ${periodKey} moved to ${freshStatus.status} during calculation; recalculating was aborted. RETURN it for correction first.`
        );
      }
    } else if (freshStatus && !EDITABLE_STATUSES.includes(freshStatus.status)) {
      throw ApiError.conflict(
        `Payroll for ${periodKey} moved to ${freshStatus.status} during calculation; recalculating was aborted. RETURN it for correction first.`
      );
    }

    const scopeNames = scopeSiteIds.size
      ? ((await Employee.db.model('Site').find({ _id: { $in: [...scopeSiteIds] } }).select('siteName').lean()) as any[])
          .map((s) => s.siteName)
          .sort()
      : [];

    if (scopedSiteId && workflow) {
      const siteRecords = allRecords.filter((r) => siteIdOf(r.primarySite?.siteId) === scopedSiteId);
      workflow.siteName = scopeNames.join(', ') || workflow.siteName || '';
      workflow.status = PayrollRecordStatus.CALCULATED;
      workflow.calculatedBy = userId as any;
      workflow.calculatedAt = new Date();
      workflow.inputFingerprint = inputFingerprint;
      workflow.problems = siteProblems;
      workflow.totals = workflowTotals(siteRecords);
      run.problems = [...preservedProblems, ...siteProblems] as IGuardPayrollRun['problems'];
      run.status = this.summarizeSiteStatus(run.siteWorkflows);
      run.scopeSiteId = scopeSiteId as any;
      run.scopeSiteIds = [scopeSiteId] as any;
      run.scopeSiteName = scopeNames.join(', ');
      run.markModified('siteWorkflows');
    } else {
      run.status = PayrollRecordStatus.CALCULATED;
      run.calculatedBy = userId as any;
      run.calculatedAt = new Date();
      run.inputFingerprint = inputFingerprint;
      // Merge the per-guard warnings collected during the loop so they are
      // visible on the run (not swallowed).
      run.problems = [...preservedProblems, ...siteProblems] as IGuardPayrollRun['problems'];
      run.scopeSiteId = scopeSiteId as any;
      run.scopeSiteIds = [...scopeSiteIds].map((id) => new mongoose.Types.ObjectId(id)) as any;
      run.scopeSiteName = scopeNames.join(', ');
    }
    run.lastCalcMode = mode;
    run.totals = totals as any;
    await run.save();

    await AuditService.log({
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
  private static summarizeSiteStatus(workflows: IGuardPayrollSiteWorkflow[]): PayrollRecordStatus {
    if (!workflows.length) return PayrollRecordStatus.DRAFT;
    return workflows.reduce<PayrollRecordStatus>((best, wf) => {
      const rank = STATUS_RANK[wf.status] ?? 0;
      const bestRank = STATUS_RANK[best] ?? 0;
      return rank > bestRank ? wf.status : best;
    }, workflows[0].status);
  }

  /** Convert a legacy editable whole-period run into per-site workflows, without touching records. */
  private static async initializeSiteWorkflows(run: IGuardPayrollRun) {
    const records: any[] = await GuardPayrollRecord.find({ runId: run._id })
      .select('employeeId primarySite.siteId primarySite.siteName snapshot.employeeCode grossEarnings employeePension employerPension incomeTax totalDeductions netPay')
      .lean();
    const bySite = new Map<string, { siteId: mongoose.Types.ObjectId; siteName: string; records: any[]; employeeIds: Set<string> }>();
    for (const rec of records) {
      const rawId = rec.primarySite?.siteId;
      const key = siteIdOf(rawId);
      if (!key || !mongoose.Types.ObjectId.isValid(key)) continue;
      if (!bySite.has(key)) {
        bySite.set(key, {
          siteId: new mongoose.Types.ObjectId(key),
          siteName: rec.primarySite?.siteName || '',
          records: [],
          employeeIds: new Set(),
        });
      }
      const group = bySite.get(key)!;
      group.records.push(rec);
      if (rec.employeeId) group.employeeIds.add(String(rec.employeeId));
    }
    const problems: any[] = run.problems || [];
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
      problems: problems.filter((p) => group.employeeIds.has(String(p.employeeId))) as IGuardPayrollProblem[],
      returnHistory: (run.returnHistory || []).map((h) => ({ ...h })),
      totals: workflowTotals(group.records),
    })) as any;
    run.markModified('siteWorkflows');
  }

  /** Find one site workflow, converting an editable legacy run if necessary. */
  private static async resolveSiteWorkflow(run: IGuardPayrollRun, siteId: string, action: string): Promise<IGuardPayrollSiteWorkflow> {
    if (!siteId || !mongoose.Types.ObjectId.isValid(siteId)) {
      throw ApiError.badRequest(`Select a valid site before you ${action}.`);
    }
    if (run.siteWorkflows.length === 0) {
      if (!EDITABLE_STATUSES.includes(run.status)) {
        throw ApiError.conflict(`Cannot ${action}: payroll for ${run.periodKey} is ${run.status}. Select a site from an editable run first.`);
      }
      await this.initializeSiteWorkflows(run);
    }
    const workflow = run.siteWorkflows.find((w) => siteIdOf(w.siteId) === String(siteId));
    if (!workflow) {
      throw ApiError.badRequest(`No payroll calculation exists for the selected site in ${run.periodKey}. Calculate this site first.`);
    }
    return workflow;
  }

  /** Stable digest of authoritative inputs; an editable calculation may become stale. */
  private static async inputFingerprint(periodKey: string, siteIds?: string[] | null) {
    const { year, month, start, end } = monthWindow(periodKey);
    const allGuards = await Employee.find({ category: EmployeeCategory.GUARD, status: { $in: [EmployeeStatus.ACTIVE, EmployeeStatus.CONTRACTED] } })
      .select('employeeCode firstName middleName lastName bankName accountNumber status').sort({ _id: 1 }).lean();
    const scope = (siteIds || []).map(String).filter((id) => mongoose.Types.ObjectId.isValid(id));
    const scoped = scope.length > 0;

    // Resolve primary-site scope first so changes to another site's guards do
    // not make this site's calculation appear stale.
    const allAssignments = scoped
      ? await PrimarySiteAssignment.find({
          guardId: { $in: allGuards.map((g) => g._id) },
          effectiveFrom: { $lte: end },
          $or: [{ effectiveTo: null }, { effectiveTo: { $exists: false } }, { effectiveTo: { $gte: start } }],
        }).select('guardId siteId role isPrimary effectiveFrom effectiveTo').sort({ _id: 1 }).lean()
      : [];
    const scopeSet = new Set(scope);
    const assignmentsByGuard = new Map<string, any[]>();
    for (const a of allAssignments as any[]) {
      const key = String(a.guardId);
      if (!assignmentsByGuard.has(key)) assignmentsByGuard.set(key, []);
      assignmentsByGuard.get(key)!.push(a);
    }
    const guards = scoped
      ? allGuards.filter((g) => {
          const resolution = resolveMonthlyPrimary(assignmentsByGuard.get(String(g._id)) || [], start, end);
          const primaryId = resolution.assignment ? siteIdOf(resolution.assignment.siteId) : '';
          return !!primaryId && scopeSet.has(primaryId);
        })
      : allGuards;
    const ids = guards.map((g) => g._id);
    const [hours, assignments, contracts, allRates, deductions, config, tax, pension] = await Promise.all([
      GuardMonthlyHoursService.getPayrollHours(year, month),
      PrimarySiteAssignment.find({ guardId: { $in: ids }, effectiveFrom: { $lte: end }, $or: [{ effectiveTo: null }, { effectiveTo: { $exists: false } }, { effectiveTo: { $gte: start } }] }).select('guardId siteId role isPrimary effectiveFrom effectiveTo').sort({ _id: 1 }).lean(),
      Contract.find({ employeeId: { $in: ids }, status: 'ACTIVE', contractStartDate: { $lte: end }, $or: [{ contractEndDate: null }, { contractEndDate: { $exists: false } }, { contractEndDate: { $gte: start } }] }).select('employeeId contractStartDate contractEndDate pensionEnrolled contractType wage').sort({ _id: 1 }).lean(),
      GuardSiteCompensation.find({ effectiveFrom: { $lte: end }, $or: [{ effectiveTo: null }, { effectiveTo: { $exists: false } }, { effectiveTo: { $gte: start } }] }).select('siteId role compensationAmount formula rateMode rates transportMode transportFixedAmount effectiveFrom effectiveTo').sort({ _id: 1 }).lean(),
      EmployeeDeduction.find({ employeeId: { $in: ids }, status: 'ACTIVE' }).sort({ _id: 1 }).lean(),
      GuardPayrollConfigService.getNumbers(), StatutoryService.getTaxTableForPeriod(start), StatutoryService.getPensionRuleForPeriod(start),
    ]);
    const scopedGuardIds = new Set(guards.map((g) => String(g._id)));
    let rates = allRates as any[];
    if (scoped) {
      const relevantSites = new Set<string>();
      for (const a of assignments as any[]) relevantSites.add(siteIdOf(a.siteId));
      for (const g of hours.guards) {
        if (!scopedGuardIds.has(String(g.guardId))) continue;
        for (const s of g.sites) relevantSites.add(String(s.siteId));
      }
      rates = rates.filter((r) => relevantSites.has(siteIdOf(r.siteId)));
    }
    const scopedHours = scoped ? hours.guards.filter((g) => scopedGuardIds.has(String(g.guardId))) : hours.guards;
    const canonicalHours = scopedHours.sort((a, b) => a.guardId.localeCompare(b.guardId)).map(g => ({ guardId: g.guardId, sites: g.sites.sort((a, b) => a.siteId.localeCompare(b.siteId)) }));
    return createHash('sha256').update(JSON.stringify({ guards, hours: canonicalHours, assignments, contracts, rates, deductions, config, tax: tax?.toObject(), pension: pension?.toObject() })).digest('hex');
  }

  /** Read-only period preflight, using the same canonical site-hours and effective rates as calculation. */
  static async readiness(periodKey: string, options: { siteIds?: string[] } = {}) {
    const { year, month, start, end } = monthWindow(periodKey);
    let scopeIds = (options.siteIds || []).map((id) => String(id)).filter((id) => mongoose.Types.ObjectId.isValid(id));
    const scoped = scopeIds.length > 0;
    const lock = await GuardPayrollLockService.getLockInfo(periodKey, scopeIds.length === 1 ? scopeIds[0] : undefined);
    // Several sites selected: the submitted ones are left out, the rest can still
    // be calculated. The selection is locked only when every site in it is.
    if (scopeIds.length > 1) {
      const submitted = new Map(lock.lockedSites.map((s) => [s.siteId, s]));
      const open = scopeIds.filter((id) => !submitted.has(id));
      if (open.length) scopeIds = open;
      else Object.assign(lock, { locked: true, runStatus: submitted.get(scopeIds[0])!.status });
    }
    const scopeSet = new Set(scopeIds);
    const allGuards = await Employee.find({ category: EmployeeCategory.GUARD, status: { $in: [EmployeeStatus.ACTIVE, EmployeeStatus.CONTRACTED] } }).sort({ employeeCode: 1 });
    const ids = allGuards.map(g => g._id);
    const [assignments, contracts, feed, tax, pension] = await Promise.all([
      PrimarySiteAssignment.find({ guardId: { $in: ids }, effectiveFrom: { $lte: end }, $or: [{ effectiveTo: null }, { effectiveTo: { $gte: start } }] }).populate('siteId', 'siteName siteCode'),
      Contract.find({ employeeId: { $in: ids }, status: 'ACTIVE', contractStartDate: { $lte: end }, $or: [{ contractEndDate: null }, { contractEndDate: { $gte: start } }] }).sort({ contractStartDate: -1 }),
      GuardMonthlyHoursService.getPayrollHours(year, month), StatutoryService.getTaxTableForPeriod(start), StatutoryService.getPensionRuleForPeriod(start),
    ]);
    // Scope matches calculation: only guards whose effective PRIMARY site is
    // selected belong to this site's payroll. Additional-site work stays in the
    // guard's primary-site record and is never paid twice.
    const guards = scoped
      ? allGuards.filter((g) => {
          const owned = assignments.filter((a) => a.guardId.toString() === g._id.toString());
          const resolution = resolveMonthlyPrimary(owned, start, end);
          const primaryId = resolution.assignment ? siteIdOf(resolution.assignment.siteId) : '';
          return !!primaryId && scopeSet.has(primaryId);
        })
      : allGuards;
    const issues: { code: string; employeeCode?: string; message: string }[] = [];
    const warnings: { code: string; employeeCode?: string; message: string }[] = [];
    if (!guards.length) issues.push({ code: 'NO_GUARDS', message: scoped
      ? `No guard has a primary site assignment for the selected site in ${periodKey}. Assign guards to this site with an effective date on or before ${start.toISOString().slice(0, 10)}.`
      : 'Register guards and complete their effective contracts before preparing payroll.' });
    if (!tax?.brackets.length) issues.push({ code: 'MISSING_STATUTORY_CONFIG', message: 'Configure an effective Guard income tax table in Payroll Settings.' });
    if (!pension) issues.push({ code: 'MISSING_PENSION_RULE', message: 'Configure an effective Guard pension rule in Payroll Settings.' });
    const hello = await mongoose.connection.db!.admin().command({ hello: 1 });
    // A standalone mongod cannot host transactions; payroll writes then run without
    // a session (see payrollTransaction). Only strict mode blocks the run.
    if (!hello.setName && hello.msg !== 'isdbgrid' && process.env.PAYROLL_REQUIRE_TRANSACTIONS === 'true') {
      issues.push({ code: 'DATABASE_TRANSACTIONS', message: 'Payroll requires a MongoDB replica set for safe transactions. Ask your administrator to configure it.' });
    }
    let rates = new Map<string, any>();
    try { rates = await SiteCompensationService.getForSites([...new Set(assignments.map(a => ((a.siteId as any)?._id || a.siteId).toString()))], start, end); }
    catch (e) { issues.push({ code: 'SITE_COMPENSATION_HISTORY', message: (e as Error).message }); }
    const rows = guards.map(g => {
      const id = g._id.toString(), owned = assignments.filter(a => a.guardId.toString() === id);
      const resolution = resolveMonthlyPrimary(owned, start, end);
      if (!resolution.assignment) issues.push({ code: resolution.code || 'NO_PRIMARY_SITE', employeeCode: g.employeeCode, message: resolution.message || 'Select exactly one primary site for this period.' });
      const contract = contracts.find(c => c.employeeId.toString() === id);
      // Missing contract or unknown pension enrollment does not skip the guard:
      // the guard is calculated with pension not applied and is still ready.
      if (!contract || typeof contract.pensionEnrolled !== 'boolean') warnings.push({ code: 'MISSING_PENSION_ENROLLMENT', employeeCode: g.employeeCode, message: 'No effective contract with pension enrollment — this guard is paid with pension not applied.' });
      else if (contract.pensionEnrolled && !pension) warnings.push({ code: 'MISSING_STATUTORY_CONFIG', employeeCode: g.employeeCode, message: 'Pension is enrolled but no Guard pension rule is effective — pension will not be applied.' });
      const hours = feed.guards.find(h => h.guardId === id);
      const sites = owned.map(a => {
        const site: any = a.siteId, sid = (site?._id || site).toString(), h = hours?.sites.find(s => s.siteId === sid);
        const tier = SiteCompensationService.pickTier(a.role, g.gender, rates, sid);
        const role = tier.role || normalizeCompensationRole(a.role);
        const rate = tier.compensation;
        if (!h) issues.push({ code: 'MISSING_ATTENDANCE', employeeCode: g.employeeCode, message: `Enter attendance for ${site?.siteName || sid} in ${periodKey}.` });
        if (!rate) issues.push({ code: 'NO_SITE_COMPENSATION', employeeCode: g.employeeCode, message: `Configure the ${tierLabel(normalizePost(a.role) === 'GUARD' ? (g.gender === 'FEMALE' ? 'GUARD_FEMALE' : 'GUARD_MALE') : normalizePost(a.role) as any)} for ${site?.siteName || sid}.` });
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
    const grouped = new Map<string, { code: string; message: string; count: number; guards: { employeeCode: string; message: string }[] }>();
    for (const i of perGuardIssues) {
      const key = `${i.code}::${i.message}`;
      const g = grouped.get(key);
      if (g) { g.count += 1; g.guards.push({ employeeCode: i.employeeCode!, message: i.message }); }
      else grouped.set(key, { code: i.code, message: i.message, count: 1, guards: [{ employeeCode: i.employeeCode!, message: i.message }] });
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
  static async recalculate(runId: string, userId: string, auditCtx?: AuditCtx, siteId?: string | null) {
    const run = await this.loadRun(runId);
    const requestedSite = siteId && siteId !== 'ALL' ? String(siteId) : null;
    if (requestedSite) {
      if (!mongoose.Types.ObjectId.isValid(requestedSite)) throw ApiError.badRequest(`Invalid siteId: "${requestedSite}"`);
      if (run.siteWorkflows.length > 0) {
        const workflow = run.siteWorkflows.find((w) => siteIdOf(w.siteId) === requestedSite);
        if (!workflow) throw ApiError.badRequest(`No payroll calculation exists for this site in ${run.periodKey}. Calculate this site first.`);
        if (!EDITABLE_STATUSES.includes(workflow.status)) {
          throw ApiError.conflict(`Payroll for this site in ${run.periodKey} is ${workflow.status}. RETURN it for correction before recalculating.`);
        }
      } else if (!EDITABLE_STATUSES.includes(run.status)) {
        throw ApiError.conflict(`Payroll for ${run.periodKey} is ${run.status}. RETURN it for correction before recalculating a site.`);
      }
      return this.calculate(run.periodKey, userId, auditCtx, { siteIds: [requestedSite], mode: 'full' });
    }
    if (run.siteWorkflows.length > 0) {
      throw ApiError.badRequest('Select a site to recalculate; this payroll contains separate site workflows.');
    }
    if (!EDITABLE_STATUSES.includes(run.status)) {
      throw ApiError.conflict(
        `Payroll for ${run.periodKey} is ${run.status}. RETURN it for correction before recalculating.`
      );
    }
    const scopeIds = (run.scopeSiteIds || []).map((id) => String(id));
    return this.calculate(run.periodKey, userId, auditCtx, {
      siteIds: scopeIds.length ? scopeIds : run.scopeSiteId ? [run.scopeSiteId.toString()] : null,
      mode: 'full',
    });
  }

  static async listRuns(filters: { periodKey?: string; status?: string } = {}) {
    const query: Record<string, unknown> = {};
    if (filters.periodKey) query.periodKey = filters.periodKey;
    if (filters.status) query.status = filters.status;
    return GuardPayrollRun.find(query).sort({ periodKey: -1 }).limit(120);
  }

  static async getRun(runId: string, siteId?: string) {
    const run = await GuardPayrollRun.findById(runId);
    if (!run) throw ApiError.notFound('Guard payroll run not found');
    const requestedSite = siteId && siteId !== 'ALL' ? String(siteId) : null;
    if (requestedSite && !mongoose.Types.ObjectId.isValid(requestedSite)) {
      throw ApiError.badRequest(`Invalid siteId: "${requestedSite}"`);
    }
    const allRecords = await GuardPayrollRecord.find({ runId: run._id }).sort({ 'snapshot.employeeCode': 1 });

    // Sites available in this monthly run (from records and site workflows).
    const availableSitesMap = new Map<string, { siteId: string; siteName: string }>();
    for (const rec of allRecords) {
      const sid = siteIdOf(rec.primarySite?.siteId);
      if (!sid) continue;
      if (!availableSitesMap.has(sid)) availableSitesMap.set(sid, { siteId: sid, siteName: rec.primarySite?.siteName || sid });
    }
    for (const wf of run.siteWorkflows || []) {
      const sid = siteIdOf(wf.siteId);
      if (!sid) continue;
      if (!availableSitesMap.has(sid)) availableSitesMap.set(sid, { siteId: sid, siteName: wf.siteName || sid });
    }
    const availableSites = Array.from(availableSitesMap.values());

    const records = requestedSite
      ? allRecords.filter((r) => siteIdOf(r.primarySite?.siteId) === requestedSite)
      : allRecords;
    const partial = await this.computePartial(run, requestedSite);

    const attendance = { periodKey: run.periodKey, daysInMonth: new Date(Date.UTC(Number(run.periodKey.slice(0, 4)), Number(run.periodKey.slice(5)), 0)).getUTCDate(),
      kind: 'GUARD' as const, rows: records.map((r) => {
        const saved = r.toObject();
        const sites = [{ ...saved.primarySite, isPrimary: true }, ...saved.additionalSites.map((s) => ({ ...s, isPrimary: false }))];
        const normalHours = round2(sites.reduce((n, s) => n + s.normalHours, 0));
        const sundayHours = round2(sites.reduce((n, s) => n + s.sundayHours, 0));
        const otHours = round2(sites.reduce((n, s) => n + (s.otHours || 0), 0));
        const primaryHours = r.primarySite.normalHours + r.primarySite.sundayHours + (r.primarySite.otHours || 0);
        return { employeeId: r.employeeId.toString(), source: 'SNAPSHOT', sites,
          normalHours, sundayHours, otHours, totalHours: round2(normalHours + sundayHours + otHours),
          standardMonthlyHours: r.primarySite.standardMonthlyHours,
          percentageOfStandard: round2(primaryHours / r.primarySite.standardMonthlyHours * 100),
          hasAttendance: normalHours + sundayHours + otHours > 0, suggestedAmount: null };
      }) };

    let runView: any = run;
    if (requestedSite) {
      const workflow = (run.siteWorkflows || []).find((w) => siteIdOf(w.siteId) === requestedSite);
      const siteName = workflow?.siteName || availableSitesMap.get(requestedSite)?.siteName || run.scopeSiteName || '';
      const base: any = run.toObject();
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
      } else if ((run.siteWorkflows || []).length > 0) {
        // Site not calculated yet in a month that already uses site workflows.
        runView = {
          ...base,
          status: PayrollRecordStatus.DRAFT,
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
      } else {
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
  private static async recordsWithCurrentFullNames(records: any[]) {
    const ids = Array.from(new Set(records.map((r) => String(r.employeeId)).filter((id) => mongoose.Types.ObjectId.isValid(id))));
    if (!ids.length) return records;
    const employees = await Employee.find({ _id: { $in: ids } }).select('firstName middleName lastName').lean();
    const names = new Map<string, string>();
    for (const employee of employees as any[]) {
      const fullName = [employee.firstName, employee.middleName, employee.lastName].filter(Boolean).join(' ').trim();
      if (fullName) names.set(String(employee._id), fullName);
    }
    return records.map((record) => {
      const fullName = names.get(String(record.employeeId));
      if (!fullName) return record;
      const copy = typeof record.toObject === 'function' ? record.toObject() : { ...record };
      copy.snapshot = { ...(copy.snapshot || {}), fullName };
      return copy;
    });
  }

  /**
   * Partial-run census for the run detail view: how many guards belong to the
   * run or site scope, how many are calculated, how many are missing. Read-only.
   */
  private static async computePartial(run: IGuardPayrollRun, siteId?: string | null) {
    const { start, end } = monthWindow(run.periodKey);
    const guards = await Employee.find({ category: EmployeeCategory.GUARD, status: { $in: [EmployeeStatus.ACTIVE, EmployeeStatus.CONTRACTED] } }).select('_id').lean();
    const ids = guards.map((g) => g._id);
    const assignments = await PrimarySiteAssignment.find({ guardId: { $in: ids }, effectiveFrom: { $lte: end }, $or: [{ effectiveTo: null }, { effectiveTo: { $gte: start } }] }).select('guardId siteId isPrimary effectiveFrom effectiveTo').lean();
    const scopeKeys = siteId ? new Set<string>([String(siteId)]) : new Set<string>((run.scopeSiteIds || []).map((id) => String(id)));
    if (!siteId && run.scopeSiteId) scopeKeys.add(String(run.scopeSiteId));
    const workflow = siteId ? (run.siteWorkflows || []).find((w) => siteIdOf(w.siteId) === String(siteId)) : null;
    const inScope = new Set<string>();
    const byGuard = new Map<string, any[]>();
    for (const a of assignments) {
      const key = String(a.guardId);
      if (!byGuard.has(key)) byGuard.set(key, []);
      byGuard.get(key)!.push(a);
    }
    for (const g of guards) {
      const owned = byGuard.get(String(g._id)) || [];
      if (scopeKeys.size) {
        const resolution = resolveMonthlyPrimary(owned, start, end);
        const primaryId = resolution.assignment ? siteIdOf(resolution.assignment.siteId) : '';
        if (primaryId && scopeKeys.has(primaryId)) inScope.add(String(g._id));
      } else {
        inScope.add(String(g._id));
      }
    }
    const allRecords = await GuardPayrollRecord.find({ runId: run._id }).select('employeeId').lean();
    const recordIds = new Set(allRecords.map((r) => String(r.employeeId)));
    let calculated = 0;
    let missing = 0;
    for (const id of inScope) {
      if (recordIds.has(id)) calculated += 1;
      else missing += 1;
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

  static async getRecord(recordId: string) {
    if (!recordId || !mongoose.Types.ObjectId.isValid(recordId)) {
      throw ApiError.badRequest(`Invalid record ID: "${recordId}"`);
    }
    const record = await GuardPayrollRecord.findById(recordId);
    if (!record) throw ApiError.notFound('Guard payroll record not found');
    return record;
  }

  /** Guard self-service: the signed-in user's own payroll history. */
  static async myPayroll(userId: string, periodKey?: string) {
    const user = await User.findById(userId);
    if (!user?.employeeId) throw ApiError.badRequest('Your account is not linked to an employee record');
    const query: Record<string, unknown> = { employeeId: user.employeeId };
    if (periodKey) query.periodKey = periodKey;
    return GuardPayrollRecord.find(query).sort({ periodKey: -1 }).limit(36);
  }

  /** Attendance lock state for the UI (Operations/HR attendance pages). */
  static async getAttendanceLock(periodKey: string, siteId?: string) {
    monthWindow(periodKey);
    if (siteId && !mongoose.Types.ObjectId.isValid(siteId)) throw ApiError.badRequest(`Invalid siteId: "${siteId}"`);
    return GuardPayrollLockService.getLockInfo(periodKey, siteId);
  }

  // ───────────────────────────────────────────────────────────────────
  // Lifecycle
  // ───────────────────────────────────────────────────────────────────

  private static async loadRun(runId: string): Promise<IGuardPayrollRun> {
    if (!runId || !mongoose.Types.ObjectId.isValid(runId)) {
      throw ApiError.badRequest(`Invalid run ID: "${runId}"`);
    }
    const run = await GuardPayrollRun.findById(runId);
    if (!run) throw ApiError.notFound('Guard payroll run not found');
    return run;
  }

  private static assertStatus(run: { status: PayrollRecordStatus }, allowed: PayrollRecordStatus[], action: string, subject = 'payroll') {
    if (!allowed.includes(run.status)) {
      throw ApiError.conflict(`Cannot ${action}: ${subject} is ${run.status} (expected ${allowed.join(' or ')}).`);
    }
  }

  /**
   * Re-check the run's status AFTER any async work at the exact moment of the
   * state-changing save.
   */
  private static async assertStatusAtSave(
    runId: string,
    allowed: PayrollRecordStatus[],
    action: string
  ): Promise<void> {
    const fresh = await GuardPayrollRun.findById(runId).select('status').lean();
    if (!fresh) throw ApiError.notFound('Guard payroll run not found');
    if (!allowed.includes(fresh.status as PayrollRecordStatus)) {
      throw ApiError.conflict(
        `Cannot ${action}: payroll moved to ${fresh.status} while the operation was in progress.`
      );
    }
  }

  /** Re-check one site workflow's status at save time (standalone + race guard). */
  private static async assertWorkflowStatusAtSave(
    runId: string,
    siteId: string,
    allowed: PayrollRecordStatus[],
    action: string
  ): Promise<void> {
    const fresh: any = await GuardPayrollRun.findById(runId).select('siteWorkflows').lean();
    if (!fresh) throw ApiError.notFound('Guard payroll run not found');
    const wf = (fresh.siteWorkflows || []).find((w: any) => siteIdOf(w.siteId) === String(siteId));
    if (!wf) return; // legacy run conversion is saved by this operation
    if (!allowed.includes(wf.status)) {
      throw ApiError.conflict(
        `Cannot ${action}: site payroll moved to ${wf.status} while the operation was in progress.`
      );
    }
  }

  /** CALCULATED → SUBMITTED. Locks the month's attendance of the guards this site pays; other sites stay open. */
  static async submit(runId: string, userId: string, auditCtx?: AuditCtx, siteId?: string | null) {
    return payrollTransaction(() => this.submitTransactional(runId, userId, auditCtx, siteId));
  }
  private static async submitTransactional(runId: string, userId: string, auditCtx?: AuditCtx, siteId?: string | null) {
    const run = await this.loadRun(runId);
    const requestedSite = siteId && siteId !== 'ALL' ? String(siteId) : null;
    if (requestedSite) {
      const workflow = await this.resolveSiteWorkflow(run, requestedSite, 'submit');
      this.assertStatus(workflow, [PayrollRecordStatus.CALCULATED], 'submit', 'site payroll');
      // Skipped guards do not block a partial run, but unpaid hours do.
      assertNoUnpaidSites(workflow.problems);
      if (!workflow.totals.guards) throw ApiError.badRequest('No guard payroll records to submit for this site. Complete setup and attendance, then calculate this site.');
      const currentFingerprint = await this.inputFingerprint(run.periodKey, [requestedSite]);
      if (!workflow.inputFingerprint || workflow.inputFingerprint !== currentFingerprint) {
        throw ApiError.conflict('Payroll inputs for this site changed since calculation. Review attendance, assignments, rates and deductions, then recalculate this site before submitting.');
      }
      await this.assertWorkflowStatusAtSave(runId, requestedSite, [PayrollRecordStatus.CALCULATED], 'submit');
      workflow.status = PayrollRecordStatus.SUBMITTED;
      workflow.submittedBy = userId as any;
      workflow.submittedAt = new Date();
      run.status = this.summarizeSiteStatus(run.siteWorkflows);
      run.markModified('siteWorkflows');
      await run.save();
      await this.log(userId, 'GUARD_PAYROLL_SUBMIT', run, auditCtx, undefined, { siteId: requestedSite, siteName: workflow.siteName, siteNetPay: workflow.totals.netPay });
      return this.getRun(runId, requestedSite);
    }
    if (run.siteWorkflows.length > 0) {
      throw ApiError.conflict('This payroll month uses separate site workflows. Select a site to submit.');
    }
    this.assertStatus(run, [PayrollRecordStatus.CALCULATED], 'submit');
    assertNoUnpaidSites(run.problems);
    if (!run.totals.guards) throw ApiError.badRequest('No guard payroll records to submit. Complete setup and attendance, then calculate payroll.');
    if (!run.inputFingerprint || run.inputFingerprint !== await this.inputFingerprint(run.periodKey)) {
      throw ApiError.conflict('Payroll inputs changed since calculation. Review attendance, assignments, rates and deductions, then recalculate before submitting.');
    }
    await this.assertStatusAtSave(runId, [PayrollRecordStatus.CALCULATED], 'submit');
    run.status = PayrollRecordStatus.SUBMITTED;
    run.submittedBy = userId as any;
    run.submittedAt = new Date();
    await run.save();
    await this.log(userId, 'GUARD_PAYROLL_SUBMIT', run, auditCtx);
    return this.getRun(runId);
  }

  /** SUBMITTED → CHECKED. */
  static async check(runId: string, userId: string, auditCtx?: AuditCtx, siteId?: string | null) {
    return payrollTransaction(() => this.checkTransactional(runId, userId, auditCtx, siteId));
  }
  private static async checkTransactional(runId: string, userId: string, auditCtx?: AuditCtx, siteId?: string | null) {
    const run = await this.loadRun(runId);
    const requestedSite = siteId && siteId !== 'ALL' ? String(siteId) : null;
    if (requestedSite) {
      const workflow = await this.resolveSiteWorkflow(run, requestedSite, 'check');
      this.assertStatus(workflow, [PayrollRecordStatus.SUBMITTED], 'check', 'site payroll');
      await this.assertWorkflowStatusAtSave(runId, requestedSite, [PayrollRecordStatus.SUBMITTED], 'check');
      workflow.status = PayrollRecordStatus.CHECKED;
      workflow.checkedBy = userId as any;
      workflow.checkedAt = new Date();
      run.status = this.summarizeSiteStatus(run.siteWorkflows);
      run.markModified('siteWorkflows');
      await run.save();
      await this.log(userId, 'GUARD_PAYROLL_CHECK', run, auditCtx, undefined, { siteId: requestedSite, siteName: workflow.siteName });
      return this.getRun(runId, requestedSite);
    }
    if (run.siteWorkflows.length > 0) throw ApiError.conflict('This payroll month uses separate site workflows. Select a site to check.');
    this.assertStatus(run, [PayrollRecordStatus.SUBMITTED], 'check');
    await this.assertStatusAtSave(runId, [PayrollRecordStatus.SUBMITTED], 'check');
    run.status = PayrollRecordStatus.CHECKED;
    run.checkedBy = userId as any;
    run.checkedAt = new Date();
    await run.save();
    await this.log(userId, 'GUARD_PAYROLL_CHECK', run, auditCtx);
    return this.getRun(runId);
  }

  /** CHECKED → APPROVED. Settles loan/advance balances for the deductions taken. */
  static async approve(runId: string, userId: string, auditCtx?: AuditCtx, siteId?: string | null) {
    return payrollTransaction(() => this.approveTransactional(runId, userId, auditCtx, siteId));
  }
  private static async approveTransactional(runId: string, userId: string, auditCtx?: AuditCtx, siteId?: string | null) {
    const run = await this.loadRun(runId);
    const requestedSite = siteId && siteId !== 'ALL' ? String(siteId) : null;
    if (requestedSite) {
      const workflow = await this.resolveSiteWorkflow(run, requestedSite, 'approve');
      this.assertStatus(workflow, [PayrollRecordStatus.CHECKED], 'approve', 'site payroll');
      await this.assertWorkflowStatusAtSave(runId, requestedSite, [PayrollRecordStatus.CHECKED], 'approve');
      workflow.status = PayrollRecordStatus.APPROVED;
      workflow.approvedBy = userId as any;
      workflow.approvedAt = new Date();
      run.status = this.summarizeSiteStatus(run.siteWorkflows);
      run.markModified('siteWorkflows');
      await run.save();

      const records = await GuardPayrollRecord.find({ runId: run._id, 'primarySite.siteId': workflow.siteId });
      await DeductionsService.settleRun(records as any);
      await this.log(userId, 'GUARD_PAYROLL_APPROVE', run, auditCtx, undefined, { siteId: requestedSite, siteName: workflow.siteName, siteNetPay: workflow.totals.netPay });
      return this.getRun(runId, requestedSite);
    }
    if (run.siteWorkflows.length > 0) throw ApiError.conflict('This payroll month uses separate site workflows. Select a site to approve.');
    this.assertStatus(run, [PayrollRecordStatus.CHECKED], 'approve');
    await this.assertStatusAtSave(runId, [PayrollRecordStatus.CHECKED], 'approve');
    run.status = PayrollRecordStatus.APPROVED;
    run.approvedBy = userId as any;
    run.approvedAt = new Date();
    await run.save();

    const records = await GuardPayrollRecord.find({ runId: run._id });
    await DeductionsService.settleRun(records as any);

    await this.log(userId, 'GUARD_PAYROLL_APPROVE', run, auditCtx);
    return this.getRun(runId);
  }

  /**
   * SUBMITTED / CHECKED / APPROVED → RETURNED.
   * If returned after approval, loan settlements are safely rolled back to prevent double deduction.
   */
  static async returnForCorrection(runId: string, reason: string, userId: string, auditCtx?: AuditCtx, siteId?: string | null) {
    return payrollTransaction(() => this.returnTransactional(runId, reason, userId, auditCtx, siteId));
  }
  private static async returnTransactional(runId: string, reason: string, userId: string, auditCtx?: AuditCtx, siteId?: string | null) {
    const run = await this.loadRun(runId);
    if (!reason || !reason.trim()) throw ApiError.badRequest('A reason is required to return payroll for correction');
    const requestedSite = siteId && siteId !== 'ALL' ? String(siteId) : null;
    if (requestedSite) {
      const workflow = await this.resolveSiteWorkflow(run, requestedSite, 'return');
      this.assertStatus(workflow, [PayrollRecordStatus.SUBMITTED, PayrollRecordStatus.CHECKED, PayrollRecordStatus.APPROVED], 'return', 'site payroll');
      const wasApproved = workflow.status === PayrollRecordStatus.APPROVED;
      await this.assertWorkflowStatusAtSave(runId, requestedSite, [PayrollRecordStatus.SUBMITTED, PayrollRecordStatus.CHECKED, PayrollRecordStatus.APPROVED], 'return');
      workflow.status = PayrollRecordStatus.RETURNED;
      const entry = { reason: reason.trim(), returnedBy: userId as any, returnedAt: new Date() };
      workflow.returnHistory.push(entry);
      run.returnHistory.push(entry);
      run.status = this.summarizeSiteStatus(run.siteWorkflows);
      run.markModified('siteWorkflows');
      await run.save();
      if (wasApproved) {
        const records = await GuardPayrollRecord.find({ runId: run._id, 'primarySite.siteId': workflow.siteId });
        await DeductionsService.revertRun(records as any);
      }
      await this.log(userId, 'GUARD_PAYROLL_RETURN', run, auditCtx, reason.trim(), { siteId: requestedSite, siteName: workflow.siteName });
      return this.getRun(runId, requestedSite);
    }
    if (run.siteWorkflows.length > 0) throw ApiError.conflict('This payroll month uses separate site workflows. Select a site to return.');
    this.assertStatus(
      run,
      [PayrollRecordStatus.SUBMITTED, PayrollRecordStatus.CHECKED, PayrollRecordStatus.APPROVED],
      'return'
    );
    const wasApproved = run.status === PayrollRecordStatus.APPROVED;

    run.status = PayrollRecordStatus.RETURNED;
    run.returnHistory.push({ reason: reason.trim(), returnedBy: userId as any, returnedAt: new Date() });
    await run.save();

    if (wasApproved) {
      const records = await GuardPayrollRecord.find({ runId: run._id });
      await DeductionsService.revertRun(records as any);
    }

    await this.log(userId, 'GUARD_PAYROLL_RETURN', run, auditCtx, reason.trim());
    return this.getRun(runId);
  }

  /**
   * Delete a wrongly made calculation. Only an editable run/site workflow may
   * be deleted. Deleting one site never removes another site's records or workflow.
   */
  static async deleteRun(runId: string, userId: string, auditCtx?: AuditCtx, reason?: string, siteId?: string | null) {
    return payrollTransaction(() => this.deleteRunTransactional(runId, userId, auditCtx, reason, siteId));
  }
  private static async deleteRunTransactional(runId: string, userId: string, auditCtx?: AuditCtx, reason?: string, siteId?: string | null) {
    const run = await this.loadRun(runId);
    const requestedSite = siteId && siteId !== 'ALL' ? String(siteId) : null;
    if (requestedSite) {
      const workflow = await this.resolveSiteWorkflow(run, requestedSite, 'delete');
      this.assertStatus(workflow, EDITABLE_STATUSES, 'delete', 'site payroll');
      await this.assertWorkflowStatusAtSave(runId, requestedSite, EDITABLE_STATUSES, 'delete');
      const siteRecords: any[] = await GuardPayrollRecord.find({ runId: run._id, 'primarySite.siteId': workflow.siteId }).select('employeeId').lean();
      const siteEmployeeIds = new Set(siteRecords.map((r) => String(r.employeeId)));
      await this.log(
        userId,
        'GUARD_PAYROLL_DELETE',
        run,
        auditCtx,
        reason?.trim() || `Deleted editable ${workflow.status} site payroll for ${workflow.siteName || requestedSite} with ${siteRecords.length} guard record(s).`,
        { siteId: requestedSite, siteName: workflow.siteName, siteNetPay: workflow.totals.netPay }
      );
      await GuardPayrollRecord.deleteMany({ runId: run._id, 'primarySite.siteId': workflow.siteId });
      run.siteWorkflows = run.siteWorkflows.filter((w) => siteIdOf(w.siteId) !== requestedSite) as any;
      run.problems = run.problems.filter((p) => !siteEmployeeIds.has(String(p.employeeId))) as IGuardPayrollRun['problems'];
      const remaining = await GuardPayrollRecord.find({ runId: run._id })
        .select('primarySite.siteId grossEarnings employeePension employerPension incomeTax totalDeductions netPay').lean();
      if (remaining.length === 0) {
        await GuardPayrollRun.deleteOne({ _id: run._id });
        return { deleted: true, periodKey: run.periodKey, status: workflow.status, records: siteRecords.length, siteId: requestedSite };
      }
      run.totals = workflowTotals(remaining as any[]) as any;
      run.status = this.summarizeSiteStatus(run.siteWorkflows);
      run.markModified('siteWorkflows');
      await run.save();
      return { deleted: true, periodKey: run.periodKey, status: workflow.status, records: siteRecords.length, siteId: requestedSite };
    }
    if (run.siteWorkflows.length > 0) throw ApiError.conflict('This payroll month uses separate site workflows. Select a site to delete.');
    this.assertStatus(run, EDITABLE_STATUSES, 'delete');
    await this.assertStatusAtSave(runId, EDITABLE_STATUSES, 'delete');
    const records = await GuardPayrollRecord.countDocuments({ runId: run._id });
    await this.log(
      userId,
      'GUARD_PAYROLL_DELETE',
      run,
      auditCtx,
      reason?.trim() || `Deleted an editable ${run.status} run with ${records} guard record(s).`
    );
    await GuardPayrollRecord.deleteMany({ runId: run._id });
    await GuardPayrollRun.deleteOne({ _id: run._id });
    return { deleted: true, periodKey: run.periodKey, status: run.status, records };
  }

  /** APPROVED → PAID. Final — the run/site is never re-opened after payment. */
  static async markPaid(runId: string, paymentRef: string | undefined, userId: string, auditCtx?: AuditCtx, siteId?: string | null) {
    const requestedSite = siteId && siteId !== 'ALL' ? String(siteId) : null;
    if (requestedSite) {
      return payrollTransaction(() => this.markPaidSiteTransactional(runId, paymentRef, userId, auditCtx, requestedSite));
    }
    const run = await this.loadRun(runId);
    if (run.siteWorkflows.length > 0) throw ApiError.conflict('This payroll month uses separate site workflows. Select a site to record payment.');
    this.assertStatus(run, [PayrollRecordStatus.APPROVED], 'mark paid');
    if (!paymentRef?.trim()) throw ApiError.badRequest('A bank confirmation or reconciled payment reference is required. Exporting instructions does not confirm payment.');
    const paid = await GuardPayrollRun.findOneAndUpdate(
      { _id: runId, status: PayrollRecordStatus.APPROVED },
      {
        $set: {
          status: PayrollRecordStatus.PAID,
          paidBy: userId as any,
          paidAt: new Date(),
          ...(paymentRef ? { paymentRef } : {}),
        },
      },
      { new: true }
    );
    if (!paid) {
      throw ApiError.conflict(`Cannot mark paid: payroll is no longer APPROVED (concurrent change detected).`);
    }
    await this.keepPaidAccounts({ runId: paid._id });
    await this.log(userId, 'GUARD_PAYROLL_PAY', paid, auditCtx);
    return this.getRun(runId);
  }

  private static async markPaidSiteTransactional(runId: string, paymentRef: string | undefined, userId: string, auditCtx: AuditCtx | undefined, siteId: string) {
    const run = await this.loadRun(runId);
    const workflow = await this.resolveSiteWorkflow(run, siteId, 'mark paid');
    this.assertStatus(workflow, [PayrollRecordStatus.APPROVED], 'mark paid', 'site payroll');
    if (!paymentRef?.trim()) throw ApiError.badRequest('A bank confirmation or reconciled payment reference is required. Exporting instructions does not confirm payment.');
    await this.assertWorkflowStatusAtSave(runId, siteId, [PayrollRecordStatus.APPROVED], 'mark paid');
    workflow.status = PayrollRecordStatus.PAID;
    workflow.paidBy = userId as any;
    workflow.paidAt = new Date();
    workflow.paymentRef = paymentRef.trim();
    run.status = this.summarizeSiteStatus(run.siteWorkflows);
    run.markModified('siteWorkflows');
    await run.save();
    await this.keepPaidAccounts({ runId: run._id, 'primarySite.siteId': workflow.siteId });
    await this.log(userId, 'GUARD_PAYROLL_PAY', run, auditCtx, undefined, { siteId, siteName: workflow.siteName, siteNetPay: workflow.totals.netPay });
    return this.getRun(runId, siteId);
  }

  // ───────────────────────────────────────────────────────────────────
  // Exports & Payslips
  // ───────────────────────────────────────────────────────────────────

  /**
   * The bank account each record is paid to, by record id.
   *
   * It is the one copied into the record when payroll was calculated. When the
   * guard had none at that time, the account saved on the guard since then is
   * used, so a missing account can be added without calculating the month again.
   */
  private static async bankDetails(records: { _id: unknown; employeeId: unknown; snapshot?: { bankName?: string; accountNumber?: string } }[]) {
    const without = records.filter((r) => !r.snapshot?.accountNumber?.trim());
    const live = without.length
      ? await Employee.find({ _id: { $in: without.map((r) => r.employeeId as any) } }).select('bankName accountNumber').lean()
      : [];
    const liveById = new Map(live.map((e) => [String(e._id), e]));
    return new Map(records.map((r) => {
      const source = r.snapshot?.accountNumber?.trim() ? r.snapshot : liveById.get(String(r.employeeId));
      return [String(r._id), {
        bankName: source?.bankName?.trim() || r.snapshot?.bankName?.trim() || '',
        accountNumber: source?.accountNumber?.trim() || '',
      }];
    }));
  }

  /** Payment is final: a paid record keeps the account it was paid to. */
  private static async keepPaidAccounts(filter: Record<string, unknown>) {
    const records = await GuardPayrollRecord.find({ ...filter, 'snapshot.accountNumber': { $in: [null, ''] } }).select('employeeId snapshot').lean();
    const banks = await this.bankDetails(records as any);
    const writes = records.flatMap((r) => {
      const bank = banks.get(String(r._id))!;
      return bank.accountNumber
        ? [{ updateOne: { filter: { _id: r._id }, update: { $set: { 'snapshot.bankName': bank.bankName, 'snapshot.accountNumber': bank.accountNumber } } } }]
        : [];
    });
    if (writes.length) await GuardPayrollRecord.bulkWrite(writes as any);
  }

  /** Banks this month's guards are paid through (optionally one primary site). */
  static async listBanksInUse(periodKey?: string, siteId?: string) {
    const q: Record<string, unknown> = periodKey ? { periodKey } : {};
    if (siteId && siteId !== 'ALL') {
      if (!mongoose.Types.ObjectId.isValid(siteId)) throw ApiError.badRequest(`Invalid siteId: "${siteId}"`);
      q['primarySite.siteId'] = new mongoose.Types.ObjectId(siteId);
    }
    const guards = await GuardPayrollRecord.find(q).select('employeeId snapshot.bankName snapshot.accountNumber').lean();
    const banks = await this.bankDetails(guards as any);
    const counts = new Map<string, number>();
    for (const doc of guards) {
      const bank = banks.get(String(doc._id))?.bankName;
      if (!bank) continue;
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
  private static async exportContext(runId: string, reportName: string, siteId?: string) {
    const run = await GuardPayrollRun.findById(runId);
    if (!run) throw ApiError.notFound('Guard payroll run not found');
    const siteKey = siteId && siteId !== 'ALL' ? String(siteId) : null;
    if (siteKey && !mongoose.Types.ObjectId.isValid(siteKey)) throw ApiError.badRequest(`Invalid siteId: "${siteKey}"`);

    let status = run.status;
    let scopeLabel = 'payroll';
    if (siteKey) {
      const workflow = (run.siteWorkflows || []).find((w) => siteIdOf(w.siteId) === siteKey);
      if (workflow) {
        status = workflow.status;
        scopeLabel = `payroll for ${workflow.siteName || 'the selected site'}`;
      } else if ((run.siteWorkflows || []).length > 0) {
        throw ApiError.conflict(`Cannot export ${reportName}: no payroll calculation exists for the selected site in ${run.periodKey}. Calculate this site first.`);
      } else {
        scopeLabel = 'payroll for the selected site';
      }
    } else if ((run.siteWorkflows || []).length > 0) {
      const pending = run.siteWorkflows.filter((w) => !APPROVED_EXPORT_STATUSES.includes(w.status));
      if (pending.length) {
        throw ApiError.conflict(
          `Cannot export ${reportName} for all sites: ${pending.map((w) => `${w.siteName || siteIdOf(w.siteId)} is ${w.status}`).join('; ')}. Approve every included site or select one approved site.`
        );
      }
      status = PayrollRecordStatus.APPROVED;
    }
    if (!APPROVED_EXPORT_STATUSES.includes(status)) {
      throw ApiError.conflict(
        `Cannot export ${reportName}: ${scopeLabel} is ${status}. The payroll must be APPROVED or PAID before export. Complete submit, check and approval first.`
      );
    }

    const all = await GuardPayrollRecord.find({ runId: run._id }).sort({ 'snapshot.employeeCode': 1 });
    const records = siteKey ? all.filter((r) => siteIdOf(r.primarySite?.siteId) === siteKey) : all;
    if (!records.length) {
      throw ApiError.badRequest(`No guard payroll records found for ${siteKey ? 'the selected site' : 'this payroll'} in ${run.periodKey}.`);
    }
    return { run, records, siteKey, status };
  }

  /** Export bank disbursement batch CSV for an approved run/site. */
  static async exportBankDisbursement(runId: string, bankFilter?: string, siteId?: string) {
    const { run, records, siteKey } = await this.exportContext(runId, 'bank payment instructions', siteId);
    const banks = await this.bankDetails(records);
    const bankOf = (r: (typeof records)[number]) => banks.get(String(r._id))!;
    const filtered = bankFilter && bankFilter !== 'ALL'
      ? records.filter((r) => bankOf(r).bankName.toLowerCase().includes(bankFilter.toLowerCase()))
      : records;
    if (!filtered.length) {
      throw ApiError.badRequest(`No approved guard payroll records match bank "${bankFilter}"${siteKey ? ' at the selected site' : ''} in ${run.periodKey}.`);
    }

    const invalid = filtered.filter((r) => !bankOf(r).bankName || !bankOf(r).accountNumber || !Number.isFinite(r.netPay) || r.netPay < 0);
    if (invalid.length) throw ApiError.badRequest(`Correct bank details or invalid payable amounts before exporting. Missing accounts can be added in Guards → Bank accounts. Guards: ${invalid.map((r) => r.snapshot.employeeCode).join(', ')}`);
    if (new Set(filtered.map((r) => r.employeeId.toString())).size !== filtered.length) throw ApiError.conflict('Duplicate guard records detected in bank instructions.');
    const csvCell = (value: string) => `"${value.replace(/"/g, '""')}"`;
    const headers = ['Employee Code', 'Beneficiary Full Name', 'Bank Name', 'Account Number', 'Net Pay (ETB)', 'Reference', 'Narration'];
    const rows = filtered.map((r) => [
      csvCell(r.snapshot.employeeCode || ''),
      csvCell(r.snapshot.fullName || ''),
      csvCell(bankOf(r).bankName),
      csvCell(bankOf(r).accountNumber),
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
  static async exportTaxReport(runId: string, taxBranch?: string, siteId?: string) {
    if (taxBranch === 'STAFF') throw ApiError.badRequest('Use Staff Payroll for the staff income tax report; this run contains guards only.');
    const { run, records, siteKey } = await this.exportContext(runId, 'income tax report', siteId);
    let scoped = records;
    if (taxBranch && !['GUARD', 'ALL'].includes(taxBranch)) {
      scoped = scoped.filter((r) => r.primarySite.taxCenter === taxBranch);
    }
    if (!scoped.length) {
      throw ApiError.badRequest(`No approved guard payroll records match tax center "${taxBranch}"${siteKey ? ' at the selected site' : ''} in ${run.periodKey}.`);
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
  static async exportPensionReport(runId: string, pensionCenter?: string, siteId?: string) {
    if (pensionCenter === 'STAFF') throw ApiError.badRequest('Use Staff Payroll for the staff pension report; this run contains guards only.');
    const { run, records, siteKey } = await this.exportContext(runId, 'pension report', siteId);
    let scoped = records;
    if (pensionCenter && !['GUARD', 'ALL'].includes(pensionCenter)) {
      scoped = scoped.filter((r) => r.primarySite.pensionCenter === pensionCenter);
    }
    if (!scoped.length) {
      throw ApiError.badRequest(`No approved guard payroll records match pension center "${pensionCenter}"${siteKey ? ' at the selected site' : ''} in ${run.periodKey}.`);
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
      round2(r.employeePension + r.employerPension).toFixed(2),
      run.periodKey,
    ]);

    return {
      filename: `guard-pension-${pensionCenter || 'ALL'}-${run.periodKey}${siteKey ? `-site-${siteKey}` : ''}.csv`,
      csv: [headers.join(','), ...rows.map((row) => row.join(','))].join('\n'),
    };
  }

  /** Formatted Official Payslip Document Data. */
  static async getPayslip(recordId: string) {
    const record = await this.getRecord(recordId);
    const run = await GuardPayrollRun.findById(record.runId);
    const liveEmployee: any = await Employee.findById(record.employeeId).select('firstName middleName lastName').lean();
    const fullName = liveEmployee
      ? [liveEmployee.firstName, liveEmployee.middleName, liveEmployee.lastName].filter(Boolean).join(' ').trim()
      : '';

    const saved = record.toObject();
    const bank = (await this.bankDetails([record])).get(String(record._id))!;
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
        bankName: bank.bankName || undefined,
        accountNumber: bank.accountNumber || undefined,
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
        totalDeductions: round2(record.totalDeductions + record.employeePension + record.incomeTax),
      },
      taxableEarnings: record.taxableEarnings,
      pensionBase: record.pensionBase,
      paymentRef: run?.paymentRef,
      netPay: record.netPay,
      generatedAt: new Date().toISOString(),
      watermark: `VTL-SEC-${record._id.toString().slice(-8).toUpperCase()}`,
    };
  }

  private static async log(userId: string, action: string, run: IGuardPayrollRun, auditCtx?: AuditCtx, reason?: string, extra?: Record<string, unknown>) {
    await AuditService.log({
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
