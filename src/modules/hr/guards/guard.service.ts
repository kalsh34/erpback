import mongoose from 'mongoose';
import { payrollTransaction } from '../../guardPayroll/payrollTransaction';
import { assignmentDay, primaryOverlaps } from '../../guardPayroll/assignmentTimeline';
import { GuardPayrollLockService } from '../../guardPayroll/guardPayrollLock.service';
import { GuardPayrollRun } from '../../../models/GuardPayrollRun';
import { Employee } from '../../../models/Employee';
import { GuardProfile } from '../../../models/GuardProfile';
import { PrimarySiteAssignment } from '../../../models/PrimarySiteAssignment';
import { User } from '../../../models/User';
import { Site } from '../../../models/Site';
import { Organization } from '../../../core/organizations/Organization';
import { ApiError } from '../../../common/ApiError';
import { EmployeeCategory, EmployeeStatus, UserRole, GuardPosition } from '../../../types';
import bcrypt from 'bcryptjs';
import { AuditService } from '../../../core/audit/AuditService';
import { eventBus } from '../../../core/events/EventBus';
import { DuplicateService } from '../employees/duplicate.service';

/** Posts a guard can hold at a site; each one has its own pay tier in site compensation. */
export const ASSIGNABLE_POSTS = ['GUARD', 'SITE_LEADER', 'SHIFT_LEADER', 'SUPERVISOR'] as const;
export type AssignablePost = (typeof ASSIGNABLE_POSTS)[number];

let _supportsTransactions: boolean | null = null;

async function supportsTransactions(): Promise<boolean> {
  if (_supportsTransactions !== null) return _supportsTransactions;
  try {
    const admin = mongoose.connection.db!.admin();
    const status = await admin.command({ replSetGetStatus: 1 } as any);
    _supportsTransactions = !!(status as any).set;
  } catch {
    _supportsTransactions = false;
  }
  return _supportsTransactions;
}

export class GuardService {
  static async registerGuard(data: {
    firstName: string; lastName: string; phone?: string; idCardNumber?: string;
    employmentType: string; email: string; password: string; rate?: number;
    transportAllowance?: number; homeSiteId?: string;
  }, auditCtx?: { userId: string; ip?: string; ua?: string }) {
    const useTxn = await supportsTransactions();
    let session: mongoose.ClientSession | null = null;
    if (useTxn) { session = await mongoose.startSession(); session.startTransaction(); }
    const createdDocs: { model: any; doc: any }[] = [];
    try {
      const existingEmployee = await Employee.findOne({ email: data.email }, undefined, session ? { session } : undefined);
      if (existingEmployee) throw ApiError.conflict('Email already used by an employee');
      const dupCheck = await DuplicateService.checkEmployee({ firstName: data.firstName, lastName: data.lastName, phone: data.phone, email: data.email });
      if (dupCheck.duplicates.length > 0) {
        const first = dupCheck.duplicates[0];
        throw ApiError.conflict(
          `Possible duplicate of ${first.employee.fullName} (${first.employee.employeeCode}) on ${first.reasons.join(', ')}. Confirm this is a different person to save anyway.`
        );
      }
      const prefix = 'VSP';
      const org = await Organization.findOneAndUpdate({ employeeCodePrefix: prefix }, { $inc: { nextEmployeeCode: 1 } }, { new: true, upsert: true, setDefaultsOnInsert: true });
      const nextCode = `${prefix}-${org!.nextEmployeeCode}`;
      const [employee] = await Employee.create([{
        employeeCode: nextCode, firstName: data.firstName, lastName: data.lastName,
        phone: data.phone, email: data.email, category: EmployeeCategory.GUARD,
        hireDate: new Date(), homeSiteId: data.homeSiteId || undefined,
        guardInfo: { employmentType: data.employmentType, idCardNumber: data.idCardNumber },
      }], session ? { session } : undefined);
      createdDocs.push({ model: Employee, doc: employee });
      const [profile] = await GuardProfile.create([{
        employeeId: employee._id, position: GuardPosition.GUARD,
        employmentType: data.employmentType, idCardNumber: data.idCardNumber,
        rate: data.rate || 0, transportAllowance: data.transportAllowance || 0,
      }], session ? { session } : undefined);
      createdDocs.push({ model: GuardProfile, doc: profile });
      const hash = await bcrypt.hash(data.password, 12);
      const [user] = await User.create([{
        email: data.email, password: hash, firstName: data.firstName,
        lastName: data.lastName, role: UserRole.GUARD, employeeId: employee._id,
      }], session ? { session } : undefined);
      createdDocs.push({ model: User, doc: user });
      if (session) { await session.commitTransaction(); session.endSession(); }
      if (auditCtx) {
        AuditService.log({ userId: auditCtx.userId, action: 'GUARD_REGISTER', entity: 'Employee', entityId: employee._id.toString(), newValues: { employeeCode: nextCode, firstName: data.firstName, lastName: data.lastName, email: data.email }, ipAddress: auditCtx.ip, userAgent: auditCtx.ua });
      }
      eventBus.emit('hr.guard.registered', { employeeId: employee._id, employeeCode: nextCode });
      return { employee, user: { email: user.email, role: user.role } };
    } catch (err) {
      if (session) { try { await session.abortTransaction(); } catch { } session.endSession(); }
      for (const { model, doc } of createdDocs) { await model.deleteOne({ _id: doc._id }).catch(() => { }); }
      throw err;
    }
  }

