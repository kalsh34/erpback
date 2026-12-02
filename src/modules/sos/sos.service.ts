import { SosAlert, ISosAlert, SOS_ACTIVE_STATUSES, SOS_REASONS, SosReason, SosAlertStatus } from '../../models/SosAlert';
import { GuardShift } from '../../models/GuardShift';
import { PrimarySiteAssignment } from '../../models/PrimarySiteAssignment';
import { Employee } from '../../models/Employee';
import { User } from '../../models/User';
import { Site } from '../../models/Site';
import { ApiError } from '../../common/ApiError';
import { ymdLocal, parseYmdLocal, endOfLocalDay } from '../../common/dateUtils';
import { AuditService } from '../audit/audit.service';
import { NotificationService } from '../notifications/notification.service';
import { EmployeeCategory, PERMISSIONS } from '../../types';

export interface SosActorContext {
  ip?: string;
  userAgent?: string;
}

const POPULATE = [
  { path: 'employeeId', select: 'employeeCode firstName middleName lastName phone' },
  { path: 'siteId', select: 'siteName siteCode location' },
  { path: 'acknowledgedBy', select: 'firstName lastName' },
  { path: 'resolvedBy', select: 'firstName lastName' },
];

const REASON_LABEL: Record<SosReason, string> = {
  MEDICAL: 'medical emergency',
  INTRUDER: 'intruder',
  FIRE: 'fire',
  ASSAULT: 'assault',
  OTHER: 'emergency',
};

export class SosService {
  /** Guard portal login → guard employee record. */
  private static async resolveGuard(userId: string) {
    const user = await User.findById(userId);
    if (!user) throw ApiError.unauthorized('User not found');
    if (!user.employeeId) {
      throw ApiError.badRequest('This login is not linked to an employee record — ask HR to link your account to a guard profile');
    }
    const guard = await Employee.findById(user.employeeId);
    if (!guard) throw ApiError.notFound('Employee record not found');
    if (guard.category !== EmployeeCategory.GUARD) throw ApiError.badRequest('Only guards can raise an SOS');
    return { user, guard };
  }

  /** Site of the SOS: the guard's open shift, else their current primary assignment. */
  private static async resolveSite(guardId: string, userId: string) {
    const shift = await GuardShift.findOne({ guardUserId: userId, status: 'OPEN' }).sort({ clockInAt: -1 });
    if (shift) return { siteId: shift.siteId as any, shiftId: shift._id as any };
    const assignment = await PrimarySiteAssignment.findOne({ guardId, isCurrent: true }).sort({ isPrimary: -1, effectiveFrom: -1 });
    if (assignment) return { siteId: assignment.siteId as any, shiftId: null };
    return { siteId: null, shiftId: null };
  }

  private static async notifyOps(title: string, message: string, type: 'ALERT' | 'INFO') {
    try {
      await NotificationService.createForPermission(PERMISSIONS.SOS_MANAGE, {
        title,
        message,
        type,
        link: '/sos',
      });
    } catch {
      // Notifications must never break the SOS itself.
    }
  }

  private static async notifyGuard(guardUserId: string, title: string, message: string, type: 'WARNING' | 'SUCCESS') {
    try {
      await NotificationService.create({ userId: guardUserId, title, message, type });
    } catch {
      // Same: the alert state is the source of truth.
    }
  }

