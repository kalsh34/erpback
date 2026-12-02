import mongoose, { Schema, Document } from 'mongoose';

/**
 * A guard's emergency SOS: the guard presses the button in the guard portal,
 * Operations picks it up in the Operations → SOS Alerts console, acknowledges
 * it and closes it with a resolution note.
 *
 * Lifecycle: OPEN → ACKNOWLEDGED → RESOLVED, or OPEN → CANCELLED when the guard
 * calls it off as a false alarm before Operations acknowledges it.
 */
export type SosAlertStatus = 'OPEN' | 'ACKNOWLEDGED' | 'RESOLVED' | 'CANCELLED';

export type SosReason = 'MEDICAL' | 'INTRUDER' | 'FIRE' | 'ASSAULT' | 'OTHER';

export const SOS_REASONS: SosReason[] = ['MEDICAL', 'INTRUDER', 'FIRE', 'ASSAULT', 'OTHER'];

/** Alerts Operations still needs to act on. */
export const SOS_ACTIVE_STATUSES: SosAlertStatus[] = ['OPEN', 'ACKNOWLEDGED'];

export interface ISosAlert extends Document {
  guardUserId: mongoose.Types.ObjectId; // User (guard portal login)
  employeeId: mongoose.Types.ObjectId; // Employee (guard HR record)
  siteId?: mongoose.Types.ObjectId | null; // site the guard is on (open shift, else primary site)
  shiftId?: mongoose.Types.ObjectId | null; // open GuardShift at press time, when there was one
  /** Local calendar date (YYYY-MM-DD) the button was pressed. */
  date: string;
  raisedAt: Date;
  reason: SosReason;
  note?: string;
  status: SosAlertStatus;
  acknowledgedAt?: Date;
  acknowledgedBy?: mongoose.Types.ObjectId;
  resolvedAt?: Date;
  resolvedBy?: mongoose.Types.ObjectId;
  resolutionNote?: string;
  createdAt: Date;
  updatedAt: Date;
}

const sosAlertSchema = new Schema<ISosAlert>(
  {
    guardUserId: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    employeeId: { type: Schema.Types.ObjectId, ref: 'Employee', required: true },
    siteId: { type: Schema.Types.ObjectId, ref: 'Site', default: null },
    shiftId: { type: Schema.Types.ObjectId, ref: 'GuardShift', default: null },
    date: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ },
    raisedAt: { type: Date, required: true, default: Date.now },
    reason: { type: String, enum: SOS_REASONS, default: 'OTHER' },
    note: { type: String, trim: true, maxlength: 500 },
    status: { type: String, enum: ['OPEN', 'ACKNOWLEDGED', 'RESOLVED', 'CANCELLED'], default: 'OPEN' },
    acknowledgedAt: { type: Date },
    acknowledgedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    resolvedAt: { type: Date },
    resolvedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    resolutionNote: { type: String, trim: true, maxlength: 1000 },
  },
  { timestamps: true }
);

// Operations console: active alerts first, then history.
sosAlertSchema.index({ status: 1, raisedAt: -1 });
// Site detail banner.
sosAlertSchema.index({ siteId: 1, status: 1, raisedAt: -1 });
// One active alert per guard (enforced in the service so a duplicate press is idempotent).
sosAlertSchema.index({ guardUserId: 1, status: 1 });

export const SosAlert = mongoose.model<ISosAlert>('SosAlert', sosAlertSchema);
