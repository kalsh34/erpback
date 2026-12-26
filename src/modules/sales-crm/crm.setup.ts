import { registerModule } from '../../core/permissions/registry';
import { eventBus } from '../../core/events/EventBus';
import { PERMISSIONS, UserRole } from '../../types';
import { onProforma } from './crm.erp';
import { scheduledRun } from './crm.agents';

const { CRM_READ, CRM_WRITE, CRM_MANAGE } = PERMISSIONS;

/** Admins run the CRM, the CEO reads it, everyone else needs the module grant. */
export function registerCrmPermissions(): void {
  registerModule({ module: 'crm', permissions: [CRM_READ, CRM_WRITE, CRM_MANAGE], roleDefaults: {
    [UserRole.SUPER_ADMIN]: [CRM_READ, CRM_WRITE, CRM_MANAGE], [UserRole.SYSTEM_ADMIN]: [CRM_READ, CRM_WRITE, CRM_MANAGE], [UserRole.CEO]: [CRM_READ],
  } });
}

let listening = false;
/** The proforma module tells us when a document changes state. */
export function listenToErp(): void {
  if (listening) return;
  listening = true;
  eventBus.on('marketing.proforma.status', (e) => onProforma(e.payload.proformaId, String(e.payload.status), e.userId));
}

export function startCrm(): void {
  listenToErp();
  const run = () => scheduledRun().catch((e) => console.error('[CRM] scheduled run failed:', e));
  setTimeout(run, 60_000).unref();
  setInterval(run, 30 * 60_000).unref();
}
