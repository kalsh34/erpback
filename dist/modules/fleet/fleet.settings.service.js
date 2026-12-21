"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.FleetSettingsService = void 0;
const mongoose_1 = require("mongoose");
const fleet_models_1 = require("./fleet.models");
const ApiError_1 = require("../../common/ApiError");
const AuditService_1 = require("../../core/audit/AuditService");
const dateUtils_1 = require("../../common/dateUtils");
const DEFAULT_SETTINGS = {
    consumptionDisplay: fleet_models_1.ConsumptionDisplay.BOTH,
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
function parseDateInput(value, field) {
    if (typeof value !== 'string' || !value.trim())
        throw ApiError_1.ApiError.badRequest(`${field} is required.`);
    try {
        return (0, dateUtils_1.toLocalMidnight)(value);
    }
    catch {
        throw ApiError_1.ApiError.badRequest(`${field} is not a valid date.`);
    }
}
function normalizeList(value, field) {
    if (!Array.isArray(value))
        throw ApiError_1.ApiError.badRequest(`${field} must be a list.`);
    const list = value
        .map((v) => String(v ?? '').trim().toUpperCase())
        .filter(Boolean);
    const unique = [...new Set(list)];
    if (!unique.length)
        throw ApiError_1.ApiError.badRequest(`${field} must contain at least one value.`);
    return unique;
}
function assertTime(value, field) {
    const text = String(value ?? '').trim();
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(text))
        throw ApiError_1.ApiError.badRequest(`${field} must be a valid time in HH:mm format.`);
    return text;
}
function assertNumber(value, field, opts = {}) {
    const n = Number(value);
    if (!Number.isFinite(n))
        throw ApiError_1.ApiError.badRequest(`${field} must be a number.`);
    if (opts.min !== undefined && n < opts.min)
        throw ApiError_1.ApiError.badRequest(`${field} must be at least ${opts.min}.`);
    if (opts.max !== undefined && n > opts.max)
        throw ApiError_1.ApiError.badRequest(`${field} must be at most ${opts.max}.`);
    return n;
}
class FleetSettingsService {
    static async getSettings() {
        let settings = await fleet_models_1.FleetSettings.findOne({ key: 'default' });
        if (!settings)
            settings = await fleet_models_1.FleetSettings.create({ key: 'default', ...DEFAULT_SETTINGS });
        return settings;
    }
    static async updateSettings(body, userId, auditCtx) {
        const settings = await FleetSettingsService.getSettings();
        const oldValues = settings.toObject();
        const updates = {};
        if (body?.consumptionDisplay !== undefined) {
            if (!Object.values(fleet_models_1.ConsumptionDisplay).includes(body.consumptionDisplay)) {
                throw ApiError_1.ApiError.badRequest(`consumptionDisplay must be one of: ${Object.values(fleet_models_1.ConsumptionDisplay).join(', ')}`);
            }
            updates.consumptionDisplay = body.consumptionDisplay;
        }
        if (body?.fuelTypes !== undefined)
            updates.fuelTypes = normalizeList(body.fuelTypes, 'fuelTypes');
        if (body?.paymentMethods !== undefined)
            updates.paymentMethods = normalizeList(body.paymentMethods, 'paymentMethods');
        if (body?.totalToleranceAmount !== undefined)
            updates.totalToleranceAmount = assertNumber(body.totalToleranceAmount, 'totalToleranceAmount', { min: 0 });
        if (body?.totalTolerancePercent !== undefined)
            updates.totalTolerancePercent = assertNumber(body.totalTolerancePercent, 'totalTolerancePercent', { min: 0, max: 100 });
        if (body?.receiptRequiredAbove !== undefined)
            updates.receiptRequiredAbove = assertNumber(body.receiptRequiredAbove, 'receiptRequiredAbove', { min: 0 });
        if (body?.duplicateFillWindowHours !== undefined)
            updates.duplicateFillWindowHours = assertNumber(body.duplicateFillWindowHours, 'duplicateFillWindowHours', { min: 0, max: 168 });
        if (body?.baselineWorsePercent !== undefined)
            updates.baselineWorsePercent = assertNumber(body.baselineWorsePercent, 'baselineWorsePercent', { min: 0, max: 100 });
        if (body?.nearZeroDistanceKm !== undefined)
            updates.nearZeroDistanceKm = assertNumber(body.nearZeroDistanceKm, 'nearZeroDistanceKm', { min: 0, max: 1000 });
        if (body?.workingHoursStart !== undefined)
            updates.workingHoursStart = assertTime(body.workingHoursStart, 'workingHoursStart');
        if (body?.workingHoursEnd !== undefined)
            updates.workingHoursEnd = assertTime(body.workingHoursEnd, 'workingHoursEnd');
        const start = updates.workingHoursStart ?? settings.workingHoursStart;
        const end = updates.workingHoursEnd ?? settings.workingHoursEnd;
        if (start === end)
            throw ApiError_1.ApiError.badRequest('workingHoursStart and workingHoursEnd must be different.');
        Object.assign(settings, updates);
        settings.updatedBy = new mongoose_1.Types.ObjectId(userId);
        await settings.save();
        await AuditService_1.AuditService.log({
            userId,
            action: 'FLEET_SETTINGS_UPDATE',
            entity: 'FleetSettings',
            entityId: String(settings._id),
            oldValues: oldValues,
            newValues: settings.toObject(),
            ipAddress: auditCtx?.ip,
            userAgent: auditCtx?.ua,
        });
        return settings;
    }
    static async resetSettings(userId, auditCtx) {
        const settings = await FleetSettingsService.getSettings();
        const oldValues = settings.toObject();
        Object.assign(settings, DEFAULT_SETTINGS);
        settings.updatedBy = new mongoose_1.Types.ObjectId(userId);
        await settings.save();
        await AuditService_1.AuditService.log({
            userId,
            action: 'FLEET_SETTINGS_RESET',
            entity: 'FleetSettings',
            entityId: String(settings._id),
            oldValues: oldValues,
            newValues: settings.toObject(),
            ipAddress: auditCtx?.ip,
            userAgent: auditCtx?.ua,
        });
        return settings;
    }
    // ── Fuel price master ──────────────────────────────────────────────
    static async listPrices(filters = {}) {
        const query = {};
        if (filters.fuelType?.trim())
            query.fuelType = filters.fuelType.trim().toUpperCase();
        return fleet_models_1.FuelPrice.find(query).sort({ fuelType: 1, effectiveFrom: -1 });
    }
    static async resolvePrice(fuelType, date) {
        const type = String(fuelType ?? '').trim().toUpperCase();
        if (!type)
            throw ApiError_1.ApiError.badRequest('fuelType is required.');
        const at = date ? parseDateInput(date, 'date') : new Date();
        const price = await fleet_models_1.FuelPrice.findOne({ fuelType: type, effectiveFrom: { $lte: at } }).sort({ effectiveFrom: -1 }).lean();
        if (!price)
            return null;
        return { fuelType: price.fuelType, pricePerLiter: price.pricePerLiter, effectiveFrom: price.effectiveFrom };
    }
    static async assertFuelTypeAllowed(fuelType) {
        const settings = await FleetSettingsService.getSettings();
        if (!settings.fuelTypes.includes(fuelType)) {
            throw ApiError_1.ApiError.badRequest(`fuelType must be one of: ${settings.fuelTypes.join(', ')}`);
        }
    }
    static async createPrice(body, userId, auditCtx) {
        const fuelType = String(body?.fuelType ?? '').trim().toUpperCase();
        if (!fuelType)
            throw ApiError_1.ApiError.badRequest('fuelType is required.');
        await FleetSettingsService.assertFuelTypeAllowed(fuelType);
        const pricePerLiter = assertNumber(body?.pricePerLiter, 'pricePerLiter', { min: 0 });
        if (pricePerLiter <= 0)
            throw ApiError_1.ApiError.badRequest('pricePerLiter must be greater than 0.');
        const effectiveFrom = parseDateInput(body?.effectiveFrom, 'effectiveFrom');
        const existing = await fleet_models_1.FuelPrice.findOne({ fuelType, effectiveFrom }).lean();
        if (existing)
            throw ApiError_1.ApiError.conflict(`A ${fuelType} price already exists for this effective date.`);
        const price = await fleet_models_1.FuelPrice.create({ fuelType, pricePerLiter, effectiveFrom, createdBy: userId });
        await AuditService_1.AuditService.log({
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
    static async updatePrice(id, body, userId, auditCtx) {
        if (!mongoose_1.Types.ObjectId.isValid(id))
            throw ApiError_1.ApiError.badRequest(`Invalid fuel price ID: "${id}"`);
        const price = await fleet_models_1.FuelPrice.findById(id);
        if (!price)
            throw ApiError_1.ApiError.notFound('Fuel price not found');
        const oldValues = price.toObject();
        const updates = {};
        if (body?.fuelType !== undefined) {
            const fuelType = String(body.fuelType).trim().toUpperCase();
            if (!fuelType)
                throw ApiError_1.ApiError.badRequest('fuelType is required.');
            await FleetSettingsService.assertFuelTypeAllowed(fuelType);
            updates.fuelType = fuelType;
        }
        if (body?.pricePerLiter !== undefined) {
            const n = assertNumber(body.pricePerLiter, 'pricePerLiter', { min: 0 });
            if (n <= 0)
                throw ApiError_1.ApiError.badRequest('pricePerLiter must be greater than 0.');
            updates.pricePerLiter = n;
        }
        if (body?.effectiveFrom !== undefined)
            updates.effectiveFrom = parseDateInput(body.effectiveFrom, 'effectiveFrom');
        const nextType = updates.fuelType ?? price.fuelType;
        const nextDate = updates.effectiveFrom ?? price.effectiveFrom;
        const duplicate = await fleet_models_1.FuelPrice.findOne({ fuelType: nextType, effectiveFrom: nextDate, _id: { $ne: price._id } }).lean();
        if (duplicate)
            throw ApiError_1.ApiError.conflict(`A ${nextType} price already exists for this effective date.`);
        Object.assign(price, updates);
        price.updatedBy = new mongoose_1.Types.ObjectId(userId);
        await price.save();
        await AuditService_1.AuditService.log({
            userId,
            action: 'FLEET_FUEL_PRICE_UPDATE',
            entity: 'FuelPrice',
            entityId: id,
            oldValues: oldValues,
            newValues: price.toObject(),
            ipAddress: auditCtx?.ip,
            userAgent: auditCtx?.ua,
        });
        return price;
    }
    static async deletePrice(id, userId, auditCtx) {
        if (!mongoose_1.Types.ObjectId.isValid(id))
            throw ApiError_1.ApiError.badRequest(`Invalid fuel price ID: "${id}"`);
        const price = await fleet_models_1.FuelPrice.findById(id);
        if (!price)
            throw ApiError_1.ApiError.notFound('Fuel price not found');
        await price.deleteOne();
        await AuditService_1.AuditService.log({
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
exports.FleetSettingsService = FleetSettingsService;
//# sourceMappingURL=fleet.settings.service.js.map