  static async assignSite(data: { guardId: string; siteId: string; effectiveFrom?: string; role?: AssignablePost }, auditCtx?: { userId: string; ip?: string; ua?: string }) {
    return payrollTransaction(async () => {
      await Employee.updateOne({ _id: data.guardId }, { $inc: { __v: 1 } });
      return this.assignSiteTransactional(data, auditCtx);
    });
  }
  private static async assignSiteTransactional(data: { guardId: string; siteId: string; effectiveFrom?: string; role?: AssignablePost }, auditCtx?: { userId: string; ip?: string; ua?: string }) {
    const employee = await Employee.findById(data.guardId);
    if (!employee) throw ApiError.notFound('Guard not found');
    if (employee.category !== EmployeeCategory.GUARD) throw ApiError.badRequest('Employee is not a guard');
    const site = await Site.findById(data.siteId);
    if (!site) throw ApiError.notFound('Site not found');
    const existing = await PrimarySiteAssignment.findOne({ guardId: data.guardId, siteId: data.siteId, isCurrent: true });
    if (existing) throw ApiError.conflict('Guard is already assigned to this site');
    const profile = await GuardProfile.findOne({ employeeId: data.guardId });
    // First site assignment automatically becomes the guard's Primary Site.
    const currentCount = await PrimarySiteAssignment.countDocuments({ guardId: data.guardId, isCurrent: true });
    const primaryRows = await PrimarySiteAssignment.find({ guardId: data.guardId, isPrimary: true });
    if (primaryOverlaps(primaryRows).length) throw ApiError.conflict('Primary assignment history overlaps. Use the audited assignment correction before adding sites.');
    const isPrimary = currentCount === 0;
    const from = data.effectiveFrom || assignmentDay(new Date());
    const effectiveFrom = new Date(`${from}T00:00:00.000Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(from) || !Number.isFinite(effectiveFrom.getTime()) || assignmentDay(effectiveFrom) !== from) throw ApiError.badRequest('Assignment start date must be a valid YYYY-MM-DD date.');
    await this.assertAssignmentPeriodUnlocked(effectiveFrom, data.guardId, isPrimary ? [data.siteId] : []);
    if (isPrimary && primaryRows.some((r) => !r.effectiveTo || assignmentDay(r.effectiveTo) >= assignmentDay(effectiveFrom))) {
      throw ApiError.conflict('A primary assignment already covers today. Correct its effective dates before adding another primary.');
    }
    // The roster position is the default post; an explicit role in the request wins.
    const defaultPost: AssignablePost = profile?.position && profile.position !== GuardPosition.GUARD
      ? (profile.position as AssignablePost)
      : 'GUARD';
    const role: AssignablePost = data.role || defaultPost;
    const assignment = await PrimarySiteAssignment.create({
      guardId: data.guardId, siteId: data.siteId, role,
      isPrimary,
      standardMonthlyHours: 240, hourlyRate: profile?.rate || 0,
      transportAllowance: profile?.transportAllowance || 0, effectiveFrom, isCurrent: true,
    });
    if (isPrimary) {
      employee.homeSiteId = data.siteId as any;
      await employee.save();
    }
    if (auditCtx) {
      AuditService.log({ userId: auditCtx.userId, action: 'GUARD_ASSIGN_SITE', entity: 'PrimarySiteAssignment', entityId: assignment._id.toString(), newValues: { guardId: data.guardId, siteId: data.siteId, role, isPrimary }, ipAddress: auditCtx.ip, userAgent: auditCtx.ua });
    }
    eventBus.emit('hr.guard.siteAssigned', { guardId: data.guardId, siteId: data.siteId, assignmentId: assignment._id, role, isPrimary });
    return assignment;
  }

  /**
   * Operations can move the Primary Site later. The flag lives on the
   * assignment itself (never inferred from array order) and homeSiteId is kept
   * in sync. Historical attendance stays attached to the site it was recorded
   * at — nothing about attendance rows changes here.
   */
  static async setPrimarySite(guardId: string, siteId: string, auditCtx?: { userId: string; ip?: string; ua?: string }) {
    return payrollTransaction(async () => {
      await Employee.updateOne({ _id: guardId }, { $inc: { __v: 1 } });
      return this.setPrimaryTransactional(guardId, siteId, auditCtx);
    });
  }
  private static async setPrimaryTransactional(guardId: string, siteId: string, auditCtx?: { userId: string; ip?: string; ua?: string }) {
    const employee = await Employee.findById(guardId);
    if (!employee) throw ApiError.notFound('Guard not found');
    const target = await PrimarySiteAssignment.findOne({ guardId, siteId, isCurrent: true });
    if (!target) throw ApiError.badRequest('The guard has no active assignment for that site — the primary site must be an active assignment');
    const current = await PrimarySiteAssignment.find({ guardId, isCurrent: true });
    const previousPrimary = current.find((a) => a.isPrimary);
    if (previousPrimary && previousPrimary._id.toString() === target._id.toString()) return target;

    const history = await PrimarySiteAssignment.find({ guardId, isPrimary: true });
    if (primaryOverlaps(history).length) throw ApiError.conflict('Primary history overlaps. Correct the conflicting assignments with a reason before changing the primary site.');
    const changeDate = new Date(`${assignmentDay(new Date())}T00:00:00.000Z`);
    // Preserve prior primary roles. New role starts tomorrow; old role ends today.
    changeDate.setUTCDate(changeDate.getUTCDate() + 1);
    await this.assertAssignmentPeriodUnlocked(changeDate, guardId, [siteId]);
    const endDate = new Date(changeDate.getTime() - 86400000);
    let replacement = target;
    for (const row of current.filter((a) => a.isPrimary || a._id.toString() === target._id.toString())) {
      if (assignmentDay(row.effectiveFrom) >= assignmentDay(changeDate)) throw ApiError.conflict('A future assignment role change is already scheduled. Correct its dates before scheduling another.');
      const values = row.toObject();
      row.isCurrent = false;
      row.effectiveTo = endDate;
      await row.save();
      const { _id, createdAt, updatedAt, __v, ...rest } = values;
      const created = await PrimarySiteAssignment.create({ ...rest, effectiveFrom: changeDate, effectiveTo: null,
        isCurrent: true, isPrimary: row._id.toString() === target._id.toString() });
      if (created.isPrimary) replacement = created;
    }
    target.isPrimary = false; // return value below uses the new historical role row

    employee.homeSiteId = siteId as any;
    await employee.save();

    if (auditCtx) {
      AuditService.log({
        userId: auditCtx.userId, action: 'GUARD_PRIMARY_SITE_UPDATE', entity: 'PrimarySiteAssignment',
        entityId: target._id.toString(),
        oldValues: { primarySiteId: previousPrimary ? previousPrimary.siteId.toString() : null },
        newValues: { primarySiteId: siteId },
        ipAddress: auditCtx.ip, userAgent: auditCtx.ua,
      });
    }
    eventBus.emit('hr.guard.primarySiteChanged', { guardId, siteId, assignmentId: replacement._id });
    return replacement;
  }

  /** primaryAt: sites this change makes the guard primary at, so their payroll would have to pay them. */
  private static async assertAssignmentPeriodUnlocked(date: Date, guardId: unknown, primaryAt: unknown[] = []) {
    const periodKey = assignmentDay(date).slice(0, 7);
    await GuardPayrollLockService.assertAssignmentEditable({ from: periodKey, to: periodKey }, guardId, primaryAt,
      'Assignment changes affect locked payroll. Return that payroll for correction first.');
  }

  /** Explicit correction preserves IDs and requires a reason; never deletes history. */
  static async correctAssignment(assignmentId: string, input: { effectiveFrom: string; effectiveTo?: string | null; isPrimary: boolean; role?: AssignablePost; reason: string }, auditCtx: { userId: string; ip?: string; ua?: string }) {
    if (!input.reason?.trim()) throw ApiError.badRequest('A reason is required for assignment history correction.');
    if (typeof input.isPrimary !== 'boolean') throw ApiError.badRequest('Specify whether this assignment is primary.');
    if (input.role !== undefined && !(ASSIGNABLE_POSTS as readonly string[]).includes(input.role)) {
      throw ApiError.badRequest(`Post must be one of ${ASSIGNABLE_POSTS.join(', ')}.`);
    }
    const parse = (value: string) => {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) throw ApiError.badRequest('Assignment dates must use YYYY-MM-DD.');
      const date = new Date(`${value}T00:00:00.000Z`);
      if (!Number.isFinite(date.getTime()) || assignmentDay(date) !== value) throw ApiError.badRequest('Invalid assignment date.');
      return date;
    };
    const from = parse(input.effectiveFrom);
    const to = input.effectiveTo ? parse(input.effectiveTo) : undefined;
    if (to && to < from) throw ApiError.badRequest('End date must be on or after the start date (inclusive).');
    return payrollTransaction(async () => {
      const row = await PrimarySiteAssignment.findById(assignmentId);
      if (!row) throw ApiError.notFound('Assignment not found');
      await Employee.updateOne({ _id: row.guardId }, { $inc: { __v: 1 } });
      const oldValues = row.toObject();
      const first = assignmentDay(from < row.effectiveFrom ? from : row.effectiveFrom).slice(0, 7);
      const last = assignmentDay(!to || !row.effectiveTo ? new Date('2100-12-31') : to > row.effectiveTo ? to : row.effectiveTo).slice(0, 7);
      await GuardPayrollLockService.assertAssignmentEditable({ from: first, to: last }, row.guardId,
        row.isPrimary || input.isPrimary ? [row.siteId] : [],
        'This correction intersects finalized payroll. Return affected runs before correcting; paid snapshots cannot be reopened.');
      const others = await PrimarySiteAssignment.find({ guardId: row.guardId, _id: { $ne: row._id }, isPrimary: true });
      if (primaryOverlaps([...others, { _id: row._id, isPrimary: input.isPrimary, effectiveFrom: from, effectiveTo: to }]).length) {
        throw ApiError.conflict('The correction still overlaps another primary assignment. End the older interval before the next start date.');
      }
      row.effectiveFrom = from; row.effectiveTo = to; row.isPrimary = input.isPrimary;
      if (input.role) row.role = input.role;
      row.isCurrent = !to;
      await row.save();
      await AuditService.log({ ...auditCtx, action: 'GUARD_ASSIGNMENT_HISTORY_CORRECT', entity: 'PrimarySiteAssignment', entityId: assignmentId,
        oldValues: { ...oldValues }, newValues: { ...row.toObject() }, reason: input.reason.trim(), ipAddress: auditCtx.ip, userAgent: auditCtx.ua });
      return row;
    });
  }

  /**
   * Change a guard's POST at a site (normal guard → site leader or back) from
   * the 1st of a month. Payroll prices that month from the tier the role
   * selects, so a mid-month swap is refused: monthly totals cannot split a post.
   *
   * The current interval is closed the day before and a new interval is created
   * with the new role — history is never overwritten. Using the assignment's own
   * start date amends that interval retroactively instead (still audited).
   */
  static async changeAssignmentRole(
    assignmentId: string,
    input: { role?: AssignablePost; effectiveFrom?: string; reason?: string },
    auditCtx: { userId: string; ip?: string; ua?: string }
  ) {
    if (!input.reason?.trim()) throw ApiError.badRequest('A reason is required for a role change.');
    if (!input.role || !(ASSIGNABLE_POSTS as readonly string[]).includes(input.role)) {
      throw ApiError.badRequest(`Post must be one of ${ASSIGNABLE_POSTS.join(', ')}.`);
    }
    const rawDate = input.effectiveFrom;
    if (!rawDate || !/^\d{4}-\d{2}-\d{2}$/.test(rawDate)) throw ApiError.badRequest('Effective date must use YYYY-MM-DD.');
    const effectiveFrom = new Date(`${rawDate}T00:00:00.000Z`);
    if (!Number.isFinite(effectiveFrom.getTime()) || assignmentDay(effectiveFrom) !== rawDate) {
      throw ApiError.badRequest('Invalid effective date.');
    }
    if (effectiveFrom.getUTCDate() !== 1) {
      throw ApiError.badRequest('A role change must start on the 1st of a month — monthly payroll cannot split a post change inside one month.');
    }
    const newRole = input.role;

    return payrollTransaction(async () => {
      const row = await PrimarySiteAssignment.findById(assignmentId);
      if (!row) throw ApiError.notFound('Assignment not found');
      if (!row.isCurrent) throw ApiError.conflict('This assignment is already closed. Use the audited history correction to change its role.');

      const oldRole: AssignablePost = (ASSIGNABLE_POSTS as readonly string[]).includes(row.role) ? (row.role as AssignablePost) : 'GUARD';
      if (oldRole === newRole) {
        throw ApiError.conflict(`This assignment is already the ${newRole.replace('_', ' ').toLowerCase()} post from ${assignmentDay(row.effectiveFrom)}.`);
      }
      if (assignmentDay(effectiveFrom) < assignmentDay(row.effectiveFrom)) {
        throw ApiError.badRequest('The role change cannot start before the assignment itself. Use the audited history correction for a backdated fix.');
      }
      await Employee.updateOne({ _id: row.guardId }, { $inc: { __v: 1 } });
      await this.assertAssignmentPeriodUnlocked(effectiveFrom, row.guardId, row.isPrimary ? [row.siteId] : []);

      const periodKey = assignmentDay(effectiveFrom).slice(0, 7);
      // Not locked for this guard (checked above), so any payroll of the month can still be recalculated.
      const editableRun = await GuardPayrollRun.exists({ periodKey });

      const oldValues = {
        role: oldRole,
        effectiveFrom: assignmentDay(row.effectiveFrom),
        effectiveTo: row.effectiveTo ? assignmentDay(row.effectiveTo) : null,
      };

      let result = row;
      let split = false;
      if (assignmentDay(effectiveFrom) === assignmentDay(row.effectiveFrom)) {
        // The change applies to this interval from its own first day.
        row.role = newRole;
        await row.save();
      } else {
        split = true;
        const endDate = new Date(effectiveFrom.getTime() - 86400000);
        const values = row.toObject();
        row.effectiveTo = endDate;
        row.isCurrent = false;
        await row.save();
        const { _id, createdAt, updatedAt, __v, ...rest } = values;
        result = await PrimarySiteAssignment.create({
          ...rest,
          role: newRole,
          effectiveFrom,
          effectiveTo: null,
          isCurrent: true,
        });
      }

      // Keep the roster label aligned with the payroll post at the primary site.
      if (result.isPrimary) {
        await GuardProfile.updateOne(
          { employeeId: result.guardId },
          { $set: { position: newRole === 'GUARD' ? GuardPosition.GUARD : (newRole as unknown as GuardPosition) } }
        );
      }

      await AuditService.log({
        ...auditCtx,
        action: 'GUARD_ASSIGNMENT_ROLE_CHANGE',
        entity: 'PrimarySiteAssignment',
        entityId: assignmentId,
        oldValues,
        newValues: { role: newRole, effectiveFrom: assignmentDay(effectiveFrom), split },
        reason: input.reason!.trim(),
        ipAddress: auditCtx.ip,
        userAgent: auditCtx.ua,
      });
      eventBus.emit('hr.guard.assignmentRoleChanged', {
        guardId: result.guardId,
        siteId: result.siteId,
        assignmentId: result._id,
        role: newRole,
        effectiveFrom,
      });

      return {
        assignment: result,
        from: oldRole,
        to: newRole,
        effectiveFrom: assignmentDay(effectiveFrom),
        split,
        warning: editableRun
          ? `Payroll for ${periodKey} is already calculated — return and recalculate it so this post change is priced.`
          : undefined,
      };
    });
  }

  static async getGuardSites(guardId: string) {
    return PrimarySiteAssignment.find({ guardId }).populate('siteId').sort({ effectiveFrom: -1 });
  }

  static async removeSiteAssignment(assignmentId: string, auditCtx?: { userId: string; ip?: string; ua?: string }) {
    return payrollTransaction(async () => {
      const row = await PrimarySiteAssignment.findById(assignmentId);
      if (!row) throw ApiError.notFound('Assignment not found');
      await Employee.updateOne({ _id: row.guardId }, { $inc: { __v: 1 } });
      return this.removeAssignmentTransactional(assignmentId, auditCtx);
    });
  }
  private static async removeAssignmentTransactional(assignmentId: string, auditCtx?: { userId: string; ip?: string; ua?: string }) {
    const assignment = await PrimarySiteAssignment.findById(assignmentId);
    if (!assignment) throw ApiError.notFound('Assignment not found');
    if (!assignment.isCurrent) throw ApiError.conflict('This assignment is already closed. Use audited history correction to change its dates.');
    const today = new Date(`${assignmentDay(new Date())}T00:00:00.000Z`);
    await this.assertAssignmentPeriodUnlocked(today, assignment.guardId);
    if (assignmentDay(assignment.effectiveFrom) > assignmentDay(today)) throw ApiError.conflict('This assignment starts in the future. Use audited history correction.');
    assignment.isCurrent = false;
    // Keep isPrimary as historical evidence; do not silently promote another site.
    assignment.effectiveTo = today;
    await assignment.save();

    // The primary site must always be one of the guard's ACTIVE assignments:
    // if we just relieved the primary, promote another active one (or clear it).
    if (assignment.guardId) {
      const remaining = await PrimarySiteAssignment.find({ guardId: assignment.guardId, isCurrent: true });
      const next = remaining.find((a) => a.isPrimary);
      await Employee.updateOne(
        { _id: assignment.guardId },
        { $set: { homeSiteId: next ? next.siteId : null } }
      );
    }

    if (auditCtx) {
      AuditService.log({ userId: auditCtx.userId, action: 'GUARD_REMOVE_SITE', entity: 'PrimarySiteAssignment', entityId: assignmentId, oldValues: { guardId: assignment.guardId.toString(), siteId: assignment.siteId.toString(), isCurrent: true }, newValues: { isCurrent: false }, ipAddress: auditCtx.ip, userAgent: auditCtx.ua });
    }
    eventBus.emit('hr.guard.siteRemoved', { guardId: assignment.guardId, siteId: assignment.siteId, assignmentId });
    return assignment;
  }

  /**
   * Guard roster with profiles + current site assignments.
   * Optional filters:
   *  - siteId      → only guards currently assigned to that site (isCurrent: true)
   *  - assignment  → 'assigned' | 'unassigned' — whether the guard holds any current site assignment
   *  - status      → employee status (ACTIVE, CONTRACTED, …); 'active' short-cut = ACTIVE or CONTRACTED
   *  - search      → matches name or employee code
   */
  static async getAllGuards(filters: {
    siteId?: string;
    assignment?: 'assigned' | 'unassigned';
    status?: string;
    search?: string;
    role?: AssignablePost;
  } = {}) {
    const employeeQuery: Record<string, unknown> = { category: EmployeeCategory.GUARD };
    if (filters.status && filters.status !== 'active') employeeQuery.status = filters.status;
    else if (filters.status === 'active') employeeQuery.status = { $in: [EmployeeStatus.ACTIVE, EmployeeStatus.CONTRACTED] };
    if (filters.search) {
      const rx = new RegExp(filters.search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
      employeeQuery.$or = [{ firstName: rx }, { lastName: rx }, { employeeCode: rx }];
    }

    if (filters.search && filters.search.length > 100) throw ApiError.badRequest('Search must be 100 characters or fewer.');
    if (filters.siteId && !mongoose.isValidObjectId(filters.siteId)) throw ApiError.badRequest('Select a valid site.');
    if (filters.assignment && !['assigned', 'unassigned'].includes(filters.assignment)) throw ApiError.badRequest('Assignment filter must be assigned or unassigned.');
    if (filters.role && !(ASSIGNABLE_POSTS as readonly string[]).includes(filters.role)) throw ApiError.badRequest('Select a valid assignment role.');
    if (filters.status && filters.status !== 'active' && !Object.values(EmployeeStatus).includes(filters.status as EmployeeStatus)) throw ApiError.badRequest('Select a valid guard status.');
    if (filters.assignment === 'unassigned' && (filters.siteId || filters.role)) return [];

    // Narrow the employee query using assignment relationships before loading rows.
    // All related data is fetched in batches; query count no longer grows per guard.
    const assignmentQuery: Record<string, unknown> = { isCurrent: true };
    if (filters.siteId) assignmentQuery.siteId = filters.siteId;
    if (filters.role) assignmentQuery.role = filters.role;
    const matchingGuardIds = (filters.siteId || filters.role || filters.assignment === 'assigned')
      ? (await PrimarySiteAssignment.distinct('guardId', assignmentQuery)).map((id) => id.toString())
      : null;
    if (matchingGuardIds) employeeQuery._id = { $in: matchingGuardIds };
    if (filters.assignment === 'unassigned') {
      const assignedIds = (await PrimarySiteAssignment.distinct('guardId', { isCurrent: true })).map((id) => id.toString());
      employeeQuery._id = { $nin: assignedIds };
    }

    const employees = await Employee.find(employeeQuery).sort({ employeeCode: 1 });
    const guardIds = employees.map((emp) => emp._id);
    const [profiles, assignments] = await Promise.all([
      GuardProfile.find({ employeeId: { $in: guardIds } }),
      PrimarySiteAssignment.find({ guardId: { $in: guardIds }, isCurrent: true }).populate('siteId').sort({ effectiveFrom: -1 }),
    ]);
    const profileByGuard = new Map(profiles.map((profile) => [profile.employeeId.toString(), profile]));
    const assignmentsByGuard = new Map<string, typeof assignments>();
    for (const assignment of assignments) {
      const key = assignment.guardId.toString();
      const list = assignmentsByGuard.get(key) || [];
      list.push(assignment);
      assignmentsByGuard.set(key, list);
    }
    return employees.map((employee) => ({
      employee,
      profile: profileByGuard.get(employee._id.toString()) || null,
      currentAssignments: assignmentsByGuard.get(employee._id.toString()) || [],
    }));
  }

  static async getGuardDetail(employeeId: string) {
    const employee = await Employee.findById(employeeId);
    if (!employee) throw ApiError.notFound('Guard not found');
    const profile = await GuardProfile.findOne({ employeeId });
    const assignments = await PrimarySiteAssignment.find({ guardId: employeeId }).populate('siteId').sort({ effectiveFrom: -1 });
    const user = await User.findOne({ employeeId });
    return { employee, profile, assignments, user: user ? { email: user.email, role: user.role, isActive: user.isActive } : null };
  }

  static async updateGuard(employeeId: string, data: any, auditCtx?: { userId: string; ip?: string; ua?: string }) {
    const old = await Employee.findById(employeeId);
    if (!old) throw ApiError.notFound('Guard not found');
    const oldValues = old.toObject();
    const employee = await Employee.findByIdAndUpdate(employeeId, data, { new: true, runValidators: true });
    if (!employee) throw ApiError.notFound('Guard not found');
    if (auditCtx) {
      AuditService.log({ userId: auditCtx.userId, action: 'GUARD_UPDATE', entity: 'Employee', entityId: employeeId, oldValues: { firstName: oldValues.firstName, lastName: oldValues.lastName, phone: oldValues.phone }, newValues: data, ipAddress: auditCtx.ip, userAgent: auditCtx.ua });
    }
    eventBus.emit('hr.guard.updated', { employeeId });
    return employee;
  }

  static async updateGuardPayRate(assignmentId: string, hourlyRate: number, auditCtx?: { userId: string; ip?: string; ua?: string }) {
    const assignment = await PrimarySiteAssignment.findById(assignmentId);
    if (!assignment) throw ApiError.notFound('Assignment not found');
    const oldRate = assignment.hourlyRate;
    assignment.hourlyRate = hourlyRate;
    await assignment.save();
    if (auditCtx) {
      AuditService.log({ userId: auditCtx.userId, action: 'GUARD_PAY_RATE_UPDATE', entity: 'PrimarySiteAssignment', entityId: assignmentId, oldValues: { hourlyRate: oldRate }, newValues: { hourlyRate }, ipAddress: auditCtx.ip, userAgent: auditCtx.ua });
    }
    eventBus.emit('hr.guard.payRateUpdated', { assignmentId, hourlyRate });
    return assignment;
  }

  static async setHomeSite(employeeId: string, homeSiteId: string | null, auditCtx?: { userId: string; ip?: string; ua?: string }) {
    const employee = await Employee.findById(employeeId);
    if (!employee) throw ApiError.notFound('Guard not found');
    if (homeSiteId) { const site = await Site.findById(homeSiteId); if (!site) throw ApiError.notFound('Site not found'); }
    const oldHomeSiteId = employee.homeSiteId;
    employee.homeSiteId = homeSiteId as any;
    await employee.save();
    if (auditCtx) {
      AuditService.log({ userId: auditCtx.userId, action: 'GUARD_HOME_SITE_UPDATE', entity: 'Employee', entityId: employeeId, oldValues: { homeSiteId: oldHomeSiteId?.toString() || null }, newValues: { homeSiteId }, ipAddress: auditCtx.ip, userAgent: auditCtx.ua });
    }
    return employee;
  }
}
