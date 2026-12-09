"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SosController = void 0;
const sos_service_1 = require("./sos.service");
const ApiError_1 = require("../../common/ApiError");
const ctxOf = (req) => ({ ip: req.ip, userAgent: req.get('user-agent') || undefined });
class SosController {
    /** POST /api/sos { reason?, note? } — guard presses SOS. */
    static async raise(req, res, next) {
        try {
            if (!req.user)
                throw ApiError_1.ApiError.unauthorized();
            const { alert, created } = await sos_service_1.SosService.raise(req.user.userId, req.body || {}, ctxOf(req));
            res.status(created ? 201 : 200).json({ success: true, data: alert });
        }
        catch (error) {
            next(error);
        }
    }
    /** GET /api/sos/mine — guard's active alert + recent closed ones. */
    static async mine(req, res, next) {
        try {
            if (!req.user)
                throw ApiError_1.ApiError.unauthorized();
            res.json({ success: true, data: await sos_service_1.SosService.getMine(req.user.userId) });
        }
        catch (error) {
            next(error);
        }
    }
    /** POST /api/sos/:id/cancel — guard calls off a false alarm. */
    static async cancel(req, res, next) {
        try {
            if (!req.user)
                throw ApiError_1.ApiError.unauthorized();
            const data = await sos_service_1.SosService.cancel(req.user.userId, String(req.params.id), ctxOf(req));
            res.json({ success: true, data });
        }
        catch (error) {
            next(error);
        }
    }
    /** GET /api/sos?status=active|history|all&siteId&from&to&page&limit — ops console. */
    static async list(req, res, next) {
        try {
            if (!req.user)
                throw ApiError_1.ApiError.unauthorized();
            const q = req.query;
            const str = (v) => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
            const data = await sos_service_1.SosService.list({
                status: str(q.status),
                siteId: str(q.siteId),
                from: str(q.from),
                to: str(q.to),
                page: q.page ? parseInt(String(q.page), 10) : undefined,
                limit: q.limit ? parseInt(String(q.limit), 10) : undefined,
            });
            res.json({ success: true, data });
        }
        catch (error) {
            next(error);
        }
    }
    /** GET /api/sos/summary — counts for the sidebar badge and banner. */
    static async summary(_req, res, next) {
        try {
            res.json({ success: true, data: await sos_service_1.SosService.summary() });
        }
        catch (error) {
            next(error);
        }
    }
    /** POST /api/sos/:id/acknowledge — ops confirms someone is responding. */
    static async acknowledge(req, res, next) {
        try {
            if (!req.user)
                throw ApiError_1.ApiError.unauthorized();
            const data = await sos_service_1.SosService.acknowledge(String(req.params.id), req.user.userId, ctxOf(req));
            res.json({ success: true, data });
        }
        catch (error) {
            next(error);
        }
    }
    /** POST /api/sos/:id/resolve { note? } — ops closes the alert. */
    static async resolve(req, res, next) {
        try {
            if (!req.user)
                throw ApiError_1.ApiError.unauthorized();
            const note = typeof req.body?.note === 'string' ? req.body.note : undefined;
            const data = await sos_service_1.SosService.resolve(String(req.params.id), req.user.userId, note, ctxOf(req));
            res.json({ success: true, data });
        }
        catch (error) {
            next(error);
        }
    }
}
exports.SosController = SosController;
//# sourceMappingURL=sos.controller.js.map