  private static audit(ctx: SosActorContext, userId: string, action: string, alert: ISosAlert, newValues: Record<string, any> = {}) {
    return AuditService.log({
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
  static async raise(userId: string, input: { reason?: string; note?: string }, ctx: SosActorContext) {
    const { guard } = await this.resolveGuard(userId);

    const existing = await SosAlert.findOne({ guardUserId: userId, status: { $in: SOS_ACTIVE_STATUSES } })
      .sort({ raisedAt: -1 })
      .populate(POPULATE);
    if (existing) return { alert: existing, created: false };

    const reason = (typeof input.reason === 'string' ? input.reason.toUpperCase() : 'OTHER') as SosReason;
    if (!SOS_REASONS.includes(reason)) throw ApiError.badRequest(`reason must be one of ${SOS_REASONS.join(', ')}`);
    const note = typeof input.note === 'string' ? input.note.trim().slice(0, 500) : undefined;

    const { siteId, shiftId } = await this.resolveSite(guard._id.toString(), userId);
    const now = new Date();
    const alert = await SosAlert.create({
      guardUserId: userId,
      employeeId: guard._id,
      siteId,
      shiftId,
      date: ymdLocal(now),
      raisedAt: now,
      reason,
      note: note || undefined,
      status: 'OPEN',
    });

    await this.audit(ctx, userId, 'SOS_RAISED', alert, { reason, siteId: siteId ? siteId.toString() : null });
    const site = siteId ? await Site.findById(siteId).select('siteName siteCode') : null;
    const guardName = `${guard.firstName} ${guard.lastName}`;
    await this.notifyOps(
      'SOS — guard needs help',
      `${guardName} (${guard.employeeCode}) pressed SOS at ${site ? `${site.siteName} (${site.siteCode})` : 'an unassigned location'} — ${REASON_LABEL[reason]}.`,
      'ALERT'
    );

    const populated = await SosAlert.findById(alert._id).populate(POPULATE);
    return { alert: populated, created: true };
  }

  /** Guard portal: own active alert + recent closed history. */
  static async getMine(userId: string) {
    const [active, recent] = await Promise.all([
      SosAlert.findOne({ guardUserId: userId, status: { $in: SOS_ACTIVE_STATUSES } })
        .sort({ raisedAt: -1 })
        .populate(POPULATE),
      SosAlert.find({ guardUserId: userId, status: { $nin: SOS_ACTIVE_STATUSES } })
        .sort({ raisedAt: -1 })
        .limit(10)
        .populate(POPULATE),
    ]);
    return { active, recent };
  }

  /** Guard calls it off (false alarm) before Operations acknowledges it. */
  static async cancel(userId: string, alertId: string, ctx: SosActorContext) {
    const alert = await SosAlert.findOne({ _id: alertId, guardUserId: userId });
    if (!alert) throw ApiError.notFound('SOS alert not found');
    if (alert.status === 'ACKNOWLEDGED') {
      throw ApiError.conflict('Operations already acknowledged this SOS — call the site or wait for the response');
    }
    if (alert.status !== 'OPEN') throw ApiError.conflict(`This SOS is already ${alert.status.toLowerCase()}`);

    alert.status = 'CANCELLED';
    alert.resolvedAt = new Date();
    alert.resolvedBy = userId as any;
    alert.resolutionNote = 'Cancelled by guard — false alarm';
    await alert.save();

    await this.audit(ctx, userId, 'SOS_CANCELLED', alert, { note: alert.resolutionNote });
    const guard = await Employee.findById(alert.employeeId).select('firstName lastName employeeCode');
    await this.notifyOps(
      'SOS cancelled by guard',
      `${guard ? `${guard.firstName} ${guard.lastName} (${guard.employeeCode})` : 'A guard'} cancelled the SOS as a false alarm.`,
      'INFO'
    );
    return SosAlert.findById(alert._id).populate(POPULATE);
  }

  /** Operations console list: 'active', 'history' or one explicit status. */
  static async list(query: {
    status?: string;
    siteId?: string;
    from?: string;
    to?: string;
    page?: number;
    limit?: number;
  }) {
    const filter: Record<string, any> = {};
    const status = (query.status || 'active').toLowerCase();
    if (status === 'active') filter.status = { $in: SOS_ACTIVE_STATUSES };
    else if (status !== 'all' && status !== 'history') {
      const upper = status.toUpperCase();
      const allowed: SosAlertStatus[] = ['OPEN', 'ACKNOWLEDGED', 'RESOLVED', 'CANCELLED'];
      if (!allowed.includes(upper as SosAlertStatus)) {
        throw ApiError.badRequest('status must be active, history, all or a valid SOS status');
      }
      filter.status = upper;
    } else if (status === 'history') {
      filter.status = { $nin: SOS_ACTIVE_STATUSES };
    }

    if (query.siteId) filter.siteId = query.siteId;
    const raisedAt: Record<string, Date> = {};
    if (query.from) {
      const d = parseYmdLocal(query.from);
      if (!d) throw ApiError.badRequest('from must be YYYY-MM-DD');
      raisedAt.$gte = d;
    }
    if (query.to) {
      const d = parseYmdLocal(query.to);
      if (!d) throw ApiError.badRequest('to must be YYYY-MM-DD');
      raisedAt.$lte = endOfLocalDay(d);
    }
    if (Object.keys(raisedAt).length) filter.raisedAt = raisedAt;

    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.min(100, Math.max(1, Number(query.limit) || 50));
    const sortDir = filter.status && (filter.status as any).$in ? 1 : -1;

    const [items, total] = await Promise.all([
      SosAlert.find(filter)
        .sort({ raisedAt: sortDir })
        .skip((page - 1) * limit)
        .limit(limit)
        .populate(POPULATE),
      SosAlert.countDocuments(filter),
    ]);

    return { items, page, limit, total, totalPages: Math.ceil(total / limit) };
  }

  /** Badge/banner numbers for the Operations module. */
  static async summary() {
    const dayStart = new Date();
    dayStart.setHours(0, 0, 0, 0);

    const [open, acknowledged, resolvedToday, oldest] = await Promise.all([
      SosAlert.countDocuments({ status: 'OPEN' }),
      SosAlert.countDocuments({ status: 'ACKNOWLEDGED' }),
      SosAlert.countDocuments({ status: { $in: ['RESOLVED', 'CANCELLED'] }, resolvedAt: { $gte: dayStart } }),
      SosAlert.findOne({ status: { $in: SOS_ACTIVE_STATUSES } }).sort({ raisedAt: 1 }).select('raisedAt'),
    ]);

    const ack = await SosAlert.aggregate([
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

  static async acknowledge(alertId: string, userId: string, ctx: SosActorContext) {
    const alert = await SosAlert.findById(alertId);
    if (!alert) throw ApiError.notFound('SOS alert not found');
    if (alert.status === 'ACKNOWLEDGED') return SosAlert.findById(alert._id).populate(POPULATE);
    if (alert.status !== 'OPEN') throw ApiError.conflict(`This SOS is already ${alert.status.toLowerCase()}`);

    alert.status = 'ACKNOWLEDGED';
    alert.acknowledgedAt = new Date();
    alert.acknowledgedBy = userId as any;
    await alert.save();

    await this.audit(ctx, userId, 'SOS_ACKNOWLEDGED', alert, { acknowledgedAt: alert.acknowledgedAt });
    const site = alert.siteId ? await Site.findById(alert.siteId).select('siteName siteCode') : null;
    await this.notifyGuard(
      alert.guardUserId.toString(),
      'Operations acknowledged your SOS',
      `Help is on the way${site ? ` at ${site.siteName}` : ''}. Operations saw your alert and is responding.`,
      'WARNING'
    );
    return SosAlert.findById(alert._id).populate(POPULATE);
  }

  static async resolve(alertId: string, userId: string, note: string | undefined, ctx: SosActorContext) {
    const alert = await SosAlert.findById(alertId);
    if (!alert) throw ApiError.notFound('SOS alert not found');
    if (!SOS_ACTIVE_STATUSES.includes(alert.status)) {
      throw ApiError.conflict(`This SOS is already ${alert.status.toLowerCase()}`);
    }

    alert.status = 'RESOLVED';
    alert.resolvedAt = new Date();
    alert.resolvedBy = userId as any;
    alert.resolutionNote = typeof note === 'string' ? note.trim().slice(0, 1000) || undefined : undefined;
    await alert.save();

    await this.audit(ctx, userId, 'SOS_RESOLVED', alert, { resolutionNote: alert.resolutionNote });
    await this.notifyGuard(
      alert.guardUserId.toString(),
      'Your SOS was closed',
      alert.resolutionNote ? `Operations closed the alert: ${alert.resolutionNote}` : 'Operations closed your SOS alert.',
      'SUCCESS'
    );
    return SosAlert.findById(alert._id).populate(POPULATE);
  }
}
