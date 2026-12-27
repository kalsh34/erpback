import bcrypt from 'bcryptjs';
import { Request, Response, NextFunction } from 'express';
import { isValidObjectId } from 'mongoose';
import { IUser, User } from '../../../models/User';
import { AccessPolicy, twoPersonRuleOn } from '../../../models/AccessPolicy';
import { AuditLog } from '../../../models/AuditLog';
import { ApiError } from '../../../common/ApiError';
import { UserRole, MODULE_ACCESS, EmployeeCategory, PERMISSIONS } from '../../../types';
import { Employee } from '../../../models/Employee';
import { can, computeEffectivePermissions, getPermissionsForRole } from '../../../middleware/rbac';
import { ACCESS_CATALOG, ACTIONS, CONFLICTS, lockedFor, PRESETS } from '../../../core/access/catalog';
import {
  accessView, assertMayGiveRole, assertMayManage, assertMayResetPassword, assertNotLastSuperAdmin, assertNotSelf, cleanAccess,
} from '../../../core/access/accounts';
import { AuditService } from '../../../core/audit/AuditService';
import { eventBus } from '../../../core/events/EventBus';
import { AuthUser } from '../../../middleware/auth';

interface AuthenticatedRequest extends Request {
  user?: AuthUser;
}

const MIN_PASSWORD = 8;

/** Keep only known module keys; undefined stays undefined (no change on update). */
function sanitizeModuleKeys(input: unknown): string[] | undefined {
  if (input === undefined) return undefined;
  if (!Array.isArray(input)) return [];
  const keys = input.filter((k): k is string => typeof k === 'string' && MODULE_ACCESS.some((m) => m.key === k));
  return [...new Set(keys)];
}

const text = (v: unknown) => (typeof v === 'string' ? v.trim() : '');
const cleanEmail = (v: unknown): string => {
  const email = text(v).toLowerCase();
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw ApiError.badRequest('Enter a valid email address');
  return email;
};
const cleanName = (v: unknown, label: string): string => {
  if (!text(v)) throw ApiError.badRequest(`${label} is required`);
  return text(v);
};
const cleanPassword = (v: unknown): string => {
  if (typeof v !== 'string' || v.length < MIN_PASSWORD) throw ApiError.badRequest(`The password needs at least ${MIN_PASSWORD} characters`);
  return v;
};

/** An account as the page needs it: no password, plus what it can really do. */
function present(user: IUser | any) {
  const plain = typeof user.toObject === 'function' ? user.toObject() : { ...user };
  delete plain.password;
  return { ...plain, access: accessView(plain) };
}

async function find(id: string): Promise<IUser> {
  const user = isValidObjectId(id) ? await User.findById(id) : null;
  if (!user) throw ApiError.notFound('User not found');
  return user;
}

const log = (req: AuthenticatedRequest, action: string, entityId: string, values: { oldValues?: Record<string, unknown>; newValues?: Record<string, unknown> }) =>
  AuditService.log({ userId: req.user?.userId || '', action, entity: 'User', entityId, ...values, ipAddress: req.ip, userAgent: req.get('user-agent') });

/** Wraps a handler so every failure reaches the error middleware. */
const handle = (fn: (req: AuthenticatedRequest, res: Response) => Promise<unknown>) => async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
  try { await fn(req, res); } catch (error) { next(error); }
};

