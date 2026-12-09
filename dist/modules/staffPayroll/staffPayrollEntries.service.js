"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.StaffPayrollEntriesService = void 0;
const StaffPayrollEntries_1 = require("../../models/StaffPayrollEntries");
const staffPayrollConfig_service_1 = require("./staffPayrollConfig.service");
const StaffPayrollConfig_1 = require("../../models/StaffPayrollConfig");
const Employee_1 = require("../../models/Employee");
const Contract_1 = require("../../models/Contract");
const types_1 = require("../../types");
const ApiError_1 = require("../../common/ApiError");
const AuditService_1 = require("../../core/audit/AuditService");
const types_2 = require("../../types");
const round2 = (n) => Math.round((Number.isFinite(n) ? n : 0) * 100) / 100;
function assertStaffEmployee(employeeId) {
    return Employee_1.Employee.findById(employeeId).then((e) => {
        if (!e)
            throw ApiError_1.ApiError.notFound('Employee not found');
        if (e.category !== types_1.EmployeeCategory.OFFICE_STAFF) {
            throw ApiError_1.ApiError.badRequest('Overtime and bonus entries are for OFFICE_STAFF employees only');
        }
        return e;
    });
}
function assertPeriodKey(periodKey) {
    if (!/^\d{4}-\d{2}$/.test(periodKey))
        throw ApiError_1.ApiError.badRequest('periodKey must be in YYYY-MM format');
}
/**
 * STAFF PAYROLL ENTRIES — period-keyed overtime and bonus inputs.
 * Both are upserted per employee+period: entering again for the same month
 * replaces the value. Neither changes Guard Payroll in any way.
 */
