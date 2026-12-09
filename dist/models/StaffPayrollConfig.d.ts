import mongoose, { Document } from 'mongoose';
/**
 * STAFF OVERTIME TYPE — the kinds of overtime a staff employee can work.
 * Each type carries its own multiplier; the pay is hours × hourly rate × multiplier.
 */
export declare enum StaffOvertimeType {
    NORMAL = "NORMAL",
    REST_DAY = "REST_DAY",
    PUBLIC_HOLIDAY = "PUBLIC_HOLIDAY",
    NIGHT = "NIGHT",
    REST_DAY_NIGHT = "REST_DAY_NIGHT",
    PUBLIC_HOLIDAY_NIGHT = "PUBLIC_HOLIDAY_NIGHT",
    /** A typed amount with no hours — used for exceptions and old rows. */
    MANUAL = "MANUAL"
}
export declare const STAFF_OVERTIME_TYPES: StaffOvertimeType[];
export declare const STAFF_OVERTIME_LABELS: Record<StaffOvertimeType, string>;
export declare const DEFAULT_STAFF_OT_MULTIPLIERS: Record<string, number>;
/**
 * STAFF PAYROLL CONFIG — singleton (key = 'default') holding the constants that
 * price staff overtime:
 *   • standardMonthlyHours 208 → hourly rate = contract wage / 208
 *   • one multiplier per overtime type (labour-law defaults)
 */
export interface IStaffPayrollConfig extends Document {
    key: string;
    standardMonthlyHours: number;
    overtimeMultipliers: Record<string, number>;
    updatedBy?: mongoose.Types.ObjectId;
    createdAt: Date;
    updatedAt: Date;
}
export declare const StaffPayrollConfig: mongoose.Model<IStaffPayrollConfig, {}, {}, {}, mongoose.Document<unknown, {}, IStaffPayrollConfig, {}, {}> & IStaffPayrollConfig & Required<{
    _id: mongoose.Types.ObjectId;
}> & {
    __v: number;
}, any>;
//# sourceMappingURL=StaffPayrollConfig.d.ts.map