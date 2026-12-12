import express from 'express';
import { getProfile, updateProfile, changePassword } from '../controllers/userController.js';
import { authMiddleware } from '../middleware/authMiddleware.js';
import { validate } from '../middleware/validationMiddleware.js';
import { userSchemas } from '../utils/validators.js';

const router = express.Router();

router.use(authMiddleware);

router.get('/profile', getProfile);
router.put('/profile', validate(userSchemas.updateProfile), updateProfile);
router.put('/password', validate(userSchemas.changePassword), changePassword);

export default router;
