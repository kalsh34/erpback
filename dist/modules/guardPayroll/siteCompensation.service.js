"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DAY_MS = exports.SiteCompensationService = exports.tierLabel = exports.normalizeTransportMode = exports.normalizeRateMode = exports.normalizeCompensationRole = exports.normalizePost = exports.POSTS = exports.compensationKey = void 0;
exports.storedTierRoles = storedTierRoles;
exports.tierCandidates = tierCandidates;
const payrollTransaction_1 = require("./payrollTransaction");
const GuardSiteCompensation_1 = require("../../models/GuardSiteCompensation");
const guardPayrollConfig_service_1 = require("./guardPayrollConfig.service");
const GuardPayrollRecord_1 = require("../../models/GuardPayrollRecord");
const GuardPayrollRun_1 = require("../../models/GuardPayrollRun");
const Site_1 = require("../../models/Site");
const ApiError_1 = require("../../common/ApiError");
const types_1 = require("../../types");
const DAY_MS = 24 * 60 * 60 * 1000;
exports.DAY_MS = DAY_MS;
const round2 = (n) => Math.round(n * 100) / 100;
const round4 = (n) => Math.round(n * 10000) / 10000;
/**
 * Runs still in these states can be recalculated, so a rate correction is still
 * allowed for them. Mirrors EDITABLE_STATUSES in guardPayrollRun.service — kept
 * local because that module imports this service.
 */
const EDITABLE_RUN_STATUSES = [types_1.PayrollRecordStatus.DRAFT, types_1.PayrollRecordStatus.CALCULATED, types_1.PayrollRecordStatus.RETURNED];
/** Map key for one rate tier: "siteId:GUARD_MALE" / "siteId:SITE_LEADER". */
const compensationKey = (siteId, role) => `${siteId}:${role}`;
exports.compensationKey = compensationKey;
exports.POSTS = ['GUARD', 'SITE_LEADER', 'SHIFT_LEADER', 'SUPERVISOR'];
/** Assignment post. Legacy 'SUPERVISOR' rows keep their own tier. */
const normalizePost = (role) => {
    if (role === undefined || role === null || role === '')
        return 'GUARD';
    if (exports.POSTS.includes(role))
        return role;
    throw ApiError_1.ApiError.badRequest(`Unknown post "${role}" — expected ${exports.POSTS.join(' or ')}`);
};
exports.normalizePost = normalizePost;
/** Stored compensation role → tier. Old 'GUARD' rows price the male-guard post. */
const normalizeCompensationRole = (role) => {
    if (role === undefined || role === null || role === '' || role === 'GUARD')
        return GuardSiteCompensation_1.DEFAULT_COMPENSATION_ROLE;
    if (GuardSiteCompensation_1.COMPENSATION_ROLES.includes(role))
        return role;
    throw ApiError_1.ApiError.badRequest(`Unknown compensation role "${role}" — expected ${GuardSiteCompensation_1.COMPENSATION_ROLES.join(' or ')}`);
};
exports.normalizeCompensationRole = normalizeCompensationRole;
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
function storedTierRoles(role) {
    return role === 'GUARD_MALE' ? [role, GuardSiteCompensation_1.LEGACY_GUARD_ROLE] : [role];
}
function tierCandidates(post, gender) {
    if (post !== 'GUARD')
        return [post];
    if (gender === 'FEMALE')
        return ['GUARD_FEMALE', 'GUARD_MALE'];
    return ['GUARD_MALE', 'GUARD_FEMALE'];
}
/** Rows written before rate modes existed price from the agreed amount. */
const normalizeRateMode = (mode) => {
    if (mode === undefined || mode === null || mode === '')
        return GuardSiteCompensation_1.DEFAULT_RATE_MODE;
    if (GuardSiteCompensation_1.RATE_MODES.includes(mode))
        return mode;
    throw ApiError_1.ApiError.badRequest(`Unknown rate mode "${mode}" — expected ${GuardSiteCompensation_1.RATE_MODES.join(' or ')}`);
};
exports.normalizeRateMode = normalizeRateMode;
/** Rows written before the transport choice existed pay calculated transport. */
const normalizeTransportMode = (mode) => {
    if (mode === undefined || mode === null || mode === '')
        return GuardSiteCompensation_1.DEFAULT_TRANSPORT_MODE;
    if (mode === 'CALCULATED' || mode === 'FIXED')
        return mode;
    throw ApiError_1.ApiError.badRequest(`Unknown transport mode "${mode}" — expected CALCULATED or FIXED`);
};
exports.normalizeTransportMode = normalizeTransportMode;
/**
 * One consistent pair of transport fields:
 *   CALCULATED → no fixed amount is kept.
 *   FIXED      → an amount greater than 0 is required.
 */
