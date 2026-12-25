import { GuardPayrollRun } from '../../models/GuardPayrollRun';
import { PayrollRecordStatus } from '../../types';
import { ApiError } from '../../common/ApiError';

/**
 * PAYROLL LOCK — while a guard payroll run for a month is SUBMITTED or beyond,
 * guard attendance for that month is locked. Corrections require an explicit
 * RETURN (authorized payroll personnel), which re-opens the run and unlocks
 * attendance; recalculating and re-submitting locks it again. Approved/paid
 * months are therefore never silently changed.
 */
export class GuardPayrollLockService {
  static LOCKING_STATUSES: PayrollRecordStatus[] = [
    PayrollRecordStatus.SUBMITTED,
    PayrollRecordStatus.CHECKED,
    PayrollRecordStatus.APPROVED,
    PayrollRecordStatus.PAYMENT_PROCESSING,
    PayrollRecordStatus.PAID,
  ];

  /**
   * Lock state for one attendance period ("YYYY-MM").
   * When siteId is given, a site workflow's own status decides the lock so an
   * approved/submitted site does not block calculation of another site. Without
   * siteId the month-wide lock is returned for attendance pages and legacy runs.
   */
  static async getLockInfo(periodKey: string, siteId?: string): Promise<{ locked: boolean; runId: string | null; runStatus: PayrollRecordStatus | null }> {
    const run = await GuardPayrollRun.findOne({ periodKey });
    if (!run) return { locked: false, runId: null, runStatus: null };
    if (siteId && run.siteWorkflows?.length) {
      const workflow = run.siteWorkflows.find((w) => String(w.siteId) === String(siteId));
      if (workflow) {
        return {
          locked: this.LOCKING_STATUSES.includes(workflow.status),
          runId: run._id.toString(),
          runStatus: workflow.status,
        };
      }
      return { locked: false, runId: run._id.toString(), runStatus: null };
    }
    const locked = this.LOCKING_STATUSES.includes(run.status);
    return {
      locked,
      runId: run._id.toString(),
      runStatus: locked ? run.status : null,
    };
  }

  /** Throws when the month's guard attendance is locked by payroll. */
  static async assertGuardAttendanceEditable(periodKey: string, action = 'edit guard attendance') {
    const info = await this.getLockInfo(periodKey);
    if (info.locked) {
      throw ApiError.conflict(
        `Cannot ${action}: attendance for ${periodKey} is locked by Guard Payroll (status ${info.runStatus}). RETURN the payroll run for correction first.`
      );
    }
  }
}
