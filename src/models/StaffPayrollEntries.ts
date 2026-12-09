import mongoose, { Schema, Document } from 'mongoose';
import { DeductionStatus } from '../types';

/**
 * STAFF OVERTIME ENTRY — overtime pay per staff employee, per payroll month AND
 * per overtime type. The paid `amount` (ETB) enters Gross and Taxable earnings.
 *
 * Types carry their own multiplier, so pay = hours × hourly rate × multiplier:
 *   hourly rate = contract wage / standard monthly hours (208)
 *   multiplier  = StaffPayrollConfig.overtimeMultipliers[type]
 * `amountOverride` lets the payroll officer pay a typed amount for an exception
 * (type MANUAL). Rows written before types existed have no type and no hours;
 * their stored `amount` is used as it is.
 * One entry exists per employee + period + type.
 */
export interface IStaffOvertimeEntry extends Document {
  employeeId: mongoose.Types.ObjectId;
  periodKey: string; // "YYYY-MM"
  /** Kind of overtime; MANUAL = a typed amount. */
  type?: string;
  /** Hours worked at this overtime type. */
  hours?: number | null;
  /** Hourly rate used (contract wage / standard monthly hours). */
  hourlyRate?: number | null;
  /** Multiplier applied to the hourly rate for this type. */
  multiplier?: number | null;
  /** The payroll officer typed this amount instead of the computed one. */
  amountOverride?: number | null;
  amount: number;
  notes?: string;
  status: DeductionStatus;
  createdBy?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

/** STAFF BONUS — paid OUTSIDE the payroll formula: never taxed, never
 *  pensionable, never in gross or deductions. Snapshotted into the record and
 *  added after Net Pay (Final Amount Paid = Net Pay + Bonus). */
export interface IStaffBonus extends Document {
  employeeId: mongoose.Types.ObjectId;
  periodKey: string; // "YYYY-MM"
  amount: number;
  label: string;
  status: DeductionStatus;
  createdBy?: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
}

const entryBase = {
  employeeId: { type: Schema.Types.ObjectId, ref: 'Employee', required: true },
  periodKey: { type: String, required: true, match: /^\d{4}-\d{2}$/ },
  status: { type: String, enum: Object.values(DeductionStatus), default: DeductionStatus.ACTIVE },
  createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
};

const staffOvertimeEntrySchema = new Schema<IStaffOvertimeEntry>(
  {
    ...entryBase,
    type: { type: String, default: 'MANUAL' },
    hours: { type: Number, default: null, min: 0 },
    hourlyRate: { type: Number, default: null, min: 0 },
    multiplier: { type: Number, default: null, min: 0 },
    amountOverride: { type: Number, default: null, min: 0 },
    amount: { type: Number, required: true, min: 0 },
    notes: { type: String, trim: true },
  },
  { timestamps: true }
);
staffOvertimeEntrySchema.index({ employeeId: 1, periodKey: 1, type: 1, status: 1 });

const staffBonusSchema = new Schema<IStaffBonus>(
  {
    ...entryBase,
    amount: { type: Number, required: true, min: 0 },
    label: { type: String, required: true, trim: true },
  },
  { timestamps: true }
);
staffBonusSchema.index({ employeeId: 1, periodKey: 1, status: 1 });

export const StaffOvertimeEntry = mongoose.model<IStaffOvertimeEntry>('StaffOvertimeEntry', staffOvertimeEntrySchema);
export const StaffBonus = mongoose.model<IStaffBonus>('StaffBonus', staffBonusSchema);
