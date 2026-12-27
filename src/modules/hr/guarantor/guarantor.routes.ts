import { Router } from 'express';
import { authenticate } from '../../../middleware/auth';
import { authorize } from '../../../middleware/rbac';
import { PERMISSIONS } from '../../../types';
import * as controller from './guarantor.controller';
import { statusNeeds } from '../../../core/access/within';
import { Guarantor } from '../../../models/Guarantor';

const router = Router();

router.use(authenticate);

router.get('/summary', authorize(PERMISSIONS.GUARANTOR_READ), controller.getSummaryByEmployee);
router.get('/employee/:employeeId', authorize(PERMISSIONS.GUARANTOR_READ), controller.getByEmployeeId);
router.get('/:id', authorize(PERMISSIONS.GUARANTOR_READ), controller.getById);
router.post('/', authorize(PERMISSIONS.GUARANTOR_MANAGE), statusNeeds(Guarantor, PERMISSIONS.GUARANTOR_VERIFY, 'verificationStatus'), controller.create);
router.put('/:id', authorize(PERMISSIONS.GUARANTOR_MANAGE), statusNeeds(Guarantor, PERMISSIONS.GUARANTOR_VERIFY, 'verificationStatus'), controller.update);
router.put('/:id/verify', authorize(PERMISSIONS.GUARANTOR_VERIFY), controller.verify);
router.put('/:id/reject', authorize(PERMISSIONS.GUARANTOR_REJECT), controller.reject);
router.delete('/:id', authorize(PERMISSIONS.GUARANTOR_DELETE), controller.remove);

export default router;
