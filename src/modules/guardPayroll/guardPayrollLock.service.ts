import { GuardPayrollRun } from '../../models/GuardPayrollRun';
import { GuardPayrollRecord } from '../../models/GuardPayrollRecord';
import { PrimarySiteAssignment } from '../../models/PrimarySiteAssignment';
import { PayrollRecordStatus } from '../../types';
import { ApiError } from '../../common/ApiError';
import { resolveMonthlyPrimary } from './assignmentTimeline';

/** One site whose payroll for the month was submitted (or is further along). */
export interface LockedSite {
  siteId: string;
  siteName: string;
  status: PayrollRecordStatus;
}

/** The payroll that locks something. siteId is null when a whole-month payroll does. */
export interface PayrollLock {
  siteId: string | null;
  siteName: string;
  status: PayrollRecordStatus;
}

const LOCKING_STATUSES: PayrollRecordStatus[] = [
  PayrollRecordStatus.SUBMITTED,
  PayrollRecordStatus.CHECKED,
  PayrollRecordStatus.APPROVED,
  PayrollRecordStatus.PAYMENT_PROCESSING,
  PayrollRecordStatus.PAID,
];

const isLocking = (status?: string | null) => LOCKING_STATUSES.includes(status as PayrollRecordStatus);

const idOf = (value: any): string => (value ? String(value._id ?? value) : '');

const monthBounds = (periodKey: string) => {
  const [year, month] = periodKey.split('-').map(Number);
  return {
    start: new Date(Date.UTC(year, month - 1, 1)),
    end: new Date(Date.UTC(year, month, 0, 23, 59, 59, 999)),
  };
};

/** The locks of one payroll run, without knowing which guards belong to which site. */
export class RunLocks {
  readonly runId: string | null;
  readonly periodKey: string;
  /** Set when a whole-month payroll (no separate site payrolls) is submitted. */
  readonly wholeMonth: PayrollRecordStatus | null;
  readonly sites: LockedSite[];
  private readonly siteById: Map<string, LockedSite>;

  constructor(periodKey: string, run?: any | null) {
    this.periodKey = periodKey;
    this.runId = run ? String(run._id) : null;
    const workflows: any[] = run?.siteWorkflows || [];
    this.wholeMonth = !workflows.length && isLocking(run?.status) ? run.status : null;
    this.sites = workflows
      .filter((w) => isLocking(w.status))
      .map((w) => ({ siteId: idOf(w.siteId), siteName: w.siteName || '', status: w.status }));
    this.siteById = new Map(this.sites.map((s) => [s.siteId, s]));
  }

  get any(): boolean {
    return !!this.wholeMonth || this.sites.length > 0;
  }

  /** Lock of the payroll that belongs to this site. */
  site(siteId: unknown): PayrollLock | null {
    if (this.wholeMonth) return { siteId: null, siteName: '', status: this.wholeMonth };
    return this.siteById.get(idOf(siteId)) || null;
  }
}

/** The locks of one month for a known set of guards. */
export class GuardLocks {
  constructor(private readonly run: RunLocks, private readonly payingSites: Map<string, Set<string>>) {}

  /**
   * A guard is paid once, by the payroll of their PRIMARY site, and that pay
   * includes the hours they worked anywhere else. So the hours follow the payroll
   * that pays them, not the site they were worked at:
   *   - a guard of a submitted site is locked at every site;
   *   - a guard of an open site who did extra hours at a submitted site is not.
   * A guard with no single primary site is not in any payroll yet; the site the
   * hours are entered at decides.
   */
  guard(guardId: unknown, siteId?: unknown): PayrollLock | null {
    if (!this.run.any) return null;
    const paying = this.payingSites.get(idOf(guardId));
    const candidates = paying?.size ? [...paying] : siteId ? [idOf(siteId)] : [];
    if (!candidates.length) return this.run.site('');
    for (const candidate of candidates) {
      const lock = this.run.site(candidate);
      if (lock) return lock;
    }
    return null;
  }
}

/**
 * PAYROLL LOCK — submitting a site's guard payroll locks the attendance and the
 * site assignments of the guards THAT SITE pays, for that month. Other sites stay
 * open, so their hours can still be entered, calculated and submitted. RETURN of
 * the same site's payroll unlocks it again. A run without separate site payrolls
 * still locks its whole month.
 */
export class GuardPayrollLockService {
  static LOCKING_STATUSES = LOCKING_STATUSES;

  static async forPeriod(periodKey: string): Promise<RunLocks> {
    const run = await GuardPayrollRun.findOne({ periodKey })
      .select('status siteWorkflows.siteId siteWorkflows.siteName siteWorkflows.status')
      .lean();
    return new RunLocks(periodKey, run);
  }

