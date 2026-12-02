import { Router } from 'express';
import { rateLimit } from 'express-rate-limit';
import { login,logout,me,publicConfig } from '../controllers/authController.js';
import { auth, requireAccessApprover } from '../middleware/auth.js';
import { decideAccessRequest, pendingAccessRequests } from '../services/accessRequests.js';
import { requireGoogleCredential } from '../middleware/validate.js';
import { asyncHandler } from '../utils/asyncHandler.js';
const router=Router();
const googleLoginLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: 'draft-8',
  legacyHeaders: false,
  message: { error: 'Terlalu banyak percobaan login. Coba lagi nanti.' }
});
router.post('/auth/google',googleLoginLimiter,requireGoogleCredential,asyncHandler(login));
router.post('/logout',logout);
router.get('/me',auth,me);
router.get('/public-config',publicConfig);
router.get('/access-requests', auth, requireAccessApprover, asyncHandler(async (req, res) => {
  res.set('Cache-Control', 'no-store').json({ requests: await pendingAccessRequests() });
}));
router.patch('/access-requests/:id', auth, requireAccessApprover, asyncHandler(async (req, res) => {
  const status = req.body?.status;
  if (!req.is('application/json') || !['approved', 'rejected'].includes(status)) {
    return res.status(400).json({ error: 'Keputusan akses tidak valid' });
  }
  await decideAccessRequest(req.params.id, status);
  res.json({ ok: true });
}));
export default router;
