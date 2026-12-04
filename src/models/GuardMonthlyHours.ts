import mongoose, { Schema, Document } from 'mongoose';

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
  periodKey: string; // "YYYY-MM" calendar month
  normalHours: number;
  sundayHours: number;
  notes?: string;
  source: string; // AttendanceSource
  recordedBy: mongoose.Types.ObjectId;
  updatedBy?: mongoose.Types.ObjectId;
  changeHistory: {
    previous: { normalHours: number; sundayHours: number; otHours: number };
    new: { normalHours: number; sundayHours: number; otHours: number };
    reason?: string;
    changedBy: mongoose.Types.ObjectId;
    changedAt: Date;
  }[];
  createdAt: Date;
  updatedAt: Date;
}

const guardMonthlyHoursSchema = new Schema<IGuardMonthlyHours>(
  {
    guardId: { type: Schema.Types.ObjectId, ref: 'Employee', required: true },
    siteId: { type: Schema.Types.ObjectId, ref: 'Site', required: true },
    periodKey: { type: String, required: true, match: /^\d{4}-\d{2}$/ },
    normalHours: {
      type: Number,
      default: 0,
      min: [0, 'Hours cannot be negative'],
      validate: {
        validator: (v: number) => Math.round(v * 100) / 100 === v,
        message: 'Hours support at most 2 decimal places',
      },
    },
    sundayHours: {
      type: Number,
      default: 0,
      min: [0, 'Hours cannot be negative'],
      validate: {
        validator: (v: number) => Math.round(v * 100) / 100 === v,
        message: 'Hours support at most 2 decimal places',
      },
    },
    otHours: {
      type: Number,
      default: 0,
      min: [0, 'Hours cannot be negative'],
      validate: {
        validator: (v: number) => Math.round(v * 100) / 100 === v,
        message: 'Hours support at most 2 decimal places',
      },
    },
    notes: { type: String, trim: true },
    source: { type: String, default: 'HR_MANUAL' },
    recordedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    changeHistory: [{
      previous: {
        normalHours: { type: Number, default: 0 },
        sundayHours: { type: Number, default: 0 },
        otHours: { type: Number, default: 0 },
      },
      new: {
        normalHours: { type: Number, required: true, default: 0 },
        sundayHours: { type: Number, required: true, default: 0 },
        otHours: { type: Number, required: true, default: 0 },
      },
      reason: { type: String, trim: true },
      changedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
      changedAt: { type: Date, default: Date.now },
    }],
  },
  { timestamps: true }
);

// One monthly sheet per guard + site + month.
guardMonthlyHoursSchema.index(
  { guardId: 1, siteId: 1, periodKey: 1 },
  { unique: true }
);
guardMonthlyHoursSchema.index({ periodKey: 1, siteId: 1 });

export const GuardMonthlyHours = mongoose.model<IGuardMonthlyHours>(
  'GuardMonthlyHours',
  guardMonthlyHoursSchema
);
