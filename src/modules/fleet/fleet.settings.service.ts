import { Types } from 'mongoose';
import {
  FleetSettings,
  FuelPrice,
  ConsumptionDisplay,
  IFleetSettings,
  IFuelPrice,
} from './fleet.models';
import { ApiError } from '../../common/ApiError';
import { AuditService } from '../../core/audit/AuditService';
import { toLocalMidnight } from '../../common/dateUtils';

interface AuditCtx { ip?: string; ua?: string }

const DEFAULT_SETTINGS = {
  consumptionDisplay: ConsumptionDisplay.BOTH,
  fuelTypes: ['BENZINE', 'DIESEL'],
  paymentMethods: ['CASH', 'COUPON', 'CARD', 'CREDIT'],
  totalToleranceAmount: 1,
  totalTolerancePercent: 0.5,
  receiptRequiredAbove: 1000,
  duplicateFillWindowHours: 12,
  baselineWorsePercent: 20,
  nearZeroDistanceKm: 1,
  workingHoursStart: '06:00',
  workingHoursEnd: '22:00',
};

function parseDateInput(value: unknown, field: string): Date {
  if (typeof value !== 'string' || !value.trim()) throw ApiError.badRequest(`${field} is required.`);
  try {
    return toLocalMidnight(value);
  } catch {
    throw ApiError.badRequest(`${field} is not a valid date.`);
  }
}

function normalizeList(value: unknown, field: string): string[] {
  if (!Array.isArray(value)) throw ApiError.badRequest(`${field} must be a list.`);
  const list = value
    .map((v) => String(v ?? '').trim().toUpperCase())
    .filter(Boolean);
  const unique = [...new Set(list)];
  if (!unique.length) throw ApiError.badRequest(`${field} must contain at least one value.`);
  return unique;
}

function assertTime(value: unknown, field: string): string {
  const text = String(value ?? '').trim();
  if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(text)) throw ApiError.badRequest(`${field} must be a valid time in HH:mm format.`);
  return text;
}

function assertNumber(value: unknown, field: string, opts: { min?: number; max?: number } = {}): number {
  const n = Number(value);
  if (!Number.isFinite(n)) throw ApiError.badRequest(`${field} must be a number.`);
  if (opts.min !== undefined && n < opts.min) throw ApiError.badRequest(`${field} must be at least ${opts.min}.`);
  if (opts.max !== undefined && n > opts.max) throw ApiError.badRequest(`${field} must be at most ${opts.max}.`);
  return n;
}

export class FleetSettingsService {
  static async getSettings(): Promise<IFleetSettings> {
    let settings = await FleetSettings.findOne({ key: 'default' });
    if (!settings) settings = await FleetSettings.create({ key: 'default', ...DEFAULT_SETTINGS });
    return settings;
  }

