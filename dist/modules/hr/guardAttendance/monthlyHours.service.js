"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.GuardMonthlyHoursService = void 0;
const mongoose_1 = __importDefault(require("mongoose"));
const GuardMonthlyHours_1 = require("../../../models/GuardMonthlyHours");
const PrimarySiteAssignment_1 = require("../../../models/PrimarySiteAssignment");
const Employee_1 = require("../../../models/Employee");
const Site_1 = require("../../../models/Site");
const GuardAttendanceRecord_1 = require("../../../models/GuardAttendanceRecord");
const types_1 = require("../../../types");
const ApiError_1 = require("../../../common/ApiError");
const AuditService_1 = require("../../../core/audit/AuditService");
const guardPayrollLock_service_1 = require("../../guardPayroll/guardPayrollLock.service");
const monthlyHours_helpers_1 = require("./monthlyHours.helpers");
const MAX_MONTHLY_HOURS = 744; // sanity cap (longest month = 31 × 24h)
const ymKey = (year, month) => {
    if (!Number.isInteger(year) || year < 2000 || year > 2100 || !Number.isInteger(month) || month < 1 || month > 12) {
        throw ApiError_1.ApiError.badRequest('Select a valid payroll year (2000–2100) and month (1–12).');
    }
    return `${year}-${String(month).padStart(2, '0')}`;
};
/**
 * MONTHLY TOTAL HOURS — the second attendance input mode.
 *
 * The site officer enters ONE total per guard + site + month and classifies it
 * into three sections:
 *   • normal hours  — paid at the site's basic hourly rate (primary site only)
 *   • Sunday hours  — Sunday / rest-day work, paid at the OT rate
 *   • OT hours      — extra overtime, paid at the OT rate
 *
 * A guard who is NOT primary at a site only enters OT hours there: their normal
 * hours belong to the sheet of the site they are primary at.
 *
 * A monthly sheet overrides daily records for that guard + site only.
 * Other sites retain their own daily fallback, without double-counting.
 */
