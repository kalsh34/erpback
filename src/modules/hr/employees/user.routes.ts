import { Router } from 'express';
import { UserController } from './user.controller';
import { authenticate } from '../../../middleware/auth';
import { authorize } from '../../../middleware/rbac';
import { PERMISSIONS } from '../../../types';

const router = Router();

router.use(authenticate);

router.get('/roles', authorize(PERMISSIONS.USER_READ), UserController.getRoles);
router.get('/module-access', authorize(PERMISSIONS.USER_READ), UserController.getModuleAccess);
router.get('/', authorize(PERMISSIONS.USER_READ), UserController.getAll);
router.get('/access-catalog', authorize(PERMISSIONS.USER_READ), UserController.accessCatalog);
router.put('/access-policy', authorize(PERMISSIONS.USER_ACCESS), UserController.setPolicy);
router.get('/:id', authorize(PERMISSIONS.USER_READ), UserController.getById);
router.get('/:id/history', authorize(PERMISSIONS.USER_READ), UserController.history);
router.post('/', authorize(PERMISSIONS.USER_CREATE), UserController.create);
router.put('/:id', authorize(PERMISSIONS.USER_UPDATE), UserController.update);
router.delete('/:id', authorize(PERMISSIONS.USER_DELETE), UserController.delete);
router.put('/:id/access', authorize(PERMISSIONS.USER_ACCESS), UserController.setAccess);
router.put('/:id/password', authorize(PERMISSIONS.USER_PASSWORD), UserController.resetPassword);
router.put('/:id/activate', authorize(PERMISSIONS.USER_STATUS), UserController.activate);
router.put('/:id/deactivate', authorize(PERMISSIONS.USER_STATUS), UserController.deactivate);

export default router;
