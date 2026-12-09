import { Router } from 'express';
import { authenticate } from '../../middleware/auth';
import { authorize } from '../../middleware/rbac';
import { PERMISSIONS } from '../../types';
import { ask, getStatus, getSuggestions } from './assistant.controller';

/**
 * AI assistant routes. Read-only by design: the only write this feature makes
 * is its own AuditLog entry.
 *
 *   GET  /api/assistant/status       → configured?, model, starter questions
 *   GET  /api/assistant/suggestions  → starter questions
 *   POST /api/assistant/ask          → answer + the queries that produced it
 */
const router = Router();

router.use(authenticate);

router.get('/status', getStatus);
router.get('/suggestions', getSuggestions);
router.post('/ask', authorize(PERMISSIONS.ASSISTANT_USE), ask);

export default router;
