"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.FleetController = void 0;
const fleet_service_1 = require("./fleet.service");
const fleet_fuel_service_1 = require("./fleet.fuel.service");
const fleet_settings_service_1 = require("./fleet.settings.service");
const types_1 = require("../../types");
const AuditService_1 = require("../../core/audit/AuditService");
const ApiError_1 = require("../../common/ApiError");
const auditCtx = (req) => ({ ip: req.ip, ua: req.get('user-agent') });
const userId = (req) => req.user?.userId || '';
const canOverrideDriver = (req) => {
    const perms = req.user?.permissions ?? [];
    return perms.includes(types_1.PERMISSIONS.FLEET_FUEL_OVERRIDE) || perms.includes(types_1.PERMISSIONS.FLEET_MANAGE);
};
class FleetController {
    static async listVehicles(req, res, next) {
        try {
            res.json({ success: true, data: await fleet_service_1.FleetService.listVehicles(req.query) });
        }
        catch (error) {
            next(error);
        }
    }
    static async getVehicle(req, res, next) {
        try {
            res.json({ success: true, data: await fleet_service_1.FleetService.getVehicle(req.params.id) });
        }
        catch (error) {
            next(error);
        }
    }
    static async createVehicle(req, res, next) {
        try {
            res.status(201).json({ success: true, data: await fleet_service_1.FleetService.createVehicle(req.body, userId(req), auditCtx(req)) });
        }
        catch (error) {
            next(error);
        }
    }
    static async updateVehicle(req, res, next) {
        try {
            res.json({ success: true, data: await fleet_service_1.FleetService.updateVehicle(req.params.id, req.body, userId(req), auditCtx(req)) });
        }
        catch (error) {
            next(error);
        }
    }
    static async setVehicleStatus(req, res, next) {
        try {
            res.json({ success: true, data: await fleet_service_1.FleetService.setVehicleStatus(req.params.id, req.body?.status, userId(req), auditCtx(req)) });
        }
        catch (error) {
            next(error);
        }
    }
    static async listDrivers(req, res, next) {
        try {
            res.json({ success: true, data: await fleet_service_1.FleetService.listDrivers(req.query) });
        }
        catch (error) {
            next(error);
        }
    }
    static async createDriver(req, res, next) {
        try {
            res.status(201).json({ success: true, data: await fleet_service_1.FleetService.createDriver(req.body, userId(req), auditCtx(req)) });
        }
        catch (error) {
            next(error);
        }
    }
    static async updateDriver(req, res, next) {
        try {
            res.json({ success: true, data: await fleet_service_1.FleetService.updateDriver(req.params.id, req.body, userId(req), auditCtx(req)) });
        }
        catch (error) {
            next(error);
        }
    }
    static async listAssignments(req, res, next) {
        try {
            res.json({ success: true, data: await fleet_service_1.FleetService.listAssignments(req.query) });
        }
        catch (error) {
            next(error);
        }
    }
    static async createAssignment(req, res, next) {
        try {
            res.status(201).json({ success: true, data: await fleet_service_1.FleetService.createAssignment(req.body, userId(req), auditCtx(req)) });
        }
        catch (error) {
            next(error);
        }
    }
    static async endAssignment(req, res, next) {
        try {
            res.json({ success: true, data: await fleet_service_1.FleetService.endAssignment(req.params.id, req.body?.effectiveTo, userId(req), auditCtx(req)) });
        }
        catch (error) {
            next(error);
        }
    }
    static async listMaintenance(req, res, next) {
        try {
            res.json({ success: true, data: await fleet_service_1.FleetService.listMaintenance(req.query) });
        }
        catch (error) {
            next(error);
        }
    }
    static async createMaintenance(req, res, next) {
        try {
            res.status(201).json({ success: true, data: await fleet_service_1.FleetService.createMaintenance(req.body, userId(req), auditCtx(req)) });
        }
        catch (error) {
            next(error);
        }
    }
    static async updateMaintenance(req, res, next) {
        try {
            res.json({ success: true, data: await fleet_service_1.FleetService.updateMaintenance(req.params.id, req.body, userId(req), auditCtx(req)) });
        }
        catch (error) {
            next(error);
        }
    }
    static async listDocuments(req, res, next) {
        try {
            res.json({ success: true, data: await fleet_service_1.FleetService.listDocuments(req.params.vehicleId) });
        }
        catch (error) {
            next(error);
        }
    }
    static async createDocument(req, res, next) {
        try {
            res.status(201).json({ success: true, data: await fleet_service_1.FleetService.createDocument(req.body, userId(req), auditCtx(req)) });
        }
        catch (error) {
            next(error);
        }
    }
    static async deleteDocument(req, res, next) {
        try {
            res.json({ success: true, data: await fleet_service_1.FleetService.deleteDocument(req.params.id, userId(req), auditCtx(req)) });
        }
        catch (error) {
            next(error);
        }
    }
    static async scanExpiry(req, res, next) {
        try {
            res.json({ success: true, data: await fleet_service_1.FleetService.scanDocumentExpiry(userId(req)) });
        }
        catch (error) {
            next(error);
        }
    }
    // ── Fuel logs ──────────────────────────────────────────────────────
    static async listFuelLogs(req, res, next) {
        try {
            res.json({ success: true, data: await fleet_fuel_service_1.FleetFuelService.listFuelLogs(req.query) });
        }
        catch (error) {
            next(error);
        }
    }
    static async getFuelLog(req, res, next) {
        try {
            res.json({ success: true, data: await fleet_fuel_service_1.FleetFuelService.getFuelLog(req.params.id) });
        }
        catch (error) {
            next(error);
        }
    }
    static async createFuelLog(req, res, next) {
        try {
            res.status(201).json({
                success: true,
                data: await fleet_fuel_service_1.FleetFuelService.createFuelLog(req.body, userId(req), auditCtx(req), { allowDriverOverride: canOverrideDriver(req) }),
            });
        }
        catch (error) {
            next(error);
        }
    }
    static async updateFuelLog(req, res, next) {
        try {
            res.json({
                success: true,
                data: await fleet_fuel_service_1.FleetFuelService.updateFuelLog(req.params.id, req.body, userId(req), auditCtx(req), { allowDriverOverride: canOverrideDriver(req) }),
            });
        }
        catch (error) {
            next(error);
        }
    }
    static async deleteFuelLog(req, res, next) {
        try {
            res.json({ success: true, data: await fleet_fuel_service_1.FleetFuelService.deleteFuelLog(req.params.id, userId(req), auditCtx(req)) });
        }
        catch (error) {
            next(error);
        }
    }
    static async submitFuelLog(req, res, next) {
        try {
            res.json({ success: true, data: await fleet_fuel_service_1.FleetFuelService.submitFuelLog(req.params.id, userId(req), auditCtx(req)) });
        }
        catch (error) {
            next(error);
        }
    }
    static async approveFuelLog(req, res, next) {
        try {
            res.json({ success: true, data: await fleet_fuel_service_1.FleetFuelService.approveFuelLog(req.params.id, userId(req), auditCtx(req)) });
        }
        catch (error) {
            next(error);
        }
    }
    static async rejectFuelLog(req, res, next) {
        try {
            res.json({ success: true, data: await fleet_fuel_service_1.FleetFuelService.rejectFuelLog(req.params.id, req.body?.reason, userId(req), auditCtx(req)) });
        }
        catch (error) {
            next(error);
        }
    }
    static async uploadReceipt(req, res, next) {
        try {
            if (!req.file)
                throw ApiError_1.ApiError.badRequest('No receipt file provided.');
            const url = `/uploads/fleet/receipts/${req.file.filename}`;
            await AuditService_1.AuditService.log({
                userId: userId(req),
                action: 'FLEET_FUEL_RECEIPT_UPLOAD',
                entity: 'FuelLog',
                newValues: { fileName: req.file.originalname, url, size: req.file.size },
                ipAddress: req.ip,
                userAgent: req.get('user-agent'),
            });
            res.status(201).json({ success: true, data: { url, fileName: req.file.originalname } });
        }
        catch (error) {
            next(error);
        }
    }
    static async listAnomalies(req, res, next) {
        try {
            res.json({ success: true, data: await fleet_fuel_service_1.FleetFuelService.listAnomalies(req.query) });
        }
        catch (error) {
            next(error);
        }
    }
    static async reviewAnomaly(req, res, next) {
        try {
            res.json({
                success: true,
                data: await fleet_fuel_service_1.FleetFuelService.reviewAnomaly(req.params.id, req.params.code, req.body, userId(req), auditCtx(req)),
            });
        }
        catch (error) {
            next(error);
        }
    }
    // ── Settings and fuel price master ─────────────────────────────────
    static async getSettings(req, res, next) {
        try {
            res.json({ success: true, data: await fleet_settings_service_1.FleetSettingsService.getSettings() });
        }
        catch (error) {
            next(error);
        }
    }
    static async updateSettings(req, res, next) {
        try {
            res.json({ success: true, data: await fleet_settings_service_1.FleetSettingsService.updateSettings(req.body, userId(req), auditCtx(req)) });
        }
        catch (error) {
            next(error);
        }
    }
    static async resetSettings(req, res, next) {
        try {
            res.json({ success: true, data: await fleet_settings_service_1.FleetSettingsService.resetSettings(userId(req), auditCtx(req)) });
        }
        catch (error) {
            next(error);
        }
    }
    static async listPrices(req, res, next) {
        try {
            res.json({ success: true, data: await fleet_settings_service_1.FleetSettingsService.listPrices(req.query) });
        }
        catch (error) {
            next(error);
        }
    }
    static async resolvePrice(req, res, next) {
        try {
            res.json({
                success: true,
                data: await fleet_settings_service_1.FleetSettingsService.resolvePrice(String(req.query.fuelType || ''), req.query.date ? String(req.query.date) : undefined),
            });
        }
        catch (error) {
            next(error);
        }
    }
    static async createPrice(req, res, next) {
        try {
            res.status(201).json({ success: true, data: await fleet_settings_service_1.FleetSettingsService.createPrice(req.body, userId(req), auditCtx(req)) });
        }
        catch (error) {
            next(error);
        }
    }
    static async updatePrice(req, res, next) {
        try {
            res.json({ success: true, data: await fleet_settings_service_1.FleetSettingsService.updatePrice(req.params.id, req.body, userId(req), auditCtx(req)) });
        }
        catch (error) {
            next(error);
        }
    }
    static async deletePrice(req, res, next) {
        try {
            res.json({ success: true, data: await fleet_settings_service_1.FleetSettingsService.deletePrice(req.params.id, userId(req), auditCtx(req)) });
        }
        catch (error) {
            next(error);
        }
    }
}
exports.FleetController = FleetController;
//# sourceMappingURL=fleet.controller.js.map