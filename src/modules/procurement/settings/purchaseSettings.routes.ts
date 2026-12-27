import { Router } from 'express';
import { PurchaseSettingsController } from './purchaseSettings.controller';
import { authenticate } from '../../../middleware/auth';
import { authorize } from '../../../middleware/rbac';
import { PERMISSIONS } from '../../../types';

const router = Router();

router.use(authenticate);

router.get('/', authorize(PERMISSIONS.PURCHASE_READ, PERMISSIONS.SETTINGS_READ, PERMISSIONS.PURCHASE_SETTINGS), PurchaseSettingsController.get);
router.put('/', authorize(PERMISSIONS.PURCHASE_SETTINGS), PurchaseSettingsController.update);

export default router;