function resolveTransport(mode, amount, fallbackMode, fallbackAmount) {
    const transportMode = (0, exports.normalizeTransportMode)(mode ?? fallbackMode);
    if (transportMode === 'CALCULATED')
        return { transportMode, transportFixedAmount: null };
    const raw = amount !== undefined && amount !== null && amount !== '' ? Number(amount) : fallbackAmount;
    if (raw === null || raw === undefined || !Number.isFinite(raw) || raw <= 0) {
        throw ApiError_1.ApiError.badRequest('Fixed transport needs an amount greater than 0');
    }
    return { transportMode, transportFixedAmount: round2(raw) };
}
/**
 * Prices entered directly. All three are required: a half-entered rate card
 * would silently fall back to formula maths the payroll officer did not choose.
 */
function normalizeDirectRates(rates) {
    if (!rates) {
        throw ApiError_1.ApiError.badRequest('Entered rates need a normal hour rate and an OT rate');
    }
    const read = (key, label, allowZero) => {
        const raw = rates[key];
        if (raw === undefined || raw === null || raw === '') {
            throw ApiError_1.ApiError.badRequest(`Entered rates need ${label}`);
        }
        const value = Number(raw);
        if (!Number.isFinite(value))
            throw ApiError_1.ApiError.badRequest(`${label} must be a number`);
        if (allowZero ? value < 0 : value <= 0) {
            throw ApiError_1.ApiError.badRequest(`${label} must be ${allowZero ? 'zero or greater' : 'greater than 0'}`);
        }
        return value;
    };
    return {
        basicHourlyRate: round4(read('basicHourlyRate', 'a normal hour rate', false)),
        otRate: round4(read('otRate', 'an OT rate', false)),
    };
}
;
const TIER_LABELS = {
    GUARD_MALE: 'male guard rate',
    GUARD_FEMALE: 'female guard rate',
    SITE_LEADER: 'site leader rate',
    SHIFT_LEADER: 'shift leader rate',
    SUPERVISOR: 'supervisor rate',
};
/** Human label used in payroll blockers and readiness rows. */
const tierLabel = (role) => TIER_LABELS[role] || 'rate';
exports.tierLabel = tierLabel;
/**
 * SITE COMPENSATION SERVICE — effective-dated agreed compensation per site AND
 * post (normal guard vs site leader).
 *
 * The compensation amount is the payroll source of truth. Historical payroll
 * stays accurate because each payroll record snapshots the amount and role used,
 * and lookups always resolve the row that was in force for the payroll month.
 */
