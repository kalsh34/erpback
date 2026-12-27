import { Request, Response, NextFunction } from 'express';
import { ApiError } from '../common/ApiError';
import { UserRole, ROLE_PERMISSIONS, ROLE_MANDATORY_DENIES, Permission, PERMISSIONS, MODULE_ACCESS } from '../types';
import { getRolePermissions } from '../core/permissions/registry';
import { ACCESS_SPLIT, ACTIONS, resolveActions, splitOldPermissions, withLookups } from '../core/access/catalog';

export const authorize = (...allowedPermissions: Permission[]) => {
  const check = (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user) {
      return next(ApiError.unauthorized());
    }


    // authenticate() attaches the EFFECTIVE per-user permissions (role defaults
    // + module grants − module denies). Fall back to the role map for callers
    // that bypass authenticate().
    const userPermissions = req.user.permissions ?? getPermissionsForRole(req.user.role as UserRole);
    const hasPermission = allowedPermissions.some((perm) => userPermissions.includes(perm));
    
    if (!hasPermission) {
      return next(ApiError.forbidden('Your account has not been given access to this. Ask an administrator.'));
    }

    next();
  };
  // Lets the access test list what every route asks for.
  return Object.assign(check, { needs: allowedPermissions });
};

export interface AccessHolder {
  role: UserRole;
  moduleGrants?: string[] | null;
  moduleDenies?: string[] | null;
  /** True once an administrator set this account up module by module, action by action. */
  accessSet?: boolean | null;
  accessModules?: string[] | null;
  accessActions?: string[] | null;
}

/**
 * EFFECTIVE per-user permissions.
 *
 * An account set up on the Account Management page has exactly the actions that
 * were granted to it, inside the modules that were granted to it. Its role adds
 * nothing. A Super Admin always has everything.
 *
 * An account nobody has set up yet keeps the older rule: the role's defaults
 * (role map + module registry), PLUS granted modules, MINUS denied modules.
 */
export function computeEffectivePermissions(user: AccessHolder): Permission[] {
  if (user.accessSet && user.role !== UserRole.SUPER_ADMIN) {
    const granted = new Set<Permission>(resolveActions(user.role, user.accessModules ?? [], user.accessActions ?? []));
    withLookups(granted);
    granted.add(PERMISSIONS.ACCESS_CUSTOM);
    return [...granted];
  }

  const set = new Set<Permission>(getPermissionsForRole(user.role));
  if (user.role === UserRole.SUPER_ADMIN) {
    for (const action of ACTIONS.values()) if (action.module !== 'portal') set.add(action.key);
  }
  for (const key of user.moduleGrants ?? []) {
    const mod = MODULE_ACCESS.find((m) => m.key === key);
    if (mod) mod.permissions.forEach((p) => set.add(p));
  }
  for (const key of user.moduleDenies ?? []) {
    const mod = MODULE_ACCESS.find((m) => m.key === key);
    if (mod) mod.permissions.forEach((p) => { set.delete(p); ACCESS_SPLIT[p]?.forEach((x) => set.delete(x)); });
  }
  // Module denies/grants only operate on whole-module bundles, so a single
  // bundle can mix permissions a role is meant to never hold (e.g. the
  // `company` bundle carries COMPANY_CREATE/COMPANY_UPDATE, which HR and
  // Finance roles must not regain). Mandatory exclusions therefore apply
  // LAST: no combination of grants or denies can ever restore them.
  for (const forbidden of getMandatoryDeniedPermissions(user.role)) {
    set.delete(forbidden);
  }
  splitOldPermissions(user.role, set);
  withLookups(set);
  return [...set];
}

/** Permissions the role is never allowed to hold, regardless of grants. */
export function getMandatoryDeniedPermissions(role: UserRole): Permission[] {
  return ROLE_MANDATORY_DENIES[role] ?? [];
}

/** Union of the hardcoded role map and the module registry (same rule `authorize` uses). */
export function getPermissionsForRole(role: UserRole): Permission[] {
  const hardcodedPerms = ROLE_PERMISSIONS[role] || [];
  const registeredPerms = getRolePermissions(role);
  return [...new Set([...hardcodedPerms, ...registeredPerms])];
}

/** Permission check inside a handler. Follows what the account was granted, never its role alone. */
export function can(user: { role: UserRole; permissions?: readonly string[] } | undefined, ...wanted: Permission[]): boolean {
  if (!user) return false;
  const held = user.permissions ?? computeEffectivePermissions({ role: user.role });
  return wanted.some((p) => held.includes(p));
}
