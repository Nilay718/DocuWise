import express from 'express';
import workspaceController from '../controllers/workspaceController.js';

const router = express.Router();

router.get('/current', workspaceController.getCurrentWorkspace);
router.get('/current/storage', workspaceController.getCurrentWorkspaceStorage);

export default router;
