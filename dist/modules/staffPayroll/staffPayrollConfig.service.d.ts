import { IStaffPayrollConfig } from '../../models/StaffPayrollConfig';
/**
 * STAFF PAYROLL CONFIG SERVICE — singleton for the staff overtime constants.
 * Defaults: 208 standard monthly hours, labor-law multipliers per OT type.
 */
export declare class StaffPayrollConfigService {
    /** Fetch the singleton, creating it with defaults on first use. */
    static get(): Promise<IStaffPayrollConfig>;
    static update(patch: {
        standardMonthlyHours?: number;
        overtimeMultipliers?: Record<string, number>;
        userId: string;
    }): Promise<IStaffPayrollConfig>;
    /** Plain numbers for the entries service. */
    static getNumbers(): Promise<{
        standardMonthlyHours: number;
        overtimeMultipliers: {
            [x: string]: number;
        };
    }>;
}
//# sourceMappingURL=staffPayrollConfig.service.d.ts.map