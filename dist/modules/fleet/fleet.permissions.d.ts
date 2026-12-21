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
export declare function registerFleetPermissions(): void;
//# sourceMappingURL=fleet.permissions.d.ts.map