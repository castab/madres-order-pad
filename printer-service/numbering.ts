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

/** Count of orders whose latest event is not `completed`. */
export async function countOpenOrders(
  tx: Prisma.TransactionClient,
): Promise<number> {
  const [{ open }] = await tx.$queryRaw<{ open: bigint }[]>`
    SELECT count(*) AS open FROM (
      SELECT DISTINCT ON (order_id) event_type FROM order_events
      ORDER BY order_id, event_id DESC
    ) latest WHERE event_type <> 'completed'`;
  return Number(open);
}

/**
 * Starts order numbers over at #0001 without changing today's taco tally.
 * When On the Grill (tracking) is enabled, refused while any order is open so one
 * number never shows on two open orders. When tracking is off, uncompleted orders
 * recorded while the queue was hidden are marked completed (append-only) before
 * advancing the mark, so turning the queue on later starts clean. Tickets and
 * existing events are never modified or deleted.
 */
export async function resetOrderNumbers(
  database: PrismaClient,
  now: () => Date = () => new Date(),
): Promise<{ readonly last: bigint; readonly completedOpen: number }> {
  return database.$transaction(async (tx) => {
    // startOrder's lock, so no number is allocated while the reset runs.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(721404)::text`;
    const station = await tx.station.findUnique({
      where: { id: 1 },
      select: { trackingEnabled: true },
    });
    const trackingEnabled = station?.trackingEnabled ?? false;
    const openRows = await tx.$queryRaw<
      { orderId: string; orderJsonb: Prisma.InputJsonValue }[]
    >`
      SELECT order_id AS "orderId", order_jsonb AS "orderJsonb" FROM (
        SELECT DISTINCT ON (order_id) order_id, event_type, order_jsonb
        FROM order_events
        ORDER BY order_id, event_id DESC
      ) latest WHERE event_type <> 'completed'`;
    if (openRows.length > 0 && trackingEnabled)
      throw new NumberingRefused(
        `${openRows.length} ${openRows.length === 1 ? 'order is' : 'orders are'} still open on the grill. Mark ${openRows.length === 1 ? 'it' : 'them'} done first. Numbers were not reset.`,
      );
    const last = await highestNumber(tx);
    if (last === 0n && openRows.length === 0)
      throw new NumberingRefused(
        'No order has taken a number since the last reset, so the next order is already #0001. Nothing changed.',
      );
    if (openRows.length > 0) {
      const at = now();
      await tx.orderEvent.createMany({
        data: openRows.map((row) => ({
          orderId: row.orderId,
          occurredAt: at,
          eventType: 'completed',
          orderJsonb: row.orderJsonb,
        })),
      });
    }
    const [{ newest }] = await tx.$queryRaw<{ newest: bigint }[]>`
      SELECT COALESCE(MAX(event_id), 0) AS newest FROM order_events`;
    await tx.station.upsert({
      where: { id: 1 },
      create: { id: 1, referenceCounter: 0n, numbersAfterEvent: newest },
      update: { referenceCounter: 0n, numbersAfterEvent: newest },
    });
    return { last, completedOpen: openRows.length };
  });
}

/**
 * Starts today's taco tally over at 0 without changing order numbers or open grill orders.
 * Tickets and order history are never modified or deleted: the tally only counts
 * submitted events after the new mark.
 */
export async function resetTacoTally(
  database: PrismaClient,
  since: string,
): Promise<{ readonly previousTacos: number }> {
  return database.$transaction(async (tx) => {
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(721407)::text`;
    const [{ tacos }] = await tx.$queryRaw<{ tacos: bigint }[]>`
      SELECT COALESCE(SUM((line->>'quantity')::int), 0) AS tacos
      FROM order_events e
      CROSS JOIN LATERAL jsonb_array_elements(e.order_jsonb->'plates') AS plate
      CROSS JOIN LATERAL jsonb_array_elements(plate->'lines') AS line
      WHERE e.event_type = 'submitted'
        AND (e.order_jsonb->>'createdAt')::timestamptz >= ${since}::timestamptz
        AND e.event_id > COALESCE((SELECT tally_after_event FROM station WHERE id = 1), 0)`;
    const previousTacos = Number(tacos);
    if (previousTacos === 0)
      throw new NumberingRefused(
        'Today’s taco tally is already 0. Nothing changed.',
      );
    const [{ newest }] = await tx.$queryRaw<{ newest: bigint }[]>`
      SELECT COALESCE(MAX(event_id), 0) AS newest FROM order_events`;
    await tx.station.upsert({
      where: { id: 1 },
      create: { id: 1, tallyAfterEvent: newest },
      update: { tallyAfterEvent: newest },
    });
    return { previousTacos };
  });
}
