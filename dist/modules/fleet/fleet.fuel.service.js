"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.FleetFuelService = void 0;
const mongoose_1 = require("mongoose");
const fleet_models_1 = require("./fleet.models");
const fleet_fuel_calc_1 = require("./fleet.fuel.calc");
const fleet_settings_service_1 = require("./fleet.settings.service");
const ApiError_1 = require("../../common/ApiError");
const AuditService_1 = require("../../core/audit/AuditService");
const payrollTransaction_1 = require("../guardPayroll/payrollTransaction");
const dateUtils_1 = require("../../common/dateUtils");
const EMPTY_METRICS = {
    distanceSincePrevious: null,
    consumptionDistance: null,
    consumptionLiters: null,
    kmPerL: null,
    lPer100km: null,
    costPerKm: null,
};
const asId = (v, field) => {
    if (typeof v !== 'string' || !mongoose_1.Types.ObjectId.isValid(v))
        throw ApiError_1.ApiError.badRequest(`${field} must be a valid identifier.`);
    return new mongoose_1.Types.ObjectId(v);
};
function parseFuelDate(value) {
    if (value instanceof Date) {
        if (Number.isNaN(value.getTime()))
            throw ApiError_1.ApiError.badRequest('date is not a valid date.');
        return (0, dateUtils_1.toLocalMidnight)(value);
    }
    if (typeof value !== 'string' || !value.trim())
        throw ApiError_1.ApiError.badRequest('date is required.');
    try {
        return (0, dateUtils_1.toLocalMidnight)(value);
    }
    catch {
        throw ApiError_1.ApiError.badRequest('date is not a valid date.');
    }
}
function normalizeTime(value) {
    if (value === undefined || value === null || value === '')
        return undefined;
    const text = String(value).trim();
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(text))
        throw ApiError_1.ApiError.badRequest('time must be in HH:mm format.');
    return text;
}
function timeMinutes(value) {
    if (!value)
        return 0;
    const m = /^(\d{1,2}):(\d{2})$/.exec(String(value).trim());
    if (!m)
        return 0;
    return Number(m[1]) * 60 + Number(m[2]);
}
function dateTimeMs(log) {
    const d = log.date instanceof Date ? log.date : new Date(log.date);
    return d.getTime() + timeMinutes(log.time) * 60000;
}
function compareChronological(a, b) {
    const byTime = dateTimeMs(a) - dateTimeMs(b);
    if (byTime !== 0)
        return byTime;
    const byOdo = Number(a.odometer) - Number(b.odometer);
    if (byOdo !== 0)
        return byOdo;
    return new Date(a.createdAt ?? 0).getTime() - new Date(b.createdAt ?? 0).getTime();
}
function normalizeReceipt(value) {
    return String(value ?? '').trim().toUpperCase();
}
function trimOrUndefined(value) {
    if (value === undefined || value === null)
        return undefined;
    const text = String(value).trim();
    return text || undefined;
}
function populateFuelLog(query) {
    return query
        .populate('vehicleId', 'plateNumber make modelName vehicleType status currentOdometer tankCapacity baselineKmPerL')
        .populate({ path: 'driverId', populate: { path: 'employeeId', select: 'employeeCode firstName middleName lastName' } })
        .populate('approvedBy', 'firstName lastName')
        .populate('submittedBy', 'firstName lastName')
        .populate('createdBy', 'firstName lastName')
        .populate('anomalies.reviewedBy', 'firstName lastName');
}
function auditSnapshot(log) {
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
const vehicleLocks = new Map();
async function withVehicleLock(vehicleId, fn) {
    const key = String(vehicleId);
    const previous = vehicleLocks.get(key) ?? Promise.resolve();
    let release;
    const gate = new Promise((resolve) => { release = resolve; });
    const chain = previous.catch(() => undefined).then(() => gate);
    vehicleLocks.set(key, chain);
    await previous.catch(() => undefined);
    try {
        return await (0, payrollTransaction_1.payrollTransaction)(async () => {
            await fleet_models_1.Vehicle.findByIdAndUpdate(key, { $inc: { fuelChainVersion: 1 } });
            return fn();
        });
    }
    finally {
        release();
        if (vehicleLocks.get(key) === chain)
            vehicleLocks.delete(key);
    }
}
function isVehicleUnavailableAt(logDate, vehicle, maintenance) {
    const d = new Date(logDate).getTime();
    if (vehicle.status !== fleet_models_1.VehicleStatus.ACTIVE && vehicle.statusChangedAt) {
        if (d >= new Date(vehicle.statusChangedAt).getTime())
            return true;
    }
    for (const m of maintenance) {
        if (m.status !== fleet_models_1.MaintenanceStatus.IN_PROGRESS && m.status !== fleet_models_1.MaintenanceStatus.COMPLETED)
            continue;
        const start = m.scheduledDate || m.createdAt;
        if (!start)
            continue;
        const startMs = new Date(start).getTime();
        const end = m.completedDate || (m.status === fleet_models_1.MaintenanceStatus.IN_PROGRESS ? new Date() : m.updatedAt);
        const endMs = end ? new Date(end).getTime() : Number.POSITIVE_INFINITY;
        if (d >= startMs && d <= endMs)
            return true;
    }
    return false;
}
class FleetFuelService {
    // ── Fuel logs ──────────────────────────────────────────────────────
    static async listFuelLogs(filters = {}) {
        const query = { isDeleted: { $ne: true } };
        if (filters.vehicleId)
            query.vehicleId = asId(filters.vehicleId, 'vehicleId');
        if (filters.driverId)
            query.driverId = asId(filters.driverId, 'driverId');
        if (filters.status) {
            if (!Object.values(fleet_models_1.FuelLogStatus).includes(filters.status)) {
                throw ApiError_1.ApiError.badRequest(`status must be one of: ${Object.values(fleet_models_1.FuelLogStatus).join(', ')}`);
            }
            query.status = filters.status;
        }
        if (filters.fuelType?.trim())
            query.fuelType = filters.fuelType.trim().toUpperCase();
        if (filters.from)
            query.date = { ...(query.date || {}), $gte: (0, dateUtils_1.toLocalMidnight)(filters.from) };
        if (filters.to)
            query.date = { ...(query.date || {}), $lte: (0, dateUtils_1.endOfLocalDay)((0, dateUtils_1.toLocalMidnight)(filters.to)) };
        if (filters.q?.trim()) {
            const rx = new RegExp(filters.q.trim().replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
            query.$or = [{ station: rx }, { receiptNumber: rx }, { remark: rx }];
        }
        const page = Math.max(1, Number(filters.page) || 1);
        const limit = Math.min(100, Math.max(1, Number(filters.limit) || 20));
        const skip = (page - 1) * limit;
        const [logs, total, summaryAgg] = await Promise.all([
            populateFuelLog(fleet_models_1.FuelLog.find(query).sort({ date: -1, createdAt: -1 }).skip(skip).limit(limit)),
            fleet_models_1.FuelLog.countDocuments(query),
            fleet_models_1.FuelLog.aggregate([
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
                totalLiters: (0, fleet_fuel_calc_1.round3)(s?.totalLiters || 0),
                totalCost: (0, fleet_fuel_calc_1.round2)(s?.totalCost || 0),
                avgKmPerL: s?.avgKmPerL != null ? (0, fleet_fuel_calc_1.round2)(s.avgKmPerL) : null,
                count: s?.count || 0,
            },
        };
    }
    static async getFuelLog(id) {
        if (!mongoose_1.Types.ObjectId.isValid(id))
            throw ApiError_1.ApiError.badRequest(`Invalid fuel log ID: "${id}"`);
        const log = await populateFuelLog(fleet_models_1.FuelLog.findOne({ _id: id, isDeleted: { $ne: true } }));
        if (!log)
            throw ApiError_1.ApiError.notFound('Fuel entry not found');
        return log;
    }
    static async resolveVehicleAndAssignment(vehicleId) {
        const vehicle = await fleet_models_1.Vehicle.findById(vehicleId);
        if (!vehicle)
            throw ApiError_1.ApiError.notFound('Vehicle not found');
        if (vehicle.status !== fleet_models_1.VehicleStatus.ACTIVE) {
            throw ApiError_1.ApiError.conflict(`Vehicle is ${vehicle.status}; only ACTIVE vehicles can be fueled.`);
        }
        const assignment = await fleet_models_1.VehicleAssignment.findOne({ vehicleId, isCurrent: true, effectiveTo: null }).lean();
        if (!assignment) {
            throw ApiError_1.ApiError.conflict('Vehicle has no current assignment. Assign a driver before fueling.');
        }
        return { vehicle, assignment };
    }
    static async resolveDriver(bodyDriverId, assignment, allowOverride) {
        if (bodyDriverId === undefined || bodyDriverId === null || bodyDriverId === '') {
            return { driverId: assignment.driverId, overridden: false };
        }
        const driverId = asId(bodyDriverId, 'driverId');
        const driver = await fleet_models_1.Driver.findById(driverId).lean();
        if (!driver)
            throw ApiError_1.ApiError.notFound('Driver not found');
        const assigned = String(assignment.driverId);
        const overridden = String(driverId) !== assigned;
        if (overridden && !allowOverride) {
            throw ApiError_1.ApiError.forbidden('Changing the driver requires the fleet fuel override permission.');
        }
        return { driverId, overridden };
    }
    static assertPayload(body, settings, vehicle, opts) {
        const fuelType = String(body.fuelType ?? '').trim().toUpperCase();
        if (!settings.fuelTypes.includes(fuelType)) {
            throw ApiError_1.ApiError.badRequest(`fuelType must be one of: ${settings.fuelTypes.join(', ')}`);
        }
        const liters = Number(body.liters);
        if (!Number.isFinite(liters) || liters <= 0)
            throw ApiError_1.ApiError.badRequest('Liters must be greater than 0.');
        if (vehicle.tankCapacity && vehicle.tankCapacity > 0 && liters > vehicle.tankCapacity) {
            throw ApiError_1.ApiError.badRequest(`Liters (${liters}) cannot exceed tank capacity (${vehicle.tankCapacity} L).`);
        }
        const pricePerLiter = Number(body.pricePerLiter);
        if (!Number.isFinite(pricePerLiter) || pricePerLiter <= 0) {
            throw ApiError_1.ApiError.badRequest('Price per liter must be greater than 0.');
        }
        const total = body.total === undefined || body.total === null || body.total === ''
            ? (0, fleet_fuel_calc_1.computeTotal)(liters, pricePerLiter)
            : Number(body.total);
        if (!Number.isFinite(total) || total < 0)
            throw ApiError_1.ApiError.badRequest('Total must be zero or a positive number.');
        const odometer = Number(body.odometer);
        if (!Number.isFinite(odometer) || odometer < 0)
            throw ApiError_1.ApiError.badRequest('Odometer must be zero or a positive number.');
        const fullTank = body.fullTank === undefined
            ? true
            : body.fullTank === true || body.fullTank === 'true' || body.fullTank === 1 || body.fullTank === '1';
        const paymentMethod = String(body.paymentMethod ?? '').trim().toUpperCase();
        if (!settings.paymentMethods.includes(paymentMethod)) {
            throw ApiError_1.ApiError.badRequest(`paymentMethod must be one of: ${settings.paymentMethods.join(', ')}`);
        }
        const date = parseFuelDate(body.date);
        const time = normalizeTime(body.time);
        const status = opts.isCreate
            ? (body.status ? String(body.status).toUpperCase() : fleet_models_1.FuelLogStatus.DRAFT)
            : (opts.status ?? fleet_models_1.FuelLogStatus.DRAFT);
        if (opts.isCreate && status !== fleet_models_1.FuelLogStatus.DRAFT && status !== fleet_models_1.FuelLogStatus.SUBMITTED) {
            throw ApiError_1.ApiError.badRequest('New fuel entries must start as DRAFT or SUBMITTED.');
        }
        const receiptPhotoUrl = trimOrUndefined(body.receiptPhotoUrl);
        if (status !== fleet_models_1.FuelLogStatus.DRAFT && total > settings.receiptRequiredAbove && !receiptPhotoUrl) {
            throw ApiError_1.ApiError.badRequest(`Receipt photo is required for amounts above ${settings.receiptRequiredAbove} ETB.`);
        }
        return {
            date,
            time,
            fuelType,
            liters: (0, fleet_fuel_calc_1.round3)(liters),
            pricePerLiter,
            total: (0, fleet_fuel_calc_1.round2)(total),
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
    static async assertOdometerChain(vehicleId, candidate, excludeId) {
        const query = { vehicleId, isDeleted: { $ne: true } };
        if (excludeId)
            query._id = { $ne: excludeId };
        const logs = await fleet_models_1.FuelLog.find(query).select('_id odometer date time createdAt').lean();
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
            throw ApiError_1.ApiError.badRequest(`Odometer must be greater than the previous reading (${prev.odometer} km).`);
        }
        if (next && Number(candidate.odometer) >= Number(next.odometer)) {
            throw ApiError_1.ApiError.badRequest(`Odometer must be less than the next reading (${next.odometer} km).`);
        }
        const duplicate = logs.find((l) => Number(l.odometer) === Number(candidate.odometer));
        if (duplicate)
            throw ApiError_1.ApiError.badRequest('An entry with this odometer reading already exists for this vehicle.');
        return { previous: prev, next };
    }
    static async createFuelLog(body, userId, auditCtx, opts = {}) {
        const vehicleId = asId(body?.vehicleId, 'vehicleId');
        const settings = await fleet_settings_service_1.FleetSettingsService.getSettings();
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
            const log = await fleet_models_1.FuelLog.create({
                ...payload,
                vehicleId,
                driverId,
                createdBy: userId,
                submittedBy: payload.status === fleet_models_1.FuelLogStatus.SUBMITTED ? userId : undefined,
                submittedAt: payload.status === fleet_models_1.FuelLogStatus.SUBMITTED ? new Date() : undefined,
                anomalies: [],
            });
            await FleetFuelService.recomputeVehicleChain(vehicleId, settings);
            const saved = await FleetFuelService.getFuelLog(String(log._id));
            await AuditService_1.AuditService.log({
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
    static async updateFuelLog(id, body, userId, auditCtx, opts = {}) {
        if (!mongoose_1.Types.ObjectId.isValid(id))
            throw ApiError_1.ApiError.badRequest(`Invalid fuel log ID: "${id}"`);
        const existing = await fleet_models_1.FuelLog.findOne({ _id: id, isDeleted: { $ne: true } });
        if (!existing)
            throw ApiError_1.ApiError.notFound('Fuel entry not found');
        if (existing.status === fleet_models_1.FuelLogStatus.APPROVED)
            throw ApiError_1.ApiError.conflict('Approved fuel entries cannot be edited.');
        if (body?.vehicleId && String(body.vehicleId) !== String(existing.vehicleId)) {
            throw ApiError_1.ApiError.badRequest('Vehicle cannot be changed on an existing fuel entry.');
        }
        const vehicleId = existing.vehicleId;
        const settings = await fleet_settings_service_1.FleetSettingsService.getSettings();
        return withVehicleLock(String(vehicleId), async () => {
            const current = await fleet_models_1.FuelLog.findOne({ _id: id, isDeleted: { $ne: true } });
            if (!current)
                throw ApiError_1.ApiError.notFound('Fuel entry not found');
            if (current.status === fleet_models_1.FuelLogStatus.APPROVED)
                throw ApiError_1.ApiError.conflict('Approved fuel entries cannot be edited.');
            const { vehicle, assignment } = await FleetFuelService.resolveVehicleAndAssignment(vehicleId);
            const oldValues = auditSnapshot(current);
            let driverId = current.driverId || assignment.driverId;
            let overridden = false;
            if (body?.driverId !== undefined) {
                const resolved = await FleetFuelService.resolveDriver(body.driverId, assignment, !!opts.allowDriverOverride);
                driverId = resolved.driverId;
                overridden = resolved.overridden;
            }
            const merged = { ...current.toObject(), ...body };
            if (body?.total === undefined && (body?.liters !== undefined || body?.pricePerLiter !== undefined)) {
                merged.total = (0, fleet_fuel_calc_1.computeTotal)(Number(merged.liters), Number(merged.pricePerLiter));
            }
            const nextStatus = current.status === fleet_models_1.FuelLogStatus.REJECTED ? fleet_models_1.FuelLogStatus.DRAFT : current.status;
            const payload = FleetFuelService.assertPayload(merged, settings, vehicle, { isCreate: false, status: nextStatus });
            await FleetFuelService.assertOdometerChain(vehicleId, {
                date: payload.date,
                time: payload.time,
                odometer: payload.odometer,
                createdAt: current.createdAt,
            }, current._id);
            Object.assign(current, payload, {
                driverId,
                status: nextStatus,
                rejectionReason: nextStatus === fleet_models_1.FuelLogStatus.DRAFT ? undefined : current.rejectionReason,
            });
            await current.save();
            await FleetFuelService.recomputeVehicleChain(vehicleId, settings);
            const saved = await FleetFuelService.getFuelLog(id);
            await AuditService_1.AuditService.log({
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
    static async deleteFuelLog(id, userId, auditCtx) {
        if (!mongoose_1.Types.ObjectId.isValid(id))
            throw ApiError_1.ApiError.badRequest(`Invalid fuel log ID: "${id}"`);
        const existing = await fleet_models_1.FuelLog.findOne({ _id: id, isDeleted: { $ne: true } });
        if (!existing)
            throw ApiError_1.ApiError.notFound('Fuel entry not found');
        if (existing.status === fleet_models_1.FuelLogStatus.APPROVED)
            throw ApiError_1.ApiError.conflict('Approved fuel entries cannot be deleted.');
        const vehicleId = existing.vehicleId;
        const settings = await fleet_settings_service_1.FleetSettingsService.getSettings();
        return withVehicleLock(String(vehicleId), async () => {
            const current = await fleet_models_1.FuelLog.findOne({ _id: id, isDeleted: { $ne: true } });
            if (!current)
                throw ApiError_1.ApiError.notFound('Fuel entry not found');
            if (current.status === fleet_models_1.FuelLogStatus.APPROVED)
                throw ApiError_1.ApiError.conflict('Approved fuel entries cannot be deleted.');
            const oldValues = auditSnapshot(current);
            current.isDeleted = true;
            current.deletedAt = new Date();
            current.deletedBy = new mongoose_1.Types.ObjectId(userId);
            await current.save();
            await FleetFuelService.recomputeVehicleChain(vehicleId, settings);
            await AuditService_1.AuditService.log({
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
    static async submitFuelLog(id, userId, auditCtx) {
        if (!mongoose_1.Types.ObjectId.isValid(id))
            throw ApiError_1.ApiError.badRequest(`Invalid fuel log ID: "${id}"`);
        const existing = await fleet_models_1.FuelLog.findOne({ _id: id, isDeleted: { $ne: true } });
        if (!existing)
            throw ApiError_1.ApiError.notFound('Fuel entry not found');
        if (existing.status !== fleet_models_1.FuelLogStatus.DRAFT && existing.status !== fleet_models_1.FuelLogStatus.REJECTED) {
            throw ApiError_1.ApiError.conflict('Only draft or rejected fuel entries can be submitted.');
        }
        const settings = await fleet_settings_service_1.FleetSettingsService.getSettings();
        if (existing.total > settings.receiptRequiredAbove && !existing.receiptPhotoUrl) {
            throw ApiError_1.ApiError.badRequest(`Receipt photo is required for amounts above ${settings.receiptRequiredAbove} ETB.`);
        }
        const oldStatus = existing.status;
        existing.status = fleet_models_1.FuelLogStatus.SUBMITTED;
        existing.submittedBy = new mongoose_1.Types.ObjectId(userId);
        existing.submittedAt = new Date();
        existing.rejectionReason = undefined;
        await existing.save();
        await FleetFuelService.recomputeVehicleChain(existing.vehicleId, settings);
        await AuditService_1.AuditService.log({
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
    static async approveFuelLog(id, userId, auditCtx) {
        if (!mongoose_1.Types.ObjectId.isValid(id))
            throw ApiError_1.ApiError.badRequest(`Invalid fuel log ID: "${id}"`);
        const existing = await fleet_models_1.FuelLog.findOne({ _id: id, isDeleted: { $ne: true } });
        if (!existing)
            throw ApiError_1.ApiError.notFound('Fuel entry not found');
        if (existing.status !== fleet_models_1.FuelLogStatus.SUBMITTED)
            throw ApiError_1.ApiError.conflict('Only submitted fuel entries can be approved.');
        const settings = await fleet_settings_service_1.FleetSettingsService.getSettings();
        if (existing.total > settings.receiptRequiredAbove && !existing.receiptPhotoUrl) {
            throw ApiError_1.ApiError.badRequest(`Receipt photo is required for amounts above ${settings.receiptRequiredAbove} ETB.`);
        }
        const oldStatus = existing.status;
        existing.status = fleet_models_1.FuelLogStatus.APPROVED;
        existing.approvedBy = new mongoose_1.Types.ObjectId(userId);
        existing.approvedAt = new Date();
        existing.rejectionReason = undefined;
        await existing.save();
        await FleetFuelService.recomputeVehicleChain(existing.vehicleId, settings);
        await AuditService_1.AuditService.log({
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
    static async rejectFuelLog(id, reason, userId, auditCtx) {
        if (!mongoose_1.Types.ObjectId.isValid(id))
            throw ApiError_1.ApiError.badRequest(`Invalid fuel log ID: "${id}"`);
        const text = String(reason ?? '').trim();
        if (!text)
            throw ApiError_1.ApiError.badRequest('A rejection reason is required.');
        const existing = await fleet_models_1.FuelLog.findOne({ _id: id, isDeleted: { $ne: true } });
        if (!existing)
            throw ApiError_1.ApiError.notFound('Fuel entry not found');
        if (existing.status !== fleet_models_1.FuelLogStatus.SUBMITTED)
            throw ApiError_1.ApiError.conflict('Only submitted fuel entries can be rejected.');
        const oldStatus = existing.status;
        existing.status = fleet_models_1.FuelLogStatus.REJECTED;
        existing.rejectionReason = text;
        await existing.save();
        await AuditService_1.AuditService.log({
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
    static async listAnomalies(filters = {}) {
        const query = { isDeleted: { $ne: true }, 'anomalies.0': { $exists: true } };
        if (filters.vehicleId)
            query.vehicleId = asId(filters.vehicleId, 'vehicleId');
        if (filters.from)
            query.date = { ...(query.date || {}), $gte: (0, dateUtils_1.toLocalMidnight)(filters.from) };
        if (filters.to)
            query.date = { ...(query.date || {}), $lte: (0, dateUtils_1.endOfLocalDay)((0, dateUtils_1.toLocalMidnight)(filters.to)) };
        const elem = {};
        if (filters.status) {
            if (!Object.values(fleet_models_1.AnomalyStatus).includes(filters.status)) {
                throw ApiError_1.ApiError.badRequest(`status must be one of: ${Object.values(fleet_models_1.AnomalyStatus).join(', ')}`);
            }
            elem.status = filters.status;
        }
        if (filters.severity) {
            if (!Object.values(fleet_models_1.AnomalySeverity).includes(filters.severity)) {
                throw ApiError_1.ApiError.badRequest(`severity must be one of: ${Object.values(fleet_models_1.AnomalySeverity).join(', ')}`);
            }
            elem.severity = filters.severity;
        }
        if (Object.keys(elem).length)
            query.anomalies = { $elemMatch: elem };
        const logs = await populateFuelLog(fleet_models_1.FuelLog.find(query).sort({ date: -1, createdAt: -1 }).limit(500)).lean();
        const data = [];
        for (const log of logs) {
            for (const anomaly of log.anomalies || []) {
                if (filters.status && anomaly.status !== filters.status)
                    continue;
                if (filters.severity && anomaly.severity !== filters.severity)
                    continue;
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
    static async reviewAnomaly(fuelLogId, code, body, userId, auditCtx) {
        if (!mongoose_1.Types.ObjectId.isValid(fuelLogId))
            throw ApiError_1.ApiError.badRequest(`Invalid fuel log ID: "${fuelLogId}"`);
        const log = await fleet_models_1.FuelLog.findOne({ _id: fuelLogId, isDeleted: { $ne: true } });
        if (!log)
            throw ApiError_1.ApiError.notFound('Fuel entry not found');
        const anomaly = log.anomalies.find((a) => a.code === code);
        if (!anomaly)
            throw ApiError_1.ApiError.notFound('Anomaly not found on this fuel entry.');
        const action = String(body?.action ?? '').trim().toUpperCase();
        if (action !== fleet_models_1.AnomalyStatus.CONFIRMED && action !== fleet_models_1.AnomalyStatus.DISMISSED) {
            throw ApiError_1.ApiError.badRequest('action must be CONFIRMED or DISMISSED.');
        }
        const note = String(body?.note ?? '').trim();
        if (!note)
            throw ApiError_1.ApiError.badRequest('A review note is required.');
        const oldValues = { code: anomaly.code, status: anomaly.status, note: anomaly.note };
        anomaly.status = action;
        anomaly.note = note;
        anomaly.reviewedBy = new mongoose_1.Types.ObjectId(userId);
        anomaly.reviewedAt = new Date();
        await log.save();
        await AuditService_1.AuditService.log({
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
    static async recomputeVehicleChain(vehicleId, settings) {
        const vehicle = await fleet_models_1.Vehicle.findById(vehicleId);
        if (!vehicle)
            throw ApiError_1.ApiError.notFound('Vehicle not found');
        const cfg = settings ?? await fleet_settings_service_1.FleetSettingsService.getSettings();
        const logs = await fleet_models_1.FuelLog.find({ vehicleId, isDeleted: { $ne: true } }).sort({ odometer: 1 });
        const maintenance = await fleet_models_1.VehicleMaintenance.find({
            vehicleId,
            status: { $in: [fleet_models_1.MaintenanceStatus.IN_PROGRESS, fleet_models_1.MaintenanceStatus.COMPLETED] },
        }).lean();
        if (!logs.length) {
            const maxMaintenance = maintenance.reduce((max, m) => Math.max(max, Number(m.odometerAtService) || 0), 0);
            await fleet_models_1.Vehicle.findByIdAndUpdate(vehicleId, { $set: { currentOdometer: maxMaintenance } });
            return { updated: 0, odometer: maxMaintenance };
        }
        const chain = (0, fleet_fuel_calc_1.computeFuelChain)(logs.map((l) => ({
            _id: String(l._id),
            odometer: l.odometer,
            liters: l.liters,
            total: l.total,
            fullTank: l.fullTank,
            date: l.date,
            time: l.time,
            createdAt: l.createdAt,
        })));
        const metricsById = new Map();
        for (const row of chain)
            metricsById.set(String(row.log._id), row);
        const byDate = [...logs].sort(compareChronological);
        const previousByDate = new Map();
        for (let i = 1; i < byDate.length; i += 1)
            previousByDate.set(String(byDate[i]._id), byDate[i - 1]);
        const receiptNumbers = [...new Set(logs.map((l) => normalizeReceipt(l.receiptNumber)).filter(Boolean))];
        const receiptCounts = new Map();
        if (receiptNumbers.length) {
            const others = await fleet_models_1.FuelLog.find({
                isDeleted: { $ne: true },
                receiptNumber: { $in: receiptNumbers },
            }).select('receiptNumber').lean();
            for (const o of others) {
                const key = normalizeReceipt(o.receiptNumber);
                if (key)
                    receiptCounts.set(key, (receiptCounts.get(key) || 0) + 1);
            }
        }
        const windowMs = Math.max(0, Number(cfg.duplicateFillWindowHours) || 0) * 3600000;
        const ops = [];
        for (const log of logs) {
            const id = String(log._id);
            const metrics = metricsById.get(id) ?? EMPTY_METRICS;
            const prevDate = previousByDate.get(id);
            const frequentFill = !!prevDate && windowMs > 0 && (dateTimeMs(log) - dateTimeMs(prevDate)) >= 0 && (dateTimeMs(log) - dateTimeMs(prevDate)) < windowMs;
            const receiptKey = normalizeReceipt(log.receiptNumber);
            const duplicateReceipt = !!receiptKey && (receiptCounts.get(receiptKey) || 0) > 1;
            const unavailable = isVehicleUnavailableAt(log.date, vehicle, maintenance);
            const detected = (0, fleet_fuel_calc_1.detectFuelAnomalies)({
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
            const existingByCode = new Map();
            for (const a of log.anomalies || [])
                existingByCode.set(a.code, a);
            const anomalies = detected.map((a) => {
                const old = existingByCode.get(a.code);
                return {
                    ...a,
                    status: old?.status ?? fleet_models_1.AnomalyStatus.OPEN,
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
        if (ops.length)
            await fleet_models_1.FuelLog.bulkWrite(ops, { ordered: false });
        const maxOdometer = Math.max(0, ...logs.map((l) => Number(l.odometer) || 0), ...maintenance.map((m) => Number(m.odometerAtService) || 0));
        await fleet_models_1.Vehicle.findByIdAndUpdate(vehicleId, { $set: { currentOdometer: maxOdometer } });
        return { updated: logs.length, odometer: maxOdometer };
    }
}
exports.FleetFuelService = FleetFuelService;
//# sourceMappingURL=fleet.fuel.service.js.map