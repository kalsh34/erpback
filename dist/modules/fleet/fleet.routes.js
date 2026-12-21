"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = require("express");
const multer_1 = __importDefault(require("multer"));
const path_1 = __importDefault(require("path"));
const fs_1 = __importDefault(require("fs"));
const fleet_controller_1 = require("./fleet.controller");
const auth_1 = require("../../middleware/auth");
const rbac_1 = require("../../middleware/rbac");
const types_1 = require("../../types");
const ApiError_1 = require("../../common/ApiError");
const router = (0, express_1.Router)();
router.use(auth_1.authenticate);
const READ = types_1.PERMISSIONS.FLEET_READ;
const MANAGE = types_1.PERMISSIONS.FLEET_MANAGE;
const ASSIGN = types_1.PERMISSIONS.FLEET_ASSIGN;
const FUEL_MANAGE = types_1.PERMISSIONS.FLEET_FUEL_MANAGE;
const FUEL_APPROVE = types_1.PERMISSIONS.FLEET_FUEL_APPROVE;
const SETTINGS_MANAGE = types_1.PERMISSIONS.FLEET_SETTINGS_MANAGE;
// Receipt photos live beside the existing uploads folder so /uploads serves them.
const receiptDir = path_1.default.join(process.cwd(), 'uploads', 'fleet', 'receipts');
if (!fs_1.default.existsSync(receiptDir))
    fs_1.default.mkdirSync(receiptDir, { recursive: true });
