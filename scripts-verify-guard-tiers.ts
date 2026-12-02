/**
 * READ-ONLY CHECK — role-tier pricing for one guard payroll month.
 *
 * Run from erpback:  npx ts-node --transpile-only scripts-verify-guard-tiers.ts [YYYY-MM]
 *
 * Uses the same resolver the payroll run uses (assignment role → site
 * compensation tier) and the same pure engine, but writes NOTHING. It exists
 * because calculate/submit run inside payrollTransaction(), which needs a
 * MongoDB replica set that this local standalone mongod does not provide.
 */
import mongoose from 'mongoose';
import { Employee } from './src/models/Employee';
import { Contract } from './src/models/Contract';
import { PrimarySiteAssignment } from './src/models/PrimarySiteAssignment';
import { EmployeeCategory, EmployeeStatus } from './src/types';
import { resolveMonthlyPrimary } from './src/modules/guardPayroll/assignmentTimeline';
import { SiteCompensationService, compensationKey, normalizeCompensationRole, tierLabel } from './src/modules/guardPayroll/siteCompensation.service';
import { GuardPayrollConfigService } from './src/modules/guardPayroll/guardPayrollConfig.service';
import { GuardMonthlyHoursService } from './src/modules/hr/guardAttendance/monthlyHours.service';
import { StatutoryService } from './src/modules/payrollCommon/statutory.service';
import { computeGuardPayroll } from './src/modules/guardPayroll/guardPayrollEngine';

async function main() {
  const periodKey = process.argv[2] || new Date().toISOString().slice(0, 7);
  const [year, month] = periodKey.split('-').map(Number);
  if (!/^\d{4}-\d{2}$/.test(periodKey) || !month || month < 1 || month > 12) {
    throw new Error(`periodKey must be YYYY-MM (got "${periodKey}")`);
  }
  const start = new Date(Date.UTC(year, month - 1, 1));
  const end = new Date(Date.UTC(year, month, 0, 23, 59, 59, 999));

  await mongoose.connect(process.env.MONGODB_URI || 'mongodb://127.0.0.1:27017/vitalpayroll');

  const guards = await Employee.find({
    category: EmployeeCategory.GUARD,
    status: { $in: [EmployeeStatus.ACTIVE, EmployeeStatus.CONTRACTED] },
  }).sort({ employeeCode: 1 });
  const ids = guards.map((g) => g._id);

  const [assignments, contracts, feed, config, taxTable, pensionRule] = await Promise.all([
    PrimarySiteAssignment.find({
      guardId: { $in: ids },
      effectiveFrom: { $lte: end },
      $or: [{ effectiveTo: null }, { effectiveTo: { $gte: start } }],
    }).populate('siteId', 'siteName siteCode'),
    Contract.find({ employeeId: { $in: ids }, status: 'ACTIVE', contractStartDate: { $lte: end } }).sort({ contractStartDate: -1 }),
    GuardMonthlyHoursService.getPayrollHours(year, month),
    GuardPayrollConfigService.getNumbers(),
    StatutoryService.getTaxTableForPeriod(start),
    StatutoryService.getPensionRuleForPeriod(start),
  ]);

  const siteIds = Array.from(new Set(assignments.map((a) => ((a.siteId as any)?._id || a.siteId).toString())));
  const rates = await SiteCompensationService.getForSites(siteIds, start, end);
  const hoursByGuard = new Map(feed.guards.map((g) => [g.guardId, g]));

  console.log(`\nGuard payroll tiers — ${periodKey} (${guards.length} guards, read-only)\n`);

  const rows: Record<string, unknown>[] = [];
  for (const guard of guards) {
    const owned = assignments.filter((a) => a.guardId.toString() === guard._id.toString());
    const resolution = resolveMonthlyPrimary(owned, start, end);
    if (!resolution.assignment) {
      rows.push({ code: guard.employeeCode, name: `${guard.firstName} ${guard.lastName}`, blocked: resolution.code || 'NO_PRIMARY_SITE', detail: resolution.message || '' });
      continue;
    }
    const assignment = resolution.assignment;
    const role = normalizeCompensationRole((assignment as any).role);
    const siteId = ((assignment as any).siteId?._id || (assignment as any).siteId).toString();
    const rate = rates.get(compensationKey(siteId, role));
    const guardHours = hoursByGuard.get(guard._id.toString());
    const siteHours = guardHours?.sites.find((s) => s.siteId === siteId);
    const contract = contracts.find((c) => c.employeeId.toString() === guard._id.toString());

    if (!rate || !siteHours) {
      rows.push({
        code: guard.employeeCode,
        name: `${guard.firstName} ${guard.lastName}`,
        site: (assignment as any).siteId?.siteName,
        role,
        blocked: !rate ? `NO ${tierLabel(role).toUpperCase()}` : 'MISSING_ATTENDANCE',
        detail: '',
      });
      continue;
    }

    const result = computeGuardPayroll({
      primary: {
        siteId,
        compensationAmount: rate.compensationAmount,
        formula: rate.formula,
        hours: { normalHours: siteHours.normalHours, holidayHours: siteHours.holidayHours, sundayHours: siteHours.sundayHours },
      },
      additionalSites: [],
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
      taxBrackets: taxTable?.brackets?.length ? taxTable.brackets : [],
      deductions: [],
    });

    rows.push({
      code: guard.employeeCode,
      name: `${guard.firstName} ${guard.lastName}`,
      site: (assignment as any).siteId?.siteName,
      role,
      tier: tierLabel(role),
      comp: rate.compensationAmount,
      hours: siteHours.normalHours + siteHours.holidayHours + siteHours.sundayHours,
      basicHourly: result.primary.basicHourlyRate,
      normalPay: result.primary.normalPay,
      sundayPay: result.primary.sundayPay,
      transport: result.primary.transportPaid,
      gross: result.grossEarnings,
      pension: result.employeePension,
      tax: result.incomeTax,
      net: result.netPay,
    });
  }

  console.table(rows);

  const guardsAtSite = rows.filter((r) => r.role === 'GUARD' && r.hours);
  const leaders = rows.filter((r) => r.role === 'SUPERVISOR' && r.hours);
  if (guardsAtSite.length && leaders.length) {
    const g = guardsAtSite[0] as any;
    const l = leaders[0] as any;
    console.log(
      `\nSame hours (${g.hours}h): guard net ${g.net} vs site leader net ${l.net} ` +
        `— tier amounts ${g.comp} / ${l.comp}, basic hourly ${g.basicHourly} / ${l.basicHourly}`
    );
  } else {
    console.log('\nNOTE: both a guard tier and a site-leader tier with hours are needed to compare posts.');
  }

  await mongoose.disconnect();
}

main().catch(async (err) => {
  console.error('VERIFY FAILED:', err.message);
  try { await mongoose.disconnect(); } catch { /* ignore */ }
  process.exit(1);
});
