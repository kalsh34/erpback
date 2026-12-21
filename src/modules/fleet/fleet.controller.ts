import { Request, Response, NextFunction } from 'express';
import { FleetService } from './fleet.service';
import { FleetFuelService } from './fleet.fuel.service';
import { FleetSettingsService } from './fleet.settings.service';
import { VehicleStatus } from './fleet.models';
import { PERMISSIONS } from '../../types';
import { AuditService } from '../../core/audit/AuditService';
import { ApiError } from '../../common/ApiError';

const auditCtx = (req: Request) => ({ ip: req.ip, ua: req.get('user-agent') });
const userId = (req: Request) => req.user?.userId || '';
const canOverrideDriver = (req: Request) => {
  const perms = req.user?.permissions ?? [];
  return perms.includes(PERMISSIONS.FLEET_FUEL_OVERRIDE) || perms.includes(PERMISSIONS.FLEET_MANAGE);
};

export class FleetController {
  static async listVehicles(req: Request, res: Response, next: NextFunction) {
    try { res.json({ success: true, data: await FleetService.listVehicles(req.query as any) }); }
    catch (error) { next(error); }
  }

  static async getVehicle(req: Request, res: Response, next: NextFunction) {
    try { res.json({ success: true, data: await FleetService.getVehicle(req.params.id) }); }
    catch (error) { next(error); }
  }

  static async createVehicle(req: Request, res: Response, next: NextFunction) {
    try { res.status(201).json({ success: true, data: await FleetService.createVehicle(req.body, userId(req), auditCtx(req)) }); }
    catch (error) { next(error); }
  }

  static async updateVehicle(req: Request, res: Response, next: NextFunction) {
    try { res.json({ success: true, data: await FleetService.updateVehicle(req.params.id, req.body, userId(req), auditCtx(req)) }); }
    catch (error) { next(error); }
  }

  static async setVehicleStatus(req: Request, res: Response, next: NextFunction) {
    try { res.json({ success: true, data: await FleetService.setVehicleStatus(req.params.id, req.body?.status as VehicleStatus, userId(req), auditCtx(req)) }); }
    catch (error) { next(error); }
  }

  static async listDrivers(req: Request, res: Response, next: NextFunction) {
    try { res.json({ success: true, data: await FleetService.listDrivers(req.query as any) }); }
    catch (error) { next(error); }
  }

  static async createDriver(req: Request, res: Response, next: NextFunction) {
    try { res.status(201).json({ success: true, data: await FleetService.createDriver(req.body, userId(req), auditCtx(req)) }); }
    catch (error) { next(error); }
  }

  static async updateDriver(req: Request, res: Response, next: NextFunction) {
    try { res.json({ success: true, data: await FleetService.updateDriver(req.params.id, req.body, userId(req), auditCtx(req)) }); }
    catch (error) { next(error); }
  }

  static async listAssignments(req: Request, res: Response, next: NextFunction) {
    try { res.json({ success: true, data: await FleetService.listAssignments(req.query as any) }); }
    catch (error) { next(error); }
  }

  static async createAssignment(req: Request, res: Response, next: NextFunction) {
    try { res.status(201).json({ success: true, data: await FleetService.createAssignment(req.body, userId(req), auditCtx(req)) }); }
    catch (error) { next(error); }
  }

  static async endAssignment(req: Request, res: Response, next: NextFunction) {
    try { res.json({ success: true, data: await FleetService.endAssignment(req.params.id, req.body?.effectiveTo, userId(req), auditCtx(req)) }); }
    catch (error) { next(error); }
  }

  static async listMaintenance(req: Request, res: Response, next: NextFunction) {
    try { res.json({ success: true, data: await FleetService.listMaintenance(req.query as any) }); }
    catch (error) { next(error); }
  }

  static async createMaintenance(req: Request, res: Response, next: NextFunction) {
    try { res.status(201).json({ success: true, data: await FleetService.createMaintenance(req.body, userId(req), auditCtx(req)) }); }
    catch (error) { next(error); }
  }

  static async updateMaintenance(req: Request, res: Response, next: NextFunction) {
    try { res.json({ success: true, data: await FleetService.updateMaintenance(req.params.id, req.body, userId(req), auditCtx(req)) }); }
    catch (error) { next(error); }
  }

  static async listDocuments(req: Request, res: Response, next: NextFunction) {
    try { res.json({ success: true, data: await FleetService.listDocuments(req.params.vehicleId) }); }
    catch (error) { next(error); }
  }

  static async createDocument(req: Request, res: Response, next: NextFunction) {
    try { res.status(201).json({ success: true, data: await FleetService.createDocument(req.body, userId(req), auditCtx(req)) }); }
    catch (error) { next(error); }
  }

  static async deleteDocument(req: Request, res: Response, next: NextFunction) {
    try { res.json({ success: true, data: await FleetService.deleteDocument(req.params.id, userId(req), auditCtx(req)) }); }
    catch (error) { next(error); }
  }

  static async scanExpiry(req: Request, res: Response, next: NextFunction) {
    try { res.json({ success: true, data: await FleetService.scanDocumentExpiry(userId(req)) }); }
    catch (error) { next(error); }
  }

  // ── Fuel logs ──────────────────────────────────────────────────────

