import { Router } from 'express';
import { itemImageUpload } from '../config/uploads.js';
import { checkItemCode, createItem, deleteItem, getItem, listItems, nextItemCode, updateItem } from '../controllers/itemController.js';

// Mounted at /api/admin/items (admin-only via adminRoutes).
const router = Router();

router.get('/', listItems);
router.get('/next-code', nextItemCode);
router.get('/check-code', checkItemCode);
router.get('/:id', getItem);
router.post('/', itemImageUpload, createItem);
router.put('/:id', itemImageUpload, updateItem);
router.delete('/:id', deleteItem);

export default router;
