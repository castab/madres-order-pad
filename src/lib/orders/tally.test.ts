import { describe, expect, it } from 'vitest';
import { countTally, parseTally, tallyDayStart } from './tally';
import { fetchTally } from './tally-client';
import { parseTicket, sampleTicket } from '../tickets/ticket';

const since = '2026-10-11T11:00:00.000Z';

describe('station taco tally', () => {
  it('starts the day at 04:00 local time, so late nights stay on one tally', () => {
    const at = (...parts: [number, number, number, number, number]) =>
      new Date(...parts);
    expect(tallyDayStart(at(2026, 9, 11, 3, 59))).toEqual(
      at(2026, 9, 10, 4, 0),
    );
    expect(tallyDayStart(at(2026, 9, 11, 4, 0))).toEqual(at(2026, 9, 11, 4, 0));
    expect(tallyDayStart(at(2026, 9, 11, 23, 30))).toEqual(
      at(2026, 9, 11, 4, 0),
    );
    expect(tallyDayStart(at(2026, 9, 11, 1, 0), 0)).toEqual(
      at(2026, 9, 11, 0, 0),
    );
  });

  it('counts every taco on the given tickets, largest protein first', () => {
    const one = sampleTicket('a', '2026-10-11T20:00:00.000Z');
    const two = parseTicket({
      schema: 2,
      id: 'b',
      reference: '0044',
      createdAt: '2026-10-11T20:05:00.000Z',
      plates: [{ lines: [{ protein: 'Chicken', quantity: 4 }], sides: [] }],
    });
    const tally = countTally([one, two], since);
    expect(tally).toEqual({
      since,
      tacos: 11,
      byProtein: [
        { protein: 'Chicken', count: 5 },
        { protein: 'Asada', count: 3 },
        { protein: 'Adobada', count: 2 },
        { protein: 'Chorizo', count: 1 },
      ],
    });
    expect(Object.isFrozen(tally.byProtein[0])).toBe(true);
    expect(countTally([], since)).toEqual({ since, tacos: 0, byProtein: [] });
  });

  it.each([
    null,
    { since: 'today', tacos: 0, byProtein: [] },
    { since, tacos: -1, byProtein: [] },
    { since, tacos: 1.5, byProtein: [] },
    { since, tacos: 0 },
    { since, tacos: 2, byProtein: [{ protein: 'Asada', count: 1 }] },
    { since, tacos: 0, byProtein: [{ protein: 'Asada', count: 0 }] },
    { since, tacos: 1, byProtein: [{ protein: '', count: 1 }] },
    { since, tacos: 1, byProtein: [null] },
  ])('rejects malformed tally %j', (value) => {
    expect(() => parseTally(value)).toThrow('Invalid tally');
  });

  it('reads the tally without caching and reports failures', async () => {
    const body = {
      since,
      tacos: 2,
      byProtein: [{ protein: 'Asada', count: 2 }],
    };
    let init: RequestInit | undefined;
    const tally = await fetchTally(undefined, async (url, options) => {
      expect(url).toBe('/api/tally');
      init = options;
      return Response.json(body);
    });
    expect(tally).toEqual(body);
    expect(init?.cache).toBe('no-store');
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    await expect(
      fetchTally(undefined, async () => new Response('', { status: 503 })),
    ).rejects.toThrow('unavailable');
    await expect(
      fetchTally(undefined, async () => Response.json({ tacos: 'many' })),
    ).rejects.toThrow('Invalid tally');
  });
});