  static async listFuelLogs(req: Request, res: Response, next: NextFunction) {
    try { res.json({ success: true, data: await FleetFuelService.listFuelLogs(req.query as any) }); }
    catch (error) { next(error); }
  }

  static async getFuelLog(req: Request, res: Response, next: NextFunction) {
    try { res.json({ success: true, data: await FleetFuelService.getFuelLog(req.params.id) }); }
    catch (error) { next(error); }
  }

  static async createFuelLog(req: Request, res: Response, next: NextFunction) {
    try {
      res.status(201).json({
        success: true,
        data: await FleetFuelService.createFuelLog(req.body, userId(req), auditCtx(req), { allowDriverOverride: canOverrideDriver(req) }),
      });
    } catch (error) { next(error); }
  }

  static async updateFuelLog(req: Request, res: Response, next: NextFunction) {
    try {
      res.json({
        success: true,
        data: await FleetFuelService.updateFuelLog(req.params.id, req.body, userId(req), auditCtx(req), { allowDriverOverride: canOverrideDriver(req) }),
      });
    } catch (error) { next(error); }
  }

  static async deleteFuelLog(req: Request, res: Response, next: NextFunction) {
    try { res.json({ success: true, data: await FleetFuelService.deleteFuelLog(req.params.id, userId(req), auditCtx(req)) }); }
    catch (error) { next(error); }
  }

  static async submitFuelLog(req: Request, res: Response, next: NextFunction) {
    try { res.json({ success: true, data: await FleetFuelService.submitFuelLog(req.params.id, userId(req), auditCtx(req)) }); }
    catch (error) { next(error); }
  }

  static async approveFuelLog(req: Request, res: Response, next: NextFunction) {
    try { res.json({ success: true, data: await FleetFuelService.approveFuelLog(req.params.id, userId(req), auditCtx(req)) }); }
    catch (error) { next(error); }
  }

  static async rejectFuelLog(req: Request, res: Response, next: NextFunction) {
    try { res.json({ success: true, data: await FleetFuelService.rejectFuelLog(req.params.id, req.body?.reason, userId(req), auditCtx(req)) }); }
    catch (error) { next(error); }
  }

  static async uploadReceipt(req: Request, res: Response, next: NextFunction) {
    try {
      if (!req.file) throw ApiError.badRequest('No receipt file provided.');
      const url = `/uploads/fleet/receipts/${req.file.filename}`;
      await AuditService.log({
        userId: userId(req),
        action: 'FLEET_FUEL_RECEIPT_UPLOAD',
        entity: 'FuelLog',
        newValues: { fileName: req.file.originalname, url, size: req.file.size },
        ipAddress: req.ip,
        userAgent: req.get('user-agent'),
      });
      res.status(201).json({ success: true, data: { url, fileName: req.file.originalname } });
    } catch (error) { next(error); }
  }

  static async listAnomalies(req: Request, res: Response, next: NextFunction) {
    try { res.json({ success: true, data: await FleetFuelService.listAnomalies(req.query as any) }); }
    catch (error) { next(error); }
  }

  static async reviewAnomaly(req: Request, res: Response, next: NextFunction) {
    try {
      res.json({
        success: true,
        data: await FleetFuelService.reviewAnomaly(req.params.id, req.params.code, req.body, userId(req), auditCtx(req)),
      });
    } catch (error) { next(error); }
  }

  // ── Settings and fuel price master ─────────────────────────────────

  static async getSettings(req: Request, res: Response, next: NextFunction) {
    try { res.json({ success: true, data: await FleetSettingsService.getSettings() }); }
    catch (error) { next(error); }
  }

  static async updateSettings(req: Request, res: Response, next: NextFunction) {
    try { res.json({ success: true, data: await FleetSettingsService.updateSettings(req.body, userId(req), auditCtx(req)) }); }
    catch (error) { next(error); }
  }

  static async resetSettings(req: Request, res: Response, next: NextFunction) {
    try { res.json({ success: true, data: await FleetSettingsService.resetSettings(userId(req), auditCtx(req)) }); }
    catch (error) { next(error); }
  }

  static async listPrices(req: Request, res: Response, next: NextFunction) {
    try { res.json({ success: true, data: await FleetSettingsService.listPrices(req.query as any) }); }
    catch (error) { next(error); }
  }

  static async resolvePrice(req: Request, res: Response, next: NextFunction) {
    try {
      res.json({
        success: true,
        data: await FleetSettingsService.resolvePrice(String(req.query.fuelType || ''), req.query.date ? String(req.query.date) : undefined),
      });
    } catch (error) { next(error); }
  }

  static async createPrice(req: Request, res: Response, next: NextFunction) {
    try { res.status(201).json({ success: true, data: await FleetSettingsService.createPrice(req.body, userId(req), auditCtx(req)) }); }
    catch (error) { next(error); }
  }

  static async updatePrice(req: Request, res: Response, next: NextFunction) {
    try { res.json({ success: true, data: await FleetSettingsService.updatePrice(req.params.id, req.body, userId(req), auditCtx(req)) }); }
    catch (error) { next(error); }
  }

  static async deletePrice(req: Request, res: Response, next: NextFunction) {
    try { res.json({ success: true, data: await FleetSettingsService.deletePrice(req.params.id, userId(req), auditCtx(req)) }); }
    catch (error) { next(error); }
  }
}
