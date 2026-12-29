import { registerModule } from '../../core/permissions/registry';
import { eventBus } from '../../core/events/EventBus';
import { PERMISSIONS, UserRole } from '../../types';
import { onProforma, onProformaRevised, onProformaUpdated } from './crm.erp';
import { scheduledRun } from './crm.agents';
import { sendDue } from './crm.campaigns';
import { upgradePipeline } from './crm.core';
import { remind } from './crm.reminders';

const { CRM_READ, CRM_WRITE, CRM_MANAGE, CRM_MARGIN, CRM_CONFIDENTIAL, CRM_TENDER_APPROVE, CRM_CONTRACT_APPROVE, CRM_CAMPAIGN_APPROVE } = PERMISSIONS;
/** Never part of the module grant: an administrator gives these one by one. */
const ADMIN_ONLY = [CRM_MARGIN, CRM_CONFIDENTIAL, CRM_TENDER_APPROVE, CRM_CONTRACT_APPROVE, CRM_CAMPAIGN_APPROVE];

/** Admins run the CRM, the CEO reads it, everyone else needs the module grant. */
export function registerCrmPermissions(): void {
  registerModule({ module: 'crm', permissions: [CRM_READ, CRM_WRITE, CRM_MANAGE, ...ADMIN_ONLY], roleDefaults: {
    [UserRole.SUPER_ADMIN]: [CRM_READ, CRM_WRITE, CRM_MANAGE, ...ADMIN_ONLY], [UserRole.SYSTEM_ADMIN]: [CRM_READ, CRM_WRITE, CRM_MANAGE, ...ADMIN_ONLY], [UserRole.CEO]: [CRM_READ, CRM_MARGIN, CRM_CONFIDENTIAL],
  } });
}

let listening = false;
/** The proforma module tells us when a document changes state. */
export function listenToErp(): void {
  if (listening) return;
  listening = true;
  eventBus.on('marketing.proforma.status', (e) => onProforma(e.payload.proformaId, String(e.payload.status), e.userId));
  eventBus.on('marketing.proforma.updated', (e) => onProformaUpdated(e.payload.proformaId, e.userId));
  eventBus.on('marketing.proforma.revised', (e) => onProformaRevised(e.payload.proformaId, e.payload.previousId, e.userId));
}

export function startCrm(): void {
  listenToErp();
  // One failing job never stops the others, and none of them overlaps with itself.
  const job = (name: string, fn: () => Promise<unknown>) => { let busy = false; return () => { if (busy) return; busy = true; void fn().catch((e) => console.error(`[CRM] ${name} failed:`, (e as Error).message)).finally(() => { busy = false; }); }; };
  const halfHour = job('scheduled run', async () => { await upgradePipeline(); await scheduledRun(); await remind(); });
  setTimeout(halfHour, 60_000).unref();
  setInterval(halfHour, 30 * 60_000).unref();
  setInterval(job('campaign batch', () => sendDue()), 60_000).unref();
}
