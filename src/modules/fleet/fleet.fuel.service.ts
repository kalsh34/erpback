import { Types } from 'mongoose';
import {
  FuelLog,
  FuelPrice,
  Vehicle,
  Driver,
  VehicleAssignment,
  VehicleMaintenance,
  FuelLogStatus,
  AnomalyStatus,
  AnomalySeverity,
  VehicleStatus,
  MaintenanceStatus,
  IFuelLog,
  IFuelAnomaly,
  IVehicle,
  IFleetSettings,
} from './fleet.models';
import {
  computeFuelChain,
  computeTotal,
  detectFuelAnomalies,
  round2,
  round3,
  FuelChainMetrics,
} from './fleet.fuel.calc';
import { FleetSettingsService } from './fleet.settings.service';
import { ApiError } from '../../common/ApiError';
import { AuditService } from '../../core/audit/AuditService';
import { payrollTransaction } from '../guardPayroll/payrollTransaction';
import { toLocalMidnight, endOfLocalDay } from '../../common/dateUtils';

interface AuditCtx { ip?: string; ua?: string }

const EMPTY_METRICS: FuelChainMetrics = {
  distanceSincePrevious: null,
  consumptionDistance: null,
  consumptionLiters: null,
  kmPerL: null,
  lPer100km: null,
  costPerKm: null,
};

const asId = (v: unknown, field: string) => {
  if (typeof v !== 'string' || !Types.ObjectId.isValid(v)) throw ApiError.badRequest(`${field} must be a valid identifier.`);
  return new Types.ObjectId(v);
};

function parseFuelDate(value: unknown): Date {
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) throw ApiError.badRequest('date is not a valid date.');
    return toLocalMidnight(value);
  }
  if (typeof value !== 'string' || !value.trim()) throw ApiError.badRequest('date is required.');
  try {
    return toLocalMidnight(value);
  } catch {
    throw ApiError.badRequest('date is not a valid date.');
  }
}

function normalizeTime(value: unknown): string | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const text = String(value).trim();
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(text)) throw ApiError.badRequest('time must be in HH:mm format.');
  return text;
}

function timeMinutes(value?: string | null): number {
  if (!value) return 0;
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(value).trim());
  if (!m) return 0;
  return Number(m[1]) * 60 + Number(m[2]);
}

function dateTimeMs(log: { date: Date | string; time?: string | null }): number {
  const d = log.date instanceof Date ? log.date : new Date(log.date);
  return d.getTime() + timeMinutes(log.time) * 60000;
}

function compareChronological(
  a: { date: Date | string; time?: string | null; odometer: number; createdAt?: Date | string },
  b: { date: Date | string; time?: string | null; odometer: number; createdAt?: Date | string }
): number {
  const byTime = dateTimeMs(a) - dateTimeMs(b);
  if (byTime !== 0) return byTime;
  const byOdo = Number(a.odometer) - Number(b.odometer);
  if (byOdo !== 0) return byOdo;
  return new Date(a.createdAt ?? 0).getTime() - new Date(b.createdAt ?? 0).getTime();
}

function normalizeReceipt(value?: string | null): string {
  return String(value ?? '').trim().toUpperCase();
}

function trimOrUndefined(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  const text = String(value).trim();
  return text || undefined;
}

function populateFuelLog(query: any) {
  return query
    .populate('vehicleId', 'plateNumber make modelName vehicleType status currentOdometer tankCapacity baselineKmPerL')
    .populate({ path: 'driverId', populate: { path: 'employeeId', select: 'employeeCode firstName middleName lastName' } })
    .populate('approvedBy', 'firstName lastName')
    .populate('submittedBy', 'firstName lastName')
    .populate('createdBy', 'firstName lastName')
    .populate('anomalies.reviewedBy', 'firstName lastName');
}

function auditSnapshot(log: IFuelLog) {
  return {
    vehicleId: String(log.vehicleId),
    driverId: log.driverId ? String(log.driverId) : null,
    date: log.date?.toISOString?.(),
    time: log.time,
    fuelType: log.fuelType,
    liters: log.liters,
    pricePerLiter: log.pricePerLiter,
    total: log.total,
    odometer: log.odometer,
    fullTank: log.fullTank,
    station: log.station,
    receiptNumber: log.receiptNumber,
    paymentMethod: log.paymentMethod,
    receiptPhotoUrl: log.receiptPhotoUrl,
    remark: log.remark,
    status: log.status,
    rejectionReason: log.rejectionReason,
    kmPerL: log.kmPerL,
    lPer100km: log.lPer100km,
    costPerKm: log.costPerKm,
    anomalies: (log.anomalies || []).map((a) => ({ code: a.code, severity: a.severity, status: a.status })),
  };
}

