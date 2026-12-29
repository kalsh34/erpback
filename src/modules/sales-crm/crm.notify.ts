import { CrmReminder } from '../../models/CrmSales';
import { NotificationService } from '../notifications/notification.service';
import { User } from '../../models/User';
import { computeEffectivePermissions } from '../../middleware/rbac';
import type { Permission } from '../../types';
import { NotifyKey, getConfig } from './crm.config';

/**
 * CRM NOTIFICATIONS go through the ERP's own bell. Every kind can be switched
 * off in Settings, and a `key` makes sure one person hears one thing once.
 */
export interface Message { title: string; message: string; type?: 'INFO' | 'SUCCESS' | 'WARNING' | 'ERROR'; link?: string }
export async function usersWith(...permissions: Permission[]): Promise<string[]> {
  const rows = await User.find({ isActive: true }).select('role moduleGrants moduleDenies accessSet accessModules accessActions').lean();
  return rows.filter((u) => { const p = computeEffectivePermissions(u as any); return permissions.some((x) => p.includes(x)); }).map((u) => String(u._id));
}
export async function tell(kind: NotifyKey, to: (unknown | null | undefined)[], m: Message, key?: string): Promise<number> {
  if (!(await getConfig()).notify[kind]) return 0;
  let sent = 0;
  for (const userId of [...new Set(to.filter(Boolean).map(String))]) {
    if (key) { try { await CrmReminder.create({ key, userId }); } catch (e: any) { if (e?.code === 11000) continue; throw e; } }
    await NotificationService.create({ userId, title: m.title, message: m.message.slice(0, 900), type: m.type ?? 'INFO', link: m.link } as any); sent++;
  }
  return sent;
}
