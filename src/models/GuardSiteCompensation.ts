import mongoose, { Schema, Document } from 'mongoose';

/**
 * Which post the agreed amount prices. Five tiers per site:
 *   GUARD_MALE / GUARD_FEMALE — the normal guard post, split by the guard's gender
 *   SITE_LEADER / SHIFT_LEADER / SUPERVISOR — the three leader posts
 * The assignment picks the post; the guard's gender picks which guard tier pays.
 */
export type CompensationRole = 'GUARD_MALE' | 'GUARD_FEMALE' | 'SITE_LEADER' | 'SHIFT_LEADER' | 'SUPERVISOR';
export const COMPENSATION_ROLES: CompensationRole[] = ['GUARD_MALE', 'GUARD_FEMALE', 'SITE_LEADER', 'SHIFT_LEADER', 'SUPERVISOR'];
export const DEFAULT_COMPENSATION_ROLE: CompensationRole = 'GUARD_MALE';
/** Rows written before the five tiers existed carry 'GUARD' and price the male-guard post. */
export const LEGACY_GUARD_ROLE = 'GUARD';
export const STORED_COMPENSATION_ROLES = [...COMPENSATION_ROLES, LEGACY_GUARD_ROLE];

/**
 * How this post's prices are established.
 *   FORMULA — every rate is derived from compensationAmount (the original rule).
 *   MANUAL  — the payroll officer types the normal hour rate, the OT rate and
 *             the transport amount; they are used exactly as entered and the
 *             monthly compensation becomes a calculated reference figure.
 */
export type RateMode = 'FORMULA' | 'MANUAL';
export const RATE_MODES: RateMode[] = ['FORMULA', 'MANUAL'];
export const DEFAULT_RATE_MODE: RateMode = 'FORMULA';

/**
 * How transport is paid for this post.
 *   CALCULATED — normal hours × (basic hourly rate × transport factor).
 *   FIXED      — one ETB amount per month, paid once when the guard has
 *                primary-site attendance; no hours, no transport.
 */
export type TransportMode = 'CALCULATED' | 'FIXED';
export const TRANSPORT_MODES: TransportMode[] = ['CALCULATED', 'FIXED'];
export const DEFAULT_TRANSPORT_MODE: TransportMode = 'CALCULATED';

/** Prices entered directly by the payroll officer. Only read when rateMode is MANUAL. */
export interface ISiteDirectRates {
  /** ETB per normal hour (basic hourly rate). Transport pays 0.25 × this per normal hour. */
  basicHourlyRate: number;
  /** ETB per Sunday/OT hour. */
  otRate: number;
  /** Deprecated: transport now follows normal hours. Kept so old rows still load. */
  transportAmount?: number;
}

/**
 * GUARD SITE COMPENSATION — the agreed monthly compensation a site pays for a
 * POST (normal guard vs site leader/supervisor). Site-level and effective-dated
 * so historical payroll stays accurate when rates change.
 *
 * One current row per (site, role): a site can pay its guards 6,391.20 and its
 * site leader 9,000 at the same time. Both tiers run through the same formula;
 * the guard's effective-dated assignment role decides which row applies for the
 * payroll month, so equal hours at one site can be priced differently.
 *
 * This is the ONLY rate source for guard payroll. The legacy duplicate fields
 * are deliberately NOT read by payroll:
 *   PrimarySiteAssignment.hourlyRate, GuardProfile.rate, Site.paymentPrice,
 *   Company.paymentPrice / defaultOtPrice, Employee.salary / transportAllowance.
 *
 * Derived values are never stored — always computed by the engine:
 *   OT Rate                = compensationAmount / standardMonthlyHours (240)
 *   Sunday Structural      = OT Rate × 32
 *   Basic Salary           = compensationAmount − Sunday Structural
 *   Basic Hourly Rate      = Basic Salary / 208
 *   Transport per hour     = Basic Hourly Rate × transportMultiplier (0.25)
 *   Transport paid         = normal hours worked × transport per hour
 *                            (not taxable, primary site only)
 *   OR transportMode FIXED = transportFixedAmount per month, paid once when the
 *                            guard has primary-site attendance.
 * Transport is paid on top of the compensation; it is no longer taken out of it.
 */
/**
 * Optional PER-TIER (per-row) formula overrides. Any missing number falls back
 * to the global GuardPayrollConfig singleton, so existing rows change nothing.
 * Stored on the effective-dated compensation row so history stays accurate:
 * past payroll snapshots the resolved values it actually used.
 */
export interface ISiteFormulaOverride {
  /** Transport per normal hour = basic hourly rate × this factor (default 0.25). */
  transportMultiplier?: number;
  /** Deprecated: the old transport % of the remaining amount. Ignored by payroll. */
  transportPercent?: number;
  standardMonthlyHours?: number;
  sundayStructuralHours?: number;
  basicHourlyDivisor?: number;
}

