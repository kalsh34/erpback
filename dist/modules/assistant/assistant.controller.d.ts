import { Request, Response, NextFunction } from 'express';
/** GET /api/assistant/status — is the assistant usable on this server? */
export declare const getStatus: (req: Request, res: Response) => void;
/** GET /api/assistant/suggestions — starter questions for the chat UI. */
export declare const getSuggestions: (_req: Request, res: Response) => void;
/**
 * POST /api/assistant/ask
 * Body: { question: string, language?: 'en' | 'am', stream?: boolean }
 *
 * With `stream: true` the answer arrives as server-sent events so the UI can
 * show each "reading <collection>…" step; otherwise a single JSON payload is
 * returned. Both paths produce the same result object.
 */
export declare const ask: (req: Request, res: Response, next: NextFunction) => Promise<void>;
//# sourceMappingURL=assistant.controller.d.ts.map