"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const auth_1 = require("../../middleware/auth");
const rbac_1 = require("../../middleware/rbac");
const types_1 = require("../../types");
const assistant_controller_1 = require("./assistant.controller");
/**
 * AI assistant routes. Read-only by design: the only write this feature makes
 * is its own AuditLog entry.
 *
 *   GET  /api/assistant/status       → configured?, model, starter questions
 *   GET  /api/assistant/suggestions  → starter questions
 *   POST /api/assistant/ask          → answer + the queries that produced it
 */
const router = (0, express_1.Router)();
router.use(auth_1.authenticate);
router.get('/status', assistant_controller_1.getStatus);
router.get('/suggestions', assistant_controller_1.getSuggestions);
router.post('/ask', (0, rbac_1.authorize)(types_1.PERMISSIONS.ASSISTANT_USE), assistant_controller_1.ask);
exports.default = router;
//# sourceMappingURL=assistant.routes.js.map