/**
 * Focused regression checks for HR list filters, contract overview totals,
 * candidate filters, guard-roster filtering, and restricted list fields.
 * Uses an isolated ephemeral MongoDB database (never application data).
 */
import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import app from '../src/app';
import { User } from '../src/models/User';
import { EmployeeService } from '../src/modules/hr/employees/employee.service';
import { ContractService } from '../src/modules/hr/contracts/contract.service';
import { CandidateService } from '../src/modules/hr/onboarding/candidate.service';
import { GuardService } from '../src/modules/hr/guards/guard.service';
import { Employee } from '../src/models/Employee';
import { Contract } from '../src/models/Contract';
import { Guarantor } from '../src/models/Guarantor';
import { Candidate } from '../src/models/Candidate';
import { Company } from '../src/models/Company';
import { Site } from '../src/models/Site';
import { GuardProfile } from '../src/models/GuardProfile';
import { PrimarySiteAssignment } from '../src/models/PrimarySiteAssignment';
import { registerCorePermissions } from '../src/core/permissions/core.permissions';
import { registerHRPermissions } from '../src/modules/hr/permissions/hr.permissions';
import { registerPayrollPermissions } from '../src/modules/hr/permissions/payroll.permissions';
import { EmployeeCategory, EmployeeStatus } from '../src/types';

let passed = 0;
let failed = 0;
function ok(condition: boolean, message: string) {
  if (condition) { passed++; console.log(`OK: ${message}`); }
  else { failed++; console.error(`FAIL: ${message}`); }
}
async function rejects400(fn: () => Promise<unknown>, message: string) {
  try { await fn(); ok(false, `${message} (did not reject)`); }
  catch (error: any) { ok(error?.statusCode === 400, message); }
}

