import mongoose, { Schema, Document } from 'mongoose';

/**
 * GUARD PAYROLL RECORD — the immutable monthly snapshot for ONE guard.
 *
 * Every value used by the calculation is copied in here (site, primary /
 * additional status, compensation, transport %, OT rate, basic salary,
 * basic hourly rate, normal / Sunday / OT hours, site earnings, pension
 * base, taxable earnings, tax, deductions, net pay). Finalized payroll NEVER
 * changes when contracts, assignments, compensations or attendance change
 * later — the record is the historical evidence.
 *
 * One record per guard per run (unique runId + employeeId).
 */

export type CompensationRoleSnapshot =
  | 'GUARD_MALE'
  | 'GUARD_FEMALE'
  | 'SITE_LEADER'
  | 'SHIFT_LEADER'
  | 'SUPERVISOR'
  /** Legacy rows only: priced the guard post before the gender split. */
  | 'GUARD';

const ROLE_ENUM = ['GUARD_MALE', 'GUARD_FEMALE', 'SITE_LEADER', 'SHIFT_LEADER', 'SUPERVISOR', 'GUARD'];

export interface IPrimarySiteSnapshot {
  siteId: mongoose.Types.ObjectId;
  siteName: string;
  siteCode?: string;
  /** Which agreed rate tier priced this guard (five tiers per site). */
  role?: CompensationRoleSnapshot;
  taxCenter?: string;
  pensionCenter?: string;
  compensationAmount: number;
  /** How this record was priced: derived from the amount, or entered directly. */
  rateMode?: 'FORMULA' | 'MANUAL';
  /** Prices the payroll officer entered (MANUAL mode) — kept for the audit trail. */
  rates?: { basicHourlyRate: number; otRate: number; transportAmount?: number } | null;
  /** Deprecated: the old transport % of the remaining amount. */
  transportPercent?: number | null;
  /** CALCULATED pays per normal hour; FIXED pays one monthly amount. */
  transportMode?: 'CALCULATED' | 'FIXED';
  /** ETB per month when transportMode is FIXED. */
  transportFixedAmount?: number | null;
  /** Transport per normal hour = basic hourly rate × this factor (0.25). */
  transportMultiplier?: number;
  /** ETB paid per normal hour worked, for transport. */
  transportPerHour?: number;
  standardMonthlyHours: number;
  sundayStructuralHours: number;
  basicHourlyDivisor: number;
  otRate: number;
  sundayStructuralAllocation: number;
  remaining: number;
  transportFull: number;
  basicSalary: number;
  basicHourlyRate: number;
  normalHours: number;

  sundayHours: number;
  otHours: number;
  normalPay: number;
  sundayPay: number;
  otPay: number;
  transportPaid: number;
  siteEarnings: number;
}

export interface IAdditionalSiteSnapshot {
  siteId: mongoose.Types.ObjectId;
  siteName: string;
  siteCode?: string;
  role?: CompensationRoleSnapshot;
  taxCenter?: string;
  pensionCenter?: string;
  compensationAmount: number;
  otRate: number;
  normalHours: number;

  sundayHours: number;
  otHours: number;
  totalHours: number;
  siteEarnings: number;
}

export interface IGuardPayrollRecord extends Document {
  runId: mongoose.Types.ObjectId;
  periodKey: string;
  employeeId: mongoose.Types.ObjectId;
  snapshot: {
    employeeCode: string;
    fullName: string;
    bankName?: string;
    accountNumber?: string;
    pensionEnrolled: boolean;
    contractType?: string;
    contractWage?: number;
  };
  primarySite: IPrimarySiteSnapshot;
  additionalSites: IAdditionalSiteSnapshot[];
  /** Primary + all additional site earnings, before any deduction. */
  grossEarnings: number;
  /** Basic salary of the primary normal hours worked, subject to pension limits;
   *  Sunday and OT pay, transport and additional sites are excluded. */
  pensionBase: number;
  /** All sites, transport excluded; employee pension is deducted separately. */
  taxableEarnings: number;
  employeePension: number;
  employerPension: number;
  incomeTax: number;
  deductions: {
    deductionId: mongoose.Types.ObjectId;
    type: string;
    label: string;
    amount: number;
  }[];
  totalDeductions: number;
  netPay: number;
  /** Non-blocking notes (missing contract, additional site without rate, …). */
  warnings: string[];
  createdAt: Date;
  updatedAt: Date;
}

