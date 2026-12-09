import { Request, Response, NextFunction } from 'express';
import { ApiError } from '../../common/ApiError';
import { config } from '../../config/env';
import { UserRole } from '../../types';
import { ASSISTANT_SUGGESTIONS, askAssistant } from './assistant.service';
import { isAssistantConfigured } from './llmClient';

/** GET /api/assistant/status — is the assistant usable on this server? */
export const getStatus = (req: Request, res: Response) => {
  res.json({
    success: true,
    data: {
      configured: isAssistantConfigured(),
      model: isAssistantConfigured() ? config.ai.model : null,
      role: req.user?.role ?? null,
      suggestions: ASSISTANT_SUGGESTIONS,
    },
  });
};

/** GET /api/assistant/suggestions — starter questions for the chat UI. */
export const getSuggestions = (_req: Request, res: Response) => {
  res.json({ success: true, data: { suggestions: ASSISTANT_SUGGESTIONS } });
};

/**
 * POST /api/assistant/ask
 * Body: { question: string, language?: 'en' | 'am', stream?: boolean }
 *
 * With `stream: true` the answer arrives as server-sent events so the UI can
 * show each "reading <collection>…" step; otherwise a single JSON payload is
 * returned. Both paths produce the same result object.
 */
export const ask = async (req: Request, res: Response, next: NextFunction) => {
  const wantsStream = Boolean(req.body?.stream);
  const question = typeof req.body?.question === 'string' ? req.body.question : '';
  const language = req.body?.language === 'am' ? 'am' : 'en';
  const role = req.user?.role as UserRole;
  const userId = req.user?.userId ?? '';

  const sendEvent = (event: Record<string, unknown>) => {
    res.write(`data: ${JSON.stringify(event)}\n\n`);
  };

  try {
    if (!req.user) throw ApiError.unauthorized();
    if (!question.trim()) throw ApiError.badRequest('Ask a question first');
    if (!isAssistantConfigured()) {
      throw new ApiError(
        503,
        'The AI assistant is not configured yet. An administrator must set AI_API_KEY on the server.',
      );
    }

    if (!wantsStream) {
      const answer = await askAssistant({ question, role, userId, language });
      res.json({ success: true, data: answer });
      return;
    }

    res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    res.setHeader('Cache-Control', 'no-cache, no-transform');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('X-Accel-Buffering', 'no');
    res.flushHeaders?.();

    const answer = await askAssistant({
      question,
      role,
      userId,
      language,
      onStep: (label) => sendEvent({ type: 'step', label }),
    });

    sendEvent({ type: 'answer', ...answer });
    res.end();
  } catch (error) {
    if (wantsStream && res.headersSent) {
      const message = error instanceof ApiError ? error.message : 'The assistant failed to answer';
      sendEvent({ type: 'error', message });
      res.end();
      return;
    }
    next(error);
  }
};
