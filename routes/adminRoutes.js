import { Router } from 'express';
import { protect, allowRoles } from '../middleware/authMiddleware.js';
import { ROLES } from '../config/roles.js';
import { overview, listUsers, inviteUser, resendInvite, updateUser, updateMe } from '../controllers/adminController.js';
import { searchLookups } from '../controllers/lookupController.js';
import itemRoutes from './itemRoutes.js';

const router = Router();

// Everything in this router requires an admin.
router.use(protect, allowRoles(ROLES.ADMIN));

router.get('/overview', overview);
router.get('/users', listUsers);
router.post('/users', inviteUser);
router.post('/users/:id/invite', resendInvite);
router.patch('/users/:id', updateUser);
router.patch('/me', updateMe);

router.get('/lookups/:kind', searchLookups);
router.use('/items', itemRoutes);

export default router;