  /** Every month in the range that has at least one lock (keys are inclusive, "YYYY-MM"). */
  static async lockedPeriods(range?: { from: string; to: string }): Promise<RunLocks[]> {
    const runs: any[] = await GuardPayrollRun.find({
      ...(range ? { periodKey: { $gte: range.from, $lte: range.to } } : {}),
      $or: [{ status: { $in: LOCKING_STATUSES } }, { 'siteWorkflows.status': { $in: LOCKING_STATUSES } }],
    })
      .select('periodKey status siteWorkflows.siteId siteWorkflows.siteName siteWorkflows.status')
      .lean();
    return runs.map((run) => new RunLocks(run.periodKey, run)).filter((locks) => locks.any);
  }

  /** Resolve which site payroll pays each guard, only when the month has a lock at all. */
  static async forGuards(locks: RunLocks, guardIds: unknown[]): Promise<GuardLocks> {
    const paying = new Map<string, Set<string>>();
    if (!locks.sites.length || !guardIds.length) return new GuardLocks(locks, paying);
    const ids = [...new Set(guardIds.map(idOf))];
    const add = (guardId: string, siteId: string) => {
      if (!siteId) return;
      if (!paying.has(guardId)) paying.set(guardId, new Set());
      paying.get(guardId)!.add(siteId);
    };

    const { start, end } = monthBounds(locks.periodKey);
    const [records, assignments] = await Promise.all([
      GuardPayrollRecord.find({ runId: locks.runId, employeeId: { $in: ids } }).select('employeeId primarySite.siteId').lean(),
      PrimarySiteAssignment.find({
        guardId: { $in: ids },
        effectiveFrom: { $lte: end },
        $or: [{ effectiveTo: null }, { effectiveTo: { $gte: start } }],
      }).select('guardId siteId isPrimary role effectiveFrom effectiveTo').lean(),
    ]);
    // Both count: the calculated record is what gets paid, and the assignment is
    // what the next calculation of that site would pay.
    for (const record of records as any[]) add(idOf(record.employeeId), idOf(record.primarySite?.siteId));
    const byGuard = new Map<string, any[]>();
    for (const row of assignments as any[]) {
      const key = idOf(row.guardId);
      if (!byGuard.has(key)) byGuard.set(key, []);
      byGuard.get(key)!.push(row);
    }
    for (const [guardId, rows] of byGuard) {
      const primary = resolveMonthlyPrimary(rows, start, end).assignment;
      if (primary) add(guardId, idOf(primary.siteId));
    }
    return new GuardLocks(locks, paying);
  }

  /**
   * Lock state of a month for the pages. `locked` is true only when everything
   * asked about is locked: the whole month, or the given site. `lockedSites`
   * names the submitted sites of a month that is otherwise open.
   */
  static async getLockInfo(periodKey: string, siteId?: string) {
    const locks = await this.forPeriod(periodKey);
    const lock = siteId ? locks.site(siteId) : locks.wholeMonth ? locks.site('') : null;
    return { locked: !!lock, runId: locks.runId, runStatus: lock?.status ?? null, lockedSites: locks.sites };
  }

  /** Why an edit is refused, naming the payroll to return. */
  static message(lock: PayrollLock, periodKey: string, action: string): string {
    return lock.siteId
      ? `Cannot ${action}: this guard's ${periodKey} pay is in the Guard Payroll of ${lock.siteName || 'their primary site'}, which is ${lock.status}. RETURN that site's payroll for correction first.`
      : `Cannot ${action}: attendance for ${periodKey} is locked by Guard Payroll (status ${lock.status}). RETURN the payroll run for correction first.`;
  }

  /** Throws when this guard's hours for the month are locked by the payroll that pays them. */
  static async assertGuardAttendanceEditable(
    periodKey: string,
    target: { guardId: unknown; siteId: unknown },
    action = 'edit guard attendance'
  ) {
    const guards = await this.forGuards(await this.forPeriod(periodKey), [target.guardId]);
    const lock = guards.guard(target.guardId, target.siteId);
    if (lock) throw ApiError.conflict(this.message(lock, periodKey, action));
  }

  /**
   * Refuses a site-assignment change that would alter a submitted payroll: the one
   * that pays this guard, or the one of a site the guard would become primary at.
   */
  static async assertAssignmentEditable(
    range: { from: string; to: string },
    guardId: unknown,
    primaryAt: unknown[],
    message: string
  ) {
    for (const locks of await this.lockedPeriods(range)) {
      const guards = await this.forGuards(locks, [guardId]);
      const lock = guards.guard(guardId) || primaryAt.map((siteId) => locks.site(siteId)).find(Boolean);
      if (lock) {
        throw ApiError.conflict(`${message} (${locks.periodKey}${lock.siteName ? `, ${lock.siteName}` : ''}, ${lock.status})`);
      }
    }
  }
}