// In-process per-vehicle queue. The vehicle document is also touched inside
// the transaction so multiple API instances serialize on the same vehicle.
const vehicleLocks = new Map<string, Promise<unknown>>();

async function withVehicleLock<T>(vehicleId: string, fn: () => Promise<T>): Promise<T> {
  const key = String(vehicleId);
  const previous = vehicleLocks.get(key) ?? Promise.resolve();
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const chain = previous.catch(() => undefined).then(() => gate);
  vehicleLocks.set(key, chain);
  await previous.catch(() => undefined);
  try {
    return await payrollTransaction(async () => {
      await Vehicle.findByIdAndUpdate(key, { $inc: { fuelChainVersion: 1 } });
      return fn();
    });
  } finally {
    release();
    if (vehicleLocks.get(key) === chain) vehicleLocks.delete(key);
  }
}

function isVehicleUnavailableAt(
  logDate: Date,
  vehicle: IVehicle,
  maintenance: Array<{ status: string; scheduledDate?: Date; completedDate?: Date; createdAt?: Date; updatedAt?: Date }>
): boolean {
  const d = new Date(logDate).getTime();
  if (vehicle.status !== VehicleStatus.ACTIVE && vehicle.statusChangedAt) {
    if (d >= new Date(vehicle.statusChangedAt).getTime()) return true;
  }
  for (const m of maintenance) {
    if (m.status !== MaintenanceStatus.IN_PROGRESS && m.status !== MaintenanceStatus.COMPLETED) continue;
    const start = m.scheduledDate || m.createdAt;
    if (!start) continue;
    const startMs = new Date(start).getTime();
    const end = m.completedDate || (m.status === MaintenanceStatus.IN_PROGRESS ? new Date() : m.updatedAt);
    const endMs = end ? new Date(end).getTime() : Number.POSITIVE_INFINITY;
    if (d >= startMs && d <= endMs) return true;
  }
  return false;
}

export class FleetFuelService {
  // ── Fuel logs ──────────────────────────────────────────────────────

