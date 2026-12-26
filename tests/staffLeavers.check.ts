import mongoose from 'mongoose';
import { Employee } from '../src/models/Employee';
import { Contract } from '../src/models/Contract';
import { TaxBracket } from '../src/models/TaxBracket';
import { PensionRule } from '../src/models/PensionRule';
import { StaffPayrollRunService as Payroll } from '../src/modules/staffPayroll/staffPayrollRun.service';

/**
 * Staff who left AFTER a payroll month must still be paid for it; staff who left
 * during it are reported (not paid, not blocking); earlier leavers are ignored.
 * Runs on a throwaway staff_leavers_* database.
 * Usage: npx ts-node --transpile-only tests/staffLeavers.check.ts
 */
const base = process.env.STAFF_LEAVERS_MONGO || 'mongodb://127.0.0.1:27017';
const uri = `${base}/staff_leavers_${Date.now()}`;
const userId = new mongoose.Types.ObjectId().toString();

let failures = 0;
function check(name: string, actual: unknown, expected: unknown) {
  const ok = JSON.stringify(actual) === JSON.stringify(expected);
  if (ok) console.log(`PASS ${name}`);
  else { failures++; console.error(`FAIL ${name}: got ${JSON.stringify(actual)}, expected ${JSON.stringify(expected)}`); }
}

async function staff(code: string, status: string, left?: string, contract: Record<string, unknown> | null = {}) {
  const employee: any = await Employee.create({
    employeeCode: code, firstName: code, lastName: 'Test', category: 'OFFICE_STAFF', status,
    ...(left ? { terminationDate: new Date(left), terminationReason: 'test' } : {}),
  } as any);
  if (contract) {
    await Contract.create({ employeeId: employee._id, contractStartDate: new Date('2026-01-01'), wage: 10000, nonTaxableAllowance: 1000, status: 'ACTIVE', ...contract } as any);
  }
  return employee;
}

async function main() {
  await mongoose.connect(uri);
  await TaxBracket.create({ name: 't', kind: 'STAFF', effectiveFrom: new Date('2026-01-01'), brackets: [{ min: 0, max: null, rate: 10 }] } as any);
  await PensionRule.create({ name: 'p', kind: 'STAFF', effectiveFrom: new Date('2026-01-01'), employeePercent: 7, employerPercent: 11 } as any);

  await staff('A-ACTIVE', 'ACTIVE');
  await staff('B-CONTRACTED', 'CONTRACTED');
  await staff('C-LEFT-DEC', 'TERMINATED', '2026-12-23T09:00:00Z');
  await staff('D-LEFT-DEC-CLOSED', 'TERMINATED', '2026-12-24T09:00:00Z', { status: 'TERMINATED' });
  await staff('E-LEFT-LAST-DAY', 'TERMINATED', '2026-11-30T09:00:00Z');
  await staff('F-LEFT-MID-NOV', 'TERMINATED', '2026-11-15T09:00:00Z');
  await staff('G-LEFT-OCT', 'TERMINATED', '2026-10-31T09:00:00Z');
  await staff('H-LEFT-NO-DATE', 'TERMINATED');
  await staff('I-JOINED-AFTER', 'TERMINATED', '2026-12-28T09:00:00Z', { contractStartDate: new Date('2026-12-01') });
  // 23:30 UTC on 30 Nov is already 1 December in Ethiopia.
  await staff('J-LEFT-1-DEC-LOCAL', 'TERMINATED', '2026-11-30T23:30:00Z');

  const nov = await Payroll.calculate('2026-11', userId);
  const paid = nov.records.map((r: any) => r.snapshot.employeeCode);
  check('November pays everyone employed for the whole month', paid,
    ['A-ACTIVE', 'B-CONTRACTED', 'C-LEFT-DEC', 'D-LEFT-DEC-CLOSED', 'E-LEFT-LAST-DAY', 'J-LEFT-1-DEC-LOCAL']);
  const leaver: any = nov.records.find((r: any) => r.snapshot.employeeCode === 'C-LEFT-DEC');
  check('a later leaver gets the normal full-month pay', [leaver.grossEarnings, leaver.incomeTax, leaver.employeePension, leaver.netPay], [11000, 1000, 700, 9300]);
  check('only the mid-month leaver is reported', nov.run.problems.map((p: any) => [p.employeeCode, p.code]), [['F-LEFT-MID-NOV', 'LEFT_DURING_MONTH']]);
  const submitted = await Payroll.submit(String(nov.run._id), userId);
  check('a mid-month leaver does not block submission', submitted.run.status, 'SUBMITTED');

  const dec = await Payroll.calculate('2026-12', userId);
  check('December does not pay staff who left during it', dec.records.map((r: any) => r.snapshot.employeeCode), ['A-ACTIVE', 'B-CONTRACTED']);
  check('December reports every December leaver', dec.run.problems.map((p: any) => p.employeeCode),
    ['C-LEFT-DEC', 'D-LEFT-DEC-CLOSED', 'I-JOINED-AFTER', 'J-LEFT-1-DEC-LOCAL']);

  await staff('K-NO-CONTRACT', 'ACTIVE', undefined, null);
  const blocked = await Payroll.calculate('2026-12', userId);
  const message = await Payroll.submit(String(blocked.run._id), userId).then(() => '', (e: Error) => e.message);
  check('a missing contract still blocks submission', message, 'Resolve 1 payroll problem(s) before submitting.');
}

main()
  .catch((e) => { failures++; console.error(e); })
  .finally(async () => {
    if (mongoose.connection.readyState === 1) await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
    console.log(failures ? `${failures} CHECK(S) FAILED` : 'ALL CHECKS PASSED');
    process.exit(failures ? 1 : 0);
  });
