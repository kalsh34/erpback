import mongoose from 'mongoose';
import { IGuardSiteCompensation, ISiteFormulaOverride, ISiteDirectRates, CompensationRole, RateMode, TransportMode } from '../../models/GuardSiteCompensation';
declare const DAY_MS: number;
/** Map key for one rate tier: "siteId:GUARD_MALE" / "siteId:SITE_LEADER". */
export declare const compensationKey: (siteId: string, role: CompensationRole) => string;
/** A post is what the guard DOES at the site; the gender splits the guard post. */
export type Post = 'GUARD' | 'SITE_LEADER' | 'SHIFT_LEADER' | 'SUPERVISOR';
export declare const POSTS: Post[];
/** Assignment post. Legacy 'SUPERVISOR' rows keep their own tier. */
export declare const normalizePost: (role?: string | null) => Post;
/** Stored compensation role → tier. Old 'GUARD' rows price the male-guard post. */
export declare const normalizeCompensationRole: (role?: string | null) => CompensationRole;
/**
 * Tiers that can price one post, best first. The guard post splits by gender;
 * a guard with no gender set (or a site with only one guard rate) falls back to
 * the other guard tier, and the caller records a warning.
 */
/**
 * Stored roles that make up one tier. The male guard tier also owns the legacy
 * 'GUARD' rows, so finding/closing it must look at both names — otherwise a site
 * ends up with two current male rows (one 'GUARD', one 'GUARD_MALE').
 */
export declare function storedTierRoles(role: CompensationRole): string[];
export declare function tierCandidates(post: Post, gender?: string | null): CompensationRole[];
/** Rows written before rate modes existed price from the agreed amount. */
export declare const normalizeRateMode: (mode?: string | null) => RateMode;
/** Rows written before the transport choice existed pay calculated transport. */
export declare const normalizeTransportMode: (mode?: string | null) => TransportMode;
/** Human label used in payroll blockers and readiness rows. */
export declare const tierLabel: (role: CompensationRole) => string;
/**
 * SITE COMPENSATION SERVICE — effective-dated agreed compensation per site AND
 * post (normal guard vs site leader).
 *
 * The compensation amount is the payroll source of truth. Historical payroll
 * stays accurate because each payroll record snapshots the amount and role used,
 * and lookups always resolve the row that was in force for the payroll month.
 */