  static async updateSettings(body: any, userId: string, auditCtx?: AuditCtx): Promise<IFleetSettings> {
    const settings = await FleetSettingsService.getSettings();
    const oldValues = settings.toObject();
    const updates: Record<string, unknown> = {};

    if (body?.consumptionDisplay !== undefined) {
      if (!Object.values(ConsumptionDisplay).includes(body.consumptionDisplay)) {
        throw ApiError.badRequest(`consumptionDisplay must be one of: ${Object.values(ConsumptionDisplay).join(', ')}`);
      }
      updates.consumptionDisplay = body.consumptionDisplay;
    }
    if (body?.fuelTypes !== undefined) updates.fuelTypes = normalizeList(body.fuelTypes, 'fuelTypes');
    if (body?.paymentMethods !== undefined) updates.paymentMethods = normalizeList(body.paymentMethods, 'paymentMethods');
    if (body?.totalToleranceAmount !== undefined) updates.totalToleranceAmount = assertNumber(body.totalToleranceAmount, 'totalToleranceAmount', { min: 0 });
    if (body?.totalTolerancePercent !== undefined) updates.totalTolerancePercent = assertNumber(body.totalTolerancePercent, 'totalTolerancePercent', { min: 0, max: 100 });
    if (body?.receiptRequiredAbove !== undefined) updates.receiptRequiredAbove = assertNumber(body.receiptRequiredAbove, 'receiptRequiredAbove', { min: 0 });
    if (body?.duplicateFillWindowHours !== undefined) updates.duplicateFillWindowHours = assertNumber(body.duplicateFillWindowHours, 'duplicateFillWindowHours', { min: 0, max: 168 });
    if (body?.baselineWorsePercent !== undefined) updates.baselineWorsePercent = assertNumber(body.baselineWorsePercent, 'baselineWorsePercent', { min: 0, max: 100 });
    if (body?.nearZeroDistanceKm !== undefined) updates.nearZeroDistanceKm = assertNumber(body.nearZeroDistanceKm, 'nearZeroDistanceKm', { min: 0, max: 1000 });
    if (body?.workingHoursStart !== undefined) updates.workingHoursStart = assertTime(body.workingHoursStart, 'workingHoursStart');
    if (body?.workingHoursEnd !== undefined) updates.workingHoursEnd = assertTime(body.workingHoursEnd, 'workingHoursEnd');

    const start = (updates.workingHoursStart as string) ?? settings.workingHoursStart;
    const end = (updates.workingHoursEnd as string) ?? settings.workingHoursEnd;
    if (start === end) throw ApiError.badRequest('workingHoursStart and workingHoursEnd must be different.');

    Object.assign(settings, updates);
    settings.updatedBy = new Types.ObjectId(userId);
    await settings.save();

    await AuditService.log({
      userId,
      action: 'FLEET_SETTINGS_UPDATE',
      entity: 'FleetSettings',
      entityId: String(settings._id),
      oldValues: oldValues as Record<string, unknown>,
      newValues: settings.toObject() as Record<string, unknown>,
      ipAddress: auditCtx?.ip,
      userAgent: auditCtx?.ua,
    });
    return settings;
  }

  static async resetSettings(userId: string, auditCtx?: AuditCtx): Promise<IFleetSettings> {
    const settings = await FleetSettingsService.getSettings();
    const oldValues = settings.toObject();
    Object.assign(settings, DEFAULT_SETTINGS);
    settings.updatedBy = new Types.ObjectId(userId);
    await settings.save();
    await AuditService.log({
      userId,
      action: 'FLEET_SETTINGS_RESET',
      entity: 'FleetSettings',
      entityId: String(settings._id),
      oldValues: oldValues as Record<string, unknown>,
      newValues: settings.toObject() as Record<string, unknown>,
      ipAddress: auditCtx?.ip,
      userAgent: auditCtx?.ua,
    });
    return settings;
  }

  // ── Fuel price master ──────────────────────────────────────────────

  static async listPrices(filters: { fuelType?: string } = {}): Promise<IFuelPrice[]> {
    const query: Record<string, unknown> = {};
    if (filters.fuelType?.trim()) query.fuelType = filters.fuelType.trim().toUpperCase();
    return FuelPrice.find(query).sort({ fuelType: 1, effectiveFrom: -1 });
  }

  static async resolvePrice(fuelType: string, date?: string): Promise<{ fuelType: string; pricePerLiter: number; effectiveFrom: Date } | null> {
    const type = String(fuelType ?? '').trim().toUpperCase();
    if (!type) throw ApiError.badRequest('fuelType is required.');
    const at = date ? parseDateInput(date, 'date') : new Date();
    const price = await FuelPrice.findOne({ fuelType: type, effectiveFrom: { $lte: at } }).sort({ effectiveFrom: -1 }).lean();
    if (!price) return null;
    return { fuelType: price.fuelType, pricePerLiter: price.pricePerLiter, effectiveFrom: price.effectiveFrom };
  }

  private static async assertFuelTypeAllowed(fuelType: string): Promise<void> {
    const settings = await FleetSettingsService.getSettings();
    if (!settings.fuelTypes.includes(fuelType)) {
      throw ApiError.badRequest(`fuelType must be one of: ${settings.fuelTypes.join(', ')}`);
    }
  }

