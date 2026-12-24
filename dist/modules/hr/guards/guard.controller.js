"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.GuardController = void 0;
const guard_service_1 = require("./guard.service");
const guardImport_service_1 = require("./guardImport.service");
const types_1 = require("../../../types");
const canSeeGuardRates = (req) => !!req.user?.permissions?.includes(types_1.PERMISSIONS.GUARD_PAYROLL_RATES);
const hideAssignmentRates = (assignment) => {
    if (assignment) {
        assignment.hourlyRate = undefined;
        assignment.transportAllowance = undefined;
    }
};
class GuardController {
    static async registerGuard(req, res, next) {
        try {
            const result = await guard_service_1.GuardService.registerGuard(req.body, {
                userId: req.user?.userId || '',
                ip: req.ip,
                ua: req.get('user-agent'),
            });
            res.status(201).json({ success: true, data: result });
        }
        catch (error) {
            next(error);
        }
    }
    static async assignSite(req, res, next) {
        try {
            const assignment = await guard_service_1.GuardService.assignSite(req.body, {
                userId: req.user?.userId || '',
                ip: req.ip,
                ua: req.get('user-agent'),
            });
            res.status(201).json({ success: true, data: assignment });
        }
        catch (error) {
            next(error);
        }
    }
    static async getGuardSites(req, res, next) {
        try {
            const sites = await guard_service_1.GuardService.getGuardSites(req.params.guardId);
            if (!canSeeGuardRates(req))
                sites.forEach(hideAssignmentRates);
            res.json({ success: true, data: sites });
        }
        catch (error) {
            next(error);
        }
    }
    static async removeSiteAssignment(req, res, next) {
        try {
            const assignment = await guard_service_1.GuardService.removeSiteAssignment(req.params.assignmentId, {
                userId: req.user?.userId || '',
                ip: req.ip,
                ua: req.get('user-agent'),
            });
            res.json({ success: true, data: assignment });
        }
        catch (error) {
            next(error);
        }
    }
    static async getAllGuards(req, res, next) {
        try {
            const guards = await guard_service_1.GuardService.getAllGuards({
                siteId: typeof req.query.siteId === 'string' ? req.query.siteId : undefined,
                assignment: typeof req.query.assignment === 'string' ? req.query.assignment : undefined,
                status: typeof req.query.status === 'string' ? req.query.status : undefined,
                search: typeof req.query.search === 'string' ? req.query.search : undefined,
                role: typeof req.query.role === 'string' ? req.query.role : undefined,
            });
            if (!canSeeGuardRates(req)) {
                for (const row of guards) {
                    if (row.profile) {
                        row.profile.rate = undefined;
                        row.profile.transportAllowance = undefined;
                    }
                    for (const assignment of row.currentAssignments)
                        hideAssignmentRates(assignment);
                }
            }
            res.json({ success: true, data: guards });
        }
        catch (error) {
            next(error);
        }
    }
    static async getGuardDetail(req, res, next) {
        try {
            const detail = await guard_service_1.GuardService.getGuardDetail(req.params.employeeId);
            if (!canSeeGuardRates(req) && detail) {
                if (detail.profile) {
                    detail.profile.rate = undefined;
                    detail.profile.transportAllowance = undefined;
                }
                detail.assignments.forEach(hideAssignmentRates);
            }
            res.json({ success: true, data: detail });
        }
        catch (error) {
            next(error);
        }
    }
    static async updateGuard(req, res, next) {
        try {
            const guard = await guard_service_1.GuardService.updateGuard(req.params.employeeId, req.body, {
                userId: req.user?.userId || '',
                ip: req.ip,
                ua: req.get('user-agent'),
            });
            res.json({ success: true, data: guard });
        }
        catch (error) {
            next(error);
        }
    }
    static async updatePayRate(req, res, next) {
        try {
            const assignment = await guard_service_1.GuardService.updateGuardPayRate(req.params.assignmentId, req.body.hourlyRate, {
                userId: req.user?.userId || '',
                ip: req.ip,
                ua: req.get('user-agent'),
            });
            res.json({ success: true, data: assignment });
        }
        catch (error) {
            next(error);
        }
    }
    static async setHomeSite(req, res, next) {
        try {
            const employee = await guard_service_1.GuardService.setHomeSite(req.params.employeeId, req.body.homeSiteId, {
                userId: req.user?.userId || '',
                ip: req.ip,
                ua: req.get('user-agent'),
            });
            res.json({ success: true, data: employee });
        }
        catch (error) {
            next(error);
        }
    }
    static async correctAssignment(req, res, next) {
        try {
            const row = await guard_service_1.GuardService.correctAssignment(req.params.assignmentId, req.body, {
                userId: req.user?.userId || '', ip: req.ip, ua: req.get('user-agent'),
            });
            res.json({ success: true, data: row });
        }
        catch (error) {
            next(error);
        }
    }
    static async changeAssignmentRole(req, res, next) {
        try {
            const data = await guard_service_1.GuardService.changeAssignmentRole(req.params.assignmentId, req.body, {
                userId: req.user?.userId || '', ip: req.ip, ua: req.get('user-agent'),
            });
            res.json({ success: true, data });
        }
        catch (error) {
            next(error);
        }
    }
    static async setPrimarySite(req, res, next) {
        try {
            const assignment = await guard_service_1.GuardService.setPrimarySite(req.params.guardId, req.body.siteId, {
                userId: req.user?.userId || '',
                ip: req.ip,
                ua: req.get('user-agent'),
            });
            res.json({ success: true, data: assignment });
        }
        catch (error) {
            next(error);
        }
    }
    static async previewImport(req, res, next) {
        try {
            if (!req.file || !req.file.buffer) {
                res.status(400).json({ success: false, message: 'No spreadsheet file uploaded' });
                return;
            }
            const preview = await guardImport_service_1.GuardImportService.previewSheet(req.file.buffer);
            res.json({ success: true, data: preview });
        }
        catch (error) {
            next(error);
        }
    }
    static async executeImport(req, res, next) {
        try {
            let rows = req.body.rows;
            if (!rows && req.file && req.file.buffer) {
                const preview = await guardImport_service_1.GuardImportService.previewSheet(req.file.buffer);
                rows = preview.rows;
            }
            if (!rows || !Array.isArray(rows) || rows.length === 0) {
                res.status(400).json({ success: false, message: 'No guard rows to import' });
                return;
            }
            const result = await guardImport_service_1.GuardImportService.executeImport(rows, {
                userId: req.user?.userId || '',
                ip: req.ip,
                ua: req.get('user-agent'),
            });
            res.status(201).json({ success: true, data: result });
        }
        catch (error) {
            next(error);
        }
    }
}
exports.GuardController = GuardController;
//# sourceMappingURL=guard.controller.js.map