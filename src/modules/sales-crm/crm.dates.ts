import { ApiError } from '../../common/ApiError';

/** Two days from the address bar as a database filter: from the start of the first until the end of the last, in local time. */
export function range(q: (k: string) => string, from = 'from', to = 'to'): Record<string, Date> | null {
  const read = (k: string) => { if (!q(k)) return null; const d = new Date(`${q(k).slice(0, 10)}T00:00:00`); if (Number.isNaN(d.getTime())) throw ApiError.badRequest('A date in the filter is not valid'); return d; };
  const [a, b] = [read(from), read(to)]; if (a && b && b < a) throw ApiError.badRequest('The end date is before the start date'); return a || b ? { ...(a ? { $gte: a } : {}), ...(b ? { $lt: new Date(b.getFullYear(), b.getMonth(), b.getDate() + 1) } : {}) } : null;
}

const midnight = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
/** Days on the calendar until a date: tomorrow is 1, whatever the time is now. Every page shows the same number. */
export const daysUntil = (now: Date, end: Date) => Math.round((midnight(new Date(end)) - midnight(now)) / 86_400_000);