export declare class SiteCompensationService {
    /** Effective formula numbers for one compensation row (per-row overrides · global config fallback). */
    static formulaFor(row: IGuardSiteCompensation): Promise<ISiteFormulaOverride>;
    /**
     * Choose the rate row that pays one assignment. Returns the tier actually
     * used plus a warning when the exact tier (gender) was not configured.
     */
    static pickTier(postValue: string | null | undefined, gender: string | null | undefined, rows: Map<string, IGuardSiteCompensation>, siteId: string): {
        role: CompensationRole | null;
        compensation?: IGuardSiteCompensation;
        warning?: string;
    };
    /** Batched per-row formula numbers: Map<"siteId:role", ISiteFormulaOverride>. */
    static formulaForSites(rows: IGuardSiteCompensation[]): Promise<Map<string, ISiteFormulaOverride>>;
    /**
     * What a manually entered rate card is worth per month, so FORMULA consumers
     * (record snapshots, site reports, run totals) keep one figure:
     *   normal rate × basic hourly divisor + OT rate × structural hours
     * Transport is not part of the monthly figure: it is paid per normal hour.
     */
    static monthlyValueForRates(rates: ISiteDirectRates, formula?: ISiteFormulaOverride | null): Promise<number>;
    /** Full history for one site (newest first), formula values resolved. */
    static listForSite(siteId: string): Promise<(IGuardSiteCompensation & {
        formula: ISiteFormulaOverride;
    })[]>;
    /** All sites' compensations (optionally only current rows), site populated, formula values resolved. */
    static listAll(opts?: {
        currentOnly?: boolean;
        siteId?: string;
    }): Promise<(mongoose.Document<unknown, {}, IGuardSiteCompensation, {}, {}> & IGuardSiteCompensation & Required<{
        _id: mongoose.Types.ObjectId;
    }> & {
        __v: number;
    } & {
        formula: ISiteFormulaOverride;
    })[]>;
    /**
     * Create every missing rate tier for EVERY active site, copied from that
     * site's current guard rate. Never overwrites an existing tier, and is safe to
     * run again (it only fills gaps). Returns what it created and what it skipped.
     */
    static seedTiers(userId: string): Promise<{
        sites: number;
        created: {
            siteId: string;
            siteName: string;
            tier: CompensationRole;
            amount: number;
        }[];
        skipped: {
            siteId: string;
            siteName: string;
            tier: CompensationRole;
        }[];
        missingTemplate: {
            siteId: string;
            siteName: string;
        }[];
    }>;
    /**
     * Record a new compensation amount for a site's POST. The previous current
     * row of that same tier is closed the day before the new row starts — history
     * is never overwritten, and the other tier is untouched.
     */
    static create(input: {
        siteId: string;
        role?: string | null;
        compensationAmount?: number;
        rateMode?: string | null;
        rates?: ISiteDirectRates | null;
        transportMode?: string | null;
        transportFixedAmount?: number | null;
        effectiveFrom: string;
        notes?: string;
        formula?: ISiteFormulaOverride | null;
        reason?: string;
        userId: string;
    }): Promise<mongoose.Document<unknown, {}, IGuardSiteCompensation, {}, {}> & IGuardSiteCompensation & Required<{
        _id: mongoose.Types.ObjectId;
    }> & {
        __v: number;
    }>;
    private static createTransactional;
    /**
     * Correct an existing compensation row IN PLACE.
     *
     * This is the only way to fix a wrongly saved amount, effective date, note or
     * formula: adding another row would leave the wrong rate alive in history.
     * siteId and role are immutable (a wrong post is a new row for the other tier),
     * and the correction is refused only for months whose payroll already left the
     * editable states — that money is part of a submitted cycle.
     */
    static update(id: string, input: {
        compensationAmount?: number;
        rateMode?: string | null;
        rates?: ISiteDirectRates | null;
        transportMode?: string | null;
        transportFixedAmount?: number | null;
        effectiveFrom?: string;
        notes?: string;
        formula?: ISiteFormulaOverride | null;
        reason?: string;
        userId: string;
    }): Promise<mongoose.Document<unknown, {}, IGuardSiteCompensation, {}, {}> & IGuardSiteCompensation & Required<{
        _id: mongoose.Types.ObjectId;
    }> & {
        __v: number;
    }>;
    private static updateTransactional;
    /** Map<rowId, YYYY-MM[]> of months whose payroll for that row's site + tier can no longer be recalculated. */
    static lockedPeriodsFor(rows: IGuardSiteCompensation[]): Promise<Map<string, string[]>>;
    /** Months in `months` where a payroll record for this site + tier sits in a non-editable run. */
    private static lockedMonths;
    /** `siteId:role:periodKey` pairs proven by a payroll record inside the given payroll months. */
    private static periodsUsedByPayroll;
    /** Period keys of payroll runs that can no longer be recalculated. */
    private static lockedRunPeriodKeys;
    /**
     * Delete a compensation row. Only allowed when it is NOT the current row of
     * its tier and no payroll record was calculated with it.
     */
    static remove(id: string): Promise<mongoose.Document<unknown, {}, IGuardSiteCompensation, {}, {}> & IGuardSiteCompensation & Required<{
        _id: mongoose.Types.ObjectId;
    }> & {
        __v: number;
    }>;
    /**
     * The compensation in force for ONE (site, role) across a payroll month.
     * Throws when missing or when rows overlap (bad configuration).
     */
    static resolveForPeriod(siteId: string, role: CompensationRole | string | null | undefined, periodStart: Date, periodEnd: Date): Promise<IGuardSiteCompensation>;
    /** Roles are resolved from the guard's assignment; legacy rows resolve to GUARD. */
    private static rowRole;
    /**
     * Batch lookup of compensations for multiple sites in a payroll window.
     * Returns Map<"siteId:role", IGuardSiteCompensation>.
     */
    static getForSites(siteIds: string[], periodStart: Date, periodEnd?: Date): Promise<Map<string, IGuardSiteCompensation>>;
}
export { DAY_MS };
//# sourceMappingURL=siteCompensation.service.d.ts.map