async function main() {
  const database = `hr_filters_check_${Date.now()}`;
  await mongoose.connect(`mongodb://127.0.0.1:27029/${database}?replicaSet=guardE2e`, { serverSelectionTimeoutMS: 5000 });
  try {
    registerCorePermissions(); registerHRPermissions(); registerPayrollPermissions();
    await Promise.all(Object.values(mongoose.models).map((model: any) => model.init()));
    const suffix = String(Date.now() % 1000000);
    const now = Date.now();
    const day = 86400000;
    const companyA = await Company.create({ name: 'Filter Company A', code: `FCA${suffix}` });
    const companyB = await Company.create({ name: 'Filter Company B', code: `FCB${suffix}` });
    const siteBase = { location: 'Test City', siteType: 'COMMERCIAL', agreedManpower: 2, actualManpower: 1 };
    const siteA = await Site.create({ ...siteBase, siteName: 'Filter Site A', siteCode: `FSA${suffix}`, companyId: companyA._id });
    const siteB = await Site.create({ ...siteBase, siteName: 'Filter Site B', siteCode: `FSB${suffix}`, companyId: companyB._id });

    const empBase = { category: EmployeeCategory.OFFICE_STAFF, status: EmployeeStatus.INACTIVE };
    const empA = await Employee.create({
      ...empBase, employeeCode: `HRFA${suffix}`, firstName: 'Alpha', lastName: 'Search', department: 'IT', position: 'Engineer',
      status: EmployeeStatus.ACTIVE, hireDate: new Date('2026-01-15T00:00:00.000Z'), phone: '0911223344', email: `alpha${suffix}@test.invalid`,
      companyId: companyA._id, homeSiteId: siteA._id, salary: 9999, transportAllowance: 500, bankName: 'Restricted Bank', bankBranch: 'Restricted Branch',
      accountNumber: 'SECRET-ACCOUNT-123', documents: [{ title: 'ID', url: '/private/id.pdf', fileName: 'id.pdf', uploadedAt: new Date() }],
    });
    const empB = await Employee.create({
      ...empBase, employeeCode: `HRFB${suffix}`, firstName: 'Beta', lastName: 'Other', department: 'Finance', position: 'Accountant',
      hireDate: new Date('2026-02-20T00:00:00.000Z'), phone: '0911000002', companyId: companyA._id, homeSiteId: siteB._id,
    });
    const empC = await Employee.create({
      category: EmployeeCategory.GUARD, status: EmployeeStatus.CONTRACTED, employeeCode: `HRFC${suffix}`, firstName: 'Gamma', lastName: 'Guard',
      department: 'Operations', position: 'Guard', hireDate: new Date('2026-03-01T00:00:00.000Z'), companyId: companyB._id, homeSiteId: siteB._id,
    });
    const empD = await Employee.create({
      ...empBase, employeeCode: `HRFD${suffix}`, firstName: 'Delta', lastName: 'NoContract', department: 'IT', position: 'Tester',
      hireDate: new Date('2026-04-01T00:00:00.000Z'),
    });
    const empE = await Employee.create({
      category: EmployeeCategory.GUARD, status: EmployeeStatus.ACTIVE, employeeCode: `HRFE${suffix}`, firstName: 'Echo', lastName: 'Leader',
      department: 'Operations', position: 'Site Leader', hireDate: new Date('2026-03-05T00:00:00.000Z'), homeSiteId: siteA._id,
    });
    const empF = await Employee.create({
      category: EmployeeCategory.GUARD, status: EmployeeStatus.INACTIVE, employeeCode: `HRFF${suffix}`, firstName: 'Foxtrot', lastName: 'Unassigned',
      department: 'Operations', position: 'Guard', hireDate: new Date('2026-03-06T00:00:00.000Z'),
    });

    const contractBase = { contractType: 'Full-Time', wage: 5000, pensionEnrolled: true };
    await Contract.create({
      ...contractBase, employeeId: empA._id, contractStartDate: new Date('2026-01-01T00:00:00.000Z'), contractEndDate: new Date(now + 10 * day),
      department: 'IT', jobPosition: 'Engineer', status: 'ACTIVE',
    });
    await Contract.create({
      ...contractBase, employeeId: empB._id, contractType: 'Part-Time', wage: 3000, pensionEnrolled: false,
      contractStartDate: new Date('2025-01-01T00:00:00.000Z'), contractEndDate: new Date(now - 2 * day),
      department: 'Finance', jobPosition: 'Accountant', status: 'EXPIRED',
    });
    await Contract.create({
      ...contractBase, employeeId: empC._id, contractType: 'Contract', wage: 4000, contractStartDate: new Date('2026-03-01T00:00:00.000Z'),
      contractEndDate: new Date(now + 40 * day), department: 'Operations', jobPosition: 'Guard', status: 'ACTIVE',
    });
    await Guarantor.create({
      employeeId: empA._id, guarantorType: 'PERSON', fullName: 'Verified Guarantor', phone: '0911999999',
      verificationStatus: 'VERIFIED', documents: [{ url: '/private/g.pdf', fileName: 'g.pdf' }],
    });
    await Guarantor.create({
      employeeId: empB._id, guarantorType: 'PERSON', fullName: 'Pending Guarantor', phone: '0911888888',
      verificationStatus: 'PENDING', documents: [],
    });

    // ── Employee directory filters ───────────────────────────────────────
    const byPhone = await EmployeeService.getAll({ search: '0911223344', limit: 20 });
    ok(byPhone.pagination.total === 1 && byPhone.data[0].employeeCode === empA.employeeCode, 'employee search finds phone digits');
    const escaped = await EmployeeService.getAll({ search: '.*', page: 1, limit: 20 });
    ok(escaped.pagination.total === 0, 'employee search escapes regex metacharacters');
    const combined = await EmployeeService.getAll({
      department: 'IT', status: EmployeeStatus.ACTIVE, contractStatus: 'ACTIVE', guarantorStatus: 'VERIFIED',
      companyId: String(companyA._id), siteId: String(siteA._id), joinedFrom: '2026-01-01', joinedTo: '2026-01-01', page: 1, limit: 20,
    });
    ok(combined.pagination.total === 1 && combined.data[0].employeeCode === empA.employeeCode, 'employee combined filters return the exact match');
    const expired = await EmployeeService.getAll({ contractStatus: 'EXPIRED', page: 1, limit: 20 });
    ok(expired.pagination.total === 1 && expired.data[0].employeeCode === empB.employeeCode, 'employee contract status EXPIRED filter');
    const missingDocs = await EmployeeService.getAll({ guarantorStatus: 'MISSING_DOCUMENTS', page: 1, limit: 20 });
    ok(missingDocs.pagination.total === 1 && missingDocs.data[0].employeeCode === empB.employeeCode, 'employee guarantor MISSING_DOCUMENTS filter');
    const noGuarantor = await EmployeeService.getAll({ guarantorStatus: 'MISSING', page: 1, limit: 20 });
    ok(noGuarantor.data.some((e: any) => e.employeeCode === empD.employeeCode) && !noGuarantor.data.some((e: any) => e.employeeCode === empA.employeeCode), 'employee MISSING guarantor filter excludes verified guarantors');
    const noContract = await EmployeeService.getAll({ contractStatus: 'NONE', page: 1, limit: 20 });
    ok(noContract.data.some((e: any) => e.employeeCode === empD.employeeCode) && !noContract.data.some((e: any) => e.employeeCode === empA.employeeCode), 'employee NONE contract filter');
    const sorted = await EmployeeService.getAll({ sortBy: 'employeeCode', sortOrder: 'asc', page: 1, limit: 2 });
    ok(sorted.pagination.total === 6 && sorted.pagination.totalPages === 3 && sorted.data.length === 2 && sorted.data[0].employeeCode === empA.employeeCode, 'employee whitelisted sort and pagination');
    ok(combined.data.every((e: any) => e.salary === undefined && e.transportAllowance === undefined && e.bankName === undefined && e.bankBranch === undefined && e.accountNumber === undefined && e.documents === undefined), 'employee list omits salary, bank and document fields');
    await rejects400(() => EmployeeService.getAll({ joinedFrom: '2026-02-30' }), 'employee rejects an invalid calendar date');
    await rejects400(() => EmployeeService.getAll({ companyId: 'not-an-id' }), 'employee rejects an invalid company id');
    await rejects400(() => EmployeeService.getAll({ sortBy: 'bankName' }), 'employee rejects a non-whitelisted sort field');

    // ── Contract overview ────────────────────────────────────────────────
    const overview = await ContractService.getOverview({ page: 1, limit: 10, sortBy: 'employeeCode', sortOrder: 'asc' });
    ok(overview.pagination.total === 6 && overview.summary.total === 6 && overview.summary.active === 2 && overview.summary.expired === 1 && overview.summary.noContract === 3, 'contract overview totals cover all matching employees and statuses');
    const expiry15 = await ContractService.getOverview({ expiryWindow: 15, page: 1, limit: 20 });
    ok(expiry15.pagination.total === 1 && expiry15.data[0].employee.employeeCode === empA.employeeCode, 'contract expiry window includes 10-day expiry and excludes expired contracts');
    const expiry60 = await ContractService.getOverview({ expiryWindow: 60, page: 1, limit: 20 });
    ok(expiry60.pagination.total === 2 && expiry60.data.every((row: any) => row.contract?.status === 'ACTIVE'), 'contract expiry window includes both active future expiries');
    const noContractOverview = await ContractService.getOverview({ noContract: true, page: 1, limit: 20 });
    ok(noContractOverview.pagination.total === 3 && noContractOverview.data.every((row: any) => !row.contract), 'contract overview noContract filter returns only employees without contracts');
    const byName = await ContractService.getOverview({ search: 'Beta', page: 1, limit: 20 });
    ok(byName.pagination.total === 1 && byName.data[0].employee.employeeCode === empB.employeeCode, 'contract overview search includes employee name');
    const byCode = await ContractService.getOverview({ search: `HRFC${suffix}`, page: 1, limit: 20 });
    ok(byCode.pagination.total === 1 && byCode.data[0].employee.employeeCode === empC.employeeCode, 'contract overview search includes employee code');
    const byType = await ContractService.getOverview({ search: 'Part-Time', page: 1, limit: 20 });
    ok(byType.pagination.total === 1 && byType.data[0].employee.employeeCode === empB.employeeCode, 'contract overview search includes contract type');
    const overviewCombined = await ContractService.getOverview({
      department: 'IT', employeeStatus: 'ACTIVE', status: 'ACTIVE', contractType: 'Full-Time', expiryWindow: 15,
      position: 'Engineer', page: 1, limit: 20,
    });
    ok(overviewCombined.pagination.total === 1 && overviewCombined.data[0].employee.employeeCode === empA.employeeCode, 'contract overview combined filters return the exact match');
    const overviewEscaped = await ContractService.getOverview({ search: '.*', page: 1, limit: 20 });
    ok(overviewEscaped.pagination.total === 0, 'contract overview search escapes regex metacharacters');
    const overviewPage = await ContractService.getOverview({ page: 2, limit: 2, sortBy: 'employeeCode', sortOrder: 'asc' });
    ok(overviewPage.pagination.total === 6 && overviewPage.pagination.totalPages === 3 && overviewPage.data.length === 2 && overviewPage.data[0].employee.employeeCode === empC.employeeCode, 'contract overview pagination and sorting');
    ok(overview.data.every((row: any) => row.employee.bankName === undefined && row.employee.accountNumber === undefined && row.employee.documents === undefined && row.employee.salary === undefined), 'contract overview omits restricted employee bank and document fields');
    await rejects400(() => ContractService.getOverview({ endFrom: '2026-13-01' }), 'contract overview rejects an invalid calendar date');
    await rejects400(() => ContractService.getOverview({ minSalary: 100, maxSalary: 50 }), 'contract overview rejects an invalid salary range');

    // ── Recruitment candidates ───────────────────────────────────────────
    await Candidate.create({ firstName: 'Cand', lastName: 'One', position: 'Guard', stage: 'APPLICATION', appliedDate: new Date('2026-01-10T00:00:00.000Z') });
    await Candidate.create({ firstName: 'Cand', lastName: 'Two', position: 'Engineer', stage: 'INTERVIEW', appliedDate: new Date('2026-02-10T00:00:00.000Z') });
    await Candidate.create({ firstName: 'Cand', lastName: 'Three', position: 'Guard', stage: 'REJECTED', appliedDate: new Date('2026-03-10T00:00:00.000Z') });
    const candidates = await CandidateService.getAll({ page: 1, limit: 20 });
    ok(candidates.pagination.total === 3, 'candidate list pagination total');
    const candidateFiltered = await CandidateService.getAll({ stage: 'INTERVIEW', search: 'Cand', appliedFrom: '2026-02-01', appliedTo: '2026-02-28', page: 1, limit: 20 });
    ok(candidateFiltered.pagination.total === 1 && candidateFiltered.data[0].lastName === 'Two', 'candidate combined stage, search and date filters');
    const candidateEscaped = await CandidateService.getAll({ search: '.*', page: 1, limit: 20 });
    ok(candidateEscaped.pagination.total === 0, 'candidate search escapes regex metacharacters');
    await rejects400(() => CandidateService.getAll({ appliedFrom: '2026-02-30' }), 'candidate rejects an invalid calendar date');
    await rejects400(() => CandidateService.getAll({ stage: 'UNKNOWN' }), 'candidate rejects an invalid stage');

    // ── Guard roster filters and batched reads ───────────────────────────
    await GuardProfile.create({ employeeId: empC._id, position: 'GUARD', employmentType: 'PERMANENT' });
    await GuardProfile.create({ employeeId: empE._id, position: 'SITE_LEADER', employmentType: 'PERMANENT' });
    await GuardProfile.create({ employeeId: empF._id, position: 'GUARD', employmentType: 'PERMANENT' });
    const assignBase = { standardMonthlyHours: 240, hourlyRate: 100, effectiveFrom: new Date('2026-01-01T00:00:00.000Z'), isCurrent: true };
    await PrimarySiteAssignment.create({ ...assignBase, guardId: empC._id, siteId: siteB._id, role: 'GUARD', isPrimary: true });
    await PrimarySiteAssignment.create({ ...assignBase, guardId: empE._id, siteId: siteA._id, role: 'SITE_LEADER', isPrimary: true });
    const byRole = await GuardService.getAllGuards({ role: 'SITE_LEADER' });
    ok(byRole.length === 1 && byRole[0].employee.employeeCode === empE.employeeCode, 'guard roster role filter');
    const bySite = await GuardService.getAllGuards({ siteId: String(siteA._id) });
    ok(bySite.length === 1 && bySite[0].currentAssignments[0].siteId.siteName === 'Filter Site A', 'guard roster site filter uses current assignments');
    const unassigned = await GuardService.getAllGuards({ assignment: 'unassigned' });
    ok(unassigned.length === 1 && unassigned[0].employee.employeeCode === empF.employeeCode, 'guard roster unassigned filter excludes assigned guards');
    const impossible = await GuardService.getAllGuards({ assignment: 'unassigned', role: 'SITE_LEADER' });
    ok(impossible.length === 0, 'guard roster unassigned + role returns no contradictory rows');
    const guardEscaped = await GuardService.getAllGuards({ search: '.*' });
    ok(guardEscaped.length === 0, 'guard search escapes regex metacharacters');

    // ── Filtered exports and permission checks through the HTTP API ─────
    const password = await bcrypt.hash('Hr-Filters-Check-2026!', 10);
    await User.create({ email: `hrf-admin-${suffix}@vital-test.invalid`, password, firstName: 'Filter', lastName: 'Admin', role: 'SUPER_ADMIN' });
    await User.create({ email: `hrf-guard-${suffix}@vital-test.invalid`, password, firstName: 'Filter', lastName: 'Guard', role: 'GUARD' });
    const server = await new Promise<ReturnType<typeof app.listen>>((resolve, reject) => {
      const listener = app.listen(0, '127.0.0.1', () => resolve(listener));
      listener.on('error', reject);
    });
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Server did not bind to a port');
      const origin = `http://127.0.0.1:${address.port}`;
      async function login(email: string): Promise<string> {
        const response = await fetch(`${origin}/api/auth/login`, {
          method: 'POST', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ email, password: 'Hr-Filters-Check-2026!' }), signal: AbortSignal.timeout(15000),
        });
        const json = await response.json() as any;
        ok(response.status === 200 && !!json?.data?.token, `HTTP login succeeds for ${email}`);
        return json.data.token;
      }
      const adminToken = await login(`hrf-admin-${suffix}@vital-test.invalid`);
      const guardToken = await login(`hrf-guard-${suffix}@vital-test.invalid`);
      const headers = { Authorization: `Bearer ${adminToken}` };
      const overviewResponse = await fetch(`${origin}/api/contracts/overview?employeeStatus=ACTIVE&department=IT&limit=20`, { headers });
      const overviewJson = await overviewResponse.json() as any;
      ok(overviewResponse.status === 200 && overviewJson.pagination?.total === 1 && overviewJson.data[0]?.employee?.employeeCode === empA.employeeCode, 'HTTP contract overview returns filtered rows and totals');

      const employeeExport = await fetch(`${origin}/api/employees/export?search=Alpha`, { headers });
      const employeeCsv = await employeeExport.text();
      ok(employeeExport.status === 200 && employeeCsv.includes('Employee Master List') && employeeCsv.includes('Record Count') && employeeCsv.includes(empA.employeeCode) && !employeeCsv.includes(empB.employeeCode), 'employee CSV export uses the applied filter and includes report metadata');
      ok(!employeeCsv.includes('Restricted Bank') && !employeeCsv.includes('SECRET-ACCOUNT-123') && !employeeCsv.includes('Wage/Salary'), 'employee CSV export omits salary, bank and account fields');

      const contractExport = await fetch(`${origin}/api/contracts/export?search=Beta`, { headers });
      const contractCsv = await contractExport.text();
      ok(contractExport.status === 200 && contractCsv.includes('Contract Register Report') && contractCsv.includes(empB.employeeCode) && !contractCsv.includes(empA.employeeCode), 'contract CSV export uses the applied filter and includes report metadata');
      ok(!contractCsv.includes('Salary') && !contractCsv.includes('Wage') && !contractCsv.includes('Restricted Bank'), 'contract CSV export omits salary columns and restricted employee bank data');

      const guardDenied = await fetch(`${origin}/api/contracts/export?search=Beta`, { headers: { Authorization: `Bearer ${guardToken}` } });
      ok(guardDenied.status === 403, 'contract export is denied to a role without contract.read');
      const guardOverviewDenied = await fetch(`${origin}/api/contracts/overview`, { headers: { Authorization: `Bearer ${guardToken}` } });
      ok(guardOverviewDenied.status === 403, 'contract overview is denied to a role without contract.read');
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  } finally {
    await mongoose.connection.dropDatabase().catch(() => {});
    await mongoose.disconnect();
  }
  if (failed > 0) {
    console.error(`\n${failed} check(s) failed, ${passed} passed`);
    process.exit(1);
  }
  console.log(`\n${passed} checks passed, 0 failed`);
}

main().catch((error) => { console.error(error); process.exit(1); });
