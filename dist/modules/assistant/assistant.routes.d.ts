/**
 * AI assistant routes. Read-only by design: the only write this feature makes
 * is its own AuditLog entry.
 *
 *   GET  /api/assistant/status       → configured?, model, starter questions
 *   GET  /api/assistant/suggestions  → starter questions
 *   POST /api/assistant/ask          → answer + the queries that produced it
 */
declare const router: import("express-serve-static-core").Router;
export default router;
//# sourceMappingURL=assistant.routes.d.ts.map