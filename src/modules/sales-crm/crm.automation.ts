import { CrmAccount, CrmActivity, CrmAgentAction, CrmAutomation, CrmDeal, ICrmDeal, Trigger } from '../../models/Crm';
import { NotificationService } from '../notifications/notification.service';
import { PERMISSIONS } from '../../types';
import { DAY, bi } from './crm.engine';

/**
 * AUTOMATION RULES: "when X happens, do Y". Actions never fire another rule, so
 * rules cannot loop. A failing rule is recorded and never blocks the sale itself.
 */
export async function fire(trigger: Trigger, deal: ICrmDeal, onlyRule?: unknown): Promise<void> {
  const rules = await CrmAutomation.find({ enabled: true, trigger, ...(onlyRule ? { _id: onlyRule } : {}) });
  for (const r of rules) {
    if (r.stage && r.stage !== deal.stage) continue;
    if (r.minValue && deal.value < r.minValue) continue;
    const client = /\{client\}/.test(r.text || r.name) ? (await CrmAccount.findById(deal.accountId).select('name').lean())?.name ?? '' : '';
    const words: Record<string, string> = { deal: deal.title, code: deal.code, client };
    const text = (r.text || r.name).replace(/\{(deal|code|client)\}/g, (_, k) => words[k]).slice(0, 300);
    const link = `/crm/deals/${deal._id}`;
    let status: 'EXECUTED' | 'FAILED' = 'EXECUTED'; let result = '';
    try {
      if (r.action === 'CREATE_TASK') {
        await CrmActivity.create({ type: 'TASK', accountId: deal.accountId, dealId: deal._id, subject: text, dueAt: new Date(Date.now() + r.dueInDays * DAY), ownerId: r.ownerId || deal.ownerId || null, by: 'AUTOMATION' });
      } else if (r.action === 'NOTIFY_OWNER') {
        const to = r.ownerId || deal.ownerId;
        if (to) await NotificationService.create({ userId: String(to), title: 'CRM', message: text, link }); else result = 'The deal has no owner';
      } else if (r.action === 'NOTIFY_OPERATIONS') {
        result = `${await NotificationService.createForPermission(PERMISSIONS.GUARD_ASSIGN_SITE, { title: 'CRM', message: text })} people notified`;
      } else if (r.ownerId) {
        await CrmDeal.updateOne({ _id: deal._id }, { ownerId: r.ownerId });
      }
      await CrmAutomation.updateOne({ _id: r._id }, { $inc: { runs: 1 } });
    } catch (e) { status = 'FAILED'; result = (e as Error).message; }
    await CrmAgentAction.create({
      agent: 'AUTOMATION', kind: r.action === 'ASSIGN_OWNER' ? 'ASSIGN_OWNER' : 'CREATE_TASK', risk: 'LOW', status, auto: true, title: bi(text, text), why: bi(`Rule: ${r.name}`, `ደንብ፦ ${r.name}`),
      dedupeKey: `rule:${r._id}:${deal._id}:${trigger}`, accountId: deal.accountId, dealId: deal._id, decidedAt: new Date(), result,
    }).catch((e) => console.error('[CRM] rule log:', (e as Error).message));
  }
}

/** Rules for quiet deals. Each rule speaks once per quiet period, not on every run. */
export async function fireIdle(now = new Date()): Promise<void> {
  for (const r of await CrmAutomation.find({ enabled: true, trigger: 'DEAL_IDLE' })) {
    const before = new Date(now.getTime() - r.idleDays * DAY);
    const deals = await CrmDeal.find({ status: 'OPEN', archivedAt: null, $or: [{ lastActivityAt: { $lte: before } }, { lastActivityAt: null, createdAt: { $lte: before } }] }).limit(200);
    for (const d of deals) {
      const since = d.lastActivityAt ?? d.createdAt;
      if (await CrmAgentAction.exists({ dedupeKey: `rule:${r._id}:${d._id}:DEAL_IDLE`, createdAt: { $gte: since } })) continue;
      await fire('DEAL_IDLE', d, r._id);
    }
  }
}