  static async listFuelLogs(filters: {
    vehicleId?: string;
    driverId?: string;
    status?: string;
    fuelType?: string;
    from?: string;
    to?: string;
    q?: string;
    page?: string | number;
    limit?: string | number;
  } = {}) {
    const query: Record<string, any> = { isDeleted: { $ne: true } };
    if (filters.vehicleId) query.vehicleId = asId(filters.vehicleId, 'vehicleId');
    if (filters.driverId) query.driverId = asId(filters.driverId, 'driverId');
    if (filters.status) {
      if (!Object.values(FuelLogStatus).includes(filters.status as FuelLogStatus)) {
        throw ApiError.badRequest(`status must be one of: ${Object.values(FuelLogStatus).join(', ')}`);
      }
      query.status = filters.status;
    }
    if (filters.fuelType?.trim()) query.fuelType = filters.fuelType.trim().toUpperCase();
    if (filters.from) query.date = { ...(query.date || {}), $gte: toLocalMidnight(filters.from) };
    if (filters.to) query.date = { ...(query.date || {}), $lte: endOfLocalDay(toLocalMidnight(filters.to)) };
    if (filters.q?.trim()) {
      const rx = new RegExp(filters.q.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      query.$or = [{ station: rx }, { receiptNumber: rx }, { remark: rx }];
    }

    const page = Math.max(1, Number(filters.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(filters.limit) || 20));
    const skip = (page - 1) * limit;

    const [logs, total, summaryAgg] = await Promise.all([
      populateFuelLog(FuelLog.find(query).sort({ date: -1, createdAt: -1 }).skip(skip).limit(limit)),
      FuelLog.countDocuments(query),
      FuelLog.aggregate([
        { $match: query },
        {
          $group: {
            _id: null,
            totalLiters: { $sum: '$liters' },
            totalCost: { $sum: '$total' },
            avgKmPerL: { $avg: '$kmPerL' },
            count: { $sum: 1 },
          },
        },
      ]),
    ]);

    const s = summaryAgg[0];
    return {
      data: logs,
      pagination: { page, limit, total, totalPages: Math.ceil(total / limit) },
      summary: {
        totalLiters: round3(s?.totalLiters || 0),
        totalCost: round2(s?.totalCost || 0),
        avgKmPerL: s?.avgKmPerL != null ? round2(s.avgKmPerL) : null,
        count: s?.count || 0,
      },
    };
  }

  static async getFuelLog(id: string) {
    if (!Types.ObjectId.isValid(id)) throw ApiError.badRequest(`Invalid fuel log ID: "${id}"`);
    const log = await populateFuelLog(FuelLog.findOne({ _id: id, isDeleted: { $ne: true } }));
    if (!log) throw ApiError.notFound('Fuel entry not found');
    return log;
  }

  private static async resolveVehicleAndAssignment(vehicleId: Types.ObjectId) {
    const vehicle = await Vehicle.findById(vehicleId);
    if (!vehicle) throw ApiError.notFound('Vehicle not found');
    if (vehicle.status !== VehicleStatus.ACTIVE) {
      throw ApiError.conflict(`Vehicle is ${vehicle.status}; only ACTIVE vehicles can be fueled.`);
    }
    const assignment = await VehicleAssignment.findOne({ vehicleId, isCurrent: true, effectiveTo: null }).lean();
    if (!assignment) {
      throw ApiError.conflict('Vehicle has no current assignment. Assign a driver before fueling.');
    }
    return { vehicle, assignment };
  }

  private static async resolveDriver(
    bodyDriverId: unknown,
    assignment: { driverId: Types.ObjectId },
    allowOverride: boolean
  ): Promise<{ driverId: Types.ObjectId; overridden: boolean }> {
    if (bodyDriverId === undefined || bodyDriverId === null || bodyDriverId === '') {
      return { driverId: assignment.driverId, overridden: false };
    }
    const driverId = asId(bodyDriverId, 'driverId');
    const driver = await Driver.findById(driverId).lean();
    if (!driver) throw ApiError.notFound('Driver not found');
    const assigned = String(assignment.driverId);
    const overridden = String(driverId) !== assigned;
    if (overridden && !allowOverride) {
      throw ApiError.forbidden('Changing the driver requires the fleet fuel override permission.');
    }
    return { driverId, overridden };
  }

  private static assertPayload(
    body: any,
    settings: IFleetSettings,
    vehicle: IVehicle,
    opts: { isCreate: boolean; status?: FuelLogStatus }
  ) {
    const fuelType = String(body.fuelType ?? '').trim().toUpperCase();
    if (!settings.fuelTypes.includes(fuelType)) {
      throw ApiError.badRequest(`fuelType must be one of: ${settings.fuelTypes.join(', ')}`);
    }

    const liters = Number(body.liters);
    if (!Number.isFinite(liters) || liters <= 0) throw ApiError.badRequest('Liters must be greater than 0.');
    if (vehicle.tankCapacity && vehicle.tankCapacity > 0 && liters > vehicle.tankCapacity) {
      throw ApiError.badRequest(`Liters (${liters}) cannot exceed tank capacity (${vehicle.tankCapacity} L).`);
    }

    const pricePerLiter = Number(body.pricePerLiter);
    if (!Number.isFinite(pricePerLiter) || pricePerLiter <= 0) {
      throw ApiError.badRequest('Price per liter must be greater than 0.');
    }

    const total = body.total === undefined || body.total === null || body.total === ''
      ? computeTotal(liters, pricePerLiter)
      : Number(body.total);
    if (!Number.isFinite(total) || total < 0) throw ApiError.badRequest('Total must be zero or a positive number.');

    const odometer = Number(body.odometer);
    if (!Number.isFinite(odometer) || odometer < 0) throw ApiError.badRequest('Odometer must be zero or a positive number.');

    const fullTank = body.fullTank === undefined
      ? true
      : body.fullTank === true || body.fullTank === 'true' || body.fullTank === 1 || body.fullTank === '1';

    const paymentMethod = String(body.paymentMethod ?? '').trim().toUpperCase();
    if (!settings.paymentMethods.includes(paymentMethod)) {
      throw ApiError.badRequest(`paymentMethod must be one of: ${settings.paymentMethods.join(', ')}`);
    }

    const date = parseFuelDate(body.date);
    const time = normalizeTime(body.time);
    const status = opts.isCreate
      ? (body.status ? String(body.status).toUpperCase() as FuelLogStatus : FuelLogStatus.DRAFT)
      : (opts.status ?? FuelLogStatus.DRAFT);
    if (opts.isCreate && status !== FuelLogStatus.DRAFT && status !== FuelLogStatus.SUBMITTED) {
      throw ApiError.badRequest('New fuel entries must start as DRAFT or SUBMITTED.');
    }

    const receiptPhotoUrl = trimOrUndefined(body.receiptPhotoUrl);
    if (status !== FuelLogStatus.DRAFT && total > settings.receiptRequiredAbove && !receiptPhotoUrl) {
      throw ApiError.badRequest(`Receipt photo is required for amounts above ${settings.receiptRequiredAbove} ETB.`);
    }

    return {
      date,
      time,
      fuelType,
      liters: round3(liters),
      pricePerLiter,
      total: round2(total),
      odometer,
      fullTank,
      station: trimOrUndefined(body.station),
      receiptNumber: trimOrUndefined(body.receiptNumber),
      paymentMethod,
      receiptPhotoUrl,
      receiptPhotoName: trimOrUndefined(body.receiptPhotoName),
      remark: trimOrUndefined(body.remark),
      status,
    };
  }

  private static async assertOdometerChain(
    vehicleId: Types.ObjectId,
    candidate: { date: Date; time?: string; odometer: number; createdAt?: Date },
    excludeId?: Types.ObjectId
  ) {
    const query: Record<string, unknown> = { vehicleId, isDeleted: { $ne: true } };
    if (excludeId) query._id = { $ne: excludeId };
    const logs = await FuelLog.find(query).select('_id odometer date time createdAt').lean();
    const marker = '__candidate__';
    const all = [
      ...logs.map((l) => ({ ...l, _id: String(l._id) })),
      { _id: marker, odometer: candidate.odometer, date: candidate.date, time: candidate.time, createdAt: candidate.createdAt ?? new Date() },
    ];
    all.sort(compareChronological);
    const idx = all.findIndex((l) => l._id === marker);
    const prev = idx > 0 ? all[idx - 1] : null;
    const next = idx >= 0 && idx < all.length - 1 ? all[idx + 1] : null;

    if (prev && Number(candidate.odometer) <= Number(prev.odometer)) {
      throw ApiError.badRequest(`Odometer must be greater than the previous reading (${prev.odometer} km).`);
    }
    if (next && Number(candidate.odometer) >= Number(next.odometer)) {
      throw ApiError.badRequest(`Odometer must be less than the next reading (${next.odometer} km).`);
    }
    const duplicate = logs.find((l) => Number(l.odometer) === Number(candidate.odometer));
    if (duplicate) throw ApiError.badRequest('An entry with this odometer reading already exists for this vehicle.');
    return { previous: prev, next };
  }

  static async createFuelLog(
    body: any,
    userId: string,
    auditCtx?: AuditCtx,
    opts: { allowDriverOverride?: boolean } = {}
  ) {
    const vehicleId = asId(body?.vehicleId, 'vehicleId');
    const settings = await FleetSettingsService.getSettings();

    return withVehicleLock(String(vehicleId), async () => {
      const { vehicle, assignment } = await FleetFuelService.resolveVehicleAndAssignment(vehicleId);
      const { driverId, overridden } = await FleetFuelService.resolveDriver(body?.driverId, assignment, !!opts.allowDriverOverride);
      const payload = FleetFuelService.assertPayload(body, settings, vehicle, { isCreate: true });
      await FleetFuelService.assertOdometerChain(vehicleId, {
        date: payload.date,
        time: payload.time,
        odometer: payload.odometer,
        createdAt: new Date(),
      });

      const log = await FuelLog.create({
        ...payload,
        vehicleId,
        driverId,
        createdBy: userId,
        submittedBy: payload.status === FuelLogStatus.SUBMITTED ? userId : undefined,
        submittedAt: payload.status === FuelLogStatus.SUBMITTED ? new Date() : undefined,
        anomalies: [],
      });

      await FleetFuelService.recomputeVehicleChain(vehicleId, settings);
      const saved = await FleetFuelService.getFuelLog(String(log._id));

      await AuditService.log({
        userId,
        action: 'FLEET_FUEL_CREATE',
        entity: 'FuelLog',
        entityId: String(log._id),
        newValues: { ...auditSnapshot(saved), driverOverridden: overridden, assignmentDriverId: String(assignment.driverId) },
        ipAddress: auditCtx?.ip,
        userAgent: auditCtx?.ua,
      });
      return saved;
    });
  }

  static async updateFuelLog(
    id: string,
    body: any,
    userId: string,
    auditCtx?: AuditCtx,
    opts: { allowDriverOverride?: boolean } = {}
  ) {
    if (!Types.ObjectId.isValid(id)) throw ApiError.badRequest(`Invalid fuel log ID: "${id}"`);
    const existing = await FuelLog.findOne({ _id: id, isDeleted: { $ne: true } });
    if (!existing) throw ApiError.notFound('Fuel entry not found');
    if (existing.status === FuelLogStatus.APPROVED) throw ApiError.conflict('Approved fuel entries cannot be edited.');
    if (body?.vehicleId && String(body.vehicleId) !== String(existing.vehicleId)) {
      throw ApiError.badRequest('Vehicle cannot be changed on an existing fuel entry.');
    }

    const vehicleId = existing.vehicleId;
    const settings = await FleetSettingsService.getSettings();

    return withVehicleLock(String(vehicleId), async () => {
      const current = await FuelLog.findOne({ _id: id, isDeleted: { $ne: true } });
      if (!current) throw ApiError.notFound('Fuel entry not found');
      if (current.status === FuelLogStatus.APPROVED) throw ApiError.conflict('Approved fuel entries cannot be edited.');

      const { vehicle, assignment } = await FleetFuelService.resolveVehicleAndAssignment(vehicleId);
      const oldValues = auditSnapshot(current);

      let driverId = current.driverId || assignment.driverId;
      let overridden = false;
      if (body?.driverId !== undefined) {
        const resolved = await FleetFuelService.resolveDriver(body.driverId, assignment, !!opts.allowDriverOverride);
        driverId = resolved.driverId;
        overridden = resolved.overridden;
      }

      const merged: any = { ...current.toObject(), ...body };
      if (body?.total === undefined && (body?.liters !== undefined || body?.pricePerLiter !== undefined)) {
        merged.total = computeTotal(Number(merged.liters), Number(merged.pricePerLiter));
      }
      const nextStatus = current.status === FuelLogStatus.REJECTED ? FuelLogStatus.DRAFT : current.status;
      const payload = FleetFuelService.assertPayload(merged, settings, vehicle, { isCreate: false, status: nextStatus });

      await FleetFuelService.assertOdometerChain(vehicleId, {
        date: payload.date,
        time: payload.time,
        odometer: payload.odometer,
        createdAt: current.createdAt,
      }, current._id as Types.ObjectId);

      Object.assign(current, payload, {
        driverId,
        status: nextStatus,
        rejectionReason: nextStatus === FuelLogStatus.DRAFT ? undefined : current.rejectionReason,
      });
      await current.save();

      await FleetFuelService.recomputeVehicleChain(vehicleId, settings);
      const saved = await FleetFuelService.getFuelLog(id);

      await AuditService.log({
        userId,
        action: 'FLEET_FUEL_UPDATE',
        entity: 'FuelLog',
        entityId: id,
        oldValues,
        newValues: { ...auditSnapshot(saved), driverOverridden: overridden, assignmentDriverId: String(assignment.driverId) },
        ipAddress: auditCtx?.ip,
        userAgent: auditCtx?.ua,
      });
      return saved;
    });
  }

  static async deleteFuelLog(id: string, userId: string, auditCtx?: AuditCtx) {
    if (!Types.ObjectId.isValid(id)) throw ApiError.badRequest(`Invalid fuel log ID: "${id}"`);
    const existing = await FuelLog.findOne({ _id: id, isDeleted: { $ne: true } });
    if (!existing) throw ApiError.notFound('Fuel entry not found');
    if (existing.status === FuelLogStatus.APPROVED) throw ApiError.conflict('Approved fuel entries cannot be deleted.');

    const vehicleId = existing.vehicleId;
    const settings = await FleetSettingsService.getSettings();

    return withVehicleLock(String(vehicleId), async () => {
      const current = await FuelLog.findOne({ _id: id, isDeleted: { $ne: true } });
      if (!current) throw ApiError.notFound('Fuel entry not found');
      if (current.status === FuelLogStatus.APPROVED) throw ApiError.conflict('Approved fuel entries cannot be deleted.');
      const oldValues = auditSnapshot(current);
      current.isDeleted = true;
      current.deletedAt = new Date();
      current.deletedBy = new Types.ObjectId(userId);
      await current.save();

      await FleetFuelService.recomputeVehicleChain(vehicleId, settings);
      await AuditService.log({
        userId,
        action: 'FLEET_FUEL_DELETE',
        entity: 'FuelLog',
        entityId: id,
        oldValues,
        newValues: { deleted: true },
        ipAddress: auditCtx?.ip,
        userAgent: auditCtx?.ua,
      });
      return { deleted: true };
    });
  }

  static async submitFuelLog(id: string, userId: string, auditCtx?: AuditCtx) {
    if (!Types.ObjectId.isValid(id)) throw ApiError.badRequest(`Invalid fuel log ID: "${id}"`);
    const existing = await FuelLog.findOne({ _id: id, isDeleted: { $ne: true } });
    if (!existing) throw ApiError.notFound('Fuel entry not found');
    if (existing.status !== FuelLogStatus.DRAFT && existing.status !== FuelLogStatus.REJECTED) {
      throw ApiError.conflict('Only draft or rejected fuel entries can be submitted.');
    }
    const settings = await FleetSettingsService.getSettings();
    if (existing.total > settings.receiptRequiredAbove && !existing.receiptPhotoUrl) {
      throw ApiError.badRequest(`Receipt photo is required for amounts above ${settings.receiptRequiredAbove} ETB.`);
    }
    const oldStatus = existing.status;
    existing.status = FuelLogStatus.SUBMITTED;
    existing.submittedBy = new Types.ObjectId(userId);
    existing.submittedAt = new Date();
    existing.rejectionReason = undefined;
    await existing.save();
    await FleetFuelService.recomputeVehicleChain(existing.vehicleId, settings);
    await AuditService.log({
      userId,
      action: 'FLEET_FUEL_SUBMIT',
      entity: 'FuelLog',
      entityId: id,
      oldValues: { status: oldStatus },
      newValues: { status: existing.status },
      ipAddress: auditCtx?.ip,
      userAgent: auditCtx?.ua,
    });
    return FleetFuelService.getFuelLog(id);
  }

  static async approveFuelLog(id: string, userId: string, auditCtx?: AuditCtx) {
    if (!Types.ObjectId.isValid(id)) throw ApiError.badRequest(`Invalid fuel log ID: "${id}"`);
    const existing = await FuelLog.findOne({ _id: id, isDeleted: { $ne: true } });
    if (!existing) throw ApiError.notFound('Fuel entry not found');
    if (existing.status !== FuelLogStatus.SUBMITTED) throw ApiError.conflict('Only submitted fuel entries can be approved.');
    const settings = await FleetSettingsService.getSettings();
    if (existing.total > settings.receiptRequiredAbove && !existing.receiptPhotoUrl) {
      throw ApiError.badRequest(`Receipt photo is required for amounts above ${settings.receiptRequiredAbove} ETB.`);
    }
    const oldStatus = existing.status;
    existing.status = FuelLogStatus.APPROVED;
    existing.approvedBy = new Types.ObjectId(userId);
    existing.approvedAt = new Date();
    existing.rejectionReason = undefined;
    await existing.save();
    await FleetFuelService.recomputeVehicleChain(existing.vehicleId, settings);
    await AuditService.log({
      userId,
      action: 'FLEET_FUEL_APPROVE',
      entity: 'FuelLog',
      entityId: id,
      oldValues: { status: oldStatus },
      newValues: { status: existing.status, approvedBy: userId, approvedAt: existing.approvedAt?.toISOString() },
      ipAddress: auditCtx?.ip,
      userAgent: auditCtx?.ua,
    });
    return FleetFuelService.getFuelLog(id);
  }

  static async rejectFuelLog(id: string, reason: string, userId: string, auditCtx?: AuditCtx) {
    if (!Types.ObjectId.isValid(id)) throw ApiError.badRequest(`Invalid fuel log ID: "${id}"`);
    const text = String(reason ?? '').trim();
    if (!text) throw ApiError.badRequest('A rejection reason is required.');
    const existing = await FuelLog.findOne({ _id: id, isDeleted: { $ne: true } });
    if (!existing) throw ApiError.notFound('Fuel entry not found');
    if (existing.status !== FuelLogStatus.SUBMITTED) throw ApiError.conflict('Only submitted fuel entries can be rejected.');
    const oldStatus = existing.status;
    existing.status = FuelLogStatus.REJECTED;
    existing.rejectionReason = text;
    await existing.save();
    await AuditService.log({
      userId,
      action: 'FLEET_FUEL_REJECT',
      entity: 'FuelLog',
      entityId: id,
      oldValues: { status: oldStatus },
      newValues: { status: existing.status, rejectionReason: text },
      ipAddress: auditCtx?.ip,
      userAgent: auditCtx?.ua,
    });
    return FleetFuelService.getFuelLog(id);
  }

  // ── Anomalies ──────────────────────────────────────────────────────

  static async listAnomalies(filters: {
    status?: string;
    severity?: string;
    vehicleId?: string;
    from?: string;
    to?: string;
  } = {}) {
    const query: Record<string, any> = { isDeleted: { $ne: true }, 'anomalies.0': { $exists: true } };
    if (filters.vehicleId) query.vehicleId = asId(filters.vehicleId, 'vehicleId');
    if (filters.from) query.date = { ...(query.date || {}), $gte: toLocalMidnight(filters.from) };
    if (filters.to) query.date = { ...(query.date || {}), $lte: endOfLocalDay(toLocalMidnight(filters.to)) };
    const elem: Record<string, string> = {};
    if (filters.status) {
      if (!Object.values(AnomalyStatus).includes(filters.status as AnomalyStatus)) {
        throw ApiError.badRequest(`status must be one of: ${Object.values(AnomalyStatus).join(', ')}`);
      }
      elem.status = filters.status;
    }
    if (filters.severity) {
      if (!Object.values(AnomalySeverity).includes(filters.severity as AnomalySeverity)) {
        throw ApiError.badRequest(`severity must be one of: ${Object.values(AnomalySeverity).join(', ')}`);
      }
      elem.severity = filters.severity;
    }
    if (Object.keys(elem).length) query.anomalies = { $elemMatch: elem };

    const logs = await populateFuelLog(FuelLog.find(query).sort({ date: -1, createdAt: -1 }).limit(500)).lean();
    const data: any[] = [];
    for (const log of logs as any[]) {
      for (const anomaly of log.anomalies || []) {
        if (filters.status && anomaly.status !== filters.status) continue;
        if (filters.severity && anomaly.severity !== filters.severity) continue;
        data.push({
          fuelLogId: log._id,
          vehicle: log.vehicleId,
          driver: log.driverId,
          date: log.date,
          time: log.time,
          fuelType: log.fuelType,
          liters: log.liters,
          total: log.total,
          odometer: log.odometer,
          status: log.status,
          anomaly,
        });
      }
    }
    return { data, total: data.length };
  }

  static async reviewAnomaly(
    fuelLogId: string,
    code: string,
    body: { action?: string; note?: string },
    userId: string,
    auditCtx?: AuditCtx
  ) {
    if (!Types.ObjectId.isValid(fuelLogId)) throw ApiError.badRequest(`Invalid fuel log ID: "${fuelLogId}"`);
    const log = await FuelLog.findOne({ _id: fuelLogId, isDeleted: { $ne: true } });
    if (!log) throw ApiError.notFound('Fuel entry not found');
    const anomaly = log.anomalies.find((a) => a.code === code);
    if (!anomaly) throw ApiError.notFound('Anomaly not found on this fuel entry.');
    const action = String(body?.action ?? '').trim().toUpperCase();
    if (action !== AnomalyStatus.CONFIRMED && action !== AnomalyStatus.DISMISSED) {
      throw ApiError.badRequest('action must be CONFIRMED or DISMISSED.');
    }
    const note = String(body?.note ?? '').trim();
    if (!note) throw ApiError.badRequest('A review note is required.');
    const oldValues = { code: anomaly.code, status: anomaly.status, note: anomaly.note };
    anomaly.status = action as AnomalyStatus;
    anomaly.note = note;
    anomaly.reviewedBy = new Types.ObjectId(userId);
    anomaly.reviewedAt = new Date();
    await log.save();
    await AuditService.log({
      userId,
      action: 'FLEET_FUEL_ANOMALY_REVIEW',
      entity: 'FuelLog',
      entityId: fuelLogId,
      oldValues,
      newValues: { code: anomaly.code, status: anomaly.status, note: anomaly.note, reviewedBy: userId, reviewedAt: anomaly.reviewedAt.toISOString() },
      ipAddress: auditCtx?.ip,
      userAgent: auditCtx?.ua,
    });
    return FleetFuelService.getFuelLog(fuelLogId);
  }

  // ── Recompute chain ────────────────────────────────────────────────

  /**
   * Recompute distance, consumption, cost/km, anomalies and the vehicle
   * odometer for every non-deleted fuel entry of one vehicle.
   * Must run inside withVehicleLock().
   */
  static async recomputeVehicleChain(vehicleId: Types.ObjectId, settings?: IFleetSettings) {
    const vehicle = await Vehicle.findById(vehicleId);
    if (!vehicle) throw ApiError.notFound('Vehicle not found');
    const cfg = settings ?? await FleetSettingsService.getSettings();

    const logs = await FuelLog.find({ vehicleId, isDeleted: { $ne: true } }).sort({ odometer: 1 });
    const maintenance = await VehicleMaintenance.find({
      vehicleId,
      status: { $in: [MaintenanceStatus.IN_PROGRESS, MaintenanceStatus.COMPLETED] },
    }).lean();

    if (!logs.length) {
      const maxMaintenance = maintenance.reduce((max, m) => Math.max(max, Number(m.odometerAtService) || 0), 0);
      await Vehicle.findByIdAndUpdate(vehicleId, { $set: { currentOdometer: maxMaintenance } });
      return { updated: 0, odometer: maxMaintenance };
    }

    const chain = computeFuelChain(logs.map((l) => ({
      _id: String(l._id),
      odometer: l.odometer,
      liters: l.liters,
      total: l.total,
      fullTank: l.fullTank,
      date: l.date,
      time: l.time,
      createdAt: l.createdAt,
    })));
    const metricsById = new Map<string, FuelChainMetrics>();
    for (const row of chain) metricsById.set(String(row.log._id), row);

    const byDate = [...logs].sort(compareChronological);
    const previousByDate = new Map<string, IFuelLog>();
    for (let i = 1; i < byDate.length; i += 1) previousByDate.set(String(byDate[i]._id), byDate[i - 1]);

    const receiptNumbers = [...new Set(logs.map((l) => normalizeReceipt(l.receiptNumber)).filter(Boolean))];
    const receiptCounts = new Map<string, number>();
    if (receiptNumbers.length) {
      const others = await FuelLog.find({
        isDeleted: { $ne: true },
        receiptNumber: { $in: receiptNumbers },
      }).select('receiptNumber').lean();
      for (const o of others) {
        const key = normalizeReceipt(o.receiptNumber);
        if (key) receiptCounts.set(key, (receiptCounts.get(key) || 0) + 1);
      }
    }

    const windowMs = Math.max(0, Number(cfg.duplicateFillWindowHours) || 0) * 3600000;
    const ops: any[] = [];

    for (const log of logs) {
      const id = String(log._id);
      const metrics = metricsById.get(id) ?? EMPTY_METRICS;
      const prevDate = previousByDate.get(id);
      const frequentFill = !!prevDate && windowMs > 0 && (dateTimeMs(log) - dateTimeMs(prevDate)) >= 0 && (dateTimeMs(log) - dateTimeMs(prevDate)) < windowMs;
      const receiptKey = normalizeReceipt(log.receiptNumber);
      const duplicateReceipt = !!receiptKey && (receiptCounts.get(receiptKey) || 0) > 1;
      const unavailable = isVehicleUnavailableAt(log.date, vehicle, maintenance as any);

      const detected = detectFuelAnomalies({
        liters: log.liters,
        pricePerLiter: log.pricePerLiter,
        total: log.total,
        fullTank: log.fullTank,
        odometer: log.odometer,
        time: log.time,
        receiptPhotoUrl: log.receiptPhotoUrl,
        metrics,
        baselineKmPerL: vehicle.baselineKmPerL,
        baselineWorsePercent: cfg.baselineWorsePercent,
        nearZeroDistanceKm: cfg.nearZeroDistanceKm,
        vehicleUnavailableAtFill: unavailable,
        workingHoursStart: cfg.workingHoursStart,
        workingHoursEnd: cfg.workingHoursEnd,
        previousByDateOdometer: prevDate ? prevDate.odometer : null,
        duplicateReceipt,
        frequentFill,
        duplicateFillWindowHours: cfg.duplicateFillWindowHours,
        totalToleranceAmount: cfg.totalToleranceAmount,
        totalTolerancePercent: cfg.totalTolerancePercent,
        receiptRequiredAbove: cfg.receiptRequiredAbove,
      });

      const existingByCode = new Map<string, IFuelAnomaly>();
      for (const a of log.anomalies || []) existingByCode.set(a.code, a);
      const anomalies = detected.map((a) => {
        const old = existingByCode.get(a.code);
        return {
          ...a,
          status: old?.status ?? AnomalyStatus.OPEN,
          note: old?.note,
          reviewedBy: old?.reviewedBy,
          reviewedAt: old?.reviewedAt,
        };
      });

      ops.push({
        updateOne: {
          filter: { _id: log._id },
          update: {
            $set: {
              distanceSincePrevious: metrics.distanceSincePrevious,
              consumptionDistance: metrics.consumptionDistance,
              consumptionLiters: metrics.consumptionLiters,
              kmPerL: metrics.kmPerL,
              lPer100km: metrics.lPer100km,
              costPerKm: metrics.costPerKm,
              anomalies,
            },
          },
        },
      });
    }

    if (ops.length) await FuelLog.bulkWrite(ops, { ordered: false });

    const maxOdometer = Math.max(
      0,
      ...logs.map((l) => Number(l.odometer) || 0),
      ...maintenance.map((m) => Number(m.odometerAtService) || 0)
    );
    await Vehicle.findByIdAndUpdate(vehicleId, { $set: { currentOdometer: maxOdometer } });
    return { updated: logs.length, odometer: maxOdometer };
  }
}
