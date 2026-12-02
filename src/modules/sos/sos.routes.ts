import { Router } from 'express';
import { SosController } from './sos.controller';
import { authenticate } from '../../middleware/auth';
import { authorize } from '../../middleware/rbac';
import { PERMISSIONS } from '../../types';

const router = Router();
router.use(authenticate);

// Guard portal — only the guard who raised it can read/cancel their alert.
router.post('/', authorize(PERMISSIONS.SOS_RAISE), SosController.raise);
router.get('/mine', authorize(PERMISSIONS.SOS_RAISE), SosController.mine);
router.post('/:id/cancel', authorize(PERMISSIONS.SOS_RAISE), SosController.cancel);

// Operations module — read the console, acknowledge/resolve alerts.
router.get('/summary', authorize(PERMISSIONS.SOS_READ), SosController.summary);
router.get('/', authorize(PERMISSIONS.SOS_READ), SosController.list);
router.post('/:id/acknowledge', authorize(PERMISSIONS.SOS_MANAGE), SosController.acknowledge);
router.post('/:id/resolve', authorize(PERMISSIONS.SOS_MANAGE), SosController.resolve);

export default router;
