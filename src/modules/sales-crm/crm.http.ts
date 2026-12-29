import { Request, Response, NextFunction } from 'express';
import { Ctx } from './crm.core';

/** Small helpers every CRM route file shares. */
export type Handler = (req: Request, ctx: Ctx) => Promise<unknown>;
export const ctxOf = (req: Request): Ctx => ({ userId: req.user?.userId, permissions: req.user?.permissions ?? [], ip: req.ip, ua: req.get('user-agent') });
export const run = (fn: Handler, status = 200) => async (req: Request, res: Response, next: NextFunction) => {
  try {
    if (req.method !== 'GET' && (!req.body || typeof req.body !== 'object' || Array.isArray(req.body))) req.body = {};
    res.status(status).json({ success: true, data: (await fn(req, ctxOf(req))) ?? null });
  } catch (e) { next(e); }
};
export const q = (req: Request, k: string) => (typeof req.query[k] === 'string' ? (req.query[k] as string).trim().slice(0, 200) : '');
/** The filters of a page, as a function, so lists, reports and the dashboard read them in the same way. */
export const asked = (req: Request) => (k: string) => q(req, k);
/** Sends a file that the browser must save, never run. */
export function download(res: Response, name: string, type: string, file: Buffer) {
  res.setHeader('Content-Type', type); res.setHeader('X-Content-Type-Options', 'nosniff'); res.setHeader('Cache-Control', 'private, no-store'); res.setHeader('Access-Control-Expose-Headers', 'Content-Disposition');
  res.setHeader('Content-Disposition', `attachment; filename="${name.replace(/[^\x20-\x7e]|["\\]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`); res.send(file);
}
export const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