class StaffPayrollEntriesService {
    // ── Overtime (amount enters Gross AND Taxable earnings) ───────────
    static async listOvertime(filters = {}) {
        const query = {};
        if (filters.periodKey)
            query.periodKey = filters.periodKey;
        if (filters.employeeId)
            query.employeeId = filters.employeeId;
        return StaffPayrollEntries_1.StaffOvertimeEntry.find(query)
            .populate('employeeId', 'employeeCode firstName lastName')
            .sort({ periodKey: -1, 'employeeId.employeeCode': 1 })
            .limit(500);
    }
    /**
     * Save overtime for one employee, month and TYPE.
     *   • hours + type      → amount = hours × hourly rate × type multiplier
     *   • amountOverride    → pay exactly this amount (type MANUAL)
     *   • legacy amount     → stored as it is, no type (old clients keep working)
     * The hourly rate is the employee's contract wage divided by the standard
     * monthly hours, so two staff with different wages are paid differently for
     * the same overtime.
     */
    static async saveOvertime(input, userId, auditCtx) {
        assertPeriodKey(input.periodKey);
        if (!input.employeeId)
            throw ApiError_1.ApiError.badRequest('employeeId is required');
        const employee = await assertStaffEmployee(input.employeeId);
        const cfg = await staffPayrollConfig_service_1.StaffPayrollConfigService.getNumbers();
        const requestedType = (input.type || '').trim();
        if (requestedType && !(requestedType in StaffPayrollConfig_1.DEFAULT_STAFF_OT_MULTIPLIERS)) {
            throw ApiError_1.ApiError.badRequest(`Unknown overtime type "${requestedType}"`);
        }
        const type = requestedType || StaffPayrollConfig_1.StaffOvertimeType.MANUAL;
        const hours = input.hours === undefined || input.hours === null ? null : Number(input.hours);
        if (hours !== null && (!Number.isFinite(hours) || hours < 0)) {
            throw ApiError_1.ApiError.badRequest('hours must be a non-negative number');
        }
        const override = input.amountOverride === undefined || input.amountOverride === null
            ? null
            : Number(input.amountOverride);
        if (override !== null && (!Number.isFinite(override) || override < 0)) {
            throw ApiError_1.ApiError.badRequest('amountOverride must be a non-negative number');
        }
        const contract = await Contract_1.Contract.findOne({ employeeId: input.employeeId, status: 'ACTIVE' }).sort({ contractStartDate: -1 });
        const wage = Number(contract?.wage) || 0;
        const hourlyRate = wage > 0 ? round2(wage / cfg.standardMonthlyHours) : null;
        const multiplier = cfg.overtimeMultipliers[type] ?? 1;
        let amount;
        if (override !== null) {
            amount = round2(override);
        }
        else if (hours !== null && hourlyRate !== null && type !== StaffPayrollConfig_1.StaffOvertimeType.MANUAL) {
            amount = round2(hours * hourlyRate * multiplier);
        }
        else if (typeof input.amount === 'number' && Number.isFinite(input.amount) && input.amount >= 0) {
            // A typed amount with no hours: pay exactly that.
            amount = round2(input.amount);
        }
        else if (hours !== null && hours === 0) {
            amount = 0;
        }
        else {
            throw ApiError_1.ApiError.badRequest('Enter overtime hours (with a type) or an amount');
        }
        const doc = await StaffPayrollEntries_1.StaffOvertimeEntry.findOneAndUpdate({ employeeId: input.employeeId, periodKey: input.periodKey, type, status: types_2.DeductionStatus.ACTIVE }, {
            $set: {
                type,
                hours,
                hourlyRate,
                multiplier,
                amountOverride: override,
                amount,
                notes: input.notes?.trim() || undefined,
                createdBy: userId,
            },
        }, { upsert: true, new: true, setDefaultsOnInsert: true });
        await AuditService_1.AuditService.log({
            userId,
            action: 'STAFF_OVERTIME_SAVE',
            entity: 'StaffOvertimeEntry',
            entityId: doc._id.toString(),
            newValues: { employeeId: input.employeeId, periodKey: input.periodKey, type, hours, hourlyRate, multiplier, amount },
            ipAddress: auditCtx?.ip,
            userAgent: auditCtx?.ua,
        });
        void employee;
        return doc;
    }
    static async cancelOvertime(id, userId, auditCtx) {
        const doc = await StaffPayrollEntries_1.StaffOvertimeEntry.findById(id);
        if (!doc)
            throw ApiError_1.ApiError.notFound('Overtime entry not found');
        doc.status = types_2.DeductionStatus.CANCELLED;
        await doc.save();
        await AuditService_1.AuditService.log({
            userId,
            action: 'STAFF_OVERTIME_CANCEL',
            entity: 'StaffOvertimeEntry',
            entityId: doc._id.toString(),
            newValues: { employeeId: doc.employeeId.toString(), periodKey: doc.periodKey, amount: doc.amount },
            ipAddress: auditCtx?.ip,
            userAgent: auditCtx?.ua,
        });
        return doc;
    }
    // ── Bonus (OUTSIDE the formula: added after Net Pay, never taxed) ──
    static async listBonuses(filters = {}) {
        const query = {};
        if (filters.periodKey)
            query.periodKey = filters.periodKey;
        if (filters.employeeId)
            query.employeeId = filters.employeeId;
        return StaffPayrollEntries_1.StaffBonus.find(query)
            .populate('employeeId', 'employeeCode firstName lastName')
            .sort({ periodKey: -1, 'employeeId.employeeCode': 1 })
            .limit(500);
    }
    static async saveBonus(input, userId, auditCtx) {
        assertPeriodKey(input.periodKey);
        if (!input.employeeId)
            throw ApiError_1.ApiError.badRequest('employeeId is required');
        if (typeof input.amount !== 'number' || input.amount <= 0)
            throw ApiError_1.ApiError.badRequest('amount must be greater than 0');
        if (!input.label?.trim())
            throw ApiError_1.ApiError.badRequest('A label is required (e.g. "Annual bonus")');
        const employee = await assertStaffEmployee(input.employeeId);
        const doc = await StaffPayrollEntries_1.StaffBonus.create({
            employeeId: input.employeeId,
            periodKey: input.periodKey,
            amount: input.amount,
            label: input.label.trim(),
            createdBy: userId,
        });
        await AuditService_1.AuditService.log({
            userId,
            action: 'STAFF_BONUS_CREATE',
            entity: 'StaffBonus',
            entityId: doc._id.toString(),
            newValues: { employeeId: input.employeeId, periodKey: input.periodKey, amount: input.amount, label: doc.label },
            ipAddress: auditCtx?.ip,
            userAgent: auditCtx?.ua,
        });
        void employee;
        return doc;
    }
    static async cancelBonus(id, userId, auditCtx) {
        const doc = await StaffPayrollEntries_1.StaffBonus.findById(id);
        if (!doc)
            throw ApiError_1.ApiError.notFound('Bonus entry not found');
        doc.status = types_2.DeductionStatus.CANCELLED;
        await doc.save();
        await AuditService_1.AuditService.log({
            userId,
            action: 'STAFF_BONUS_CANCEL',
            entity: 'StaffBonus',
            entityId: doc._id.toString(),
            newValues: { employeeId: doc.employeeId.toString(), periodKey: doc.periodKey, amount: doc.amount },
            ipAddress: auditCtx?.ip,
            userAgent: auditCtx?.ua,
        });
        return doc;
    }
}
exports.StaffPayrollEntriesService = StaffPayrollEntriesService;
//# sourceMappingURL=staffPayrollEntries.service.js.map