class SiteCompensationService {
    /** Effective formula numbers for one compensation row (per-row overrides · global config fallback). */
    static async formulaFor(row) {
        const global = await guardPayrollConfig_service_1.GuardPayrollConfigService.getNumbers();
        return {
            transportMultiplier: row.formula?.transportMultiplier ?? global.transportMultiplier,
            standardMonthlyHours: row.formula?.standardMonthlyHours ?? global.standardMonthlyHours,
            sundayStructuralHours: row.formula?.sundayStructuralHours ?? global.sundayStructuralHours,
            basicHourlyDivisor: row.formula?.basicHourlyDivisor ?? global.basicHourlyDivisor,
        };
    }
    /**
     * Choose the rate row that pays one assignment. Returns the tier actually
     * used plus a warning when the exact tier (gender) was not configured.
     */
    static pickTier(postValue, gender, rows, siteId) {
        const post = (0, exports.normalizePost)(postValue);
        const candidates = tierCandidates(post, gender);
        for (let i = 0; i < candidates.length; i++) {
            const row = rows.get((0, exports.compensationKey)(siteId, candidates[i]));
            if (!row)
                continue;
            if (i === 0)
                return { role: candidates[i], compensation: row };
            const why = post !== 'GUARD'
                ? ''
                : !gender
                    ? 'Gender is not set for this guard'
                    : `No ${(0, exports.tierLabel)(candidates[0])} is configured`;
            return {
                role: candidates[i],
                compensation: row,
                warning: `${why} — paid the ${(0, exports.tierLabel)(candidates[i])} of this site. Set the gender or configure the missing rate.`,
            };
        }
        return { role: null };
    }
    /** Batched per-row formula numbers: Map<"siteId:role", ISiteFormulaOverride>. */
    static async formulaForSites(rows) {
        const needsGlobal = rows.some((r) => r.formula?.transportMultiplier === undefined ||
            r.formula?.standardMonthlyHours === undefined ||
            r.formula?.sundayStructuralHours === undefined ||
            r.formula?.basicHourlyDivisor === undefined);
        const global = needsGlobal ? await guardPayrollConfig_service_1.GuardPayrollConfigService.getNumbers() : null;
        const result = new Map();
        for (const row of rows) {
            result.set((0, exports.compensationKey)(row.siteId.toString(), (0, exports.normalizeCompensationRole)(row.role)), {
                transportMultiplier: row.formula?.transportMultiplier ?? global?.transportMultiplier,
                standardMonthlyHours: row.formula?.standardMonthlyHours ?? global?.standardMonthlyHours,
                sundayStructuralHours: row.formula?.sundayStructuralHours ?? global?.sundayStructuralHours,
                basicHourlyDivisor: row.formula?.basicHourlyDivisor ?? global?.basicHourlyDivisor,
            });
        }
        return result;
    }
    /**
     * What a manually entered rate card is worth per month, so FORMULA consumers
     * (record snapshots, site reports, run totals) keep one figure:
     *   normal rate × basic hourly divisor + OT rate × structural hours
     * Transport is not part of the monthly figure: it is paid per normal hour.
     */
    static async monthlyValueForRates(rates, formula) {
        const global = await guardPayrollConfig_service_1.GuardPayrollConfigService.getNumbers();
        const divisors = { ...global, ...(formula || {}) };
        return round2(rates.basicHourlyRate * divisors.basicHourlyDivisor +
            rates.otRate * divisors.sundayStructuralHours);
    }
    /** Full history for one site (newest first), formula values resolved. */
    static async listForSite(siteId) {
        const rows = await GuardSiteCompensation_1.GuardSiteCompensation.find({ siteId }).sort({ effectiveFrom: -1 });
        const formulas = await this.formulaForSites(rows);
        const locked = await this.lockedPeriodsFor(rows);
        return rows.map((row) => {
            const doc = row.toObject();
            doc.formulaOverrides = doc.formula ? { ...doc.formula } : null;
            doc.formula = formulas.get((0, exports.compensationKey)(row.siteId.toString(), (0, exports.normalizeCompensationRole)(row.role)));
            doc.lockedPeriods = locked.get(String(row._id)) || [];
            return doc;
        });
    }
    /** All sites' compensations (optionally only current rows), site populated, formula values resolved. */
    static async listAll(opts = {}) {
        const query = {};
        if (opts.currentOnly)
            query.isCurrent = true;
        if (opts.siteId)
            query.siteId = opts.siteId;
        const rows = await GuardSiteCompensation_1.GuardSiteCompensation.find(query)
            .populate('siteId', 'siteName siteCode status')
            .sort({ effectiveFrom: -1 })
            .limit(1000);
        const formulas = await this.formulaForSites(rows);
        const locked = await this.lockedPeriodsFor(rows);
        return rows.map((row) => {
            const doc = row.toObject();
            doc.formulaOverrides = doc.formula ? { ...doc.formula } : null;
            doc.formula = formulas.get((0, exports.compensationKey)(row.siteId.toString(), (0, exports.normalizeCompensationRole)(row.role)));
            doc.lockedPeriods = locked.get(String(row._id)) || [];
            return doc;
        });
    }
    /**
     * Create every missing rate tier for EVERY active site, copied from that
     * site's current guard rate. Never overwrites an existing tier, and is safe to
     * run again (it only fills gaps). Returns what it created and what it skipped.
     */
    static async seedTiers(userId) {
        return (0, payrollTransaction_1.payrollTransaction)(async () => {
            const sites = await Site_1.Site.find({ status: 'ACTIVE' }).select('siteName siteCode').sort({ siteName: 1 });
            const created = [];
            const skipped = [];
            const missingTemplate = [];
            for (const site of sites) {
                const sid = String(site._id);
                const currents = await GuardSiteCompensation_1.GuardSiteCompensation.find({ siteId: sid, isCurrent: true });
                const byTier = new Map();
                for (const row of currents)
                    byTier.set((0, exports.normalizeCompensationRole)(row.role), row);
                // The guard rate is the template: an old GUARD row counts as GUARD_MALE.
                const template = byTier.get('GUARD_MALE') || byTier.get('GUARD_FEMALE');
                if (!template) {
                    missingTemplate.push({ siteId: sid, siteName: site.siteName });
                    continue;
                }
                for (const tier of GuardSiteCompensation_1.COMPENSATION_ROLES) {
                    if (byTier.has(tier)) {
                        skipped.push({ siteId: sid, siteName: site.siteName, tier });
                        continue;
                    }
                    const doc = await GuardSiteCompensation_1.GuardSiteCompensation.create({
                        siteId: site._id,
                        role: tier,
                        compensationAmount: template.compensationAmount,
                        rateMode: (0, exports.normalizeRateMode)(template.rateMode),
                        rates: template.rates ?? null,
                        transportMode: (0, exports.normalizeTransportMode)(template.transportMode),
                        transportFixedAmount: template.transportFixedAmount ?? null,
                        formula: template.formula ?? undefined,
                        effectiveFrom: template.effectiveFrom,
                        effectiveTo: null,
                        isCurrent: true,
                        notes: 'Initial tier rate — copied from guard rate',
                        createdBy: userId,
                        updatedBy: userId,
                    });
                    created.push({ siteId: sid, siteName: site.siteName, tier, amount: doc.compensationAmount });
                }
            }
            return { sites: sites.length, created, skipped, missingTemplate };
        });
    }
    /**
     * Record a new compensation amount for a site's POST. The previous current
     * row of that same tier is closed the day before the new row starts — history
     * is never overwritten, and the other tier is untouched.
     */
    static async create(input) {
        // Two saves of one tier can overlap (double click, two tabs, a retry). The
        // loser hits the one-current-row index, and a duplicate key ABORTS the
        // transaction it happens in: the retry must run in a NEW transaction, or it
        // fails with "Transaction with { txnNumber: N } has been aborted".
        for (let attempt = 1; attempt <= 2; attempt++) {
            try {
                return await (0, payrollTransaction_1.payrollTransaction)(async () => {
                    await Site_1.Site.updateOne({ _id: input.siteId }, { $inc: { __v: 1 } });
                    return this.createTransactional(input);
                });
            }
            catch (error) {
                if (error?.code !== 11000)
                    throw error;
                if (attempt === 2) {
                    throw ApiError_1.ApiError.conflict(`${(0, exports.tierLabel)((0, exports.normalizeCompensationRole)(input.role))} was saved by another request at the same moment. Refresh the page and review the rate before you save again.`);
                }
            }
        }
        throw ApiError_1.ApiError.conflict('The rate could not be saved. Refresh the page and try again.');
    }
    static async createTransactional(input) {
        if (!input.siteId)
            throw ApiError_1.ApiError.badRequest('siteId is required');
        if (!input.effectiveFrom)
            throw ApiError_1.ApiError.badRequest('effectiveFrom is required');
        const effectiveFrom = new Date(input.effectiveFrom);
        if (isNaN(effectiveFrom.getTime()))
            throw ApiError_1.ApiError.badRequest('effectiveFrom is not a valid date');
        const role = (0, exports.normalizeCompensationRole)(input.role);
        const rateMode = (0, exports.normalizeRateMode)(input.rateMode);
        const rates = rateMode === 'MANUAL' ? normalizeDirectRates(input.rates) : null;
        const transport = resolveTransport(input.transportMode, input.transportFixedAmount, GuardSiteCompensation_1.DEFAULT_TRANSPORT_MODE, null);
        const site = await Site_1.Site.findById(input.siteId);
        if (!site)
            throw ApiError_1.ApiError.notFound('Site not found');
        // The male tier also owns the legacy 'GUARD' rows written before the tiers existed.
        const tierRoles = storedTierRoles(role);
        const current = await GuardSiteCompensation_1.GuardSiteCompensation.findOne({
            siteId: input.siteId,
            role: { $in: tierRoles },
            isCurrent: true,
        }).sort({ effectiveFrom: -1 });
        // The monthly figure: the entered amount (FORMULA), or the monthly value of
        // the entered prices (MANUAL) so every snapshot still carries one number.
        const amount = rates
            ? await this.monthlyValueForRates(rates, input.formula !== undefined ? input.formula : (current?.formula ?? null))
            : requireAmount(input.compensationAmount);
        // Self-heal on every write: a site may hold exactly ONE current rate per
        // role. If stray legacy/raced rows are also flagged current for this tier,
        // retire them so the unique index and lookups stay unambiguous. History rows
        // are never deleted; the row we go on to amend/create remains the rate in force.
        const strayQuery = current
            ? { siteId: input.siteId, role: { $in: tierRoles }, isCurrent: true, _id: { $ne: current._id } }
            : { siteId: input.siteId, role: { $in: tierRoles }, isCurrent: true };
        const strays = await GuardSiteCompensation_1.GuardSiteCompensation.updateMany(strayQuery, { $set: { isCurrent: false } });
        if (strays.modifiedCount > 0) {
            console.warn(`[siteCompensation] Retired ${strays.modifiedCount} duplicate current ${(0, exports.tierLabel)(role)} row(s) for site ${input.siteId} before recording a new rate`);
        }
        // Same-day correction: the current row starts on this same date, so the
        // "later compensation" rule does not apply — amend the current row itself
        // and keep an audit trail, instead of erroring on every repeated edit.
        if (current && ymd(current.effectiveFrom) === ymd(effectiveFrom)) {
            const currentMode = (0, exports.normalizeRateMode)(current.rateMode);
            const currentTransportMode = (0, exports.normalizeTransportMode)(current.transportMode);
            const currentTransportAmount = currentTransportMode === 'FIXED' ? (current.transportFixedAmount ?? null) : null;
            const unchanged = current.compensationAmount === amount &&
                currentMode === rateMode &&
                ratesKey(current.rates) === ratesKey(rates) &&
                currentTransportMode === transport.transportMode &&
                currentTransportAmount === transport.transportFixedAmount &&
                !hasFormulaDelta(current.formula, input.formula);
            if (unchanged)
                return current; // No effective change — idempotent retry.
            current.changeHistory.push({
                previousAmount: current.compensationAmount,
                newAmount: amount,
                previousFormula: current.formula || null,
                newFormula: input.formula !== undefined ? (input.formula || null) : (current.formula || null),
                previousRates: current.rates || null,
                newRates: rates || null,
                previousRateMode: currentMode,
                newRateMode: rateMode,
                previousTransportMode: currentTransportMode,
                newTransportMode: transport.transportMode,
                previousTransportFixedAmount: currentTransportAmount,
                newTransportFixedAmount: transport.transportFixedAmount,
                reason: input.reason || input.notes,
                changedBy: input.userId,
                changedAt: new Date(),
            });
            current.compensationAmount = amount;
            current.rateMode = rateMode;
            current.rates = rates;
            current.transportMode = transport.transportMode;
            current.transportFixedAmount = transport.transportFixedAmount;
            if (input.formula !== undefined)
                current.formula = Object.keys(normalizeFormula(input.formula)).length ? normalizeFormula(input.formula) : null;
            if (input.notes !== undefined)
                current.notes = input.notes;
            current.updatedBy = input.userId;
            await current.save();
            return current;
        }
        if (current && current.effectiveFrom.getTime() >= effectiveFrom.getTime()) {
            throw ApiError_1.ApiError.badRequest(`A later ${(0, exports.tierLabel)(role)} is already current from ${ymd(current.effectiveFrom)} — add a new row after its effective date, or edit that row to correct it`);
        }
        if (current) {
            current.effectiveTo = new Date(effectiveFrom.getTime() - DAY_MS);
            current.isCurrent = false;
            current.updatedBy = input.userId;
            await current.save();
        }
        // Only the supplied per-row values are stored; missing ones stay undefined
        // and resolve to the global config at calculation time.
        const formula = input.formula ? normalizeFormula(input.formula) : undefined;
        return GuardSiteCompensation_1.GuardSiteCompensation.create({
            siteId: input.siteId,
            role,
            compensationAmount: amount,
            rateMode,
            rates: rates,
            transportMode: transport.transportMode,
            transportFixedAmount: transport.transportFixedAmount,
            effectiveFrom,
            effectiveTo: null,
            isCurrent: true,
            ...(formula ? { formula } : {}),
            notes: input.notes,
            createdBy: input.userId,
            updatedBy: input.userId,
        });
    }
    /**
     * Correct an existing compensation row IN PLACE.
     *
     * This is the only way to fix a wrongly saved amount, effective date, note or
     * formula: adding another row would leave the wrong rate alive in history.
     * siteId and role are immutable (a wrong post is a new row for the other tier),
     * and the correction is refused only for months whose payroll already left the
     * editable states — that money is part of a submitted cycle.
     */
    static async update(id, input) {
        return (0, payrollTransaction_1.payrollTransaction)(async () => this.updateTransactional(id, input));
    }
    static async updateTransactional(id, input) {
        const row = await GuardSiteCompensation_1.GuardSiteCompensation.findById(id);
        if (!row)
            throw ApiError_1.ApiError.notFound('Compensation row not found');
        const role = (0, exports.normalizeCompensationRole)(row.role);
        const currentMode = (0, exports.normalizeRateMode)(row.rateMode);
        // ── Rate mode + entered prices ──
        // Fields the caller did not send keep their stored value; switching to
        // FORMULA clears the entered prices so no stale rate is left behind.
        const rateMode = input.rateMode !== undefined ? (0, exports.normalizeRateMode)(input.rateMode) : currentMode;
        const rates = rateMode === 'MANUAL'
            ? input.rates !== undefined
                ? normalizeDirectRates(input.rates)
                : normalizeDirectRates(row.rates)
            : null;
        // ── Transport choice ──
        const currentTransportMode = (0, exports.normalizeTransportMode)(row.transportMode);
        const currentTransportAmount = currentTransportMode === 'FIXED' ? (row.transportFixedAmount ?? null) : null;
        const transport = resolveTransport(input.transportMode !== undefined ? input.transportMode : currentTransportMode, input.transportFixedAmount !== undefined ? input.transportFixedAmount : currentTransportAmount, currentTransportMode, currentTransportAmount);
        // ── Only the supplied fields change; validate what is there ──
        let amount = row.compensationAmount;
        let newFrom = row.effectiveFrom;
        if (input.effectiveFrom) {
            const parsed = new Date(input.effectiveFrom);
            if (isNaN(parsed.getTime()))
                throw ApiError_1.ApiError.badRequest('effectiveFrom is not a valid date');
            newFrom = parsed;
        }
        const dateChanged = ymd(newFrom) !== ymd(row.effectiveFrom);
        const notes = input.notes !== undefined ? input.notes : row.notes;
        const normalizedIncoming = input.formula === undefined ? null : normalizeFormula(input.formula);
        const nextFormula = input.formula === undefined
            ? (row.formula ?? null)
            : normalizedIncoming && Object.keys(normalizedIncoming).length
                ? normalizedIncoming
                : null;
        const formulaChanged = input.formula !== undefined && formulaKey(nextFormula) !== formulaKey(row.formula);
        // MANUAL rows always take their monthly figure from the entered prices (and
        // the divisors in force) so the two can never disagree.
        if (rateMode === 'MANUAL') {
            amount = await this.monthlyValueForRates(rates, nextFormula);
        }
        else if (input.compensationAmount !== undefined) {
            amount = requireAmount(input.compensationAmount);
        }
        const rateModeChanged = rateMode !== currentMode;
        const ratesChanged = rateMode === 'MANUAL' && ratesKey(rates) !== ratesKey(row.rates);
        const transportChanged = transport.transportMode !== currentTransportMode ||
            transport.transportFixedAmount !== currentTransportAmount;
        // ── Neighbours in this tier: a corrected date must stay between them ──
        const tier = await GuardSiteCompensation_1.GuardSiteCompensation.find({ siteId: row.siteId, role: { $in: storedTierRoles(role) } }).sort({ effectiveFrom: 1, createdAt: 1 });
        const position = tier.findIndex((r) => String(r._id) === String(row._id));
        const previous = position > 0 ? tier[position - 1] : null;
        const next = position >= 0 ? tier[position + 1] ?? null : null;
        if (dateChanged) {
            if (previous && newFrom.getTime() <= previous.effectiveFrom.getTime()) {
                throw ApiError_1.ApiError.badRequest(`The effective date must be later than ${ymd(previous.effectiveFrom)} — the previous ${(0, exports.tierLabel)(role)} starts then`);
            }
            if (next && newFrom.getTime() >= next.effectiveFrom.getTime()) {
                throw ApiError_1.ApiError.badRequest(`The effective date must be earlier than ${ymd(next.effectiveFrom)} — the next ${(0, exports.tierLabel)(role)} starts then`);
            }
        }
        const newTo = !dateChanged
            ? (row.effectiveTo ?? null)
            : row.isCurrent
                ? null
                : next
                    ? new Date(next.effectiveFrom.getTime() - DAY_MS)
                    : (row.effectiveTo ?? null);
        // ── Payroll lock: months already carried by a submitted run are frozen ──
        const months = new Set([
            ...monthKeysBetween(row.effectiveFrom, row.effectiveTo ?? new Date()),
            ...monthKeysBetween(newFrom, newTo ?? new Date()),
        ]);
        const frozen = await this.lockedMonths(siteIdString(row.siteId), role, months);
        if (frozen.length)
            throw ApiError_1.ApiError.badRequest(lockedPeriodMessage((0, exports.tierLabel)(role), frozen));
        // ── Idempotent: an untouched form (or a retry) changes nothing ──
        if (!dateChanged &&
            amount === row.compensationAmount &&
            notes === row.notes &&
            !formulaChanged &&
            !rateModeChanged &&
            !ratesChanged &&
            !transportChanged)
            return row;
        row.changeHistory.push({
            previousAmount: row.compensationAmount,
            newAmount: amount,
            previousFormula: row.formula || null,
            newFormula: nextFormula || null,
            previousRates: row.rates || null,
            newRates: rates || null,
            previousRateMode: currentMode,
            newRateMode: rateMode,
            previousTransportMode: currentTransportMode,
            newTransportMode: transport.transportMode,
            previousTransportFixedAmount: currentTransportAmount,
            newTransportFixedAmount: transport.transportFixedAmount,
            previousEffectiveFrom: row.effectiveFrom,
            newEffectiveFrom: newFrom,
            reason: input.reason || input.notes,
            changedBy: input.userId,
            changedAt: new Date(),
        });
        row.compensationAmount = amount;
        row.rateMode = rateMode;
        row.rates = rates;
        row.transportMode = transport.transportMode;
        row.transportFixedAmount = transport.transportFixedAmount;
        row.effectiveFrom = newFrom;
        row.effectiveTo = newTo;
        if (input.formula !== undefined)
            row.formula = nextFormula;
        row.notes = notes;
        row.updatedBy = input.userId;
        await row.save();
        if (dateChanged && previous) {
            previous.effectiveTo = new Date(newFrom.getTime() - DAY_MS);
            previous.updatedBy = input.userId;
            await previous.save();
        }
        await Site_1.Site.updateOne({ _id: row.siteId }, { $inc: { __v: 1 } });
        return row;
    }
    /** Map<rowId, YYYY-MM[]> of months whose payroll for that row's site + tier can no longer be recalculated. */
    static async lockedPeriodsFor(rows) {
        const out = new Map();
        if (!rows.length)
            return out;
        const lockedRunKeys = await this.lockedRunPeriodKeys();
        if (!lockedRunKeys.size)
            return out;
        const siteIds = [...new Set(rows.map((r) => siteIdString(r.siteId)))];
        const used = await this.periodsUsedByPayroll(siteIds, [...lockedRunKeys]);
        if (!used.size)
            return out;
        for (const row of rows) {
            const role = (0, exports.normalizeCompensationRole)(row.role);
            const siteId = siteIdString(row.siteId);
            const keys = monthKeysBetween(row.effectiveFrom, row.effectiveTo ?? new Date())
                .filter((k) => used.has(`${siteId}:${role}:${k}`));
            if (keys.length)
                out.set(String(row._id), keys);
        }
        return out;
    }
    /** Months in `months` where a payroll record for this site + tier sits in a non-editable run. */
    static async lockedMonths(siteId, role, months) {
        if (!months.size)
            return [];
        const lockedRunKeys = await this.lockedRunPeriodKeys();
        const keys = [...months].filter((k) => lockedRunKeys.has(k));
        if (!keys.length)
            return [];
        const used = await this.periodsUsedByPayroll([siteId], keys);
        return keys.filter((k) => used.has(`${siteId}:${role}:${k}`)).sort();
    }
    /** `siteId:role:periodKey` pairs proven by a payroll record inside the given payroll months. */
    static async periodsUsedByPayroll(siteIds, periodKeys) {
        const used = new Set();
        if (!siteIds.length || !periodKeys.length)
            return used;
        const records = await GuardPayrollRecord_1.GuardPayrollRecord.find({
            periodKey: { $in: periodKeys },
            $or: [{ 'primarySite.siteId': { $in: siteIds } }, { 'additionalSites.siteId': { $in: siteIds } }],
        })
            .select('periodKey primarySite.siteId primarySite.role additionalSites.siteId additionalSites.role')
            .lean();
        for (const rec of records) {
            const pairs = [
                { siteId: rec.primarySite?.siteId, role: rec.primarySite?.role },
                ...(rec.additionalSites || []).map((s) => ({ siteId: s.siteId, role: s.role })),
            ];
            for (const pair of pairs) {
                const sid = pair.siteId?._id ? String(pair.siteId._id) : pair.siteId ? String(pair.siteId) : '';
                if (!sid)
                    continue;
                used.add(`${sid}:${(0, exports.normalizeCompensationRole)(pair.role)}:${rec.periodKey}`);
            }
        }
        return used;
    }
    /** Period keys of payroll runs that can no longer be recalculated. */
    static async lockedRunPeriodKeys() {
        const runs = await GuardPayrollRun_1.GuardPayrollRun.find({ status: { $nin: EDITABLE_RUN_STATUSES } })
            .select('periodKey')
            .lean();
        return new Set(runs.map((r) => r.periodKey));
    }
    /**
     * Delete a compensation row. Only allowed when it is NOT the current row of
     * its tier and no payroll record was calculated with it.
     */
    static async remove(id) {
        const row = await GuardSiteCompensation_1.GuardSiteCompensation.findById(id);
        if (!row)
            throw ApiError_1.ApiError.notFound('Compensation row not found');
        if (row.isCurrent) {
            throw ApiError_1.ApiError.badRequest('The current compensation cannot be deleted — record a new amount instead');
        }
        const used = await GuardPayrollRecord_1.GuardPayrollRecord.exists({
            $or: [{ 'primarySite.siteId': row.siteId }, { 'additionalSites.siteId': row.siteId }],
            periodKey: { $gte: ymKey(row.effectiveFrom) },
        });
        if (used)
            throw ApiError_1.ApiError.badRequest('This compensation was already used by a payroll run and cannot be deleted');
        await row.deleteOne();
        return row;
    }
    /**
     * The compensation in force for ONE (site, role) across a payroll month.
     * Throws when missing or when rows overlap (bad configuration).
     */
    static async resolveForPeriod(siteId, role, periodStart, periodEnd) {
        const normalizedRole = (0, exports.normalizeCompensationRole)(role);
        const rows = await GuardSiteCompensation_1.GuardSiteCompensation.find({
            siteId,
            role: { $in: storedTierRoles(normalizedRole) },
            effectiveFrom: { $lte: periodEnd },
            $or: [{ effectiveTo: null }, { effectiveTo: { $gte: periodStart } }],
        }).sort({ effectiveFrom: -1 });
        if (rows.length === 0) {
            throw ApiError_1.ApiError.badRequest(`No ${(0, exports.tierLabel)(normalizedRole)} is configured for this site in the payroll period`);
        }
        if (rows.length > 1) {
            throw ApiError_1.ApiError.badRequest('Overlapping site compensation rows are configured for this period — fix the site compensation history');
        }
        return rows[0];
    }
    /** Roles are resolved from the guard's assignment; legacy rows resolve to GUARD. */
    static rowRole(row) {
        return (0, exports.normalizeCompensationRole)(row.role);
    }
    /**
     * Batch lookup of compensations for multiple sites in a payroll window.
     * Returns Map<"siteId:role", IGuardSiteCompensation>.
     */
    static async getForSites(siteIds, periodStart, periodEnd) {
        const end = periodEnd || new Date(periodStart.getFullYear(), periodStart.getMonth() + 1, 0, 23, 59, 59, 999);
        const rows = await GuardSiteCompensation_1.GuardSiteCompensation.find({
            siteId: { $in: siteIds },
            effectiveFrom: { $lte: end },
            $or: [{ effectiveTo: null }, { effectiveTo: { $gte: periodStart } }],
        }).sort({ effectiveFrom: -1 });
        const result = new Map();
        for (const row of rows) {
            const role = this.rowRole(row);
            const key = (0, exports.compensationKey)(row.siteId.toString(), role);
            const existing = result.get(key);
            if (existing) {
                // One tier can be stored under two names when old 'GUARD' rows were never
                // replaced. Rows arrive newest first, so keep the newer one and ignore the
                // legacy alias instead of stopping the whole payroll.
                const isLegacy = (value) => String(value) === GuardSiteCompensation_1.LEGACY_GUARD_ROLE;
                if (isLegacy(row.role) || isLegacy(existing.role))
                    continue;
                throw ApiError_1.ApiError.badRequest(`Site ${row.siteId} has multiple ${(0, exports.tierLabel)(role)} rows in this payroll month. Resolve overlapping history or use segmented payroll for a mid-month rate change; no rate was selected arbitrarily.`);
            }
            result.set(key, row);
        }
        return result;
    }
}
exports.SiteCompensationService = SiteCompensationService;
function ymd(d) {
    // Effective dates arrive as UTC date-only strings; compare in UTC so a
    // non-UTC server timezone cannot shift the same-day check by a day.
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
}
/** True when the new formula changes any value that the row currently overrides. */
function hasFormulaDelta(currentFormula, next) {
    if (next === undefined)
        return false;
    if (!next)
        return !!currentFormula; // clearing values → change
    return ['transportMultiplier', 'transportPercent', 'standardMonthlyHours', 'sundayStructuralHours', 'basicHourlyDivisor'].some((k) => next[k] !== undefined && next[k] !== currentFormula?.[k]);
}
/** Keep only finite, in-bounds values supplied for the per-row formula. */
function normalizeFormula(f) {
    if (!f)
        return {};
    const out = {};
    const bounds = [
        ['transportMultiplier', 0, 10],
        ['transportPercent', 0, 100],
        ['standardMonthlyHours', 1, 744],
        ['sundayStructuralHours', 0, 200],
        ['basicHourlyDivisor', 1, 744],
    ];
    for (const [key, min, max] of bounds) {
        const raw = f[key];
        if (raw === undefined || raw === null || raw === '')
            continue;
        const value = Number(raw);
        if (!Number.isFinite(value))
            throw ApiError_1.ApiError.badRequest(`Formula ${key} must be a number`);
        if (value < min || value > max)
            throw ApiError_1.ApiError.badRequest(`Formula ${key} must be between ${min} and ${max}`);
        out[key] = value;
    }
    return out;
}
/** Comparable form of the entered prices. */
function ratesKey(r) {
    return JSON.stringify({
        basicHourlyRate: r?.basicHourlyRate ?? null,
        otRate: r?.otRate ?? null,
        transportAmount: r?.transportAmount ?? null,
    });
}
/** A FORMULA row still needs the agreed amount that everything derives from. */
function requireAmount(amount) {
    if (typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0) {
        throw ApiError_1.ApiError.badRequest('compensationAmount must be greater than 0');
    }
    return round2(amount);
}
function ymKey(d) {
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}
/**
 * Months (YYYY-MM) a row covers, capped at the current month — no payroll exists
 * in the future, and an open-ended row would otherwise span indefinitely.
 */
