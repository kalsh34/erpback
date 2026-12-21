"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.assignmentDay = void 0;
exports.intersectsPeriod = intersectsPeriod;
exports.primaryOverlaps = primaryOverlaps;
exports.resolveMonthlyPrimary = resolveMonthlyPrimary;
/** Assignment dates are inclusive UTC calendar dates; isCurrent is not historical evidence. */
const assignmentDay = (date) => date.toISOString().slice(0, 10);
exports.assignmentDay = assignmentDay;
const siteIdOf = (row) => {
    const site = row?.siteId;
    if (!site)
        return '';
    return String(site._id ?? site);
};
const roleOf = (row) => row.role === 'SUPERVISOR' ? 'SUPERVISOR' : 'GUARD';
function intersectsPeriod(row, start, end) {
    return (0, exports.assignmentDay)(row.effectiveFrom) <= (0, exports.assignmentDay)(end) &&
        (!row.effectiveTo || (0, exports.assignmentDay)(row.effectiveTo) >= (0, exports.assignmentDay)(start));
}
function primaryOverlaps(rows) {
    const primary = rows.filter((r) => r.isPrimary);
    const pairs = [];
    for (let i = 0; i < primary.length; i++) {
        for (let j = i + 1; j < primary.length; j++) {
            if (intersectsPeriod(primary[i], primary[j].effectiveFrom, primary[j].effectiveTo || new Date('9999-12-31'))) {
                pairs.push([String(primary[i]._id), String(primary[j]._id)]);
            }
        }
    }
    return pairs;
}
/** Monthly site aggregates cannot apportion a mid-period primary role change safely. */
function resolveMonthlyPrimary(rows, start, end) {
    const primary = rows.filter((r) => r.isPrimary && intersectsPeriod(r, start, end));
    if (!primary.length)
        return { code: 'NO_PRIMARY_SITE', message: 'No primary site for this period. Set one primary site with an effective date on or before the first day of the month.' };
    const overlaps = primaryOverlaps(primary);
    if (overlaps.length)
        return {
            code: 'MULTIPLE_PRIMARY_SITES',
            message: `Primary assignments overlap: ${overlaps.map((pair) => pair.join(' / ')).join('; ')}. Correct their effective dates or roles; payroll is blocked.`,
        };
    if (primary.length > 1) {
        // Same site, different post: the guard was promoted/demoted mid-month. The
        // rate tier changes with the role, and monthly totals cannot split the
        // month safely — say so instead of reporting a site change.
        const firstSite = siteIdOf(primary[0]);
        const sameSite = firstSite !== '' && primary.every((r) => siteIdOf(r) === firstSite);
        const roles = new Set(primary.map(roleOf));
        if (sameSite && roles.size > 1)
            return {
                code: 'ROLE_CHANGE_IN_MONTH',
                message: 'The guard\'s role at this site changes within the month, so two rate tiers apply. Start the new role on the 1st (or correct the effective dates) — monthly totals cannot split a mid-month role change.',
            };
        return { code: 'PRIMARY_SITE_CHANGE', message: 'The primary site changes within this month. Monthly totals cannot allocate primary earnings safely; dated/segmented payroll support is required.' };
    }
    return { assignment: primary[0] };
}
//# sourceMappingURL=assignmentTimeline.js.map