  static async createPrice(body: any, userId: string, auditCtx?: AuditCtx): Promise<IFuelPrice> {
    const fuelType = String(body?.fuelType ?? '').trim().toUpperCase();
    if (!fuelType) throw ApiError.badRequest('fuelType is required.');
    await FleetSettingsService.assertFuelTypeAllowed(fuelType);
    const pricePerLiter = assertNumber(body?.pricePerLiter, 'pricePerLiter', { min: 0 });
    if (pricePerLiter <= 0) throw ApiError.badRequest('pricePerLiter must be greater than 0.');
    const effectiveFrom = parseDateInput(body?.effectiveFrom, 'effectiveFrom');

    const existing = await FuelPrice.findOne({ fuelType, effectiveFrom }).lean();
    if (existing) throw ApiError.conflict(`A ${fuelType} price already exists for this effective date.`);

    const price = await FuelPrice.create({ fuelType, pricePerLiter, effectiveFrom, createdBy: userId });
    await AuditService.log({
      userId,
      action: 'FLEET_FUEL_PRICE_CREATE',
      entity: 'FuelPrice',
      entityId: String(price._id),
      newValues: { fuelType, pricePerLiter, effectiveFrom: effectiveFrom.toISOString() },
      ipAddress: auditCtx?.ip,
      userAgent: auditCtx?.ua,
    });
    return price;
  }

  static async updatePrice(id: string, body: any, userId: string, auditCtx?: AuditCtx): Promise<IFuelPrice> {
    if (!Types.ObjectId.isValid(id)) throw ApiError.badRequest(`Invalid fuel price ID: "${id}"`);
    const price = await FuelPrice.findById(id);
    if (!price) throw ApiError.notFound('Fuel price not found');
    const oldValues = price.toObject();
    const updates: Record<string, unknown> = {};

    if (body?.fuelType !== undefined) {
      const fuelType = String(body.fuelType).trim().toUpperCase();
      if (!fuelType) throw ApiError.badRequest('fuelType is required.');
      await FleetSettingsService.assertFuelTypeAllowed(fuelType);
      updates.fuelType = fuelType;
    }
    if (body?.pricePerLiter !== undefined) {
      const n = assertNumber(body.pricePerLiter, 'pricePerLiter', { min: 0 });
      if (n <= 0) throw ApiError.badRequest('pricePerLiter must be greater than 0.');
      updates.pricePerLiter = n;
    }
    if (body?.effectiveFrom !== undefined) updates.effectiveFrom = parseDateInput(body.effectiveFrom, 'effectiveFrom');

    const nextType = (updates.fuelType as string) ?? price.fuelType;
    const nextDate = (updates.effectiveFrom as Date) ?? price.effectiveFrom;
    const duplicate = await FuelPrice.findOne({ fuelType: nextType, effectiveFrom: nextDate, _id: { $ne: price._id } }).lean();
    if (duplicate) throw ApiError.conflict(`A ${nextType} price already exists for this effective date.`);

    Object.assign(price, updates);
    price.updatedBy = new Types.ObjectId(userId);
    await price.save();
    await AuditService.log({
      userId,
      action: 'FLEET_FUEL_PRICE_UPDATE',
      entity: 'FuelPrice',
      entityId: id,
      oldValues: oldValues as unknown as Record<string, unknown>,
      newValues: price.toObject() as unknown as Record<string, unknown>,
      ipAddress: auditCtx?.ip,
      userAgent: auditCtx?.ua,
    });
    return price;
  }

  static async deletePrice(id: string, userId: string, auditCtx?: AuditCtx): Promise<{ deleted: true }> {
    if (!Types.ObjectId.isValid(id)) throw ApiError.badRequest(`Invalid fuel price ID: "${id}"`);
    const price = await FuelPrice.findById(id);
    if (!price) throw ApiError.notFound('Fuel price not found');
    await price.deleteOne();
    await AuditService.log({
      userId,
      action: 'FLEET_FUEL_PRICE_DELETE',
      entity: 'FuelPrice',
      entityId: id,
      oldValues: { fuelType: price.fuelType, pricePerLiter: price.pricePerLiter, effectiveFrom: price.effectiveFrom.toISOString() },
      ipAddress: auditCtx?.ip,
      userAgent: auditCtx?.ua,
    });
    return { deleted: true };
  }
}
