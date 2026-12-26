import { CrmAccount, CrmActivity, CrmAgentAction, CrmContact, CrmDeal, CrmSettings, ActionKind, AgentKey, BiText, ICrmAgentAction, ICrmDeal } from '../../models/Crm';
import { Company } from '../../models/Company';
import { ProformaCompany } from '../../models/ProformaCompany';
import { ApiError } from '../../common/ApiError';
import { PERMISSIONS } from '../../types';
import { DAY, bi, nameKey } from './crm.engine';
import { Ctx, Scored, createDeal, getPipeline, getSettings, liveAccount, liveDeal, mergeAccounts, moveDeal, need, oid, owners, scoreDeals, system, updateDeal } from './crm.core';
import { clientHealth, createQuote, renewals } from './crm.erp';
import { draftMessage } from './crm.ai';
import { fireIdle } from './crm.automation';

/**
 * AGENTS propose; the ACTION GATEWAY below is the only code that carries a
 * proposal out. An agent has no other way to change anything.
 */
export const RISK: Record<ActionKind, 'LOW' | 'MEDIUM' | 'HIGH'> = {
  CREATE_TASK: 'LOW', DRAFT_MESSAGE: 'LOW', ASSIGN_OWNER: 'MEDIUM', LINK_ERP: 'MEDIUM', CREATE_RENEWAL_DEAL: 'MEDIUM', MOVE_STAGE: 'MEDIUM', MERGE_ACCOUNTS: 'HIGH', CREATE_PROFORMA_DRAFT: 'HIGH',
};
export interface Proposal { kind: ActionKind; title: BiText; why: BiText; priority: number; payload: Record<string, unknown>; dedupeKey: string; accountId?: unknown; dealId?: unknown }
const PER_AGENT = 25;

// ── What each agent looks for ──────────────────────────────────────────────
interface World { deals: Scored[]; now: Date }
type Agent = (w: World) => Promise<Proposal[]>;

const taskFor = (d: Scored, key: string, priority: number, task: BiText, why: BiText): Proposal => ({
  kind: 'CREATE_TASK', title: bi(`${d.title}: ${task.en}`, `${d.title}፦ ${task.am}`), why, priority, dedupeKey: `${key}:${d._id}`, dealId: d._id, accountId: d.accountId,
  payload: { subject: d.account?.language === 'am' ? task.am : task.en, dueInDays: 1 },
});