export interface IGuardSiteCompensation extends Document {
  siteId: mongoose.Types.ObjectId;
  /** Which post this amount prices; rows written before tiers existed are GUARD. */
  role: CompensationRole;
  compensationAmount: number;
  /**
   * How this post's prices are established. FORMULA (default) derives every rate
   * from compensationAmount; MANUAL uses `rates` exactly as entered, and
   * compensationAmount becomes a calculated monthly reference.
   */
  rateMode: RateMode;
  /** Prices typed by the payroll officer — only used when rateMode is MANUAL. */
  rates?: ISiteDirectRates | null;
  /** How transport is paid for this post: calculated per normal hour, or a fixed monthly amount. */
  transportMode: TransportMode;
  /** ETB per month when transportMode is FIXED; null when calculated. */
  transportFixedAmount?: number | null;
  /** Optional per-row formula (divisors / transport %). Missing values fall back to global config. */
  formula?: ISiteFormulaOverride;
  effectiveFrom: Date;
  /** null/undefined while this row is the current one for its tier. */
  effectiveTo?: Date | null;
  isCurrent: boolean;
  notes?: string;
  createdBy?: mongoose.Types.ObjectId;
  updatedBy?: mongoose.Types.ObjectId;
  /** Audit trail for in-place corrections of a row (amount, formula and date). */
  changeHistory: {
    previousAmount: number;
    newAmount: number;
    previousFormula?: ISiteFormulaOverride | null;
    newFormula?: ISiteFormulaOverride | null;
    previousRates?: ISiteDirectRates | null;
    newRates?: ISiteDirectRates | null;
    previousRateMode?: RateMode | null;
    newRateMode?: RateMode | null;
    previousTransportMode?: TransportMode | null;
    newTransportMode?: TransportMode | null;
    previousTransportFixedAmount?: number | null;
    newTransportFixedAmount?: number | null;
    /** Set when the effective date itself was corrected, so the move stays traceable. */
    previousEffectiveFrom?: Date | null;
    newEffectiveFrom?: Date | null;
    reason?: string;
    changedBy?: mongoose.Types.ObjectId;
    changedAt: Date;
  }[];
  createdAt: Date;
  updatedAt: Date;
}

const guardSiteCompensationSchema = new Schema<IGuardSiteCompensation>(
  {
    siteId: { type: Schema.Types.ObjectId, ref: 'Site', required: true },
    role: { type: String, enum: STORED_COMPENSATION_ROLES, default: DEFAULT_COMPENSATION_ROLE, required: true },
    compensationAmount: {
      type: Number,
      required: true,
      min: [0, 'Compensation cannot be negative'],
      validate: {
        validator: (v: number) => Math.round(v * 100) / 100 === v,
        message: 'Compensation supports at most 2 decimal places',
      },
    },
    rateMode: { type: String, enum: RATE_MODES, default: DEFAULT_RATE_MODE, required: true },
    rates: {
      type: {
        basicHourlyRate: { type: Number, min: 0 },
        otRate: { type: Number, min: 0 },
        transportAmount: { type: Number, min: 0 },
      },
      default: null,
    },
    transportMode: { type: String, enum: TRANSPORT_MODES, default: DEFAULT_TRANSPORT_MODE, required: true },
    transportFixedAmount: { type: Number, min: 0, default: null },
    effectiveFrom: { type: Date, required: true },
    effectiveTo: { type: Date, default: null },
    isCurrent: { type: Boolean, default: true },
    formula: {
      type: {
        transportMultiplier: { type: Number, min: 0, max: 10 },
        transportPercent: { type: Number, min: 0, max: 100 },
        standardMonthlyHours: { type: Number, min: 1, max: 744 },
        sundayStructuralHours: { type: Number, min: 0, max: 200 },
        basicHourlyDivisor: { type: Number, min: 1, max: 744 },
      },
      default: null,
    },
    notes: { type: String, trim: true },
    createdBy: { type: Schema.Types.ObjectId, ref: 'User' },
    updatedBy: { type: Schema.Types.ObjectId, ref: 'User' },
    changeHistory: [{
      previousAmount: { type: Number, required: true },
      newAmount: { type: Number, required: true },
      previousFormula: { type: Schema.Types.Mixed, default: null },
      newFormula: { type: Schema.Types.Mixed, default: null },
      previousRates: { type: Schema.Types.Mixed, default: null },
      newRates: { type: Schema.Types.Mixed, default: null },
      previousRateMode: { type: String, enum: RATE_MODES, default: null },
      newRateMode: { type: String, enum: RATE_MODES, default: null },
      previousTransportMode: { type: String, enum: TRANSPORT_MODES, default: null },
      newTransportMode: { type: String, enum: TRANSPORT_MODES, default: null },
      previousTransportFixedAmount: { type: Number, default: null },
      newTransportFixedAmount: { type: Number, default: null },
      previousEffectiveFrom: { type: Date, default: null },
      newEffectiveFrom: { type: Date, default: null },
      reason: { type: String, trim: true },
      changedBy: { type: Schema.Types.ObjectId, ref: 'User' },
      changedAt: { type: Date, default: Date.now },
    }],
  },
  { timestamps: true }
);

guardSiteCompensationSchema.index({ siteId: 1, role: 1, effectiveFrom: -1 });
guardSiteCompensationSchema.index({ siteId: 1, role: 1, isCurrent: 1 });
// Hard rule: ONE current compensation per (site, role). A site may hold a guard
// tier and a site-leader tier at once, but never two current rows for one post
// (DB-enforced).
guardSiteCompensationSchema.index(
  { siteId: 1, role: 1 },
  { unique: true, partialFilterExpression: { isCurrent: true } }
);

export const GuardSiteCompensation = mongoose.model<IGuardSiteCompensation>(
  'GuardSiteCompensation',
  guardSiteCompensationSchema
);
