import mongoose, { Schema, Document } from 'mongoose';

/**
 * STAFF OVERTIME TYPE — the kinds of overtime a staff employee can work.
 * Each type carries its own multiplier; the pay is hours × hourly rate × multiplier.
 */
export enum StaffOvertimeType {
  NORMAL = 'NORMAL',
  REST_DAY = 'REST_DAY',
  PUBLIC_HOLIDAY = 'PUBLIC_HOLIDAY',
  NIGHT = 'NIGHT',
  REST_DAY_NIGHT = 'REST_DAY_NIGHT',
  PUBLIC_HOLIDAY_NIGHT = 'PUBLIC_HOLIDAY_NIGHT',
  /** A typed amount with no hours — used for exceptions and old rows. */
  MANUAL = 'MANUAL',
}

export const STAFF_OVERTIME_TYPES: StaffOvertimeType[] = [
  StaffOvertimeType.NORMAL,
  StaffOvertimeType.REST_DAY,
  StaffOvertimeType.PUBLIC_HOLIDAY,
  StaffOvertimeType.NIGHT,
  StaffOvertimeType.REST_DAY_NIGHT,
  StaffOvertimeType.PUBLIC_HOLIDAY_NIGHT,
  StaffOvertimeType.MANUAL,
];

export const STAFF_OVERTIME_LABELS: Record<StaffOvertimeType, string> = {
  [StaffOvertimeType.NORMAL]: 'Normal overtime',
  [StaffOvertimeType.REST_DAY]: 'Rest-day overtime',
  [StaffOvertimeType.PUBLIC_HOLIDAY]: 'Public-holiday overtime',
  [StaffOvertimeType.NIGHT]: 'Night overtime',
  [StaffOvertimeType.REST_DAY_NIGHT]: 'Rest-day night overtime',
  [StaffOvertimeType.PUBLIC_HOLIDAY_NIGHT]: 'Public-holiday night overtime',
  [StaffOvertimeType.MANUAL]: 'Entered amount',
};

export const DEFAULT_STAFF_OT_MULTIPLIERS: Record<string, number> = {
  [StaffOvertimeType.NORMAL]: 1.25,
  [StaffOvertimeType.REST_DAY]: 1.5,
  [StaffOvertimeType.PUBLIC_HOLIDAY]: 2,
  [StaffOvertimeType.NIGHT]: 1.5,
  [StaffOvertimeType.REST_DAY_NIGHT]: 2.25,
  [StaffOvertimeType.PUBLIC_HOLIDAY_NIGHT]: 2.5,
  [StaffOvertimeType.MANUAL]: 1,
};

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

const staffPayrollConfigSchema = new Schema<IStaffPayrollConfig>(
  {
    key: { type: String, required: true, unique: true, default: 'default' },
    standardMonthlyHours: { type: Number, default: 208, min: 1, max: 744 },
    overtimeMultipliers: { type: Schema.Types.Mixed, default: () => ({ ...DEFAULT_STAFF_OT_MULTIPLIERS }) },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
  },
  { timestamps: true }
);

export const StaffPayrollConfig = mongoose.model<IStaffPayrollConfig>('StaffPayrollConfig', staffPayrollConfigSchema);