const receiptUpload = (0, multer_1.default)({
    storage: multer_1.default.diskStorage({
        destination: (_req, _file, cb) => cb(null, receiptDir),
        filename: (_req, file, cb) => {
            const unique = Date.now() + '-' + Math.round(Math.random() * 1E9);
            cb(null, unique + path_1.default.extname(file.originalname).toLowerCase());
        },
    }),
    limits: { fileSize: 10 * 1024 * 1024 },
    fileFilter: (_req, file, cb) => {
        const allowed = ['.jpg', '.jpeg', '.png', '.webp', '.pdf'];
        const ext = path_1.default.extname(file.originalname).toLowerCase();
        if (allowed.includes(ext))
            cb(null, true);
        else
            cb(new Error('Receipt file type is not allowed. Use JPG, PNG, WebP or PDF.'));
    },
});
const uploadReceipt = (req, res, next) => {
    receiptUpload.single('receipt')(req, res, (err) => {
        if (err)
            return next(ApiError_1.ApiError.badRequest(err.message || 'Receipt upload failed.'));
        next();
    });
};
// Vehicles
router.get('/vehicles', (0, rbac_1.authorize)(READ), fleet_controller_1.FleetController.listVehicles);
router.get('/vehicles/:id', (0, rbac_1.authorize)(READ), fleet_controller_1.FleetController.getVehicle);
router.post('/vehicles', (0, rbac_1.authorize)(MANAGE), fleet_controller_1.FleetController.createVehicle);
router.put('/vehicles/:id', (0, rbac_1.authorize)(MANAGE), fleet_controller_1.FleetController.updateVehicle);
router.patch('/vehicles/:id/status', (0, rbac_1.authorize)(MANAGE), fleet_controller_1.FleetController.setVehicleStatus);
// Drivers (linked to Employees — no duplicate identity system)
router.get('/drivers', (0, rbac_1.authorize)(READ), fleet_controller_1.FleetController.listDrivers);
router.post('/drivers', (0, rbac_1.authorize)(MANAGE), fleet_controller_1.FleetController.createDriver);
router.put('/drivers/:id', (0, rbac_1.authorize)(MANAGE), fleet_controller_1.FleetController.updateDriver);
// Assignments (effective-dated, overlap-safe)
router.get('/assignments', (0, rbac_1.authorize)(READ), fleet_controller_1.FleetController.listAssignments);
router.post('/assignments', (0, rbac_1.authorize)(ASSIGN), fleet_controller_1.FleetController.createAssignment);
router.post('/assignments/:id/end', (0, rbac_1.authorize)(ASSIGN), fleet_controller_1.FleetController.endAssignment);
// Maintenance
router.get('/maintenance', (0, rbac_1.authorize)(READ), fleet_controller_1.FleetController.listMaintenance);
router.post('/maintenance', (0, rbac_1.authorize)(MANAGE), fleet_controller_1.FleetController.createMaintenance);
router.put('/maintenance/:id', (0, rbac_1.authorize)(MANAGE), fleet_controller_1.FleetController.updateMaintenance);
// Vehicle documents (files uploaded through the existing /api/files flow)
router.get('/vehicles/:vehicleId/documents', (0, rbac_1.authorize)(READ), fleet_controller_1.FleetController.listDocuments);
router.post('/documents', (0, rbac_1.authorize)(MANAGE), fleet_controller_1.FleetController.createDocument);
router.delete('/documents/:id', (0, rbac_1.authorize)(MANAGE), fleet_controller_1.FleetController.deleteDocument);
// Expiry notification scan (idempotent; raises WARNING notifications to admins)
router.post('/documents/scan-expiry', (0, rbac_1.authorize)(MANAGE), fleet_controller_1.FleetController.scanExpiry);
// Fuel logs
router.get('/fuel/logs', (0, rbac_1.authorize)(READ), fleet_controller_1.FleetController.listFuelLogs);
router.get('/fuel/logs/:id', (0, rbac_1.authorize)(READ), fleet_controller_1.FleetController.getFuelLog);
router.post('/fuel/logs', (0, rbac_1.authorize)(FUEL_MANAGE, MANAGE), fleet_controller_1.FleetController.createFuelLog);
router.put('/fuel/logs/:id', (0, rbac_1.authorize)(FUEL_MANAGE, MANAGE), fleet_controller_1.FleetController.updateFuelLog);
router.delete('/fuel/logs/:id', (0, rbac_1.authorize)(FUEL_MANAGE, MANAGE), fleet_controller_1.FleetController.deleteFuelLog);
router.post('/fuel/logs/:id/submit', (0, rbac_1.authorize)(FUEL_MANAGE, MANAGE), fleet_controller_1.FleetController.submitFuelLog);
router.post('/fuel/logs/:id/approve', (0, rbac_1.authorize)(FUEL_APPROVE, MANAGE), fleet_controller_1.FleetController.approveFuelLog);
router.post('/fuel/logs/:id/reject', (0, rbac_1.authorize)(FUEL_APPROVE, MANAGE), fleet_controller_1.FleetController.rejectFuelLog);
router.post('/fuel/upload-receipt', (0, rbac_1.authorize)(FUEL_MANAGE, MANAGE), uploadReceipt, fleet_controller_1.FleetController.uploadReceipt);
// Anomalies
router.get('/fuel/anomalies', (0, rbac_1.authorize)(READ), fleet_controller_1.FleetController.listAnomalies);
router.post('/fuel/logs/:id/anomalies/:code/review', (0, rbac_1.authorize)(FUEL_APPROVE, MANAGE), fleet_controller_1.FleetController.reviewAnomaly);
// Fuel price master
router.get('/fuel/prices', (0, rbac_1.authorize)(READ), fleet_controller_1.FleetController.listPrices);
router.get('/fuel/price', (0, rbac_1.authorize)(READ), fleet_controller_1.FleetController.resolvePrice);
router.post('/fuel/prices', (0, rbac_1.authorize)(SETTINGS_MANAGE, MANAGE), fleet_controller_1.FleetController.createPrice);
router.put('/fuel/prices/:id', (0, rbac_1.authorize)(SETTINGS_MANAGE, MANAGE), fleet_controller_1.FleetController.updatePrice);
router.delete('/fuel/prices/:id', (0, rbac_1.authorize)(SETTINGS_MANAGE, MANAGE), fleet_controller_1.FleetController.deletePrice);
// Fleet settings
router.get('/settings', (0, rbac_1.authorize)(READ), fleet_controller_1.FleetController.getSettings);
router.put('/settings', (0, rbac_1.authorize)(SETTINGS_MANAGE, MANAGE), fleet_controller_1.FleetController.updateSettings);
router.post('/settings/reset', (0, rbac_1.authorize)(SETTINGS_MANAGE, MANAGE), fleet_controller_1.FleetController.resetSettings);
exports.default = router;
//# sourceMappingURL=fleet.routes.js.map