const AGENT_RULES: Record<AgentKey, Agent> = {
  async QUALIFIER({ deals }) {
    const out: Proposal[] = []; const pipeline = await getPipeline();
    const team = await owners(); const load = new Map(team.map((o) => [o._id, deals.filter((d) => String(d.ownerId) === o._id).length]));
    const reachable = new Set((await CrmContact.find({ archivedAt: null, $or: [{ phone: { $ne: '' } }, { email: { $ne: '' } }] }).select('accountId').lean()).map((c) => String(c.accountId)));
    for (const d of deals) {
      if (!d.ownerId && team.length) {
        const pick = [...team].sort((a, b) => load.get(a._id)! - load.get(b._id)!)[0]; load.set(pick._id, load.get(pick._id)! + 1);
        out.push({ kind: 'ASSIGN_OWNER', title: bi(`Give "${d.title}" to ${pick.name}`, `"${d.title}"ን ለ${pick.name} ስጥ`), why: bi(`Nobody owns this deal. ${pick.name} has the fewest open deals.`, `ይህ ስምምነት ኃላፊ የለውም። ${pick.name} ያሉት ክፍት ስምምነቶች አነስተኛ ናቸው።`), priority: 90, payload: { ownerId: pick._id }, dedupeKey: `owner:${d._id}`, dealId: d._id, accountId: d.accountId });
      }
      if (d.facts.stageIndex !== 0) continue;
      const next = pipeline.stages[1];
      if (!d.needs.length && !d.monthlyValue && d.facts.ageDays >= 1) out.push(taskFor(d, 'needs', 60, bi('ask how many guards, which shifts and where', 'ስንት ጥበቃ፣ በየትኛው ፈረቃ እና የት እንደሆነ ጠይቅ'), bi('The lead has no guard posts or value yet, so it cannot be priced.', 'ጥያቄው የጥበቃ ብዛት ወይም ዋጋ ስለሌለው ዋጋ ማውጣት አይቻልም።')));
      else if (next && d.monthlyValue > 0 && d.lastActivityAt && reachable.has(String(d.accountId))) out.push({ kind: 'MOVE_STAGE', title: bi(`Move "${d.title}" to ${next.name.en}`, `"${d.title}"ን ወደ ${next.name.am} አዛውር`), why: bi('We can reach them, we have talked, and the need is clear.', 'ልናገኛቸው እንችላለን፣ ተነጋግረናል፣ ፍላጎቱም ግልጽ ነው።'), priority: 55, payload: { stage: next.key, from: d.stage }, dedupeKey: `qualify:${d._id}`, dealId: d._id, accountId: d.accountId });
    }
    return out;
  },

  async DATA_STEWARD() {
    const out: Proposal[] = [];
    const [accounts, clients, companies] = await Promise.all([CrmAccount.find({ archivedAt: null }).sort({ createdAt: 1 }).lean(), ProformaCompany.find().select('name tin').lean(), Company.find().select('name tin').lean()]);
    const taken = new Set(accounts.flatMap((a) => [String(a.proformaCompanyId), String(a.companyId)]));
    for (const [field, rows, what] of [['proformaCompanyId', clients, 'proforma client'], ['companyId', companies, 'client company']] as const) {
      const byTin = new Map((rows as any[]).filter((r) => r.tin).map((r) => [r.tin.toUpperCase(), r])); const byName = new Map((rows as any[]).map((r) => [nameKey(r.name), r]));
      for (const a of accounts) {
        if (a[field]) continue;
        const tinMatch = a.tin ? byTin.get(a.tin) : undefined; const m = tinMatch ?? byName.get(a.nameKey);
        if (!m || taken.has(String(m._id)) || (!tinMatch && a.tin && m.tin && a.tin !== m.tin.toUpperCase())) continue;
        out.push({ kind: 'LINK_ERP', title: bi(`Link ${a.name} to its ${what} record`, `${a.name}ን ከሲስተሙ መዝገብ ጋር አገናኝ`), why: tinMatch ? bi(`Same TIN as "${m.name}" in the ERP.`, `በሲስተሙ ካለው "${m.name}" ጋር ተመሳሳይ TIN አለው።`) : bi(`Same name as "${m.name}" in the ERP.`, `በሲስተሙ ካለው "${m.name}" ጋር ተመሳሳይ ስም አለው።`), priority: 45, payload: { field, id: String(m._id) }, dedupeKey: `link:${field}:${a._id}`, accountId: a._id });
      }
    }
    const seen = new Map<string, (typeof accounts)[number]>();
    for (const a of accounts) {
      const keys: [string, BiText][] = [];
      if (a.tin) keys.push([`t:${a.tin}`, bi('Same TIN', 'ተመሳሳይ TIN')]); if (a.nameKey) keys.push([`n:${a.nameKey}`, bi('Same name, written differently', 'ተመሳሳይ ስም በተለያየ አጻጻፍ')]); if (a.phoneKey) keys.push([`p:${a.phoneKey}`, bi('Same phone number', 'ተመሳሳይ ስልክ')]);
      const hit = keys.find(([k]) => seen.has(k));
      if (hit) {
        const keep = seen.get(hit[0])!;
        const clash = (['companyId', 'proformaCompanyId'] as const).some((k) => keep[k] && a[k] && String(keep[k]) !== String(a[k])) || (keep.tin && a.tin && keep.tin !== a.tin);
        if (!clash) out.push({ kind: 'MERGE_ACCOUNTS', title: bi(`Merge "${a.name}" into "${keep.name}"`, `"${a.name}"ን ከ"${keep.name}" ጋር አዋህድ`), why: hit[1], priority: 50, payload: { into: String(keep._id), from: String(a._id) }, dedupeKey: `merge:${keep._id}:${a._id}`, accountId: keep._id });
      } else keys.forEach(([k]) => seen.set(k, a));
    }
    return out;
  },

  async FOLLOW_UP({ deals }) {
    const { followUpDays } = await getSettings();
    const blocked = new Set<string>(); const people = await CrmContact.find({ archivedAt: null }).select('accountId doNotContact').lean();
    for (const id of new Set(people.map((p) => String(p.accountId)))) if (people.filter((p) => String(p.accountId) === id).every((p) => p.doNotContact)) blocked.add(id);
    const drafts = new Set((await CrmActivity.find({ type: 'DRAFT' }).select('dealId').lean()).map((a) => String(a.dealId)));
    return deals.filter((d) => (d.facts.daysSinceContact ?? d.facts.ageDays) >= followUpDays && d.facts.nextStep !== 'PLANNED' && !blocked.has(String(d.accountId)) && !drafts.has(String(d._id))).map((d) => {
      const quiet = d.facts.daysSinceContact ?? d.facts.ageDays;
      return { kind: 'DRAFT_MESSAGE' as const, title: bi(`Write a follow-up for "${d.title}"`, `ለ"${d.title}" የክትትል መልእክት ጻፍ`), why: d.facts.daysSinceContact === null ? bi(`Nobody has contacted them since the lead arrived ${quiet} days ago.`, `ጥያቄው ከደረሰ ${quiet} ቀናት ጀምሮ ማንም አላነጋገራቸውም።`) : bi(`No contact for ${quiet} days and no next step planned.`, `ለ${quiet} ቀናት ግንኙነት የለም፣ ቀጣይ እርምጃም አልታቀደም።`), priority: 70 + Math.min(15, Math.round(d.value / 1e6)), payload: {}, dedupeKey: `follow:${d._id}`, dealId: d._id, accountId: d.accountId };
    });
  },

  async DEAL_RISK({ deals }) {
    const TASK: Record<string, BiText> = {
      close: bi('confirm a new start date with the client', 'ከደንበኛው ጋር አዲስ የመጀመሪያ ቀን አረጋግጥ'), expired: bi('renew the expired proforma', 'ጊዜው ያለፈበትን ፕሮፎርማ አድስ'),
      stuck: bi('decide: push forward or close it', 'ወደፊት ይቀጥል ወይስ ይዘጋ ወስን'), blocker: bi('talk with the person who is against it', 'ከሚቃወመው ሰው ጋር ተነጋገር'),
    };
    return deals.flatMap((d) => {
      const r = d.risks.find((x: any) => x.level === 'HIGH' && TASK[x.key]);
      return r ? [taskFor(d, `risk:${r.key}`, 75 + Math.min(15, Math.round(d.value / 1e6)), TASK[r.key], bi(`${r.text.en}. Win chance is now ${d.chance}%.`, `${r.text.am}። የመሳካት ዕድሉ አሁን ${d.chance}% ነው።`))] : [];
    });
  },

  async QUOTE({ deals }) {
    return deals.filter((d) => d.needs.length && ['NONE'].includes(d.facts.proforma)).map((d) => d.account?.proformaCompanyId && d.siteName
      ? { kind: 'CREATE_PROFORMA_DRAFT' as const, title: bi(`Prepare a proforma for "${d.title}"`, `ለ"${d.title}" ፕሮፎርማ አዘጋጅ`), why: bi('Posts, prices, client and site are all known. You can check the draft before it is issued.', 'የጥበቃ ቦታ፣ ዋጋ፣ ደንበኛ እና ሳይት ሁሉም ይታወቃሉ። ከመላኩ በፊት ረቂቁን ማየት ይችላሉ።'), priority: 80, payload: {}, dedupeKey: `quote:${d._id}`, dealId: d._id, accountId: d.accountId }
      : taskFor(d, 'quote-info', 65, !d.siteName ? bi('add the site name so the proforma can be made', 'ፕሮፎርማ ለማዘጋጀት የሳይቱን ስም አስገባ') : bi('get the TIN and address so the proforma can be made', 'ፕሮፎርማ ለማዘጋጀት TIN እና አድራሻ ጠይቅ'), bi('The posts are priced, but the proforma still needs this.', 'የጥበቃ ቦታዎቹ ዋጋ ወጥቶላቸዋል፣ ፕሮፎርማው ግን ይህን ይፈልጋል።')));
  },

  async RENEWAL({ deals, now }) {
    const out: Proposal[] = []; const due = await renewals(now);
    for (const { account: a, health: h } of due) {
      if (h.renewing) continue;
      out.push({ kind: 'CREATE_RENEWAL_DEAL', title: bi(`Start the renewal with ${a.name}`, `ከ${a.name} ጋር እድሳት ጀምር`), why: h.daysLeft < 0 ? bi(`The agreement ended ${-h.daysLeft} days ago and ${h.actual} guards are still there.`, `ውሉ ከ${-h.daysLeft} ቀናት በፊት አብቅቷል፣ ${h.actual} ጥበቃዎች ግን አሁንም እዚያ ናቸው።`) : bi(`The agreement ends in ${h.daysLeft} days. ${h.agreed} guards depend on it.`, `ውሉ በ${h.daysLeft} ቀናት ያበቃል። ${h.agreed} ጥበቃዎች በእሱ ላይ ይመካሉ።`), priority: h.daysLeft <= 30 ? 95 : 78, payload: { endsAt: h.endsAt }, dedupeKey: `renew:${a._id}:${h.endsAt.toISOString().slice(0, 10)}`, accountId: a._id });
    }
    const clients = await CrmAccount.find({ companyId: { $ne: null }, archivedAt: null, status: 'CUSTOMER' }); const health = await clientHealth(clients, now);
    const open = new Set(deals.map((d) => String(d.accountId))); const growth: { p: Proposal; size: number }[] = [];
    for (const a of clients) {
      const h = health.get(String(a._id)); if (!h) continue;
      if (h.short >= 2 && h.short / h.agreed >= 0.2) out.push({ kind: 'CREATE_TASK', title: bi(`Call ${a.name} about ${h.short} missing guards`, `ስለጎደሉት ${h.short} ጥበቃዎች ለ${a.name} ደውል`), why: bi(`${h.actual} of ${h.agreed} agreed guards are assigned. Speak first, before they complain.`, `ከ${h.agreed} ስምምነት ጥበቃዎች የተመደቡት ${h.actual} ናቸው። ቅሬታ ከመምጣቱ በፊት አነጋግሯቸው።`), priority: 82, payload: { subject: `Call about ${h.short} missing guards`, dueInDays: 1 }, dedupeKey: `short:${a._id}`, accountId: a._id });
      else if (h.score >= 90 && !open.has(String(a._id)) && (!a.lastActivityAt || now.getTime() - a.lastActivityAt.getTime() > 45 * DAY)) growth.push({ size: h.agreed, p: { kind: 'CREATE_TASK', title: bi(`Ask ${a.name} about other sites`, `${a.name}ን ስለ ሌሎች ሳይቶች ጠይቅ`), why: bi(`A healthy client with ${h.sites.length} site(s) and no open deal.`, `${h.sites.length} ሳይት ያለው ጤናማ ደንበኛ፣ ክፍት ስምምነት የለውም።`), priority: 30, payload: { subject: 'Ask about other sites that need guards', dueInDays: 5 }, dedupeKey: `grow:${a._id}`, accountId: a._id } });
    }
    return [...out, ...growth.sort((x, y) => y.size - x.size).slice(0, 3).map((g) => g.p)];
  },
};

