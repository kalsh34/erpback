"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const guardPayroll_controller_1 = require("./guardPayroll.controller");
const auth_1 = require("../../middleware/auth");
const rbac_1 = require("../../middleware/rbac");
const types_1 = require("../../types");
const ApiError_1 = require("../../common/ApiError");
const router = (0, express_1.Router)();
router.use(auth_1.authenticate);
// Guard self-service never grants access to the all-employee payroll read surface.
router.get('/my', (0, rbac_1.authorize)(types_1.PERMISSIONS.GUARD_PAYROLL_READ), guardPayroll_controller_1.GuardPayrollController.myPayroll);
router.use((req, _res, next) => {
    if (req.user?.role === types_1.UserRole.GUARD)
        return next(ApiError_1.ApiError.forbidden('Use My Payroll to view your own financial records.'));
    next();
});
const READ = types_1.PERMISSIONS.GUARD_PAYROLL_READ;
const RATES = types_1.PERMISSIONS.GUARD_PAYROLL_RATES;
const CALCULATE = types_1.PERMISSIONS.GUARD_PAYROLL_CALCULATE;
const CHECK = types_1.PERMISSIONS.GUARD_PAYROLL_CHECK;
const APPROVE = types_1.PERMISSIONS.GUARD_PAYROLL_APPROVE;
const PAY = types_1.PERMISSIONS.GUARD_PAYROLL_PAY;
const RETURN = types_1.PERMISSIONS.GUARD_PAYROLL_RETURN;
router.get('/status', (0, rbac_1.authorize)(READ), guardPayroll_controller_1.GuardPayrollController.status);
router.get('/readiness', (0, rbac_1.authorize)(READ), guardPayroll_controller_1.GuardPayrollController.readiness);
// Engine configuration (transport %, divisors).
router.get('/config', (0, rbac_1.authorize)(READ), guardPayroll_controller_1.GuardPayrollController.getConfig);
router.put('/config', (0, rbac_1.authorize)(RATES), guardPayroll_controller_1.GuardPayrollController.updateConfig);
// Effective-dated site compensation — the payroll rate source of truth.
router.get('/compensations', (0, rbac_1.authorize)(READ), guardPayroll_controller_1.GuardPayrollController.listCompensations);
router.post('/compensations', (0, rbac_1.authorize)(RATES), guardPayroll_controller_1.GuardPayrollController.createCompensation);
router.patch('/compensations/:id', (0, rbac_1.authorize)(RATES), guardPayroll_controller_1.GuardPayrollController.updateCompensation);
router.delete('/compensations/:id', (0, rbac_1.authorize)(RATES), guardPayroll_controller_1.GuardPayrollController.deleteCompensation);
// Fill in the five rate tiers (male guard, female guard, site/shift leader, supervisor)
// for every active site, copying the site's current guard rate. Safe to re-run.
router.post('/compensations/seed-tiers', (0, rbac_1.authorize)(RATES), guardPayroll_controller_1.GuardPayrollController.seedCompensationTiers);
// Runs: calculate, lifecycle, history.
router.get('/', (0, rbac_1.authorize)(READ), guardPayroll_controller_1.GuardPayrollController.list);
router.post('/generate/:periodKey', (0, rbac_1.authorize)(CALCULATE), guardPayroll_controller_1.GuardPayrollController.createRun);
router.post('/runs', (0, rbac_1.authorize)(CALCULATE), guardPayroll_controller_1.GuardPayrollController.createRun);
router.get('/runs', (0, rbac_1.authorize)(READ), guardPayroll_controller_1.GuardPayrollController.listRuns);
router.get('/runs/:id', (0, rbac_1.authorize)(READ), guardPayroll_controller_1.GuardPayrollController.getRun);
router.post('/runs/:id/recalculate', (0, rbac_1.authorize)(CALCULATE), guardPayroll_controller_1.GuardPayrollController.recalculateRun);
router.delete('/runs/:id', (0, rbac_1.authorize)(CALCULATE), guardPayroll_controller_1.GuardPayrollController.deleteRun);
router.post('/runs/:id/submit', (0, rbac_1.authorize)(CALCULATE), guardPayroll_controller_1.GuardPayrollController.submitRun);
router.post('/runs/:id/check', (0, rbac_1.authorize)(CHECK), guardPayroll_controller_1.GuardPayrollController.checkRun);
router.post('/runs/:id/approve', (0, rbac_1.authorize)(APPROVE), guardPayroll_controller_1.GuardPayrollController.approveRun);
router.post('/runs/:id/return', (0, rbac_1.authorize)(RETURN), guardPayroll_controller_1.GuardPayrollController.returnRun);
router.post('/runs/:id/pay', (0, rbac_1.authorize)(PAY), guardPayroll_controller_1.GuardPayrollController.payRun);
router.get('/banks', (0, rbac_1.authorize)(READ), guardPayroll_controller_1.GuardPayrollController.banksInUse);
router.get('/runs/:id/export/bank', (0, rbac_1.authorize)(READ), guardPayroll_controller_1.GuardPayrollController.exportBank);
router.get('/runs/:id/export/tax', (0, rbac_1.authorize)(READ), guardPayroll_controller_1.GuardPayrollController.exportTax);
router.get('/runs/:id/export/pension', (0, rbac_1.authorize)(READ), guardPayroll_controller_1.GuardPayrollController.exportPension);
router.get('/records/:id', (0, rbac_1.authorize)(READ), guardPayroll_controller_1.GuardPayrollController.getRecord);
router.get('/records/:id/payslip', (0, rbac_1.authorize)(READ), guardPayroll_controller_1.GuardPayrollController.getPayslip);
// Attendance lock state for the attendance pages (read-level so Operations can see it).
router.get('/attendance-lock', (0, rbac_1.authorize)(READ), guardPayroll_controller_1.GuardPayrollController.attendanceLock);
exports.default = router;
//# sourceMappingURL=guardPayroll.routes.js.map