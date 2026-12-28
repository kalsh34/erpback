import mongoose, { Schema, Document } from 'mongoose';
import { PayrollRecordStatus } from '../types';

/**
 * GUARD PAYROLL RUN — one payroll cycle for one calendar month (periodKey).
 * One run per month (unique index). The run carries the approval lifecycle;
 * the per-guard money lives in GuardPayrollRecord snapshots.
 *
 * Lifecycle: DRAFT → CALCULATED → SUBMITTED → CHECKED → APPROVED → PAID
 * (RETURNED re-opens a submitted run for correction and unlocks attendance).
 *
 * Locking rule: while a site's payroll is SUBMITTED or beyond, that month's
 * attendance of the guards it pays is locked; other sites stay open. A run
 * without site workflows locks its whole month — see GuardPayrollLockService.
 */
export interface IGuardPayrollProblem {
  employeeId: mongoose.Types.ObjectId;
  employeeCode?: string;
  guardName?: string;
  code: string;
  message: string;
  level?: 'BLOCKER' | 'WARNING';
}

export interface IGuardPayrollReturn {
  reason: string;
  returnedBy: mongoose.Types.ObjectId;
  returnedAt: Date;
}

/** One site's independent calculation and approval lifecycle inside the monthly run container. */
export interface IGuardPayrollSiteWorkflow {
  _id?: mongoose.Types.ObjectId;
  siteId: mongoose.Types.ObjectId;
  siteName: string;
  status: PayrollRecordStatus;
  calculatedBy?: mongoose.Types.ObjectId;
  calculatedAt?: Date;
  inputFingerprint?: string;
  submittedBy?: mongoose.Types.ObjectId;
  submittedAt?: Date;
  checkedBy?: mongoose.Types.ObjectId;
  checkedAt?: Date;
  approvedBy?: mongoose.Types.ObjectId;
  approvedAt?: Date;
  paidBy?: mongoose.Types.ObjectId;
  paidAt?: Date;
  paymentRef?: string;
  problems: IGuardPayrollProblem[];
  returnHistory: IGuardPayrollReturn[];
  totals: {
    guards: number;
    grossEarnings: number;
    employeePension: number;
    employerPension: number;
    incomeTax: number;
    totalDeductions: number;
    netPay: number;
  };
}

export interface IGuardPayrollRun extends Document {
  periodKey: string; // "YYYY-MM"
  status: PayrollRecordStatus;
  calculatedBy?: mongoose.Types.ObjectId;
  calculatedAt?: Date;
  inputFingerprint?: string;
  /** Primary-site scope the run was calculated for (null = all sites). */
  scopeSiteId?: mongoose.Types.ObjectId | null;
  /** Every primary site in the scope (empty = all sites). */
  scopeSiteIds?: mongoose.Types.ObjectId[];
  scopeSiteName?: string;
  /** How the last calculation treated existing records: replace (full) or add-only (remaining). */
  lastCalcMode?: 'full' | 'remaining';
  /** Independent per-site workflows; empty means a legacy whole-period run. */
  siteWorkflows: IGuardPayrollSiteWorkflow[];
  submittedBy?: mongoose.Types.ObjectId;
  submittedAt?: Date;
  checkedBy?: mongoose.Types.ObjectId;
  checkedAt?: Date;
  approvedBy?: mongoose.Types.ObjectId;
  approvedAt?: Date;
  paidBy?: mongoose.Types.ObjectId;
  paidAt?: Date;
  paymentRef?: string;
  /** Guards that could not be calculated, with the reason (e.g. no primary site).
   *  WARNING entries were calculated anyway (e.g. no contract, pension not applied). */
  problems: IGuardPayrollProblem[];
  /** Audit trail of RETURN-for-correction actions. */
  returnHistory: IGuardPayrollReturn[];
  totals: {
    guards: number;
    grossEarnings: number;
    employeePension: number;
    employerPension: number;
    incomeTax: number;
    totalDeductions: number;
    netPay: number;
  };
  createdAt: Date;
  updatedAt: Date;
}

const problemSchema = new Schema<IGuardPayrollProblem>(
  {
    employeeId: { type: Schema.Types.ObjectId, ref: 'Employee', required: true },
    employeeCode: { type: String },
    guardName: { type: String },
    code: { type: String, required: true },
    message: { type: String, required: true },
    level: { type: String, enum: ['BLOCKER', 'WARNING'], default: 'BLOCKER' },
  },
  { _id: false }
);

const returnSchema = new Schema<IGuardPayrollReturn>(
  {
    reason: { type: String, required: true, trim: true },
    returnedBy: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    returnedAt: { type: Date, default: Date.now },
  },
  { _id: false }
);

const totalsSchema = new Schema(
  {
    guards: { type: Number, default: 0 },
    grossEarnings: { type: Number, default: 0 },
    employeePension: { type: Number, default: 0 },
    employerPension: { type: Number, default: 0 },
    incomeTax: { type: Number, default: 0 },
    totalDeductions: { type: Number, default: 0 },
    netPay: { type: Number, default: 0 },
  },
  { _id: false }
);

const siteWorkflowSchema = new Schema<IGuardPayrollSiteWorkflow>(
  {
    siteId: { type: Schema.Types.ObjectId, ref: 'Site', required: true },
    siteName: { type: String, default: '' },
    status: {
      type: String,
      enum: Object.values(PayrollRecordStatus),
      default: PayrollRecordStatus.DRAFT,
    },
    calculatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    calculatedAt: { type: Date },
    inputFingerprint: { type: String },
    submittedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    submittedAt: { type: Date },
    checkedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    checkedAt: { type: Date },
    approvedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    approvedAt: { type: Date },
    paidBy: { type: Schema.Types.ObjectId, ref: 'User' },
    paidAt: { type: Date },
    paymentRef: { type: String, trim: true },
    problems: { type: [problemSchema], default: [] },
    returnHistory: { type: [returnSchema], default: [] },
    totals: { type: totalsSchema, default: () => ({}) },
  },
  { _id: true }
);

const guardPayrollRunSchema = new Schema<IGuardPayrollRun>(
  {
    periodKey: {
      type: String,
      required: true,
      unique: true,
      match: /^\d{4}-\d{2}$/,
    },
    status: {
      type: String,
      enum: Object.values(PayrollRecordStatus),
      default: PayrollRecordStatus.DRAFT,
    },
    calculatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    calculatedAt: { type: Date },
    inputFingerprint: { type: String },
    scopeSiteId: { type: Schema.Types.ObjectId, ref: 'Site', default: null },
    scopeSiteIds: { type: [Schema.Types.ObjectId], ref: 'Site', default: [] },
    scopeSiteName: { type: String, default: '' },
    lastCalcMode: { type: String, enum: ['full', 'remaining'], default: 'full' },
    siteWorkflows: { type: [siteWorkflowSchema], default: [] },
    submittedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    submittedAt: { type: Date },
    checkedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    checkedAt: { type: Date },
    approvedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    approvedAt: { type: Date },
    paidBy: { type: Schema.Types.ObjectId, ref: 'User' },
    paidAt: { type: Date },
    paymentRef: { type: String, trim: true },
    problems: { type: [problemSchema], default: [] },
    returnHistory: { type: [returnSchema], default: [] },
    totals: { type: totalsSchema, default: () => ({}) },
  },
  { timestamps: true }
);

export const GuardPayrollRun = mongoose.model<IGuardPayrollRun>(
  'GuardPayrollRun',
  guardPayrollRunSchema
);