function monthKeysBetween(start, end) {
    const today = new Date();
    const cap = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth(), 1));
    const first = new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1));
    let last = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), 1));
    if (last.getTime() > cap.getTime())
        last = cap;
    if (last.getTime() < first.getTime())
        return [];
    const keys = [];
    for (let cursor = first; cursor.getTime() <= last.getTime() && keys.length < 600; cursor = new Date(Date.UTC(cursor.getUTCFullYear(), cursor.getUTCMonth() + 1, 1))) {
        keys.push(ymKey(cursor));
    }
    return keys;
}
/** Comparable form of a per-row formula (absent values are absent, not defaulted). */
function formulaKey(f) {
    return JSON.stringify({
        transportMultiplier: f?.transportMultiplier ?? null,
        transportPercent: f?.transportPercent ?? null,
        standardMonthlyHours: f?.standardMonthlyHours ?? null,
        sundayStructuralHours: f?.sundayStructuralHours ?? null,
        basicHourlyDivisor: f?.basicHourlyDivisor ?? null,
    });
}
/** Id of a site reference, whether it is a raw ObjectId or a populated site doc. */
function siteIdString(siteId) {
    if (!siteId)
        return '';
    if (siteId._id)
        return String(siteId._id);
    return String(siteId);
}
function monthName(periodKey) {
    const [year, month] = periodKey.split('-').map(Number);
    return new Date(Date.UTC(year, month - 1, 1)).toLocaleDateString('en-US', {
        month: 'long',
        year: 'numeric',
        timeZone: 'UTC',
    });
}
function nextMonthStart(periodKey) {
    const [year, month] = periodKey.split('-').map(Number);
    return month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, '0')}-01`;
}
/** Explains exactly which payroll freezes the rate and what the user can do instead. */
function lockedPeriodMessage(label, months) {
    const names = months.map(monthName).join(', ');
    const lastMonth = months[months.length - 1];
    return `${names} payroll was already submitted with this ${label}, so it cannot be edited. Record a new rate from ${nextMonthStart(lastMonth)} instead.`;
}
//# sourceMappingURL=siteCompensation.service.js.map