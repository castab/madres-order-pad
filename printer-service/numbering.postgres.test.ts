import { afterAll, beforeEach, expect, it, vi } from 'vitest';
import { createOrderDatabase, PostgresOrderRepository } from './order-database';
import {
  NumberingRefused,
  resetOrderNumbers,
  resetTacoTally,
} from './numbering';
import { Orders } from './orders';
import { PostgresStationSettings } from './station-settings';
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

/** Starts a first print in a fresh workspace and returns the committed ticket. */
async function startTicket(id: string) {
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
        startedAt: cutoff,
        reprint: false,
        mode: 'linux-cups',
      },
    },
    workspace,
  );
  return saved.saved!.ticket;
}
const nextNumber = async (id: string) => (await startTicket(id)).reference;

it('starts numbers over only once no order is open when the queue is on, and keeps every ticket', async () => {
  await database.station.upsert({
    where: { id: 1 },
    create: { id: 1, trackingEnabled: true },
    update: { trackingEnabled: true },
  });
  const a = await startTicket('a');
  const b = await startTicket('b');
  expect(a.reference).toBe('0001');
  expect(b.reference).toBe('0002');
  await orders.changeStatus(a.id, 'done', cutoff);
  await expect(resetOrderNumbers(database)).rejects.toThrow(
    '1 order is still open on the grill. Mark it done first. Numbers were not reset.',
  );
  await orders.changeStatus(b.id, 'done', cutoff);
  await orders.changeStatus(b.id, 'open', cutoff);
  await expect(resetOrderNumbers(database)).rejects.toBeInstanceOf(
    NumberingRefused,
  );
  const c = await startTicket('c');
  expect(c.reference).toBe('0003');

  for (const id of [b.id, c.id]) await orders.changeStatus(id, 'done', cutoff);
  const events = await database.orderEvent.count();
  expect(await resetOrderNumbers(database)).toEqual({
    last: 3n,
    completedOpen: 0,
  });
  expect(await database.orderEvent.count()).toBe(events);
  expect(await nextNumber('d')).toBe('0001');
  expect(await nextNumber('e')).toBe('0002');
  expect((await orders.list('done')).map((o) => o.ticket.reference)).toEqual([
    '0001',
    '0002',
    '0003',
  ]);
});

it('closes uncompleted orders recorded while the queue is off and resets numbers without changing the tally', async () => {
  const each = totalTacos(sampleTicket('x', cutoff).plates);
  const live = new Orders(orders, cutoff);
  const settings = new PostgresStationSettings(
    database,
    live,
    () => new Date(cutoff),
  );
  expect(await settings.trackingEnabled()).toBe(false);
  expect(await nextNumber('a')).toBe('0001');
  expect(await nextNumber('b')).toBe('0002');
  expect(await settings.status()).toMatchObject({
    trackingEnabled: false,
    lastNumber: 2,
    nextNumber: 3,
    openOrders: 2,
    tacosToday: 2 * each,
    printer: {
      mode: 'cups',
      host: '',
      port: 9100,
      cupsQueue: 'OrderPad',
      canSwitch: true,
    },
  });
  const reset = await settings.resetNumbers();
  expect(reset).toMatchObject({
    lastNumber: 2,
    completedOpen: 2,
    status: {
      trackingEnabled: false,
      lastNumber: 0,
      nextNumber: 1,
      openOrders: 0,
      tacosToday: 2 * each,
    },
  });
  // Turning the queue on afterward starts with an empty grill and #0001 next, while keeping today's tally.
  expect((await orders.list('open')).length).toBe(0);
  expect(await nextNumber('c')).toBe('0001');
  expect((await orders.tally(cutoff)).tacos).toBe(3 * each);
});

it('persists the queue toggle in Postgres and drops SSE subscribers when turned off', async () => {
  const live = new Orders(orders, cutoff);
  const unavailable = vi.fn();
  await live.subscribe(() => {}, unavailable);
  const settings = new PostgresStationSettings(
    database,
    live,
    () => new Date(cutoff),
  );
  expect(await settings.trackingEnabled()).toBe(false);
  expect((await settings.setTracking(true)).trackingEnabled).toBe(true);
  expect(await settings.trackingEnabled()).toBe(true);
  expect(unavailable).not.toHaveBeenCalled();
  expect((await settings.setTracking(false)).trackingEnabled).toBe(false);
  expect(await settings.trackingEnabled()).toBe(false);
  expect(unavailable).toHaveBeenCalledTimes(1);
});

it('refuses a reset with nothing numbered since the last one', async () => {
  await expect(resetOrderNumbers(database)).rejects.toThrow(
    'the next order is already #0001',
  );
  const a = await startTicket('a');
  expect(a.reference).toBe('0001');
  await orders.changeStatus(a.id, 'done', cutoff);
  await resetOrderNumbers(database);
  await expect(resetOrderNumbers(database)).rejects.toThrow(
    'the next order is already #0001',
  );
});

it('counts explicit registrations made after a reset', async () => {
  await orders.upsert(sampleTicket('old', cutoff));
  await orders.changeStatus('old', 'done', cutoff);
  expect(await resetOrderNumbers(database)).toEqual({
    last: 43n,
    completedOpen: 0,
  });
  await orders.upsert({
    ...sampleTicket('registered', cutoff),
    reference: '0005',
  });
  expect(await nextNumber('a')).toBe('0006');
});

it('resets today’s taco tally independently of order numbers and open grill orders', async () => {
  const each = totalTacos(sampleTicket('x', cutoff).plates);
  await database.station.upsert({
    where: { id: 1 },
    create: { id: 1, trackingEnabled: true },
    update: { trackingEnabled: true },
  });
  expect(await nextNumber('a')).toBe('0001');
  expect(await nextNumber('b')).toBe('0002');
  expect((await orders.tally(cutoff)).tacos).toBe(2 * each);
  // Resetting the tally succeeds even while orders are open, and keeps numbering moving forward.
  expect(await resetTacoTally(database, cutoff)).toEqual({
    previousTacos: 2 * each,
  });
  expect(await orders.tally(cutoff)).toEqual({
    since: cutoff,
    tacos: 0,
    byProtein: [],
  });
  await expect(resetTacoTally(database, cutoff)).rejects.toThrow('already 0');
  expect(await nextNumber('c')).toBe('0003');
  expect((await orders.tally(cutoff)).tacos).toBe(each);
});
