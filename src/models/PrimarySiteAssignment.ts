import mongoose, { Schema, Document } from 'mongoose';

export interface IPrimarySiteAssignment extends Document {
  guardId: mongoose.Types.ObjectId;
  siteId: mongoose.Types.ObjectId;
  /** The post the guard works at this site. */
  role: 'GUARD' | 'SITE_LEADER' | 'SHIFT_LEADER' | 'SUPERVISOR';
  /** Explicit primary-site flag — never inferred from array order. Exactly one
   *  current assignment per guard carries true (kept in sync with homeSiteId). */
  isPrimary: boolean;
  standardMonthlyHours: number;
  hourlyRate: number;
  transportAllowance: number;
  effectiveFrom: Date;
  effectiveTo?: Date;
  isCurrent: boolean;
  createdAt: Date;
  updatedAt: Date;
}

const primarySiteAssignmentSchema = new Schema<IPrimarySiteAssignment>(
  {
    guardId: { type: Schema.Types.ObjectId, ref: 'Employee', required: true },
    siteId: { type: Schema.Types.ObjectId, ref: 'Site', required: true },
    role: { type: String, enum: ['GUARD', 'SITE_LEADER', 'SHIFT_LEADER', 'SUPERVISOR'], default: 'GUARD' },
    isPrimary: { type: Boolean, default: false },
    standardMonthlyHours: { type: Number, required: true },
    hourlyRate: { type: Number, required: true },
    transportAllowance: { type: Number, default: 0 },
    effectiveFrom: { type: Date, required: true },
    effectiveTo: { type: Date },
    isCurrent: { type: Boolean, default: true },
  },
  { timestamps: true }
);

primarySiteAssignmentSchema.index({ guardId: 1, isCurrent: 1 });
primarySiteAssignmentSchema.index({ guardId: 1, isPrimary: 1 });
primarySiteAssignmentSchema.index({ siteId: 1 });

export const PrimarySiteAssignment = mongoose.model<IPrimarySiteAssignment>(
  'PrimarySiteAssignment',
  primarySiteAssignmentSchema
);
