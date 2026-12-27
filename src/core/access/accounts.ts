import { ApiError } from '../../common/ApiError';
import { AuthUser } from '../../middleware/auth';
import { AccessHolder, computeEffectivePermissions } from '../../middleware/rbac';
import { User } from '../../models/User';
import { UserRole } from '../../types';
import { ACTIONS, lockedFor, MODULE_KEYS, resolveActions } from './catalog';

/** The protections around giving access. Every route that changes an account goes through these. */

type Actor = AuthUser | undefined;
type Target = AccessHolder & { _id: unknown; isActive?: boolean };

const isSuper = (role?: string) => role === UserRole.SUPER_ADMIN;
const actionsOf = (user: AccessHolder) => computeEffectivePermissions(user).filter((p) => ACTIONS.has(p));

export const isSelf = (actor: Actor, id: unknown) => !!actor && String(actor.userId) === String(id);

export function assertNotSelf(actor: Actor, id: unknown, what: string) {
  if (isSelf(actor, id)) throw ApiError.forbidden(`You cannot ${what} your own account. Ask another administrator.`);
}

/** Super Admin accounts are only touched by a Super Admin. */
export function assertMayManage(actor: Actor, target: Target) {
  if (isSuper(target.role) && !isSuper(actor?.role)) throw ApiError.forbidden('Only a Super Admin can change a Super Admin account');
}

export function assertMayGiveRole(actor: Actor, role: unknown) {
  if (!Object.values(UserRole).includes(role as UserRole)) throw ApiError.badRequest('Choose a role from the list');
  if (isSuper(role as string) && !isSuper(actor?.role)) throw ApiError.forbidden('Only a Super Admin can make another Super Admin');
}

/** The company must never be left without somebody who can manage access. */
export async function assertNotLastSuperAdmin(target: Target) {
  if (!isSuper(target.role) || target.isActive === false) return;
  const others = await User.countDocuments({ _id: { $ne: target._id as any }, role: UserRole.SUPER_ADMIN, isActive: { $ne: false } });
  if (!others) throw ApiError.badRequest('This is the last active Super Admin. Make another account Super Admin first.');
}

/** Signing in as somebody with more access than yourself would be the same as taking it. */
export function assertMayResetPassword(actor: Actor, target: Target) {
  if (isSuper(actor?.role)) return;
  const mine = new Set<string>(actor?.permissions ?? []);
  if (target.role !== UserRole.GUARD && actionsOf(target).some((p) => !mine.has(p))) {
    throw ApiError.forbidden('This account can do things you cannot, so only a Super Admin can reset its password');
  }
}

export interface AccessChoice { accessModules: string[]; accessActions: string[] }

/**
 * Cleans what the page sent. Unknown keys, locked actions and actions whose
 * module or page is not granted are left out, and nobody can add an action
 * they do not hold themselves. Actions the account already had may stay.
 */
export function cleanAccess(actor: Actor, role: UserRole, input: unknown, before?: AccessHolder): AccessChoice {
  const raw = (input ?? {}) as { modules?: unknown; actions?: unknown };
  const list = (v: unknown, name: string): string[] => {
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string')) throw ApiError.badRequest(`Access needs a list of ${name}`);
    return [...new Set(v as string[])];
  };
  const modules = list(raw.modules, 'modules'), actions = list(raw.actions, 'actions');
  const unknown = [...modules.filter((m) => !MODULE_KEYS.has(m)), ...actions.filter((x) => !ACTIONS.has(x))];
  if (unknown.length) throw ApiError.badRequest(`Unknown access: ${unknown.slice(0, 5).join(', ')}`);
  const locked = lockedFor(role);
  const refused = actions.filter((x) => locked.has(x));
  if (refused.length) throw ApiError.badRequest(`This role can never hold: ${refused.slice(0, 5).map((x) => ACTIONS.get(x)!.en).join(', ')}`);

  const kept = resolveActions(role, modules, actions) as string[];
  if (!isSuper(actor?.role)) {
    const mine = new Set<string>(actor?.permissions ?? []), had = new Set<string>(before ? actionsOf(before) : []);
    const above = kept.filter((x) => !mine.has(x) && !had.has(x));
    if (above.length) throw ApiError.forbidden(`You cannot give access you do not have yourself: ${above.slice(0, 5).map((x) => ACTIONS.get(x)!.en).join(', ')}`);
  }
  // Kept in the order of the page, so two identical accounts compare equal.
  const order = [...ACTIONS.keys()];
  return { accessModules: [...MODULE_KEYS].filter((m) => modules.includes(m)), accessActions: kept.sort((x, y) => order.indexOf(x) - order.indexOf(y)) };
}

/** What the page shows for an account: its modules and actions, whichever way they were given. */
export function accessView(user: AccessHolder) {
  const actions = actionsOf(user);
  const modules = user.accessSet && !isSuper(user.role)
    ? user.accessModules ?? []
    : [...new Set(actions.map((x) => ACTIONS.get(x)!.module))];
  return { set: !!user.accessSet && !isSuper(user.role), everything: isSuper(user.role), modules, actions };
}
