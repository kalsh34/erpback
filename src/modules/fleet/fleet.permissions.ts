import { registerModule } from '../../core/permissions/registry';
import { UserRole, PERMISSIONS } from '../../types';

/**
 * FLEET module permissions.
 *
 * FLEET_READ is the read surface for the module.
 * FLEET_MANAGE covers vehicles, drivers, maintenance and documents.
 * FLEET_ASSIGN is the narrower dispatch action (vehicle/driver assignment).
 * FLEET_FUEL_MANAGE covers fuel log entry, receipt upload and driver override.
 * FLEET_FUEL_APPROVE covers fuel approval/rejection and anomaly review.
 * FLEET_FUEL_OVERRIDE allows changing the auto-filled driver on a fuel entry.
 * FLEET_SETTINGS_MANAGE covers fuel settings and the fuel price master.
 */
export function registerFleetPermissions(): void {
  registerModule({
    module: 'fleet',
    permissions: [
      PERMISSIONS.FLEET_READ,
      PERMISSIONS.FLEET_MANAGE,
      PERMISSIONS.FLEET_ASSIGN,
      PERMISSIONS.FLEET_REPORT,
      PERMISSIONS.FLEET_FUEL_MANAGE,
      PERMISSIONS.FLEET_FUEL_APPROVE,
      PERMISSIONS.FLEET_FUEL_OVERRIDE,
      PERMISSIONS.FLEET_SETTINGS_MANAGE,
    ],
    roleDefaults: {
      [UserRole.SUPER_ADMIN]: [
        PERMISSIONS.FLEET_READ,
        PERMISSIONS.FLEET_MANAGE,
        PERMISSIONS.FLEET_ASSIGN,
        PERMISSIONS.FLEET_REPORT,
        PERMISSIONS.FLEET_FUEL_MANAGE,
        PERMISSIONS.FLEET_FUEL_APPROVE,
        PERMISSIONS.FLEET_FUEL_OVERRIDE,
        PERMISSIONS.FLEET_SETTINGS_MANAGE,
      ],
      [UserRole.SYSTEM_ADMIN]: [
        PERMISSIONS.FLEET_READ,
        PERMISSIONS.FLEET_MANAGE,
        PERMISSIONS.FLEET_ASSIGN,
        PERMISSIONS.FLEET_REPORT,
        PERMISSIONS.FLEET_FUEL_MANAGE,
        PERMISSIONS.FLEET_FUEL_APPROVE,
        PERMISSIONS.FLEET_FUEL_OVERRIDE,
        PERMISSIONS.FLEET_SETTINGS_MANAGE,
      ],
      [UserRole.OPERATIONS]: [
        PERMISSIONS.FLEET_READ,
        PERMISSIONS.FLEET_ASSIGN,
        PERMISSIONS.FLEET_FUEL_MANAGE,
        PERMISSIONS.FLEET_FUEL_APPROVE,
        PERMISSIONS.FLEET_FUEL_OVERRIDE,
      ],
      [UserRole.FINANCE_OFFICER]: [
        PERMISSIONS.FLEET_READ,
        PERMISSIONS.FLEET_REPORT,
        PERMISSIONS.FLEET_FUEL_APPROVE,
      ],
      [UserRole.HR_ADMIN]: [
        PERMISSIONS.FLEET_READ,
        PERMISSIONS.FLEET_ASSIGN,
      ],
      [UserRole.HEAD]: [
        PERMISSIONS.FLEET_READ,
        PERMISSIONS.FLEET_REPORT,
      ],
      [UserRole.CEO]: [
        PERMISSIONS.FLEET_READ,
        PERMISSIONS.FLEET_REPORT,
      ],
      [UserRole.GUARD]: [],
    },
  });
}
