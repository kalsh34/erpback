"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.StaffPayrollConfigService = void 0;
const StaffPayrollConfig_1 = require("../../models/StaffPayrollConfig");
const ApiError_1 = require("../../common/ApiError");
/**
 * STAFF PAYROLL CONFIG SERVICE — singleton for the staff overtime constants.
 * Defaults: 208 standard monthly hours, labor-law multipliers per OT type.
 */
class StaffPayrollConfigService {
    /** Fetch the singleton, creating it with defaults on first use. */
    static async get() {
        const existing = await StaffPayrollConfig_1.StaffPayrollConfig.findOne({ key: 'default' });
        if (existing) {
            // Fill in any type added after this row was created.
            const merged = { ...StaffPayrollConfig_1.DEFAULT_STAFF_OT_MULTIPLIERS, ...(existing.overtimeMultipliers || {}) };
            if (JSON.stringify(merged) !== JSON.stringify(existing.overtimeMultipliers)) {
                existing.overtimeMultipliers = merged;
                await existing.save();
            }
            return existing;
        }
        return StaffPayrollConfig_1.StaffPayrollConfig.create({ key: 'default' });
    }
    static async update(patch) {
        const config = await this.get();
        if (patch.standardMonthlyHours !== undefined) {
            const n = Number(patch.standardMonthlyHours);
            if (!Number.isFinite(n) || n < 1 || n > 744)
                throw ApiError_1.ApiError.badRequest('Standard monthly hours must be between 1 and 744');
            config.standardMonthlyHours = n;
        }
        if (patch.overtimeMultipliers) {
            const next = { ...(config.overtimeMultipliers || {}) };
            for (const [type, raw] of Object.entries(patch.overtimeMultipliers)) {
                if (!StaffPayrollConfig_1.STAFF_OVERTIME_TYPES.includes(type)) {
                    throw ApiError_1.ApiError.badRequest(`Unknown overtime type "${type}"`);
                }
                const value = Number(raw);
                if (!Number.isFinite(value) || value < 0 || value > 10) {
                    throw ApiError_1.ApiError.badRequest(`Multiplier for ${type} must be between 0 and 10`);
                }
                next[type] = value;
            }
            config.overtimeMultipliers = next;
        }
        config.updatedBy = patch.userId;
        await config.save();
        return config;
    }
    /** Plain numbers for the entries service. */
    static async getNumbers() {
        const config = await this.get();
        return {
            standardMonthlyHours: config.standardMonthlyHours,
            overtimeMultipliers: { ...StaffPayrollConfig_1.DEFAULT_STAFF_OT_MULTIPLIERS, ...(config.overtimeMultipliers || {}) },
        };
    }
}
exports.StaffPayrollConfigService = StaffPayrollConfigService;
//# sourceMappingURL=staffPayrollConfig.service.js.map