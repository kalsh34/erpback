import { Router } from 'express';
import multer from 'multer';
import { GuardController } from './guard.controller';
import { authenticate } from '../../../middleware/auth';
import { authorize } from '../../../middleware/rbac';
import { PERMISSIONS } from '../../../types';
import { guardsOrNames, hideEmployeePay } from '../../../core/access/lookup';
import { keepSalary, ownRecord } from '../../../core/access/within';

const router = Router();
router.use(authenticate);

router.get('/', guardsOrNames, hideEmployeePay, GuardController.getAllGuards);
router.post('/register', authorize(PERMISSIONS.GUARD_REGISTER), GuardController.registerGuard);

const memoryUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024 },
});

// Changing a bank account needs the same two rights as on the guard's own form:
// editing the person and seeing their pay details.
const mayChangeAccounts = [authorize(PERMISSIONS.EMPLOYEE_UPDATE), authorize(PERMISSIONS.CONTRACT_READ)];
router.get('/bank-accounts', ...mayChangeAccounts, GuardController.bankAccountOverview);
router.get('/bank-accounts/empty-list', ...mayChangeAccounts, GuardController.bankAccountEmptyList);
router.post('/bank-accounts/preview', ...mayChangeAccounts, memoryUpload.single('file'), GuardController.previewBankAccounts);
router.post('/bank-accounts/save', ...mayChangeAccounts, memoryUpload.single('file'), GuardController.saveBankAccounts);

router.post('/import/preview', authorize(PERMISSIONS.GUARD_REGISTER, PERMISSIONS.EMPLOYEE_IMPORT), memoryUpload.single('file'), GuardController.previewImport);
router.post('/import/execute', authorize(PERMISSIONS.GUARD_REGISTER, PERMISSIONS.EMPLOYEE_IMPORT), memoryUpload.single('file'), GuardController.executeImport);
router.get('/:employeeId', authorize(PERMISSIONS.EMPLOYEE_READ, PERMISSIONS.GUARD_READ, PERMISSIONS.PORTAL_VIEW), ownRecord('employeeId'), hideEmployeePay, GuardController.getGuardDetail);
router.put('/:employeeId', authorize(PERMISSIONS.EMPLOYEE_UPDATE), keepSalary, GuardController.updateGuard);
router.post('/assign-site', authorize(PERMISSIONS.GUARD_ASSIGN_SITE), GuardController.assignSite);
router.get('/:guardId/sites', authorize(PERMISSIONS.EMPLOYEE_READ, PERMISSIONS.GUARD_READ, PERMISSIONS.PORTAL_VIEW), ownRecord('guardId'), GuardController.getGuardSites);
router.put('/site-assignment/:assignmentId/history', authorize(PERMISSIONS.GUARD_ASSIGN_SITE), GuardController.correctAssignment);
router.put('/site-assignment/:assignmentId/role', authorize(PERMISSIONS.GUARD_ASSIGN_SITE), GuardController.changeAssignmentRole);
router.delete('/site-assignment/:assignmentId', authorize(PERMISSIONS.GUARD_ASSIGN_SITE), GuardController.removeSiteAssignment);
router.put('/pay-rate/:assignmentId', authorize(PERMISSIONS.GUARD_PAYROLL_SITE_RATES), GuardController.updatePayRate);
router.put('/:employeeId/home-site', authorize(PERMISSIONS.EMPLOYEE_UPDATE), GuardController.setHomeSite);
router.put('/:guardId/primary-site', authorize(PERMISSIONS.GUARD_ASSIGN_SITE), GuardController.setPrimarySite);

export default router;
