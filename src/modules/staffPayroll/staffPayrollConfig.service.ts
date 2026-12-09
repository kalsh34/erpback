import {
  StaffPayrollConfig,
  IStaffPayrollConfig,
  DEFAULT_STAFF_OT_MULTIPLIERS,
  STAFF_OVERTIME_TYPES,
} from '../../models/StaffPayrollConfig';
import { ApiError } from '../../common/ApiError';

/**
 * STAFF PAYROLL CONFIG SERVICE — singleton for the staff overtime constants.
 * Defaults: 208 standard monthly hours, labor-law multipliers per OT type.
 */
export class StaffPayrollConfigService {
  /** Fetch the singleton, creating it with defaults on first use. */
  static async get(): Promise<IStaffPayrollConfig> {
    const existing = await StaffPayrollConfig.findOne({ key: 'default' });
    if (existing) {
      // Fill in any type added after this row was created.
      const merged = { ...DEFAULT_STAFF_OT_MULTIPLIERS, ...(existing.overtimeMultipliers || {}) };
      if (JSON.stringify(merged) !== JSON.stringify(existing.overtimeMultipliers)) {
        existing.overtimeMultipliers = merged;
        await existing.save();
      }
      return existing;
    }
    return StaffPayrollConfig.create({ key: 'default' });
  }

  static async update(patch: {
    standardMonthlyHours?: number;
    overtimeMultipliers?: Record<string, number>;
    userId: string;
  }): Promise<IStaffPayrollConfig> {
    const config = await this.get();
    if (patch.standardMonthlyHours !== undefined) {
      const n = Number(patch.standardMonthlyHours);
      if (!Number.isFinite(n) || n < 1 || n > 744) throw ApiError.badRequest('Standard monthly hours must be between 1 and 744');
      config.standardMonthlyHours = n;
    }
    if (patch.overtimeMultipliers) {
      const next = { ...(config.overtimeMultipliers || {}) };
      for (const [type, raw] of Object.entries(patch.overtimeMultipliers)) {
        if (!(STAFF_OVERTIME_TYPES as string[]).includes(type)) {
          throw ApiError.badRequest(`Unknown overtime type "${type}"`);
        }
        const value = Number(raw);
        if (!Number.isFinite(value) || value < 0 || value > 10) {
          throw ApiError.badRequest(`Multiplier for ${type} must be between 0 and 10`);
        }
        next[type] = value;
      }
      config.overtimeMultipliers = next;
    }
    config.updatedBy = patch.userId as any;
    await config.save();
    return config;
  }

  /** Plain numbers for the entries service. */
  static async getNumbers() {
    const config = await this.get();
    return {
      standardMonthlyHours: config.standardMonthlyHours,
      overtimeMultipliers: { ...DEFAULT_STAFF_OT_MULTIPLIERS, ...(config.overtimeMultipliers || {}) },
    };
  }
}