class GuardMonthlyHoursService {
    static assertBucket(bucket) {
        for (const key of ['normalHours', 'sundayHours', 'otHours']) {
            const v = bucket[key];
            if (typeof v !== 'number' || !Number.isFinite(v)) {
                throw ApiError_1.ApiError.badRequest(`${key} must be a number`);
            }
            if (v < 0)
                throw ApiError_1.ApiError.badRequest(`${key} cannot be negative`);
            if ((0, monthlyHours_helpers_1.round2)(v) !== v)
                throw ApiError_1.ApiError.badRequest(`${key} supports at most 2 decimal places`);
            if (v > MAX_MONTHLY_HOURS)
                throw ApiError_1.ApiError.badRequest(`${key} cannot exceed ${MAX_MONTHLY_HOURS}h per month`);
        }
        if (bucket.normalHours + bucket.sundayHours + bucket.otHours > MAX_MONTHLY_HOURS) {
            throw ApiError_1.ApiError.badRequest(`Combined monthly hours cannot exceed ${MAX_MONTHLY_HOURS}h`);
        }
        if (bucket.normalHours + bucket.sundayHours + bucket.otHours <= 0) {
            throw ApiError_1.ApiError.badRequest('Enter hours in at least one section (normal, Sunday or OT)');
        }
    }
    /** Guard, site and assignment checks shared by every write. */
    static async assertGuardSite(guardId, siteId, year, month) {
        const guard = await Employee_1.Employee.findById(guardId);
        if (!guard)
            throw ApiError_1.ApiError.notFound('Guard not found in HR');
        if (guard.category !== types_1.EmployeeCategory.GUARD)
            throw ApiError_1.ApiError.badRequest('Employee is not a guard');
        const site = await Site_1.Site.findById(siteId);
        if (!site)
            throw ApiError_1.ApiError.notFound('Site not found');
        const start = new Date(Date.UTC(year, month - 1, 1));
        const end = new Date(Date.UTC(year, month, 0, 23, 59, 59, 999));
        const assignment = await PrimarySiteAssignment_1.PrimarySiteAssignment.findOne({ guardId, siteId,
            effectiveFrom: { $lte: end }, $or: [{ effectiveTo: null }, { effectiveTo: { $gte: start } }] });
        if (!assignment)
            throw ApiError_1.ApiError.badRequest('No site assignment is effective in the selected month. Correct the historical assignment dates.');
        return { guard, site, assignment };
    }
    /**
     * Upsert the monthly sheet for one guard + site + month.
     * Previous values are kept in changeHistory (never overwritten silently).
     */
    static async saveMonthly(params, auditCtx) {
        if (!Array.isArray(params.entries) || params.entries.length === 0) {
            throw ApiError_1.ApiError.badRequest('No entries supplied');
        }
        const periodKey = ymKey(params.year, params.month);
        // Payroll lock: a submitted/approved run freezes the month's attendance.
        await guardPayrollLock_service_1.GuardPayrollLockService.assertGuardAttendanceEditable(periodKey, 'save the monthly hours sheet');
        const saved = [];
        const failed = [];
        for (const entry of params.entries) {
            try {
                if (!entry.guardId || !entry.siteId)
                    throw ApiError_1.ApiError.badRequest('guardId and siteId are required');
                this.assertBucket(entry);
                const { assignment } = await this.assertGuardSite(entry.guardId, entry.siteId, params.year, params.month);
                const next = {
                    normalHours: (0, monthlyHours_helpers_1.round2)(entry.normalHours),
                    sundayHours: (0, monthlyHours_helpers_1.round2)(entry.sundayHours),
                    otHours: (0, monthlyHours_helpers_1.round2)(entry.otHours),
                };
                // A guard who is not primary at this site only works extra OT here; their
                // normal hours are entered on their primary site's sheet.
                if (!assignment.isPrimary && next.normalHours > 0) {
                    throw ApiError_1.ApiError.badRequest('This guard is not primary at this site — enter Sunday/OT hours only. Normal hours belong to the sheet of their primary site.');
                }
                const existing = await GuardMonthlyHours_1.GuardMonthlyHours.findOne({
                    guardId: entry.guardId,
                    siteId: entry.siteId,
                    periodKey,
                });
                if (existing) {
                    const previous = {
                        normalHours: existing.normalHours,
                        sundayHours: existing.sundayHours,
                        otHours: existing.otHours || 0,
                    };
                    const changed = previous.normalHours !== next.normalHours ||
                        previous.sundayHours !== next.sundayHours ||
                        previous.otHours !== next.otHours ||
                        (entry.notes ?? existing.notes) !== existing.notes;
                    if (changed) {
                        existing.normalHours = next.normalHours;
                        existing.sundayHours = next.sundayHours;
                        existing.otHours = next.otHours;
                        if (entry.notes !== undefined)
                            existing.notes = entry.notes;
                        existing.updatedBy = params.userId;
                        existing.changeHistory.push({
                            previous,
                            new: next,
                            changedBy: params.userId,
                            changedAt: new Date(),
                        });
                        await existing.save();
                        await AuditService_1.AuditService.log({
                            userId: params.userId,
                            action: 'GUARD_MONTHLY_HOURS_UPDATE',
                            entity: 'GuardMonthlyHours',
                            entityId: existing._id.toString(),
                            oldValues: { ...previous, periodKey },
                            newValues: { ...next, periodKey },
                            ipAddress: auditCtx?.ip,
                            userAgent: auditCtx?.ua,
                        });
                    }
                    saved.push({ guardId: entry.guardId, siteId: entry.siteId, doc: existing, created: false });
                }
                else {
                    const doc = await GuardMonthlyHours_1.GuardMonthlyHours.create({
                        guardId: entry.guardId,
                        siteId: entry.siteId,
                        periodKey,
                        ...next,
                        notes: entry.notes,
                        source: params.source || 'HR_MANUAL',
                        recordedBy: params.userId,
                        updatedBy: params.userId,
                        changeHistory: [{ previous: { normalHours: 0, sundayHours: 0, otHours: 0 }, new: next, changedBy: params.userId, changedAt: new Date() }],
                    });
                    await AuditService_1.AuditService.log({
                        userId: params.userId,
                        action: 'GUARD_MONTHLY_HOURS_SAVE',
                        entity: 'GuardMonthlyHours',
                        entityId: doc._id.toString(),
                        newValues: { ...next, periodKey, guardId: entry.guardId, siteId: entry.siteId },
                        ipAddress: auditCtx?.ip,
                        userAgent: auditCtx?.ua,
                    });
                    saved.push({ guardId: entry.guardId, siteId: entry.siteId, doc, created: true });
                }
            }
            catch (err) {
                failed.push({ guardId: entry.guardId, siteId: entry.siteId, message: err?.message || 'Failed to save' });
            }
        }
        return { saved, failed };
    }
    /** Sum of ACTIVE daily records for the month, grouped by guard+site. */
    static async dailyTotalsForPeriod(periodKey) {
        const records = await GuardAttendanceRecord_1.GuardAttendanceRecord.find({
            periodKey,
            status: types_1.GuardAttendanceStatus.ACTIVE,
        }).populate('siteId', 'siteName siteCode');
        const byGuard = new Map();
        for (const rec of records) {
            const gId = rec.guardId.toString();
            const siteDoc = rec.siteId;
            const sId = (siteDoc && siteDoc._id ? siteDoc._id : siteDoc).toString();
            if (!byGuard.has(gId))
                byGuard.set(gId, new Map());
            const perSite = byGuard.get(gId);
            const bucket = perSite.get(sId) || { siteName: siteDoc?.siteName || 'Site', totalHours: 0, normalHours: 0, sundayHours: 0 };
            bucket.totalHours = (0, monthlyHours_helpers_1.round2)(bucket.totalHours + rec.hoursWorked);
            if (new Date(`${rec.date}T00:00:00.000Z`).getUTCDay() === 0)
                bucket.sundayHours = (0, monthlyHours_helpers_1.round2)(bucket.sundayHours + rec.hoursWorked);
            else
                bucket.normalHours = (0, monthlyHours_helpers_1.round2)(bucket.normalHours + rec.hoursWorked);
            perSite.set(sId, bucket);
        }
        return byGuard;
    }
    /**
     * The monthly worksheet: for every guard assigned to a site, their saved
     * monthly sheet, the daily-record totals for comparison, and warnings when
     * the two inputs disagree.
     */
    static async getMonthlySheet(year, month, siteId) {
        const periodKey = ymKey(year, month);
        const assignmentFilter = {
            effectiveFrom: { $lte: new Date(Date.UTC(year, month, 0, 23, 59, 59, 999)) },
            $or: [{ effectiveTo: null }, { effectiveTo: { $gte: new Date(Date.UTC(year, month - 1, 1)) } }],
        };
        if (siteId)
            assignmentFilter.siteId = siteId;
        const assignments = await PrimarySiteAssignment_1.PrimarySiteAssignment.find(assignmentFilter)
            .populate('siteId', 'siteName siteCode')
            .sort({ isPrimary: -1, effectiveFrom: -1 });
        const guardIds = Array.from(new Set(assignments.map((a) => a.guardId.toString())));
        const [guards, sheets, dailyByGuard] = await Promise.all([
            guardIds.length
                ? Employee_1.Employee.find({ _id: { $in: guardIds } }).sort({ employeeCode: 1 })
                : Promise.resolve([]),
            GuardMonthlyHours_1.GuardMonthlyHours.find({ periodKey }),
            this.dailyTotalsForPeriod(periodKey),
        ]);
        const guardById = new Map(guards.map((g) => [g._id.toString(), g]));
        const sheetByGuardSite = new Map();
        for (const sheet of sheets) {
            sheetByGuardSite.set(`${sheet.guardId.toString()}:${sheet.siteId.toString()}`, sheet);
        }
        const seenAssignments = new Set();
        const rows = assignments
            .filter((assignment) => {
            const key = `${assignment.guardId}:${assignment.siteId?._id || assignment.siteId}`;
            if (seenAssignments.has(key))
                return false;
            seenAssignments.add(key);
            return true;
        })
            .map((assignment) => {
            const gId = assignment.guardId.toString();
            // siteId may be a populated document or a bare ObjectId — handle both.
            const sitePop = assignment.siteId;
            const sId = (sitePop && sitePop._id ? sitePop._id : sitePop).toString();
            const guard = guardById.get(gId);
            if (!guard)
                return null;
            const sheet = sheetByGuardSite.get(`${gId}:${sId}`);
            const daily = dailyByGuard.get(gId)?.get(sId) || null;
            const warnings = [];
            if (sheet && daily) {
                const sheetTotal = (0, monthlyHours_helpers_1.round2)(sheet.normalHours + sheet.sundayHours + sheet.otHours);
                if (Math.abs(sheetTotal - daily.totalHours) > 0.01) {
                    warnings.push(`Monthly total ${sheetTotal}h differs from daily records ${daily.totalHours}h — the monthly sheet is what payroll will use.`);
                }
            }
            else if (sheet && !daily && dailyByGuard.has(gId)) {
                warnings.push('Monthly sheet saved but this guard has daily records at another site.');
            }
            else if (!sheet && daily) {
                warnings.push('Daily records exist but no monthly sheet — payroll will fall back to the daily totals.');
            }
            return {
                assignment: {
                    _id: assignment._id,
                    role: assignment.role,
                    isPrimary: !!assignment.isPrimary,
                    effectiveFrom: assignment.effectiveFrom,
                },
                guard: {
                    _id: guard._id,
                    employeeCode: guard.employeeCode,
                    firstName: guard.firstName,
                    middleName: guard.middleName,
                    lastName: guard.lastName,
                    status: guard.status,
                },
                site: { _id: sId, siteName: sitePop?.siteName || '', siteCode: sitePop?.siteCode || '' },
                sheet: sheet
                    ? {
                        _id: sheet._id.toString(),
                        normalHours: sheet.normalHours,
                        sundayHours: sheet.sundayHours,
                        otHours: sheet.otHours || 0,
                        notes: sheet.notes || '',
                    }
                    : null,
                daily: daily
                    ? { totalHours: daily.totalHours, normalHours: daily.normalHours, sundayHours: daily.sundayHours }
                    : null,
                warnings,
            };
        })
            .filter(Boolean);
        const savedSheets = sheets.length;
        return {
            periodKey,
            rows,
            stats: {
                assignedRows: rows.length,
                savedSheets,
                guardsWithDaily: dailyByGuard.size,
                totalNormal: (0, monthlyHours_helpers_1.round2)(sheets.reduce((s, x) => s + x.normalHours, 0)),
                totalSunday: (0, monthlyHours_helpers_1.round2)(sheets.reduce((s, x) => s + x.sundayHours, 0)),
                totalOt: (0, monthlyHours_helpers_1.round2)(sheets.reduce((s, x) => s + (x.otHours || 0), 0)),
            },
        };
    }
    /**
     * PRINTABLE MONTHLY SHEET — grouped by each guard's PRIMARY site.
     *
     * Mirrors the paper sheet the sites sign:
     *   site → its fixed (primary) workers → normal / Sunday / OT hours there,
     *   then the extra OT hours each worker put in at OTHER sites, by site name.
     *
     * Hours come from the monthly sheet when it exists (the payroll source of
     * truth) and fall back to daily records for guards entered day by day.
     */
    static async getMonthlyReport(year, month, siteId) {
        const periodKey = ymKey(year, month);
        const monthStart = new Date(Date.UTC(year, month - 1, 1));
        const monthEnd = new Date(Date.UTC(year, month, 0, 23, 59, 59, 999));
        const assignments = await PrimarySiteAssignment_1.PrimarySiteAssignment.find({
            effectiveFrom: { $lte: monthEnd },
            $or: [{ effectiveTo: null }, { effectiveTo: { $gte: monthStart } }],
        })
            .populate('siteId', 'siteName siteCode')
            .sort({ isPrimary: -1, effectiveFrom: -1 });
        const siteIdOf = (site) => (site && site._id ? site._id : site).toString();
        // One row per guard + site (older history rows collapse onto the newest).
        const assignmentByGuardSite = new Map();
        const sitesByGuard = new Map();
        const addPair = (gId, sId) => {
            if (!sitesByGuard.has(gId))
                sitesByGuard.set(gId, new Set());
            sitesByGuard.get(gId).add(sId);
        };
        for (const assignment of assignments) {
            const gId = assignment.guardId.toString();
            const sId = siteIdOf(assignment.siteId);
            const key = `${gId}:${sId}`;
            if (assignmentByGuardSite.has(key))
                continue;
            assignmentByGuardSite.set(key, assignment);
            addPair(gId, sId);
        }
        const [sheets, dailyByGuard] = await Promise.all([
            GuardMonthlyHours_1.GuardMonthlyHours.find({ periodKey }),
            this.dailyTotalsForPeriod(periodKey),
        ]);
        const sheetByGuardSite = new Map();
        for (const sheet of sheets) {
            const gId = sheet.guardId.toString();
            const sId = sheet.siteId.toString();
            sheetByGuardSite.set(`${gId}:${sId}`, sheet);
            addPair(gId, sId);
        }
        for (const [gId, perSite] of dailyByGuard) {
            for (const sId of perSite.keys())
                addPair(gId, sId);
        }
        const guardIds = [...sitesByGuard.keys()];
        const [guards, siteDocs] = await Promise.all([
            guardIds.length ? Employee_1.Employee.find({ _id: { $in: guardIds } }).sort({ employeeCode: 1 }) : Promise.resolve([]),
            Site_1.Site.find({ _id: { $in: [...new Set([...sitesByGuard.values()].flatMap((s) => [...s]))] } }).select('siteName siteCode'),
        ]);
        const guardById = new Map(guards.map((g) => [g._id.toString(), g]));
        const siteById = new Map(siteDocs.map((s) => [s._id.toString(), { siteName: s.siteName || '', siteCode: s.siteCode || '' }]));
        /** Hours a guard worked at one site: monthly sheet wins, daily records are the fallback. */
        const hoursAt = (gId, sId) => {
            const sheet = sheetByGuardSite.get(`${gId}:${sId}`);
            if (sheet) {
                return {
                    normalHours: (0, monthlyHours_helpers_1.round2)(sheet.normalHours),
                    sundayHours: (0, monthlyHours_helpers_1.round2)(sheet.sundayHours),
                    otHours: (0, monthlyHours_helpers_1.round2)(sheet.otHours || 0),
                    source: 'MONTHLY',
                };
            }
            const daily = dailyByGuard.get(gId)?.get(sId);
            if (daily) {
                return {
                    normalHours: (0, monthlyHours_helpers_1.round2)(daily.normalHours),
                    sundayHours: (0, monthlyHours_helpers_1.round2)(daily.sundayHours),
                    otHours: 0,
                    source: 'DAILY',
                };
            }
            return null;
        };
        const groups = new Map();
        const groupFor = (sId) => {
            const key = sId || 'UNASSIGNED';
            if (!groups.has(key)) {
                const info = sId ? siteById.get(sId) : null;
                groups.set(key, {
                    siteId: sId,
                    siteName: info?.siteName || 'No primary site',
                    siteCode: info?.siteCode || '',
                    workers: [],
                    totals: { normalHours: 0, sundayHours: 0, otHours: 0, extraOtHours: 0, totalOtHours: 0 },
                });
            }
            return groups.get(key);
        };
        for (const guardId of guardIds) {
            const guard = guardById.get(guardId);
            if (!guard)
                continue;
            const ownSiteIds = [...(sitesByGuard.get(guardId) || [])];
            // assignmentByGuardSite is sorted isPrimary-first, so the first primary wins.
            const primaryAssignment = ownSiteIds
                .map((sId) => assignmentByGuardSite.get(`${guardId}:${sId}`))
                .find((a) => a && a.isPrimary);
            const primarySiteId = primaryAssignment ? siteIdOf(primaryAssignment.siteId) : null;
            const atPrimary = primarySiteId ? hoursAt(guardId, primarySiteId) : null;
            const normalHours = (0, monthlyHours_helpers_1.round2)(atPrimary?.normalHours || 0);
            const sundayHours = (0, monthlyHours_helpers_1.round2)(atPrimary?.sundayHours || 0);
            const otHours = (0, monthlyHours_helpers_1.round2)(atPrimary?.otHours || 0);
            // Extra work at other sites — priced at that site's OT rate, so normal hours
            // entered there (legacy rows) count as OT hours too.
            const extraSites = ownSiteIds
                .filter((sId) => sId !== primarySiteId)
                .map((sId) => {
                const h = hoursAt(guardId, sId);
                if (!h)
                    return null;
                const extraOt = (0, monthlyHours_helpers_1.round2)(h.normalHours + h.sundayHours + h.otHours);
                if (extraOt <= 0)
                    return null;
                return {
                    siteId: sId,
                    siteName: siteById.get(sId)?.siteName || 'Site',
                    otHours: extraOt,
                };
            })
                .filter(Boolean);
            extraSites.sort((a, b) => a.siteName.localeCompare(b.siteName));
            const extraOtHours = (0, monthlyHours_helpers_1.round2)(extraSites.reduce((sum, s) => sum + s.otHours, 0));
            const group = groupFor(primarySiteId);
            group.workers.push({
                guard: {
                    _id: guardId,
                    employeeCode: guard.employeeCode,
                    firstName: guard.firstName,
                    middleName: guard.middleName,
                    lastName: guard.lastName,
                },
                role: primaryAssignment?.role || 'GUARD',
                normalHours,
                sundayHours,
                otHours,
                extraSites,
                extraOtHours,
                totalOtHours: (0, monthlyHours_helpers_1.round2)(sundayHours + otHours + extraOtHours),
            });
            group.totals.normalHours = (0, monthlyHours_helpers_1.round2)(group.totals.normalHours + normalHours);
            group.totals.sundayHours = (0, monthlyHours_helpers_1.round2)(group.totals.sundayHours + sundayHours);
            group.totals.otHours = (0, monthlyHours_helpers_1.round2)(group.totals.otHours + otHours);
            group.totals.extraOtHours = (0, monthlyHours_helpers_1.round2)(group.totals.extraOtHours + extraOtHours);
            group.totals.totalOtHours = (0, monthlyHours_helpers_1.round2)(group.totals.totalOtHours + sundayHours + otHours + extraOtHours);
        }
        const sites = [...groups.values()]
            .filter((g) => !siteId || g.siteId === siteId)
            .map((g) => ({
            ...g,
            workers: [...g.workers].sort((a, b) => String(a.guard.employeeCode || '').localeCompare(String(b.guard.employeeCode || ''))),
        }))
            .sort((a, b) => (a.siteId ? 0 : 1) - (b.siteId ? 0 : 1) || a.siteName.localeCompare(b.siteName));
        return { periodKey, year, month, generatedAt: new Date().toISOString(), sites };
    }
    /**
     * Canonical hours feed for guard payroll: monthly sheets win; daily sums
     * are the fallback. Sunday and OT hours must be priced at the OT rate.
  
     */
    static async getPayrollHours(year, month, guardId) {
        const periodKey = ymKey(year, month);
        const sheetFilter = { periodKey };
        if (guardId)
            sheetFilter.guardId = guardId;
        const sheets = await GuardMonthlyHours_1.GuardMonthlyHours.find(sheetFilter);
        const sitesWithSheets = new Set(sheets.map((s) => `${s.guardId}:${s.siteId}`));
        // DAILY FALLBACK — Sunday hours are classified from the calendar date
        // ($dayOfWeek 1 = Sunday). GuardAttendanceRecord.date is a "YYYY-MM-DD"
        // string; $toDate parses it as UTC midnight, so the weekday is exact.
        // (Fix: the old fallback reported sundayHours: 0 and underpaid Sunday work.)
        const dailyRows = (await GuardAttendanceRecord_1.GuardAttendanceRecord.aggregate([
            {
                $match: {
                    periodKey,
                    status: types_1.GuardAttendanceStatus.ACTIVE,
                    ...(guardId ? { guardId: new mongoose_1.default.Types.ObjectId(guardId) } : {}),
                },
            },
            {
                $group: {
                    _id: { guardId: '$guardId', siteId: '$siteId' },
                    normalHours: {
                        $sum: {
                            $cond: [
                                { $ne: [{ $dayOfWeek: { $toDate: '$date' } }, 1] },
                                '$hoursWorked',
                                0,
                            ],
                        },
                    },
                    sundayHours: {
                        $sum: {
                            $cond: [
                                { $eq: [{ $dayOfWeek: { $toDate: '$date' } }, 1] },
                                '$hoursWorked',
                                0,
                            ],
                        },
                    },
                },
            },
        ])).filter((r) => !sitesWithSheets.has(`${r._id.guardId}:${r._id.siteId}`));
        const siteDocs = await Site_1.Site.find({ _id: { $in: [...sheets.map((s) => s.siteId), ...dailyRows.map((r) => r._id.siteId)] } }).select('siteName siteCode');
        const siteById = new Map(siteDocs.map((s) => [s._id.toString(), s]));
        const byGuard = new Map();
        const pushSite = (gId, site) => {
            if (!byGuard.has(gId)) {
                byGuard.set(gId, {
                    guardId: gId,
                    sites: [],
                    totals: { normalHours: 0, sundayHours: 0, otHours: 0 },
                    source: site.source,
                });
            }
            const entry = byGuard.get(gId);
            entry.sites.push(site);
            entry.totals.normalHours = (0, monthlyHours_helpers_1.round2)(entry.totals.normalHours + site.normalHours);
            entry.totals.sundayHours = (0, monthlyHours_helpers_1.round2)(entry.totals.sundayHours + site.sundayHours);
            entry.totals.otHours = (0, monthlyHours_helpers_1.round2)(entry.totals.otHours + site.otHours);
            if (site.source === 'MONTHLY')
                entry.source = 'MONTHLY';
        };
        for (const sheet of sheets) {
            const sId = sheet.siteId.toString();
            const siteDoc = siteById.get(sId);
            pushSite(sheet.guardId.toString(), {
                siteId: sId,
                siteName: siteDoc?.siteName,
                normalHours: sheet.normalHours,
                sundayHours: sheet.sundayHours,
                otHours: sheet.otHours || 0,
                source: 'MONTHLY',
            });
        }
        for (const row of dailyRows) {
            pushSite(row._id.guardId.toString(), {
                siteId: row._id.siteId.toString(),
                siteName: siteById.get(row._id.siteId.toString())?.siteName,
                normalHours: (0, monthlyHours_helpers_1.round2)(row.normalHours),
                sundayHours: (0, monthlyHours_helpers_1.round2)(row.sundayHours || 0),
                otHours: 0,
                source: 'DAILY',
            });
        }
        return {
            periodKey,
            guards: Array.from(byGuard.values()),
        };
    }
}
exports.GuardMonthlyHoursService = GuardMonthlyHoursService;
//# sourceMappingURL=monthlyHours.service.js.map