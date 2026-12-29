import { CrmAccount, CrmActivity, CrmDeal } from '../../models/Crm';
import { CrmContract, CrmIssue, CrmTender } from '../../models/CrmSales';
import { Proforma, ProformaStatus } from '../../models/Proforma';
import { PERMISSIONS } from '../../types';
import { DAY } from './crm.engine';
import { getConfig } from './crm.config';
import { BEFORE_SUBMISSION } from './crm.tenders';
import { tell, usersWith } from './crm.notify';
import { daysUntil } from './crm.dates';

/**
 * REMINDERS. Runs every half hour and may run twice: the key of each reminder
 * names the record and the reason, so each person hears it exactly once.
 */
const iso = (d: Date) => new Date(d).toISOString().slice(0, 10);
export async function remind(now = new Date()): Promise<number> {
  const cfg = await getConfig(); let sent = 0; const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());

  // Tasks and next steps that are due.
  for (const t of await CrmActivity.find({ type: 'TASK', doneAt: null, ownerId: { $ne: null }, dueAt: { $ne: null, $lte: now, $gte: new Date(now.getTime() - 30 * DAY) } }).limit(500).lean()) sent += await tell('tasks', [t.ownerId], { title: 'Task due', message: t.subject || 'A follow-up is due', link: t.dealId ? `/crm/deals/${t.dealId}` : `/crm/clients/${t.accountId}` }, `task:${t._id}:${iso(t.dueAt!)}`);
  const deals = await CrmDeal.find({ status: 'OPEN', archivedAt: null, ownerId: { $ne: null } }).select('title ownerId nextStep nextStepAt createdAt hold lastActivityAt').lean();
  for (const d of deals) {
    const link = `/crm/deals/${d._id}`; const paused = d.hold && !(d.hold.until && new Date(d.hold.until) <= now);
    if (d.hold?.until && new Date(d.hold.until) <= now) sent += await tell('tasks', [d.ownerId], { title: 'Look at this deal again', message: `${d.title} was put on hold until today.`, link }, `hold:${d._id}:${iso(d.hold.until)}`);
    if (paused) continue;
    if (d.nextStep && d.nextStepAt && d.nextStepAt <= now) sent += await tell('tasks', [d.ownerId], { title: 'Next step is due', message: `${d.title}: ${d.nextStep}`, link }, `next:${d._id}:${iso(d.nextStepAt)}`);
    else if (!d.nextStep && now.getTime() - d.createdAt.getTime() > 2 * DAY) sent += await tell('noNextStep', [d.ownerId], { title: 'No next step', message: `${d.title} has no next step. Decide what happens now.`, type: 'WARNING', link }, `none:${d._id}:${iso(d.lastActivityAt ?? d.createdAt)}`);
  }

  // Active clients nobody has spoken to.
  const quiet = new Date(now.getTime() - cfg.followUp.clientQuietDays * DAY);
  for (const a of await CrmAccount.find({ archivedAt: null, status: 'CUSTOMER', ownerId: { $ne: null }, createdAt: { $lte: quiet }, $or: [{ lastActivityAt: null }, { lastActivityAt: { $lte: quiet } }] }).select('name ownerId lastActivityAt createdAt').limit(300).lean()) sent += await tell('quietClients', [a.ownerId], { title: 'Quiet client', message: `Nobody has spoken with ${a.name} for more than ${cfg.followUp.clientQuietDays} days.`, link: `/crm/clients/${a._id}` }, `quiet:${a._id}:${iso(a.lastActivityAt ?? a.createdAt)}`);

  // Proformas without an answer, and proformas that are about to expire.
  const waiting = await Proforma.find({ status: ProformaStatus.ISSUED, validityDate: { $gte: today } }).select('number validityDate followUpAt').lean();
  const owners = new Map((await CrmDeal.find({ proformaIds: { $in: waiting.map((p) => p._id) }, status: 'OPEN', archivedAt: null }).select('proformaIds ownerId title').lean()).flatMap((d) => d.proformaIds.map((p) => [String(p), d] as const)));
  for (const p of waiting) {
    const d = owners.get(String(p._id)); if (!d?.ownerId) continue; const link = `/marketing/proformas/${p._id}`; const left = daysUntil(today, new Date(p.validityDate));
    if (left <= cfg.proforma.expiryWarnDays) sent += await tell('proformas', [d.ownerId], { title: 'Proforma expires soon', message: `${p.number} for ${d.title} is valid until ${iso(p.validityDate)}.`, type: 'WARNING', link }, `pf-end:${p._id}`);
    else if (p.followUpAt && p.followUpAt <= now) sent += await tell('proformas', [d.ownerId], { title: 'Ask about the proforma', message: `${p.number} for ${d.title} has no answer yet.`, link }, `pf-ask:${p._id}:${iso(p.followUpAt)}`);
  }

  // Tender deadlines, with what is still missing.
  const far = Math.max(...cfg.tender.reminderDays);
  for (const t of await CrmTender.find({ archivedAt: null, status: { $in: BEFORE_SUBMISSION }, deadline: { $gte: now, $lte: new Date(now.getTime() + (far + 1) * DAY) } }).lean()) {
    const left = Math.floor((t.deadline.getTime() - now.getTime()) / DAY); const step = [...cfg.tender.reminderDays].sort((a, b) => a - b).find((n) => left <= n); if (step === undefined) continue; const missing = t.checklist.filter((c) => c.required && c.state === 'MISSING').length;
    sent += await tell('tenders', [t.officerId, ...(left <= 3 ? t.reviewerIds : [])], { title: left < 1 ? 'Tender closes within a day' : `Tender closes in ${left} day(s)`, message: `${t.code}: ${t.title}.${missing ? ` ${missing} document(s) are still missing.` : ''}`, type: left <= 3 ? 'WARNING' : 'INFO', link: `/crm/tenders/${t._id}` }, `tender:${t._id}:${t.deadline.getTime()}:${step}`);
  }

  // Agreements that end soon. Without a responsible person, those who approve agreements hear it.
  const managers = await usersWith(PERMISSIONS.CRM_CONTRACT_APPROVE); const last = Math.max(...cfg.contract.reminderDays);
  for (const c of await CrmContract.find({ status: 'ACTIVE', end: { $gte: today, $lte: new Date(today.getTime() + (last + 1) * DAY) } }).select('number title end renewalOwnerId noticeDays').lean()) {
    const left = daysUntil(today, c.end); const step = [...cfg.contract.reminderDays].sort((a, b) => a - b).find((n) => left <= n); if (step === undefined) continue;
    sent += await tell('contracts', c.renewalOwnerId ? [c.renewalOwnerId] : managers, { title: `Agreement ends in ${left} day(s)`, message: `${c.number}: ${c.title}`, type: step <= 30 ? 'WARNING' : 'INFO', link: `/crm/contracts/${c._id}` }, `contract:${c._id}:${iso(c.end)}:${step}`);
  }

  // Client matters past their deadline.
  for (const i of await CrmIssue.find({ status: { $ne: 'RESOLVED' }, dueAt: { $ne: null, $lte: now } }).limit(300).lean()) sent += await tell('issues', [i.ownerId], { title: i.type === 'COMPLAINT' ? 'Complaint is overdue' : 'Client matter is overdue', message: `${i.code}: ${i.title}`, type: 'WARNING', link: `/crm/clients/${i.accountId}?tab=care` }, `issue:${i._id}:${iso(i.dueAt!)}`);
  return sent;
}
