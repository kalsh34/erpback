"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SosService = void 0;
const SosAlert_1 = require("../../models/SosAlert");
const GuardShift_1 = require("../../models/GuardShift");
const PrimarySiteAssignment_1 = require("../../models/PrimarySiteAssignment");
const Employee_1 = require("../../models/Employee");
const User_1 = require("../../models/User");
const Site_1 = require("../../models/Site");
const ApiError_1 = require("../../common/ApiError");
const dateUtils_1 = require("../../common/dateUtils");
const audit_service_1 = require("../audit/audit.service");
const notification_service_1 = require("../notifications/notification.service");
const types_1 = require("../../types");
const POPULATE = [
    { path: 'employeeId', select: 'employeeCode firstName middleName lastName phone' },
    { path: 'siteId', select: 'siteName siteCode location' },
    { path: 'acknowledgedBy', select: 'firstName lastName' },
    { path: 'resolvedBy', select: 'firstName lastName' },
];
const REASON_LABEL = {
    MEDICAL: 'medical emergency',
    INTRUDER: 'intruder',
    FIRE: 'fire',
    ASSAULT: 'assault',
    OTHER: 'emergency',
};
class SosService {
    /** Guard portal login → guard employee record. */
    static async resolveGuard(userId) {
        const user = await User_1.User.findById(userId);
        if (!user)
            throw ApiError_1.ApiError.unauthorized('User not found');
        if (!user.employeeId) {
            throw ApiError_1.ApiError.badRequest('This login is not linked to an employee record — ask HR to link your account to a guard profile');
        }
        const guard = await Employee_1.Employee.findById(user.employeeId);
        if (!guard)
            throw ApiError_1.ApiError.notFound('Employee record not found');
        if (guard.category !== types_1.EmployeeCategory.GUARD)
            throw ApiError_1.ApiError.badRequest('Only guards can raise an SOS');
        return { user, guard };
    }
    /** Site of the SOS: the guard's open shift, else their current primary assignment. */
    static async resolveSite(guardId, userId) {
        const shift = await GuardShift_1.GuardShift.findOne({ guardUserId: userId, status: 'OPEN' }).sort({ clockInAt: -1 });
        if (shift)
            return { siteId: shift.siteId, shiftId: shift._id };
        const assignment = await PrimarySiteAssignment_1.PrimarySiteAssignment.findOne({ guardId, isCurrent: true }).sort({ isPrimary: -1, effectiveFrom: -1 });
        if (assignment)
            return { siteId: assignment.siteId, shiftId: null };
        return { siteId: null, shiftId: null };
    }
    static async notifyOps(title, message, type) {
        try {
            await notification_service_1.NotificationService.createForPermission(types_1.PERMISSIONS.SOS_MANAGE, {
                title,
                message,
                type,
                link: '/sos',
            });
        }
        catch {
            // Notifications must never break the SOS itself.
        }
    }
    static async notifyGuard(guardUserId, title, message, type) {
        try {
            await notification_service_1.NotificationService.create({ userId: guardUserId, title, message, type });
        }
        catch {
            // Same: the alert state is the source of truth.
        }
    }
    static audit(ctx, userId, action, alert, newValues = {}) {
        return audit_service_1.AuditService.log({
            userId,
            action,
            entity: 'SosAlert',
            entityId: alert._id.toString(),
            newValues,
            ipAddress: ctx.ip,
            userAgent: ctx.userAgent,
        }).catch(() => undefined);
    }
    /**
     * RAISE — the guard presses SOS. Repeated presses while an alert is still
     * active return that same alert instead of flooding the operations console.
     */
    static async raise(userId, input, ctx) {
        const { guard } = await this.resolveGuard(userId);
        const existing = await SosAlert_1.SosAlert.findOne({ guardUserId: userId, status: { $in: SosAlert_1.SOS_ACTIVE_STATUSES } })
            .sort({ raisedAt: -1 })
            .populate(POPULATE);
        if (existing)
            return { alert: existing, created: false };
        const reason = (typeof input.reason === 'string' ? input.reason.toUpperCase() : 'OTHER');
        if (!SosAlert_1.SOS_REASONS.includes(reason))
            throw ApiError_1.ApiError.badRequest(`reason must be one of ${SosAlert_1.SOS_REASONS.join(', ')}`);
        const note = typeof input.note === 'string' ? input.note.trim().slice(0, 500) : undefined;
        const { siteId, shiftId } = await this.resolveSite(guard._id.toString(), userId);
        const now = new Date();
        const alert = await SosAlert_1.SosAlert.create({
            guardUserId: userId,
            employeeId: guard._id,
            siteId,
            shiftId,
            date: (0, dateUtils_1.ymdLocal)(now),
            raisedAt: now,
            reason,
            note: note || undefined,
            status: 'OPEN',
        });
        await this.audit(ctx, userId, 'SOS_RAISED', alert, { reason, siteId: siteId ? siteId.toString() : null });
        const site = siteId ? await Site_1.Site.findById(siteId).select('siteName siteCode') : null;
        const guardName = `${guard.firstName} ${guard.lastName}`;
        await this.notifyOps('SOS — guard needs help', `${guardName} (${guard.employeeCode}) pressed SOS at ${site ? `${site.siteName} (${site.siteCode})` : 'an unassigned location'} — ${REASON_LABEL[reason]}.`, 'ALERT');
        const populated = await SosAlert_1.SosAlert.findById(alert._id).populate(POPULATE);
        return { alert: populated, created: true };
    }
    /** Guard portal: own active alert + recent closed history. */
    static async getMine(userId) {
        const [active, recent] = await Promise.all([
            SosAlert_1.SosAlert.findOne({ guardUserId: userId, status: { $in: SosAlert_1.SOS_ACTIVE_STATUSES } })
                .sort({ raisedAt: -1 })
                .populate(POPULATE),
            SosAlert_1.SosAlert.find({ guardUserId: userId, status: { $nin: SosAlert_1.SOS_ACTIVE_STATUSES } })
                .sort({ raisedAt: -1 })
                .limit(10)
                .populate(POPULATE),
        ]);
        return { active, recent };
    }
    /** Guard calls it off (false alarm) before Operations acknowledges it. */
    static async cancel(userId, alertId, ctx) {
        const alert = await SosAlert_1.SosAlert.findOne({ _id: alertId, guardUserId: userId });
        if (!alert)
            throw ApiError_1.ApiError.notFound('SOS alert not found');
        if (alert.status === 'ACKNOWLEDGED') {
            throw ApiError_1.ApiError.conflict('Operations already acknowledged this SOS — call the site or wait for the response');
        }
        if (alert.status !== 'OPEN')
            throw ApiError_1.ApiError.conflict(`This SOS is already ${alert.status.toLowerCase()}`);
        alert.status = 'CANCELLED';
        alert.resolvedAt = new Date();
        alert.resolvedBy = userId;
        alert.resolutionNote = 'Cancelled by guard — false alarm';
        await alert.save();
        await this.audit(ctx, userId, 'SOS_CANCELLED', alert, { note: alert.resolutionNote });
        const guard = await Employee_1.Employee.findById(alert.employeeId).select('firstName lastName employeeCode');
        await this.notifyOps('SOS cancelled by guard', `${guard ? `${guard.firstName} ${guard.lastName} (${guard.employeeCode})` : 'A guard'} cancelled the SOS as a false alarm.`, 'INFO');
        return SosAlert_1.SosAlert.findById(alert._id).populate(POPULATE);
    }
    /** Operations console list: 'active', 'history' or one explicit status. */
    static async list(query) {
        const filter = {};
        const status = (query.status || 'active').toLowerCase();
        if (status === 'active')
            filter.status = { $in: SosAlert_1.SOS_ACTIVE_STATUSES };
        else if (status !== 'all' && status !== 'history') {
            const upper = status.toUpperCase();
            const allowed = ['OPEN', 'ACKNOWLEDGED', 'RESOLVED', 'CANCELLED'];
            if (!allowed.includes(upper)) {
                throw ApiError_1.ApiError.badRequest('status must be active, history, all or a valid SOS status');
            }
            filter.status = upper;
        }
        else if (status === 'history') {
            filter.status = { $nin: SosAlert_1.SOS_ACTIVE_STATUSES };
        }
        if (query.siteId)
            filter.siteId = query.siteId;
        const raisedAt = {};
        if (query.from) {
            const d = (0, dateUtils_1.parseYmdLocal)(query.from);
            if (!d)
                throw ApiError_1.ApiError.badRequest('from must be YYYY-MM-DD');
            raisedAt.$gte = d;
        }
        if (query.to) {
            const d = (0, dateUtils_1.parseYmdLocal)(query.to);
            if (!d)
                throw ApiError_1.ApiError.badRequest('to must be YYYY-MM-DD');
            raisedAt.$lte = (0, dateUtils_1.endOfLocalDay)(d);
        }
        if (Object.keys(raisedAt).length)
            filter.raisedAt = raisedAt;
        const page = Math.max(1, Number(query.page) || 1);
        const limit = Math.min(100, Math.max(1, Number(query.limit) || 50));
        const sortDir = filter.status && filter.status.$in ? 1 : -1;
        const [items, total] = await Promise.all([
            SosAlert_1.SosAlert.find(filter)
                .sort({ raisedAt: sortDir })
                .skip((page - 1) * limit)
                .limit(limit)
                .populate(POPULATE),
            SosAlert_1.SosAlert.countDocuments(filter),
        ]);
        return { items, page, limit, total, totalPages: Math.ceil(total / limit) };
    }
    /** Badge/banner numbers for the Operations module. */
    static async summary() {
        const dayStart = new Date();
        dayStart.setHours(0, 0, 0, 0);
        const [open, acknowledged, resolvedToday, oldest] = await Promise.all([
            SosAlert_1.SosAlert.countDocuments({ status: 'OPEN' }),
            SosAlert_1.SosAlert.countDocuments({ status: 'ACKNOWLEDGED' }),
            SosAlert_1.SosAlert.countDocuments({ status: { $in: ['RESOLVED', 'CANCELLED'] }, resolvedAt: { $gte: dayStart } }),
            SosAlert_1.SosAlert.findOne({ status: { $in: SosAlert_1.SOS_ACTIVE_STATUSES } }).sort({ raisedAt: 1 }).select('raisedAt'),
        ]);
        const ack = await SosAlert_1.SosAlert.aggregate([
            { $match: { acknowledgedAt: { $ne: null } } },
            { $project: { diff: { $subtract: ['$acknowledgedAt', '$raisedAt'] } } },
            { $group: { _id: null, avg: { $avg: '$diff' } } },
        ]);
        return {
            open,
            acknowledged,
            active: open + acknowledged,
            resolvedToday,
            avgAckSeconds: ack[0]?.avg ? Math.round(ack[0].avg / 1000) : null,
            oldestOpenAt: oldest?.raisedAt || null,
        };
    }
    static async acknowledge(alertId, userId, ctx) {
        const alert = await SosAlert_1.SosAlert.findById(alertId);
        if (!alert)
            throw ApiError_1.ApiError.notFound('SOS alert not found');
        if (alert.status === 'ACKNOWLEDGED')
            return SosAlert_1.SosAlert.findById(alert._id).populate(POPULATE);
        if (alert.status !== 'OPEN')
            throw ApiError_1.ApiError.conflict(`This SOS is already ${alert.status.toLowerCase()}`);
        alert.status = 'ACKNOWLEDGED';
        alert.acknowledgedAt = new Date();
        alert.acknowledgedBy = userId;
        await alert.save();
        await this.audit(ctx, userId, 'SOS_ACKNOWLEDGED', alert, { acknowledgedAt: alert.acknowledgedAt });
        const site = alert.siteId ? await Site_1.Site.findById(alert.siteId).select('siteName siteCode') : null;
        await this.notifyGuard(alert.guardUserId.toString(), 'Operations acknowledged your SOS', `Help is on the way${site ? ` at ${site.siteName}` : ''}. Operations saw your alert and is responding.`, 'WARNING');
        return SosAlert_1.SosAlert.findById(alert._id).populate(POPULATE);
    }
    static async resolve(alertId, userId, note, ctx) {
        const alert = await SosAlert_1.SosAlert.findById(alertId);
        if (!alert)
            throw ApiError_1.ApiError.notFound('SOS alert not found');
        if (!SosAlert_1.SOS_ACTIVE_STATUSES.includes(alert.status)) {
            throw ApiError_1.ApiError.conflict(`This SOS is already ${alert.status.toLowerCase()}`);
        }
        alert.status = 'RESOLVED';
        alert.resolvedAt = new Date();
        alert.resolvedBy = userId;
        alert.resolutionNote = typeof note === 'string' ? note.trim().slice(0, 1000) || undefined : undefined;
        await alert.save();
        await this.audit(ctx, userId, 'SOS_RESOLVED', alert, { resolutionNote: alert.resolutionNote });
        await this.notifyGuard(alert.guardUserId.toString(), 'Your SOS was closed', alert.resolutionNote ? `Operations closed the alert: ${alert.resolutionNote}` : 'Operations closed your SOS alert.', 'SUCCESS');
        return SosAlert_1.SosAlert.findById(alert._id).populate(POPULATE);
    }
}
exports.SosService = SosService;
//# sourceMappingURL=sos.service.js.map