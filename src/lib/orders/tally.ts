import { tacosByProtein, type OrderTicket } from '../tickets/ticket';

/** Hour of the station's local day when the "today" tally starts over. */
export const tallyDayStartHour = 4;

export interface ProteinCount {
  readonly protein: string;
  readonly count: number;
}
/** Tacos in orders submitted since `since`, the start of the station's day. */
export interface Tally {
  readonly since: string;
  readonly tacos: number;
  readonly byProtein: readonly ProteinCount[];
}

/**
 * The most recent 04:00 in the clock's local time zone, so an event that runs
 * past midnight keeps one tally. The service computes it in the host's zone.
 */
export function tallyDayStart(now: Date, hour = tallyDayStartHour): Date {
  const start = new Date(now);
  start.setHours(hour, 0, 0, 0);
  if (start > now) start.setDate(start.getDate() - 1);
  return start;
}

/** Counts every taco on the given tickets, by protein, largest count first. */
export function countTally(
  tickets: readonly OrderTicket[],
  since: string,
): Tally {
  const byProtein = tacosByProtein(tickets.flatMap((t) => t.plates));
  return parseTally({
    since,
    tacos: byProtein.reduce((n, p) => n + p.count, 0),
    byProtein,
  });
}

export function parseTally(value: unknown): Tally {
  if (!value || typeof value !== 'object') throw new Error('Invalid tally.');
  const raw = value as Record<string, unknown>;
  if (
    typeof raw.since !== 'string' ||
    !Number.isFinite(Date.parse(raw.since)) ||
    !Number.isSafeInteger(raw.tacos) ||
    (raw.tacos as number) < 0 ||
    !Array.isArray(raw.byProtein)
  )
    throw new Error('Invalid tally.');
  const byProtein = (raw.byProtein as unknown[]).map((entry) => {
    const row = (entry ?? {}) as Record<string, unknown>;
    if (
      typeof row.protein !== 'string' ||
      !row.protein ||
      !Number.isSafeInteger(row.count) ||
      (row.count as number) < 1
    )
      throw new Error('Invalid tally.');
    return Object.freeze({
      protein: row.protein,
      count: row.count as number,
    });
  });
  if (byProtein.reduce((n, p) => n + p.count, 0) !== raw.tacos)
    throw new Error('Invalid tally.');
  return Object.freeze({
    since: raw.since,
    tacos: raw.tacos as number,
    byProtein: Object.freeze(
      [...byProtein].sort(
        (a, b) => b.count - a.count || a.protein.localeCompare(b.protein),
      ),
    ),
  });
}
