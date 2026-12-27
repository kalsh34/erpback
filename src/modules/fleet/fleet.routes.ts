import { Router, Request, Response, NextFunction } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import { FleetController } from './fleet.controller';
import { authenticate } from '../../middleware/auth';
import { authorize } from '../../middleware/rbac';
import { PERMISSIONS } from '../../types';
import { ApiError } from '../../common/ApiError';
import { secondPerson } from '../../core/access/secondPerson';

const router = Router();
router.use(authenticate);

const READ = PERMISSIONS.FLEET_READ;
const MANAGE = PERMISSIONS.FLEET_MANAGE;
const ASSIGN = PERMISSIONS.FLEET_ASSIGN;
const FUEL_MANAGE = PERMISSIONS.FLEET_FUEL_MANAGE;
const FUEL_APPROVE = PERMISSIONS.FLEET_FUEL_APPROVE;
const SETTINGS_MANAGE = PERMISSIONS.FLEET_SETTINGS_MANAGE;

// Receipt photos live beside the existing uploads folder so /uploads serves them.
const receiptDir = path.join(process.cwd(), 'uploads', 'fleet', 'receipts');
if (!fs.existsSync(receiptDir)) fs.mkdirSync(receiptDir, { recursive: true });

const receiptUpload = multer({
  storage: multer.diskStorage({
    destination: (_req, _file, cb) => cb(null, receiptDir),
    filename: (_req, file, cb) => {
      const unique = Date.now() + '-' + Math.round(Math.random() * 1E9);
      cb(null, unique + path.extname(file.originalname).toLowerCase());
    },
  }),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    const allowed = ['.jpg', '.jpeg', '.png', '.webp', '.pdf'];
    const ext = path.extname(file.originalname).toLowerCase();
    if (allowed.includes(ext)) cb(null, true);
    else cb(new Error('Receipt file type is not allowed. Use JPG, PNG, WebP or PDF.'));
  },
});

const uploadReceipt = (req: Request, res: Response, next: NextFunction) => {
  receiptUpload.single('receipt')(req, res, (err: any) => {
    if (err) return next(ApiError.badRequest(err.message || 'Receipt upload failed.'));
    next();
  });
};

// Vehicles
router.get('/vehicles', authorize(READ), FleetController.listVehicles);
router.get('/vehicles/:id', authorize(READ), FleetController.getVehicle);
router.post('/vehicles', authorize(MANAGE), FleetController.createVehicle);
router.put('/vehicles/:id', authorize(MANAGE), FleetController.updateVehicle);
router.patch('/vehicles/:id/status', authorize(MANAGE), FleetController.setVehicleStatus);

// Drivers (linked to Employees — no duplicate identity system)
router.get('/drivers', authorize(READ), FleetController.listDrivers);
router.post('/drivers', authorize(PERMISSIONS.FLEET_DRIVER), FleetController.createDriver);
router.put('/drivers/:id', authorize(PERMISSIONS.FLEET_DRIVER), FleetController.updateDriver);

// Assignments (effective-dated, overlap-safe)
router.get('/assignments', authorize(READ), FleetController.listAssignments);
router.post('/assignments', authorize(ASSIGN), FleetController.createAssignment);
router.post('/assignments/:id/end', authorize(ASSIGN), FleetController.endAssignment);

// Maintenance
router.get('/maintenance', authorize(READ), FleetController.listMaintenance);
router.post('/maintenance', authorize(PERMISSIONS.FLEET_MAINTENANCE), FleetController.createMaintenance);
router.put('/maintenance/:id', authorize(PERMISSIONS.FLEET_MAINTENANCE), FleetController.updateMaintenance);

// Vehicle documents (files uploaded through the existing /api/files flow)
router.get('/vehicles/:vehicleId/documents', authorize(READ), FleetController.listDocuments);
router.post('/documents', authorize(PERMISSIONS.FLEET_DOCUMENT), FleetController.createDocument);
router.delete('/documents/:id', authorize(PERMISSIONS.FLEET_DOCUMENT), FleetController.deleteDocument);

// Expiry notification scan (idempotent; raises WARNING notifications to admins)
router.post('/documents/scan-expiry', authorize(PERMISSIONS.FLEET_DOCUMENT), FleetController.scanExpiry);

// Fuel logs
router.get('/fuel/logs', authorize(READ), FleetController.listFuelLogs);
router.get('/fuel/logs/:id', authorize(READ), FleetController.getFuelLog);
router.post('/fuel/logs', authorize(FUEL_MANAGE), FleetController.createFuelLog);
router.put('/fuel/logs/:id', authorize(FUEL_MANAGE), FleetController.updateFuelLog);
router.delete('/fuel/logs/:id', authorize(PERMISSIONS.FLEET_FUEL_DELETE), FleetController.deleteFuelLog);
router.post('/fuel/logs/:id/submit', authorize(FUEL_MANAGE), FleetController.submitFuelLog);
router.post('/fuel/logs/:id/approve', authorize(FUEL_APPROVE), secondPerson('fuel entry'), FleetController.approveFuelLog);
router.post('/fuel/logs/:id/reject', authorize(FUEL_APPROVE), FleetController.rejectFuelLog);
router.post('/fuel/upload-receipt', authorize(FUEL_MANAGE), uploadReceipt, FleetController.uploadReceipt);

// Anomalies
router.get('/fuel/anomalies', authorize(READ), FleetController.listAnomalies);
router.post('/fuel/logs/:id/anomalies/:code/review', authorize(FUEL_APPROVE), FleetController.reviewAnomaly);

// Fuel price master
router.get('/fuel/prices', authorize(READ), FleetController.listPrices);
router.get('/fuel/price', authorize(READ), FleetController.resolvePrice);
router.post('/fuel/prices', authorize(SETTINGS_MANAGE), FleetController.createPrice);
router.put('/fuel/prices/:id', authorize(SETTINGS_MANAGE), FleetController.updatePrice);
router.delete('/fuel/prices/:id', authorize(SETTINGS_MANAGE), FleetController.deletePrice);

// Fleet settings
router.get('/settings', authorize(READ), FleetController.getSettings);
router.put('/settings', authorize(SETTINGS_MANAGE), FleetController.updateSettings);
router.post('/settings/reset', authorize(SETTINGS_MANAGE), FleetController.resetSettings);

export default router;
