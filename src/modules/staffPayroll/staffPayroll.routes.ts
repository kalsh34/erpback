import { Router } from 'express';
import { StaffPayrollController } from './staffPayroll.controller';
import { authenticate } from '../../middleware/auth';
import { authorize } from '../../middleware/rbac';
import { PERMISSIONS } from '../../types';
import { secondPerson } from '../../core/access/secondPerson';

const router = Router();
router.use(authenticate);

const READ = PERMISSIONS.OFFICE_PAYROLL_READ;
const CALCULATE = PERMISSIONS.OFFICE_PAYROLL_CALCULATE;
const SUBMIT = PERMISSIONS.OFFICE_PAYROLL_SUBMIT;
const CHECK = PERMISSIONS.OFFICE_PAYROLL_CHECK;
const APPROVE = PERMISSIONS.OFFICE_PAYROLL_APPROVE;
const PAY = PERMISSIONS.OFFICE_PAYROLL_PAY;
const RETURN = PERMISSIONS.OFFICE_PAYROLL_RETURN;
const ENTER_OT = PERMISSIONS.OFFICE_PAYROLL_ENTER_OT;
const RATES = PERMISSIONS.OFFICE_PAYROLL_RATES;

router.get('/status', authorize(READ), StaffPayrollController.status);

// Runs: calculate, lifecycle, history.
router.get('/', authorize(READ), StaffPayrollController.list);
router.post('/generate/:periodKey', authorize(CALCULATE), StaffPayrollController.createRun);
router.post('/runs', authorize(CALCULATE), StaffPayrollController.createRun);
router.get('/runs', authorize(READ), StaffPayrollController.listRuns);
router.get('/runs/:id', authorize(READ), StaffPayrollController.getRun);
router.post('/runs/:id/recalculate', authorize(CALCULATE), StaffPayrollController.recalculateRun);
router.post('/runs/:id/submit', authorize(SUBMIT), StaffPayrollController.submitRun);
router.post('/runs/:id/check', authorize(CHECK), secondPerson('staff payroll'), StaffPayrollController.checkRun);
router.post('/runs/:id/approve', authorize(APPROVE), secondPerson('staff payroll'), StaffPayrollController.approveRun);
router.post('/runs/:id/return', authorize(RETURN), StaffPayrollController.returnRun);
router.post('/runs/:id/pay', authorize(PAY), StaffPayrollController.payRun);

router.get('/runs/:id/export/bank', authorize(PERMISSIONS.OFFICE_PAYROLL_EXPORT), StaffPayrollController.exportBank);
router.get('/runs/:id/export/tax', authorize(PERMISSIONS.OFFICE_PAYROLL_EXPORT), StaffPayrollController.exportTax);
router.get('/runs/:id/export/pension', authorize(PERMISSIONS.OFFICE_PAYROLL_EXPORT), StaffPayrollController.exportPension);

router.get('/records/:id', authorize(READ), StaffPayrollController.getRecord);
router.get('/records/:id/payslip', authorize(READ), StaffPayrollController.getPayslip);

// Staff overtime constants: standard monthly hours + one multiplier per OT type.
router.get('/config', authorize(READ), StaffPayrollController.getConfig);
router.put('/config', authorize(RATES), StaffPayrollController.updateConfig);

// Overtime (enters Gross and Taxable earnings) and bonus (outside the formula).
router.get('/overtime', authorize(READ), StaffPayrollController.listOvertime);
router.post('/overtime', authorize(ENTER_OT), StaffPayrollController.saveOvertime);
router.post('/overtime/:id/cancel', authorize(ENTER_OT), StaffPayrollController.cancelOvertime);

router.get('/bonuses', authorize(READ), StaffPayrollController.listBonuses);
router.post('/bonuses', authorize(PERMISSIONS.OFFICE_PAYROLL_BONUS), StaffPayrollController.saveBonus);
router.post('/bonuses/:id/cancel', authorize(PERMISSIONS.OFFICE_PAYROLL_BONUS), StaffPayrollController.cancelBonus);

export default router;