export class UserController {
  static getAll = handle(async (req, res) => {
    const { page = '1', limit = '20', role, search, status } = req.query;
    const pageNum = Math.max(1, parseInt(page as string, 10) || 1);
    const limitNum = Math.min(2000, Math.max(1, parseInt(limit as string, 10) || 20));

    const filter: any = {};
    if (role) filter.role = String(role);
    if (status === 'active') filter.isActive = { $ne: false };
    if (status === 'inactive') filter.isActive = false;
    if (search) {
      const rx = { $regex: String(search).replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), $options: 'i' };
      filter.$or = [{ firstName: rx }, { lastName: rx }, { email: rx }];
    }

    const [users, total] = await Promise.all([
      User.find(filter).sort({ createdAt: -1 }).skip((pageNum - 1) * limitNum).limit(limitNum).lean(),
      User.countDocuments(filter),
    ]);
    res.json({
      success: true,
      data: users.map(present),
      pagination: { page: pageNum, limit: limitNum, total, totalPages: Math.ceil(total / limitNum) },
    });
  });

  static getById = handle(async (req, res) => {
    res.json({ success: true, data: present(await find(req.params.id)) });
  });

  static create = handle(async (req, res) => {
    const { role, employeeId, access } = req.body ?? {};
    const email = cleanEmail(req.body?.email), firstName = cleanName(req.body?.firstName, 'First name'), lastName = cleanName(req.body?.lastName, 'Last name');
    const password = cleanPassword(req.body?.password);
    assertMayGiveRole(req.user, role);
    if (await User.exists({ email })) throw ApiError.conflict('Email already exists');

    // A guard login must belong to a guard staff record: attendance, shifts and
    // patrol scans are all tied to that employee.
    let linkedEmployeeId: string | null = null;
    if (role === UserRole.GUARD) {
      if (!employeeId) throw ApiError.badRequest('Select the guard staff record this account belongs to');
      const employee = await Employee.findById(employeeId);
      if (!employee || employee.category !== EmployeeCategory.GUARD) throw ApiError.badRequest('The selected staff record is not a guard');
      if (await User.exists({ employeeId })) throw ApiError.conflict('This guard already has a login account');
      linkedEmployeeId = employeeId;
    }

    // Nothing is given that was not granted: without a choice the account starts
    // with no access. A guard login starts with the guard's own portal.
    const choice = access === undefined ? null : cleanAccess(req.user, role, access);
    if (choice?.accessActions.length && !can(req.user, PERMISSIONS.USER_ACCESS)) throw ApiError.forbidden('You can create accounts, but not give them access');
    const accessSet = role === UserRole.SUPER_ADMIN ? false : role === UserRole.GUARD ? !!choice : true;

    const user = await User.create({
      email, password: await bcrypt.hash(password, 12), firstName, lastName, role, employeeId: linkedEmployeeId,
      accessSet, accessModules: accessSet ? choice?.accessModules ?? [] : [], accessActions: accessSet ? choice?.accessActions ?? [] : [],
      accessUpdatedAt: new Date(), accessUpdatedBy: req.user?.userId,
    });
    void log(req, 'USER_CREATE', String(user._id), { newValues: { email, firstName, lastName, role, accessModules: user.accessModules, accessActions: user.accessActions } });
    eventBus.emit('hr.user.created', { userId: user._id, role });
    res.status(201).json({ success: true, data: present(user) });
  });

  /** Name and email. Role and module switches also need the right to give access. */
  static update = handle(async (req, res) => {
    const old = await find(req.params.id);
    assertMayManage(req.user, old);
    const body = req.body ?? {};
    const change: Record<string, unknown> = {};
    if (body.firstName !== undefined) change.firstName = cleanName(body.firstName, 'First name');
    if (body.lastName !== undefined) change.lastName = cleanName(body.lastName, 'Last name');
    if (body.email !== undefined) {
      change.email = cleanEmail(body.email);
      if (await User.exists({ email: change.email as string, _id: { $ne: old._id } })) throw ApiError.conflict('Email already exists');
    }
    const grants = sanitizeModuleKeys(body.moduleGrants), denies = sanitizeModuleKeys(body.moduleDenies);
    const same = (a: string[], b: string[] = []) => [...a].sort().join() === [...b].sort().join();
    const newRole = body.role !== undefined && body.role !== old.role;
    const newModules = (grants !== undefined && !same(grants, old.moduleGrants)) || (denies !== undefined && !same(denies, old.moduleDenies));
    if (newRole || newModules) {
      if (!can(req.user, PERMISSIONS.USER_ACCESS)) throw ApiError.forbidden('You can edit names and emails, but not access');
      if (old.accessSet) throw ApiError.badRequest('This account is set up action by action. Change its access on the Account Management page.');
      assertNotSelf(req.user, old._id, 'change the access of');
      if (newRole) { assertMayGiveRole(req.user, body.role); await assertNotLastSuperAdmin(old); change.role = body.role; }
      if (grants !== undefined) change.moduleGrants = grants;
      if (denies !== undefined) change.moduleDenies = denies;
      if (req.user?.role !== UserRole.SUPER_ADMIN) {
        const mine = new Set<string>(req.user?.permissions ?? []), had = new Set<string>(computeEffectivePermissions(old));
        const after = computeEffectivePermissions({ role: (change.role as UserRole) ?? old.role, moduleGrants: grants ?? old.moduleGrants, moduleDenies: denies ?? old.moduleDenies });
        if (after.some((p) => ACTIONS.has(p) && !mine.has(p) && !had.has(p))) throw ApiError.forbidden('You cannot give access you do not have yourself');
      }
    }

    const oldValues = Object.fromEntries(Object.keys(change).map((k) => [k, (old as any)[k]]));
    old.set(change);
    await old.save();
    void log(req, 'USER_UPDATE', req.params.id, { oldValues, newValues: change });
    eventBus.emit('hr.user.updated', { userId: old._id });
    res.json({ success: true, data: present(old) });
  });

  /** Sets exactly what this account can do: role, modules, and the actions in them. */
  static setAccess = handle(async (req, res) => {
    const user = await find(req.params.id);
    assertNotSelf(req.user, user._id, 'change the access of');
    assertMayManage(req.user, user);
    const seen = req.body?.seen;
    if (seen !== undefined && (seen ?? null) !== (user.accessUpdatedAt?.toISOString() ?? null)) {
      throw ApiError.conflict('Somebody else changed this account while you had it open. Open it again to see the latest access.');
    }
    const role = (req.body?.role ?? user.role) as UserRole;
    if (role !== user.role) {
      assertMayGiveRole(req.user, role);
      await assertNotLastSuperAdmin(user);
      if (role === UserRole.GUARD && !user.employeeId) throw ApiError.badRequest('A guard login belongs to a guard staff record. Create it as a new guard account instead.');
    }
    const before = accessView(user);
    const choice = role === UserRole.SUPER_ADMIN ? { accessModules: [], accessActions: [] } : cleanAccess(req.user, role, req.body, user);
    const oldRole = user.role;
    // The older whole-module switches stop counting once access is set here.
    user.set({ role, accessSet: role !== UserRole.SUPER_ADMIN, ...choice, moduleGrants: [], moduleDenies: [], accessUpdatedAt: new Date(), accessUpdatedBy: req.user?.userId });
    await user.save();

    const after = accessView(user);
    void log(req, 'USER_ACCESS', req.params.id, {
      oldValues: { role: oldRole, modules: before.modules, removed: before.actions.filter((x) => !after.actions.includes(x)) },
      newValues: { role, modules: after.modules, added: after.actions.filter((x) => !before.actions.includes(x)), total: after.actions.length },
    });
    eventBus.emit('hr.user.updated', { userId: user._id });
    res.json({ success: true, data: present(user) });
  });

  /** A new password chosen by an administrator. Signs the person out everywhere. */
  static resetPassword = handle(async (req, res) => {
    const user = await find(req.params.id);
    assertNotSelf(req.user, user._id, 'reset the password of');
    assertMayManage(req.user, user);
    assertMayResetPassword(req.user, user);
    user.password = await bcrypt.hash(cleanPassword(req.body?.password), 12);
    user.sessionsValidFrom = new Date();
    await user.save();
    void log(req, 'USER_PASSWORD_RESET', req.params.id, { newValues: { signedOut: true } });
    res.json({ success: true, message: 'Password changed. The person has to sign in again.' });
  });

  static delete = handle(async (req, res) => {
    const user = await find(req.params.id);
    assertNotSelf(req.user, user._id, 'delete');
    assertMayManage(req.user, user);
    await assertNotLastSuperAdmin(user);
    await user.deleteOne();
    void log(req, 'USER_DELETE', req.params.id, { oldValues: { email: user.email, firstName: user.firstName, lastName: user.lastName, role: user.role } });
    eventBus.emit('hr.user.deleted', { userId: req.params.id });
    res.json({ success: true, message: 'User deleted' });
  });

  private static setActive = (isActive: boolean) => handle(async (req, res) => {
    const user = await find(req.params.id);
    assertMayManage(req.user, user);
    if (!isActive) {
      assertNotSelf(req.user, user._id, 'deactivate');
      await assertNotLastSuperAdmin(user);
    }
    user.isActive = isActive;
    await user.save();
    void log(req, isActive ? 'USER_ACTIVATE' : 'USER_DEACTIVATE', req.params.id, { newValues: { isActive } });
    res.json({ success: true, data: present(user) });
  });
  static activate = UserController.setActive(true);
  static deactivate = UserController.setActive(false);

  /** Who changed this account, what and when. */
  static history = handle(async (req, res) => {
    await find(req.params.id);
    const rows = await AuditLog.find({ entity: 'User', entityId: req.params.id }).sort({ createdAt: -1 }).limit(50)
      .select('action oldValues newValues createdAt userId').populate('userId', 'firstName lastName').lean();
    res.json({ success: true, data: rows });
  });

  /** Everything the Account Management page draws itself from. */
  static accessCatalog = handle(async (req, res) => {
    const roles = Object.values(UserRole);
    res.json({ success: true, data: {
      modules: ACCESS_CATALOG, conflicts: CONFLICTS, presets: PRESETS,
      locked: Object.fromEntries(roles.map((r) => [r, [...lockedFor(r)]])),
      /** What each role had before access was set per account: a starting point, nothing more. */
      usual: Object.fromEntries(roles.map((r) => [r, computeEffectivePermissions({ role: r }).filter((p) => ACTIONS.has(p))])),
      /** What the person looking at the page may hand out. */
      mine: (req.user?.permissions ?? []).filter((p) => ACTIONS.has(p)),
      twoPersonRule: await twoPersonRuleOn(),
    } });
  });

  static setPolicy = handle(async (req, res) => {
    if (req.user?.role !== UserRole.SUPER_ADMIN) throw ApiError.forbidden('Only a Super Admin can change this rule');
    if (typeof req.body?.twoPersonRule !== 'boolean') throw ApiError.badRequest('Say whether the rule is on or off');
    const before = await twoPersonRuleOn();
    await AccessPolicy.findOneAndUpdate({}, { twoPersonRule: req.body.twoPersonRule }, { upsert: true, setDefaultsOnInsert: true });
    void AuditService.log({ userId: req.user.userId, action: 'ACCESS_POLICY_UPDATE', entity: 'AccessPolicy', oldValues: { twoPersonRule: before }, newValues: { twoPersonRule: req.body.twoPersonRule }, ipAddress: req.ip, userAgent: req.get('user-agent') });
    res.json({ success: true, data: { twoPersonRule: req.body.twoPersonRule } });
  });

  static async getRoles(_req: Request, res: Response) {
    // Same union the authorize() middleware enforces: hardcoded role map +
    // module-registered permissions, so the UI shows the EFFECTIVE grants.
    res.json({ success: true, data: Object.values(UserRole).map((role) => ({ role, permissions: getPermissionsForRole(role) })) });
  }

  /** The older whole-module list, still read by screens that were not reloaded yet. */
  static async getModuleAccess(_req: Request, res: Response) {
    res.json({ success: true, data: MODULE_ACCESS });
  }
}
