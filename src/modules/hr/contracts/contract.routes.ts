import { Router } from 'express';
import { ContractController } from './contract.controller';
import { authenticate } from '../../../middleware/auth';
import { authorize } from '../../../middleware/rbac';
import { PERMISSIONS } from '../../../types';

const router = Router();
router.use(authenticate);

router.get('/overview', authorize(PERMISSIONS.CONTRACT_READ), ContractController.getOverview);
router.get('/export', authorize(PERMISSIONS.CONTRACT_EXPORT), ContractController.exportCsv);
router.get('/', authorize(PERMISSIONS.CONTRACT_READ), ContractController.getAll);
router.get('/employee/:employeeId', authorize(PERMISSIONS.CONTRACT_READ), ContractController.getByEmployee);
router.get('/employee/:employeeId/salary-history', authorize(PERMISSIONS.CONTRACT_READ), ContractController.getSalaryHistory);
router.post('/', authorize(PERMISSIONS.CONTRACT_CREATE), ContractController.create);
router.put('/:id', authorize(PERMISSIONS.CONTRACT_UPDATE), ContractController.update);
router.delete('/:id', authorize(PERMISSIONS.CONTRACT_DELETE), ContractController.delete);

export default router;
