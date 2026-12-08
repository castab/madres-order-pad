import { afterAll, beforeEach, expect, it } from 'vitest';
import { createOrderDatabase, PostgresOrderRepository } from './order-database';
import { NumberingRefused, resetOrderNumbers } from './numbering';
import { PostgresStationRepository } from './station-database';
import { resetMenu } from '../tests/helpers/menu-postgres';
import { parseDraft } from '../src/lib/tickets/order';
import { sampleTicket, totalTacos } from '../src/lib/tickets/ticket';

const url = process.env.TEST_DATABASE_URL!;
if (!url || !new URL(url).pathname.endsWith('_test'))
  throw new Error('Use a separate *_test database.');
const database = createOrderDatabase(url);
const cutoff = '2026-10-11T20:00:00.000Z';
const orders = new PostgresOrderRepository(database);
beforeEach(async () => {
  await database.$executeRaw`TRUNCATE workspaces, tickets, print_attempts, print_dispatches, station, order_events RESTART IDENTITY CASCADE`;
  await resetMenu(database);
});
afterAll(async () => {
  await resetMenu(database);
  await database.$disconnect();
});

/** Starts a first print in a fresh workspace and returns the number it was given. */
async function nextNumber(id: string) {
  const station = new PostgresStationRepository(database, cutoff, () => cutoff);
  const workspace = `workspace-${id}`;
  let snapshot = await station.load(workspace);
  snapshot = await station.mutate(
    {
      revision: snapshot.revision,
      operation: 'saveDraft',
      draft: parseDraft({
        ...snapshot.draft,
        plates: sampleTicket(id, cutoff).plates,
      }),
    },
    workspace,
  );
  const saved = await station.mutate(
    {
      revision: snapshot.revision,
      operation: 'startOrder',
      attempt: {
        id: `attempt-${id}`,
        ticketId: id,
        startedAt: cutoff,
        reprint: false,
        mode: 'linux-cups',
      },
    },
    workspace,
  );
  return saved.saved!.ticket.reference;
}

it('starts numbers over only once no order is open, and keeps every ticket', async () => {
  expect(await nextNumber('a')).toBe('0001');
  expect(await nextNumber('b')).toBe('0002');
  await orders.changeStatus('a', 'done', cutoff);
  await expect(resetOrderNumbers(database)).rejects.toThrow(
    '1 order is still open on the grill. Mark it done first. Numbers were not reset.',
  );
  await orders.changeStatus('b', 'done', cutoff);
  await orders.changeStatus('b', 'open', cutoff);
  await expect(resetOrderNumbers(database)).rejects.toBeInstanceOf(
    NumberingRefused,
  );
  expect(await nextNumber('c')).toBe('0003');

  for (const id of ['b', 'c']) await orders.changeStatus(id, 'done', cutoff);
  const events = await database.orderEvent.count();
  expect(await resetOrderNumbers(database)).toEqual({ last: 3n });
  expect(await database.orderEvent.count()).toBe(events);
  expect(await nextNumber('d')).toBe('0001');
  expect(await nextNumber('e')).toBe('0002');
  expect((await orders.list('done')).map((o) => o.ticket.reference)).toEqual([
    '0001',
    '0002',
    '0003',
  ]);
});

it('refuses a reset with nothing numbered since the last one', async () => {
  await expect(resetOrderNumbers(database)).rejects.toThrow(
    'the next order is already #0001',
  );
  expect(await nextNumber('a')).toBe('0001');
  await orders.changeStatus('a', 'done', cutoff);
  await resetOrderNumbers(database);
  await expect(resetOrderNumbers(database)).rejects.toThrow(
    'the next order is already #0001',
  );
});

it('counts explicit registrations made after a reset', async () => {
  await orders.upsert(sampleTicket('old', cutoff));
  await orders.changeStatus('old', 'done', cutoff);
  expect(await resetOrderNumbers(database)).toEqual({ last: 43n });
  await orders.upsert({
    ...sampleTicket('registered', cutoff),
    reference: '0005',
  });
  expect(await nextNumber('a')).toBe('0006');
});

it('starts today’s taco tally over with the numbers', async () => {
  const each = totalTacos(sampleTicket('x', cutoff).plates);
  await nextNumber('a');
  await nextNumber('b');
  expect((await orders.tally(cutoff)).tacos).toBe(2 * each);
  for (const id of ['a', 'b']) await orders.changeStatus(id, 'done', cutoff);
  await resetOrderNumbers(database);
  expect(await orders.tally(cutoff)).toEqual({
    since: cutoff,
    tacos: 0,
    byProtein: [],
  });
  await nextNumber('c');
  expect((await orders.tally(cutoff)).tacos).toBe(each);
});
