import mongoose, { Document } from 'mongoose';
/**
 * MONTHLY TOTAL HOURS — the second way to record guard attendance.
 *
 * The site officer enters ONE total per guard + site + month and classifies it
 * into three buckets:
 *   • normalHours  — regular working hours (paid at the basic hourly rate)
 *   • sundayHours  — Sunday / rest-day work (paid at the OT rate)
 *   • otHours      — extra overtime beyond the Sunday bucket (paid at the OT rate)
 *
 * A public holiday is not a bucket: hours worked on a holiday are entered as
 * normal (or Sunday) hours and paid like any other day.
 *
 * Workers who are not primary at a site only enter Sunday/OT hours there; their
 * normal hours belong to the sheet of the site they are primary at.
 *
 * This is the monthly counterpart of GuardAttendanceRecord (daily hours).
 * Payroll consumes whichever input the site officer used for the month:
 * if monthly totals exist for a guard they take precedence over daily sums.
 */
export interface IGuardMonthlyHours extends Document {
    otHours: number;
    guardId: mongoose.Types.ObjectId;
    siteId: mongoose.Types.ObjectId;
    periodKey: string;
    normalHours: number;
    sundayHours: number;
    notes?: string;
    source: string;
    recordedBy: mongoose.Types.ObjectId;
    updatedBy?: mongoose.Types.ObjectId;
    changeHistory: {
        previous: {
            normalHours: number;
            sundayHours: number;
            otHours: number;
        };
        new: {
            normalHours: number;
            sundayHours: number;
            otHours: number;
        };
        reason?: string;
        changedBy: mongoose.Types.ObjectId;
        changedAt: Date;
    }[];
    createdAt: Date;
    updatedAt: Date;
}
export declare const GuardMonthlyHours: mongoose.Model<IGuardMonthlyHours, {}, {}, {}, mongoose.Document<unknown, {}, IGuardMonthlyHours, {}, {}> & IGuardMonthlyHours & Required<{
    _id: mongoose.Types.ObjectId;
}> & {
    __v: number;
}, any>;
//# sourceMappingURL=GuardMonthlyHours.d.ts.map