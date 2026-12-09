import mongoose, { Document } from 'mongoose';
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
    periodKey: string;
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
    periodKey: string;
    amount: number;
    label: string;
    status: DeductionStatus;
    createdBy?: mongoose.Types.ObjectId;
    createdAt: Date;
    updatedAt: Date;
}
export declare const StaffOvertimeEntry: mongoose.Model<IStaffOvertimeEntry, {}, {}, {}, mongoose.Document<unknown, {}, IStaffOvertimeEntry, {}, {}> & IStaffOvertimeEntry & Required<{
    _id: mongoose.Types.ObjectId;
}> & {
    __v: number;
}, any>;
export declare const StaffBonus: mongoose.Model<IStaffBonus, {}, {}, {}, mongoose.Document<unknown, {}, IStaffBonus, {}, {}> & IStaffBonus & Required<{
    _id: mongoose.Types.ObjectId;
}> & {
    __v: number;
}, any>;
//# sourceMappingURL=StaffPayrollEntries.d.ts.map