// ── Running the agents ─────────────────────────────────────────────────────
export async function runAgents(ctx: Ctx, now = new Date()) {
  const settings = await getSettings();
  const deals = await scoreDeals({ status: 'OPEN' }, now);
  let proposed = 0; let done = 0; const errors: string[] = [];
  for (const [agent, rule] of Object.entries(AGENT_RULES) as [AgentKey, Agent][]) {
    const mode = settings.autonomy?.[agent] ?? 'SUGGEST';
    if (mode === 'OFF') { await CrmAgentAction.updateMany({ agent, status: 'PROPOSED' }, { status: 'EXPIRED' }); continue; }
    let found: Proposal[];
    try { found = (await rule({ deals, now })).sort((a, b) => b.priority - a.priority).slice(0, PER_AGENT); }
    catch (e) { errors.push(`${agent}: ${(e as Error).message}`); console.error('[CRM] agent failed:', agent, e); continue; }
    // A suggestion whose reason has gone away disappears by itself.
    await CrmAgentAction.updateMany({ agent, status: 'PROPOSED', dedupeKey: { $nin: found.map((p) => p.dedupeKey) } }, { status: 'EXPIRED' });
    const since = (days: number) => ({ $gte: new Date(now.getTime() - days * DAY) });
    const recent = new Set((await CrmAgentAction.find({ dedupeKey: { $in: found.map((p) => p.dedupeKey) }, $or: [{ status: 'PROPOSED' }, { status: 'DISMISSED', decidedAt: since(14) }, { status: 'EXECUTED', decidedAt: since(7) }, { status: 'FAILED', decidedAt: since(1) }] }).select('dedupeKey').lean()).map((a) => a.dedupeKey));
    for (const p of found) {
      if (recent.has(p.dedupeKey)) continue;
      const risk = RISK[p.kind];
      let action: ICrmAgentAction;
      try { action = await CrmAgentAction.create({ ...p, agent, risk, status: 'PROPOSED' }); }
      catch (e: any) { if (e?.code === 11000) continue; throw e; } // Another run proposed it first.
      proposed++;
      if (mode === 'AUTO' && risk !== 'HIGH') { const r = await carryOut(action, { ...ctx, userId: undefined, permissions: [], by: agent }, true); if (r.status === 'EXECUTED') { done++; proposed--; } }
    }
  }
  await CrmSettings.updateOne({ key: 'main' }, { lastAgentRunAt: now });
  return { proposed, done, errors };
}

