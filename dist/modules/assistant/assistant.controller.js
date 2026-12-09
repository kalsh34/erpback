"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ask = exports.getSuggestions = exports.getStatus = void 0;
const ApiError_1 = require("../../common/ApiError");
const env_1 = require("../../config/env");
const assistant_service_1 = require("./assistant.service");
const llmClient_1 = require("./llmClient");
/** GET /api/assistant/status — is the assistant usable on this server? */
const getStatus = (req, res) => {
    res.json({
        success: true,
        data: {
            configured: (0, llmClient_1.isAssistantConfigured)(),
            model: (0, llmClient_1.isAssistantConfigured)() ? env_1.config.ai.model : null,
            role: req.user?.role ?? null,
            suggestions: assistant_service_1.ASSISTANT_SUGGESTIONS,
        },
    });
};
exports.getStatus = getStatus;
/** GET /api/assistant/suggestions — starter questions for the chat UI. */
const getSuggestions = (_req, res) => {
    res.json({ success: true, data: { suggestions: assistant_service_1.ASSISTANT_SUGGESTIONS } });
};
exports.getSuggestions = getSuggestions;
/**
 * POST /api/assistant/ask
 * Body: { question: string, language?: 'en' | 'am', stream?: boolean }
 *
 * With `stream: true` the answer arrives as server-sent events so the UI can
 * show each "reading <collection>…" step; otherwise a single JSON payload is
 * returned. Both paths produce the same result object.
 */
const ask = async (req, res, next) => {
    const wantsStream = Boolean(req.body?.stream);
    const question = typeof req.body?.question === 'string' ? req.body.question : '';
    const language = req.body?.language === 'am' ? 'am' : 'en';
    const role = req.user?.role;
    const userId = req.user?.userId ?? '';
    const sendEvent = (event) => {
        res.write(`data: ${JSON.stringify(event)}\n\n`);
    };
    try {
        if (!req.user)
            throw ApiError_1.ApiError.unauthorized();
        if (!question.trim())
            throw ApiError_1.ApiError.badRequest('Ask a question first');
        if (!(0, llmClient_1.isAssistantConfigured)()) {
            throw new ApiError_1.ApiError(503, 'The AI assistant is not configured yet. An administrator must set AI_API_KEY on the server.');
        }
        if (!wantsStream) {
            const answer = await (0, assistant_service_1.askAssistant)({ question, role, userId, language });
            res.json({ success: true, data: answer });
            return;
        }
        res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
        res.setHeader('Cache-Control', 'no-cache, no-transform');
        res.setHeader('Connection', 'keep-alive');
        res.setHeader('X-Accel-Buffering', 'no');
        res.flushHeaders?.();
        const answer = await (0, assistant_service_1.askAssistant)({
            question,
            role,
            userId,
            language,
            onStep: (label) => sendEvent({ type: 'step', label }),
        });
        sendEvent({ type: 'answer', ...answer });
        res.end();
    }
    catch (error) {
        if (wantsStream && res.headersSent) {
            const message = error instanceof ApiError_1.ApiError ? error.message : 'The assistant failed to answer';
            sendEvent({ type: 'error', message });
            res.end();
            return;
        }
        next(error);
    }
};
exports.ask = ask;
//# sourceMappingURL=assistant.controller.js.map