import type { Prisma, PrismaClient } from './generated/prisma/client';

/** A reset the station refused before changing anything; its message says why. */
export class NumberingRefused extends Error {}

/** The highest order number used since the last reset, or 0 when none has been. */
export async function highestNumber(
  tx: Prisma.TransactionClient,
): Promise<bigint> {
  // Explicit queue registrations carry their own numbers, so events count too.
  const [{ high }] = await tx.$queryRaw<{ high: bigint }[]>`
    SELECT GREATEST(
      COALESCE((SELECT reference_counter FROM station WHERE id = 1), 0),
      COALESCE(MAX((order_jsonb->>'reference')::bigint), 0)
    ) AS high
    FROM order_events
    WHERE event_id > COALESCE((SELECT numbers_after_event FROM station WHERE id = 1), 0)`;
  return high;
}

/**
 * Starts order numbers over at #0001 and today's taco tally at 0. Refused while any order
 * is open on the grill, so one number never shows on two open orders. Tickets and order
 * history are never changed: both only count events after the new mark.
 */
export async function resetOrderNumbers(
  database: PrismaClient,
): Promise<{ readonly last: bigint }> {
  return database.$transaction(async (tx) => {
    // startOrder's lock, so no number is allocated while the reset runs.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(721404)::text`;
    const [{ open }] = await tx.$queryRaw<{ open: bigint }[]>`
      SELECT count(*) AS open FROM (
        SELECT DISTINCT ON (order_id) event_type FROM order_events
        ORDER BY order_id, event_id DESC
      ) latest WHERE event_type <> 'completed'`;
    if (open > 0n)
      throw new NumberingRefused(
        `${open} ${open === 1n ? 'order is' : 'orders are'} still open on the grill. Mark ${open === 1n ? 'it' : 'them'} done first. Numbers were not reset.`,
      );
    const last = await highestNumber(tx);
    if (last === 0n)
      throw new NumberingRefused(
        'No order has taken a number since the last reset, so the next order is already #0001. Nothing changed.',
      );
    const [{ newest }] = await tx.$queryRaw<{ newest: bigint }[]>`
      SELECT COALESCE(MAX(event_id), 0) AS newest FROM order_events`;
    await tx.station.upsert({
      where: { id: 1 },
      create: { id: 1, referenceCounter: 0n, numbersAfterEvent: newest },
      update: { referenceCounter: 0n, numbersAfterEvent: newest },
    });
    return { last };
  });
}
