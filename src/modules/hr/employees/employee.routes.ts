import { Router } from 'express';
import multer from 'multer';
import { EmployeeController } from './employee.controller';
import { authenticate } from '../../../middleware/auth';
import { authorize } from '../../../middleware/rbac';
import { PERMISSIONS } from '../../../types';
import { employeesOrNames, hideEmployeePay } from '../../../core/access/lookup';
import { keepSalary } from '../../../core/access/within';

const router = Router();
router.use(authenticate);

router.get('/guards', authorize(PERMISSIONS.EMPLOYEE_READ), hideEmployeePay, EmployeeController.getGuards);
router.get('/office-staff', authorize(PERMISSIONS.EMPLOYEE_READ), hideEmployeePay, EmployeeController.getOfficeStaff);
router.get('/export', authorize(PERMISSIONS.EMPLOYEE_EXPORT), EmployeeController.exportCsv);
router.get('/duplicates/scan', authorize(PERMISSIONS.EMPLOYEE_READ), EmployeeController.duplicateScan);
router.post('/duplicates/check', authorize(PERMISSIONS.EMPLOYEE_READ, PERMISSIONS.EMPLOYEE_CREATE), EmployeeController.duplicateCheck);
router.post('/duplicates/check-guarantor', authorize(PERMISSIONS.EMPLOYEE_READ, PERMISSIONS.GUARANTOR_READ), EmployeeController.guarantorDuplicateCheck);
router.get('/analytics/summary', authorize(PERMISSIONS.EMPLOYEE_READ), EmployeeController.analytics);
// Office staff from a spreadsheet; guards have their own import under /guards.
const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: 15 * 1024 * 1024, files: 1 } });
router.get('/import/template', authorize(PERMISSIONS.EMPLOYEE_IMPORT), EmployeeController.staffImportTemplate);
router.post('/import/preview', authorize(PERMISSIONS.EMPLOYEE_IMPORT), upload.single('file'), EmployeeController.previewStaffImport);
router.post('/import/save', authorize(PERMISSIONS.EMPLOYEE_IMPORT), upload.single('file'), EmployeeController.saveStaffImport);
router.get('/:id/detail', authorize(PERMISSIONS.EMPLOYEE_READ), hideEmployeePay, EmployeeController.getDetail);
router.get('/', employeesOrNames, hideEmployeePay, EmployeeController.getAll);
router.get('/:id', employeesOrNames, hideEmployeePay, EmployeeController.getById);
router.post('/', authorize(PERMISSIONS.EMPLOYEE_CREATE), keepSalary, EmployeeController.create);
router.put('/:id', authorize(PERMISSIONS.EMPLOYEE_UPDATE), keepSalary, EmployeeController.update);
router.put('/:id/status', authorize(PERMISSIONS.EMPLOYEE_STATUS), EmployeeController.changeStatus);
router.delete('/:id', authorize(PERMISSIONS.EMPLOYEE_DELETE), EmployeeController.delete);

export default router;
