import { Request, Response, NextFunction } from 'express';
import { SosService } from './sos.service';
import { AuthUser } from '../../middleware/auth';
import { ApiError } from '../../common/ApiError';

interface AuthenticatedRequest extends Request {
  user?: AuthUser;
}

const ctxOf = (req: Request) => ({ ip: req.ip, userAgent: req.get('user-agent') || undefined });

export class SosController {
  /** POST /api/sos { reason?, note? } — guard presses SOS. */
  static async raise(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      if (!req.user) throw ApiError.unauthorized();
      const { alert, created } = await SosService.raise(req.user.userId, req.body || {}, ctxOf(req));
      res.status(created ? 201 : 200).json({ success: true, data: alert });
    } catch (error) { next(error); }
  }

  /** GET /api/sos/mine — guard's active alert + recent closed ones. */
  static async mine(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      if (!req.user) throw ApiError.unauthorized();
      res.json({ success: true, data: await SosService.getMine(req.user.userId) });
    } catch (error) { next(error); }
  }

  /** POST /api/sos/:id/cancel — guard calls off a false alarm. */
  static async cancel(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      if (!req.user) throw ApiError.unauthorized();
      const data = await SosService.cancel(req.user.userId, String(req.params.id), ctxOf(req));
      res.json({ success: true, data });
    } catch (error) { next(error); }
  }

  /** GET /api/sos?status=active|history|all&siteId&from&to&page&limit — ops console. */
  static async list(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      if (!req.user) throw ApiError.unauthorized();
      const q = req.query as Record<string, unknown>;
      const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
      const data = await SosService.list({
        status: str(q.status),
        siteId: str(q.siteId),
        from: str(q.from),
        to: str(q.to),
        page: q.page ? parseInt(String(q.page), 10) : undefined,
        limit: q.limit ? parseInt(String(q.limit), 10) : undefined,
      });
      res.json({ success: true, data });
    } catch (error) { next(error); }
  }

  /** GET /api/sos/summary — counts for the sidebar badge and banner. */
  static async summary(_req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      res.json({ success: true, data: await SosService.summary() });
    } catch (error) { next(error); }
  }

  /** POST /api/sos/:id/acknowledge — ops confirms someone is responding. */
  static async acknowledge(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      if (!req.user) throw ApiError.unauthorized();
      const data = await SosService.acknowledge(String(req.params.id), req.user.userId, ctxOf(req));
      res.json({ success: true, data });
    } catch (error) { next(error); }
  }

  /** POST /api/sos/:id/resolve { note? } — ops closes the alert. */
  static async resolve(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      if (!req.user) throw ApiError.unauthorized();
      const note = typeof req.body?.note === 'string' ? req.body.note : undefined;
      const data = await SosService.resolve(String(req.params.id), req.user.userId, note, ctxOf(req));
      res.json({ success: true, data });
    } catch (error) { next(error); }
  }
}