// ── The action gateway ─────────────────────────────────────────────────────
async function execute(a: ICrmAgentAction, ctx: Ctx): Promise<string> {
  const p = a.payload as Record<string, any>;
  switch (a.kind) {
    case 'CREATE_TASK': {
      const deal = a.dealId ? await liveDeal(a.dealId) : null; const account = await liveAccount(a.accountId);
      const t = await CrmActivity.create({ type: 'TASK', accountId: account._id, dealId: deal?._id ?? null, subject: String(p.subject).slice(0, 300), dueAt: new Date(Date.now() + (Number(p.dueInDays) || 1) * DAY), ownerId: deal?.ownerId ?? account.ownerId ?? ctx.userId ?? null, createdBy: ctx.userId || null, by: a.agent });
      return `task:${t._id}`;
    }
    case 'DRAFT_MESSAGE': return `draft:${(await draftMessage(a.dealId, {}, { ...ctx, by: a.agent })).draft._id}`;
    case 'ASSIGN_OWNER': {
      const d = await liveDeal(a.dealId);
      if (d.ownerId) throw ApiError.conflict('Someone already took this deal');
      await updateDeal(d._id, { ownerId: p.ownerId }, ctx); return 'assigned';
    }
    case 'MOVE_STAGE': await moveDeal(a.dealId, p.stage, p.from, { ...ctx, by: a.agent }); return 'moved';
    case 'LINK_ERP': {
      const field = p.field === 'companyId' ? 'companyId' : 'proformaCompanyId';
      const target: any = field === 'companyId' ? await Company.findById(oid(p.id)).select('_id tin') : await ProformaCompany.findById(oid(p.id)).select('_id tin');
      if (!target) throw ApiError.notFound('That ERP record no longer exists');
      const account = await liveAccount(a.accountId);
      if (account[field]) throw ApiError.conflict('This client is already linked');
      account[field] = target._id; account.tin ||= target.tin || ''; if (field === 'companyId') account.status = 'CUSTOMER';
      await account.save(); return 'linked';
    }
    case 'CREATE_RENEWAL_DEAL': {
      const account = await liveAccount(a.accountId);
      if (await CrmDeal.exists({ accountId: account._id, status: 'OPEN', kind: 'RENEWAL', archivedAt: null })) throw ApiError.conflict('A renewal is already open for this client');
      const last: ICrmDeal | null = await CrmDeal.findOne({ accountId: account._id, status: 'WON', archivedAt: null }).sort({ closedAt: -1 });
      const d = await createDeal({ accountId: account._id, title: `${account.name}: renewal`, kind: 'RENEWAL', source: 'Existing client', expectedCloseDate: p.endsAt, siteName: last?.siteName, siteAddress: last?.siteAddress, contractMonths: last?.contractMonths ?? 12 }, ctx, last ? ({ needs: last.needs, monthlyValue: last.monthlyValue, value: last.value } as any) : {});
      await system(account._id, d._id, 'Renewal opened', a.agent, ctx); return `deal:${d._id}`;
    }
    case 'MERGE_ACCOUNTS': await mergeAccounts(p.into, p.from, ctx); return 'merged';
    case 'CREATE_PROFORMA_DRAFT': return `proforma:${(await createQuote(a.dealId, {}, ctx))._id}`;
  }
}
async function carryOut(a: ICrmAgentAction, ctx: Ctx, auto: boolean) {
  // Claim it first, so two people approving at once cannot run it twice.
  const mine = await CrmAgentAction.findOneAndUpdate({ _id: a._id, status: 'PROPOSED' }, { status: 'EXECUTED', auto, decidedBy: ctx.userId || null, decidedAt: new Date() }, { new: true });
  if (!mine) throw ApiError.conflict('Someone already decided on this suggestion');
  try { mine.result = await execute(mine, ctx); } catch (e) { mine.status = 'FAILED'; mine.result = (e as Error).message; await mine.save(); if (!auto) throw e; return mine; }
  await mine.save(); return mine;
}
export async function decide(id: unknown, approve: boolean, ctx: Ctx) {
  const a = await CrmAgentAction.findById(oid(id, 'suggestion'));
  if (!a) throw ApiError.notFound('Suggestion not found');
  if (a.status !== 'PROPOSED') throw ApiError.conflict('Someone already decided on this suggestion');
  if (!approve) return (await CrmAgentAction.findOneAndUpdate({ _id: a._id, status: 'PROPOSED' }, { status: 'DISMISSED', decidedBy: ctx.userId || null, decidedAt: new Date() }, { new: true })) ?? a;
  if (a.kind === 'MERGE_ACCOUNTS') need(ctx, 'merge clients', PERMISSIONS.CRM_MANAGE);
  if (a.kind === 'CREATE_PROFORMA_DRAFT') need(ctx, 'create proformas', PERMISSIONS.SERVICE_MANAGE, PERMISSIONS.PROFORMA_ISSUE);
  return carryOut(a, ctx, false);
}

/** Every 6 hours. The claim makes sure only one server process does it. */
export async function scheduledRun(now = new Date()) {
  await getSettings();
  const claimed = await CrmSettings.findOneAndUpdate({ key: 'main', $or: [{ lastAgentRunAt: null }, { lastAgentRunAt: { $lte: new Date(now.getTime() - 6 * 3_600_000) } }] }, { lastAgentRunAt: now });
  if (!claimed) return null;
  await fireIdle(now);
  return runAgents({ permissions: [], by: 'SCHEDULE' }, now);
}
