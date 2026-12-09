import mongoose, { Document } from 'mongoose';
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
export declare const SOS_REASONS: SosReason[];
/** Alerts Operations still needs to act on. */
export declare const SOS_ACTIVE_STATUSES: SosAlertStatus[];
export interface ISosAlert extends Document {
    guardUserId: mongoose.Types.ObjectId;
    employeeId: mongoose.Types.ObjectId;
    siteId?: mongoose.Types.ObjectId | null;
    shiftId?: mongoose.Types.ObjectId | null;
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
export declare const SosAlert: mongoose.Model<ISosAlert, {}, {}, {}, mongoose.Document<unknown, {}, ISosAlert, {}, {}> & ISosAlert & Required<{
    _id: mongoose.Types.ObjectId;
}> & {
    __v: number;
}, any>;
//# sourceMappingURL=SosAlert.d.ts.map