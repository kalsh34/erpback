import { Router } from 'express';
import { GuardPayrollController } from './guardPayroll.controller';
import { authenticate } from '../../middleware/auth';
import { authorize } from '../../middleware/rbac';
import { PERMISSIONS, UserRole } from '../../types';
import { ApiError } from '../../common/ApiError';
import { secondPerson } from '../../core/access/secondPerson';

const router = Router();
router.use(authenticate);
// Guard self-service never grants access to the all-employee payroll read surface.
router.get('/my', authorize(PERMISSIONS.GUARD_PAYROLL_READ, PERMISSIONS.PORTAL_PAY), GuardPayrollController.myPayroll);
router.use((req, _res, next) => {
  if (req.user?.role === UserRole.GUARD) return next(ApiError.forbidden('Use My Payroll to view your own financial records.'));
  next();
});

const READ = PERMISSIONS.GUARD_PAYROLL_READ;
const RATES = PERMISSIONS.GUARD_PAYROLL_RATES;
const CALCULATE = PERMISSIONS.GUARD_PAYROLL_CALCULATE;
const CHECK = PERMISSIONS.GUARD_PAYROLL_CHECK;
const APPROVE = PERMISSIONS.GUARD_PAYROLL_APPROVE;
const PAY = PERMISSIONS.GUARD_PAYROLL_PAY;
const RETURN = PERMISSIONS.GUARD_PAYROLL_RETURN;

router.get('/status', authorize(READ), GuardPayrollController.status);
router.get('/readiness', authorize(READ), GuardPayrollController.readiness);

// Engine configuration (transport %, divisors).
router.get('/config', authorize(READ), GuardPayrollController.getConfig);
router.put('/config', authorize(RATES), GuardPayrollController.updateConfig);

// Effective-dated site compensation — the payroll rate source of truth.
router.get('/compensations', authorize(READ), GuardPayrollController.listCompensations);
router.post('/compensations', authorize(PERMISSIONS.GUARD_PAYROLL_SITE_RATES), GuardPayrollController.createCompensation);
router.patch('/compensations/:id', authorize(PERMISSIONS.GUARD_PAYROLL_SITE_RATES), GuardPayrollController.updateCompensation);
router.delete('/compensations/:id', authorize(PERMISSIONS.GUARD_PAYROLL_SITE_RATES), GuardPayrollController.deleteCompensation);
// Fill in the five rate tiers (male guard, female guard, site/shift leader, supervisor)
// for every active site, copying the site's current guard rate. Safe to re-run.
router.post('/compensations/seed-tiers', authorize(PERMISSIONS.GUARD_PAYROLL_SITE_RATES), GuardPayrollController.seedCompensationTiers);

// Runs: calculate, lifecycle, history.
router.get('/', authorize(READ), GuardPayrollController.list);
router.post('/generate/:periodKey', authorize(CALCULATE), GuardPayrollController.createRun);
router.post('/runs', authorize(CALCULATE), GuardPayrollController.createRun);
router.get('/runs', authorize(READ), GuardPayrollController.listRuns);
router.get('/runs/:id', authorize(READ), GuardPayrollController.getRun);
router.post('/runs/:id/recalculate', authorize(CALCULATE), GuardPayrollController.recalculateRun);
router.delete('/runs/:id', authorize(PERMISSIONS.GUARD_PAYROLL_DELETE), GuardPayrollController.deleteRun);
router.post('/runs/:id/submit', authorize(PERMISSIONS.GUARD_PAYROLL_SUBMIT), GuardPayrollController.submitRun);
router.post('/runs/:id/check', authorize(CHECK), secondPerson('guard payroll'), GuardPayrollController.checkRun);
router.post('/runs/:id/approve', authorize(APPROVE), secondPerson('guard payroll'), GuardPayrollController.approveRun);
router.post('/runs/:id/return', authorize(RETURN), GuardPayrollController.returnRun);
router.post('/runs/:id/pay', authorize(PAY), GuardPayrollController.payRun);

router.get('/banks', authorize(READ), GuardPayrollController.banksInUse);
router.get('/runs/:id/export/bank', authorize(PERMISSIONS.GUARD_PAYROLL_EXPORT), GuardPayrollController.exportBank);
router.get('/runs/:id/export/tax', authorize(PERMISSIONS.GUARD_PAYROLL_EXPORT), GuardPayrollController.exportTax);
router.get('/runs/:id/export/pension', authorize(PERMISSIONS.GUARD_PAYROLL_EXPORT), GuardPayrollController.exportPension);

router.get('/records/:id', authorize(READ), GuardPayrollController.getRecord);
router.get('/records/:id/payslip', authorize(READ), GuardPayrollController.getPayslip);

// Attendance lock state for the attendance pages (read-level so Operations can see it).
router.get('/attendance-lock', authorize(PERMISSIONS.GUARD_PAYROLL_READ, PERMISSIONS.GUARD_ATTENDANCE_READ), GuardPayrollController.attendanceLock);

export default router;
