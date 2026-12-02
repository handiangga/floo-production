import { Router } from 'express';
import { orders, refreshOrders } from '../controllers/ordersController.js';
import { auth } from '../middleware/auth.js';
import { asyncHandler } from '../utils/asyncHandler.js';
const router=Router();
router.get('/orders',auth,asyncHandler(orders));
router.post('/orders/refresh',auth,asyncHandler(refreshOrders));
export default router;