const guardPayrollRecordSchema = new Schema<IGuardPayrollRecord>(
  {
    runId: { type: Schema.Types.ObjectId, ref: 'GuardPayrollRun', required: true },
    periodKey: { type: String, required: true, match: /^\d{4}-\d{2}$/ },
    employeeId: { type: Schema.Types.ObjectId, ref: 'Employee', required: true },
    snapshot: {
      employeeCode: { type: String, required: true },
      fullName: { type: String, required: true },
      bankName: { type: String },
      accountNumber: { type: String },
      pensionEnrolled: { type: Boolean, default: false },
      contractType: { type: String },
      contractWage: { type: Number },
    },
    primarySite: {
      siteId: { type: Schema.Types.ObjectId, ref: 'Site', required: true },
      siteName: { type: String, required: true },
      siteCode: { type: String },
      role: { type: String, enum: ROLE_ENUM, default: 'GUARD_MALE' },
      taxCenter: { type: String },
      pensionCenter: { type: String },
      compensationAmount: { type: Number, required: true },
      rateMode: { type: String, enum: ['FORMULA', 'MANUAL'], default: 'FORMULA' },
      rates: {
        type: {
          basicHourlyRate: { type: Number },
          otRate: { type: Number },
          transportAmount: { type: Number },
        },
        default: null,
      },
      transportPercent: { type: Number, default: null },
      transportMode: { type: String, enum: ['CALCULATED', 'FIXED'], default: 'CALCULATED' },
      transportFixedAmount: { type: Number, default: null },
      transportMultiplier: { type: Number, default: 0.25 },
      transportPerHour: { type: Number, default: 0 },
      standardMonthlyHours: { type: Number, required: true },
      sundayStructuralHours: { type: Number, required: true },
      basicHourlyDivisor: { type: Number, required: true },
      otRate: { type: Number, required: true },
      sundayStructuralAllocation: { type: Number, required: true },
      remaining: { type: Number, required: true },
      transportFull: { type: Number, required: true },
      basicSalary: { type: Number, required: true },
      basicHourlyRate: { type: Number, required: true },
      normalHours: { type: Number, default: 0 },

      sundayHours: { type: Number, default: 0 },
      otHours: { type: Number, default: 0 },
      normalPay: { type: Number, default: 0 },

      sundayPay: { type: Number, default: 0 },
      otPay: { type: Number, default: 0 },
      transportPaid: { type: Number, default: 0 },
      siteEarnings: { type: Number, default: 0 },
    },
    additionalSites: [{
      siteId: { type: Schema.Types.ObjectId, ref: 'Site', required: true },
      siteName: { type: String, required: true },
      siteCode: { type: String },
      role: { type: String, enum: ROLE_ENUM, default: 'GUARD_MALE' },
      taxCenter: { type: String },
      pensionCenter: { type: String },
      compensationAmount: { type: Number, required: true },
      otRate: { type: Number, required: true },
      normalHours: { type: Number, default: 0 },

      sundayHours: { type: Number, default: 0 },
      otHours: { type: Number, default: 0 },
      totalHours: { type: Number, default: 0 },
      siteEarnings: { type: Number, default: 0 },
    }],
    grossEarnings: { type: Number, default: 0 },
    pensionBase: { type: Number, default: 0 },
    taxableEarnings: { type: Number, default: 0 },
    employeePension: { type: Number, default: 0 },
    employerPension: { type: Number, default: 0 },
    incomeTax: { type: Number, default: 0 },
    deductions: [{
      deductionId: { type: Schema.Types.ObjectId, ref: 'EmployeeDeduction', required: true },
      type: { type: String, required: true },
      label: { type: String, required: true },
      amount: { type: Number, required: true },
    }],
    totalDeductions: { type: Number, default: 0 },
    netPay: { type: Number, default: 0 },
    warnings: [{ type: String }],
  },
  { timestamps: true }
);

guardPayrollRecordSchema.index({ runId: 1, employeeId: 1 }, { unique: true });
guardPayrollRecordSchema.index({ employeeId: 1, periodKey: 1 });

export const GuardPayrollRecord = mongoose.model<IGuardPayrollRecord>(
  'GuardPayrollRecord',
  guardPayrollRecordSchema
);
