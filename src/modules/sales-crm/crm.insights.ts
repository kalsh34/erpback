import { CrmAccount, CrmActivity, CrmContact, CrmDeal } from '../../models/Crm';
import { BiText } from '../../models/Crm';
import { DAY, bi, daysBetween, forecast, round2 } from './crm.engine';
import { CONTACT_TYPES, Ctx, Scored, getPipeline, getSettings, hiddenDeals, scoreDeals, visible, withoutCosts } from './crm.core';

const monthKey = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}`;
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);

/** Overdue deals still count: they are expected in the current month. */
export function forecastMonths(open: Scored[], won: Scored[], months: number, now: Date) {
  return Array.from({ length: months }, (_, i) => {
    const m = monthKey(new Date(now.getFullYear(), now.getMonth() + i, 1)); const current = i === 0;
    const mine = open.filter((d) => d.expectedCloseDate && (monthKey(new Date(d.expectedCloseDate)) === m || (current && new Date(d.expectedCloseDate) < now && monthKey(new Date(d.expectedCloseDate)) < m)));
    return { month: m, count: mine.length, ...forecast(mine, current ? won.filter((d) => monthKey(new Date(d.closedAt)) === m).reduce((s, d) => s + d.value, 0) : 0) };
  });
}

export async function insights(ctx: Ctx, now = new Date()): Promise<Record<string, any>> {
  const [open, closed, pipeline, settings, contacts, touches] = await Promise.all([
    scoreDeals({ status: 'OPEN', ...visible(ctx) }, now), scoreDeals({ status: { $in: ['WON', 'LOST'] }, ...visible(ctx) }, now), getPipeline(), getSettings(),
    CrmContact.aggregate([{ $match: { archivedAt: null } }, { $group: { _id: '$accountId', n: { $sum: 1 } } }]), CrmActivity.aggregate([{ $match: { type: { $in: CONTACT_TYPES }, dealId: { $ne: null } } }, { $group: { _id: '$dealId', n: { $sum: 1 }, first: { $min: '$at' } } }]),
  ]);
  const recent = closed.filter((d) => daysBetween(new Date(d.closedAt), now) <= 365);
  const won = recent.filter((d) => d.status === 'WON'); const lost = recent.filter((d) => d.status === 'LOST');
  const winRate = recent.length ? won.length / recent.length : 0;
  const cycle = avg(won.map((d) => Math.max(0, daysBetween(new Date(d.createdAt), new Date(d.closedAt)))));
  const averageWon = avg(won.map((d) => d.value));
  const stages = pipeline.stages.map((s) => {
    const mine = open.filter((d) => d.stage === s.key);
    const reached = recent.filter((d) => d.stageHistory.some((h: any) => h.stage === s.key)); const reachedWon = reached.filter((d) => d.status === 'WON').length;
    return { key: s.key, name: s.name, color: s.color, count: mine.length, value: round2(mine.reduce((x, d) => x + d.value, 0)), weighted: round2(mine.reduce((x, d) => x + (d.value * d.chance) / 100, 0)), slow: mine.filter((d) => d.facts.daysInStage > s.slaDays).length, reached: reached.length, winRate: reached.length ? Math.round((reachedWon / reached.length) * 100) : null };
  });
  const group = (rows: Scored[], key: (d: Scored) => string) => {
    const m = new Map<string, { name: string; open: number; won: number; lost: number; value: number }>();
    for (const d of rows) { const k = key(d); if (!k) continue; const r = m.get(k) ?? { name: k, open: 0, won: 0, lost: 0, value: 0 }; if (d.status === 'OPEN') r.open++; else if (d.status === 'WON') { r.won++; r.value = round2(r.value + d.value); } else r.lost++; m.set(k, r); }
    return [...m.values()].map((r) => ({ ...r, winRate: r.won + r.lost ? Math.round((r.won / (r.won + r.lost)) * 100) : null })).sort((a, b) => b.value - a.value || b.won - a.won || b.open - a.open);
  };
  const reasons = new Map<string, { reason: string; count: number; value: number }>();
  for (const d of lost) { const r = reasons.get(d.lostReason) ?? { reason: d.lostReason, count: 0, value: 0 }; r.count++; r.value = round2(r.value + d.value); reasons.set(d.lostReason, r); }
  const months = Array.from({ length: 6 }, (_, i) => monthKey(new Date(now.getFullYear(), now.getMonth() - 5 + i, 1))).map((m) => ({ month: m, won: round2(won.filter((d) => monthKey(new Date(d.closedAt)) === m).reduce((s, d) => s + d.value, 0)), lost: round2(lost.filter((d) => monthKey(new Date(d.closedAt)) === m).reduce((s, d) => s + d.value, 0)) }));
  const fc = forecastMonths(open, won, 6, now);
  const total = open.reduce((s, d) => s + d.value, 0);

  // What winning deals have in common. Only shown when there are enough of both.
  const contactCount = new Map(contacts.map((c: any) => [String(c._id), c.n as number])); const touch = new Map(touches.map((t: any) => [String(t._id), t]));
  const side = (rows: Scored[]) => ({ people: round2(avg(rows.map((d) => contactCount.get(String(d.accountId)) ?? 0))), talks: round2(avg(rows.map((d) => touch.get(String(d._id))?.n ?? 0))), firstReplyDays: round2(avg(rows.filter((d) => touch.has(String(d._id))).map((d) => Math.max(0, daysBetween(new Date(d.createdAt), new Date(touch.get(String(d._id)).first)))))), days: Math.round(avg(rows.map((d) => Math.max(0, daysBetween(new Date(d.createdAt), new Date(d.closedAt)))))) });
  const playbook = won.length >= 5 && lost.length >= 5 ? { won: side(won), lost: side(lost) } : null;

  const notes: { tone: 'good' | 'warn'; text: BiText }[] = [];
  const pct = (n: number) => `${Math.round(n * 100)}%`;
  const slow = [...stages].sort((a, b) => b.slow - a.slow)[0];
  if (slow?.slow >= 2) notes.push({ tone: 'warn', text: bi(`${slow.slow} deals are waiting too long in ${slow.name.en}.`, `${slow.slow} ስምምነቶች በ${slow.name.am} ከሚገባው በላይ ቆይተዋል።`) });
  const biggest = [...open].sort((a, b) => b.value - a.value)[0];
  if (biggest && open.length >= 3 && total && biggest.value / total > 0.4) notes.push({ tone: 'warn', text: bi(`One deal, ${biggest.title}, is ${pct(biggest.value / total)} of everything open.`, `${biggest.title} የሚለው አንድ ስምምነት ብቻ ከክፍት ሥራው ${pct(biggest.value / total)} ነው።`) });
  const undated = open.filter((d) => !d.expectedCloseDate).length;
  if (undated) notes.push({ tone: 'warn', text: bi(undated === 1 ? '1 open deal has no expected close date, so it is not in the forecast.' : `${undated} open deals have no expected close date, so they are not in the forecast.`, `${undated} ክፍት ስምምነቶች የሚጠበቅ የመዝጊያ ቀን ስለሌላቸው በትንበያው ውስጥ የሉም።`) });
  if (settings.monthlyTarget && fc[0].expected < settings.monthlyTarget) notes.push({ tone: 'warn', text: bi(`This month is heading for ${pct(fc[0].expected / settings.monthlyTarget)} of the target.`, `ይህ ወር ወደ ግቡ ${pct(fc[0].expected / settings.monthlyTarget)} እያመራ ነው።`) });
  const sources = group([...open, ...recent], (d) => d.source); const best = sources.filter((s) => s.won + s.lost >= 5).sort((a, b) => b.winRate! - a.winRate!)[0];
  if (best && best.winRate! > winRate * 100 + 10) notes.push({ tone: 'good', text: bi(`Leads from ${best.name} are won most often: ${best.winRate}%.`, `ከ${best.name} የሚመጡ ጥያቄዎች በብዛት ይሳካሉ፦ ${best.winRate}%።`) });
  const topReason = [...reasons.values()].sort((a, b) => b.count - a.count)[0];
  if (topReason && topReason.count >= 3) notes.push({ tone: 'warn', text: bi(`Most common reason for losing: ${topReason.reason} (${topReason.count} deals).`, `በብዛት የምንሸነፍበት ምክንያት፦ ${topReason.reason} (${topReason.count} ስምምነቶች)።`) });

  return { open: { count: open.length, value: round2(total), monthly: round2(open.reduce((s, d) => s + d.monthlyValue, 0)), weighted: round2(open.reduce((s, d) => s + (d.value * d.chance) / 100, 0)), atRisk: open.filter((d) => d.atRisk).length, atRiskValue: round2(open.filter((d) => d.atRisk).reduce((s, d) => s + d.value, 0)) },
    year: { won: won.length, lost: lost.length, wonValue: round2(won.reduce((s, d) => s + d.value, 0)), winRate: recent.length ? Math.round(winRate * 100) : null, cycleDays: won.length ? Math.round(cycle) : null, perDay: won.length && cycle >= 1 ? round2((open.length * winRate * averageWon) / cycle) : null },
    stages, forecast: fc, target: settings.monthlyTarget, months, reasons: [...reasons.values()].sort((a, b) => b.count - a.count), sources, owners: group([...open, ...recent], (d) => d.ownerName), playbook, notes };
}

export async function kpis(ctx: Ctx, now = new Date()): Promise<Record<string, any>> {
  const userId = ctx.userId; const hidden = await hiddenDeals(ctx);
  const [open, won, settings, tasks, clients] = await Promise.all([
    scoreDeals({ status: 'OPEN', ...visible(ctx) }, now), scoreDeals({ status: 'WON', closedAt: { $gte: new Date(now.getFullYear(), now.getMonth(), 1) }, ...visible(ctx) }, now), getSettings(),
    CrmActivity.find({ type: 'TASK', doneAt: null, dueAt: { $lte: new Date(now.getTime() + 7 * DAY) }, $or: [{ ownerId: userId || null }, { ownerId: null, dealId: { $nin: hidden } }] }).sort({ dueAt: 1 }).limit(30).lean(),
    CrmAccount.countDocuments({ archivedAt: null, status: 'CUSTOMER' }),
  ]);
  const names = new Map((await CrmAccount.find({ _id: { $in: tasks.map((t) => t.accountId) } }).select('name').lean()).map((a) => [String(a._id), a.name]));
  const month = forecastMonths(open, won, 1, now)[0];
  return { month, target: settings.monthlyTarget, open: { count: open.length, value: round2(open.reduce((s, d) => s + d.value, 0)), monthly: round2(open.reduce((s, d) => s + d.monthlyValue, 0)) }, atRisk: open.filter((d) => d.atRisk).sort((a, b) => b.value - a.value).slice(0, 5).map((d) => withoutCosts(d, ctx)), atRiskCount: open.filter((d) => d.atRisk).length, clients, tasks: tasks.map((t) => ({ ...t, accountName: names.get(String(t.accountId)) || '' })), deals: await CrmDeal.countDocuments({ archivedAt: null, ...visible(ctx) }) };
}
