import { Request, Response, NextFunction } from 'express';
import { AuthUser } from '../../middleware/auth';
interface AuthenticatedRequest extends Request {
    user?: AuthUser;
}
export declare class SosController {
    /** POST /api/sos { reason?, note? } — guard presses SOS. */
    static raise(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void>;
    /** GET /api/sos/mine — guard's active alert + recent closed ones. */
    static mine(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void>;
    /** POST /api/sos/:id/cancel — guard calls off a false alarm. */
    static cancel(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void>;
    /** GET /api/sos?status=active|history|all&siteId&from&to&page&limit — ops console. */
    static list(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void>;
    /** GET /api/sos/summary — counts for the sidebar badge and banner. */
    static summary(_req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void>;
    /** POST /api/sos/:id/acknowledge — ops confirms someone is responding. */
    static acknowledge(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void>;
    /** POST /api/sos/:id/resolve { note? } — ops closes the alert. */
    static resolve(req: AuthenticatedRequest, res: Response, next: NextFunction): Promise<void>;
}
export {};
//# sourceMappingURL=sos.controller.d.ts.map