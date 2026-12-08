import { describe, expect, it } from 'vitest';
import {
  maxLines,
  maxPlates,
  maxQuantity,
  maxTacos,
  orderNumberName,
  parseReference,
  parseTicket,
  sampleTicket,
  tacosByProtein,
  toppingNote,
  totalTacos,
} from './ticket';
import {
  assertPrintable,
  customerCopyLayout,
  formatTicket,
  localTicketTime,
  maxTicketLines,
  prepTicketLayout,
  ticketText,
  wrapText,
} from './format';
import { receiptHtml, passPrntUri } from '../printing/adapters/passprnt';
import { receiptLayout, receiptPdf } from '../../../printer-service/receipt';
import { defaultChoices } from '../../../tests/helpers/menu';

const { protein: PROTEINS, side: SIDES } = defaultChoices;

const ticket = sampleTicket('stable-ticket-id', '2026-10-12T02:42:00.000Z');
const simple = { lines: [{ protein: 'Asada', quantity: 1 }], sides: [] };
const input = (plates: unknown = [simple]) => ({
  schema: 2,
  id: 'id',
  reference: '0043',
  createdAt: ticket.createdAt,
  plates,
});

describe('structured immutable tickets', () => {
  it('matches the #0043 sample and freezes every nested value', () => {
    expect(ticket.reference).toBe('0043');
    expect(ticket.customerName).toBe('Maria');
    expect(ticket.displayName).toBe('Maria');
    expect(ticket.plates).toHaveLength(3);
    expect(totalTacos(ticket.plates)).toBe(7);
    expect(ticket.plates[0]).toEqual({
      lines: [
        { protein: 'Asada', quantity: 2 },
        { protein: 'Chorizo', quantity: 1 },
      ],
      sides: ['Grilled onions', 'Grilled peppers'],
    });
    expect(ticket.plates.map((p) => p.sides)).toEqual([
      ['Grilled onions', 'Grilled peppers'],
      [],
      ['Grilled onions'],
    ]);
    for (const value of [
      ticket,
      ticket.plates,
      ...ticket.plates,
      ...ticket.plates.flatMap((p) => [p.lines, p.sides, ...p.lines]),
    ])
      expect(Object.isFrozen(value)).toBe(true);
  });

  it('counts tacos per protein across plates in first-seen order', () => {
    expect(tacosByProtein(ticket.plates)).toEqual([
      { protein: 'Asada', count: 3 },
      { protein: 'Chorizo', count: 1 },
      { protein: 'Chicken', count: 1 },
      { protein: 'Adobada', count: 2 },
    ]);
    expect(tacosByProtein([])).toEqual([]);
    expect(totalTacos([])).toBe(0);
  });

  it('supports every seeded protein, quantity bound and side combination', () => {
    for (const protein of PROTEINS)
      for (const quantity of [1, 2, maxQuantity])
        for (let mask = 0; mask < 1 << SIDES.length; mask++) {
          const sides = SIDES.filter((_, i) => mask & (1 << i));
          const result = parseTicket(
            input([{ lines: [{ protein, quantity }], sides }]),
          );
          expect(result.plates[0]).toEqual({
            lines: [{ protein, quantity }],
            sides,
          });
        }
  });

  it.each([0, -1, 1.5, maxQuantity + 1, '2', null, undefined, NaN, Infinity])(
    'rejects invalid taco quantity %s',
    (quantity) => {
      expect(() =>
        parseTicket(
          input([{ ...simple, lines: [{ protein: 'Asada', quantity }] }]),
        ),
      ).toThrow('whole numbers');
    },
  );

  it('rejects empty plates, repeated proteins on one plate and repeated sides', () => {
    expect(() => parseTicket(input([{ lines: [], sides: [] }]))).toThrow(
      'at least one taco',
    );
    expect(() =>
      parseTicket(
        input([
          {
            lines: [
              { protein: 'Asada', quantity: 1 },
              { protein: 'Asada', quantity: 2 },
            ],
            sides: [],
          },
        ]),
      ),
    ).toThrow('only once per plate');
    expect(() =>
      parseTicket(
        input([{ ...simple, sides: ['Grilled onions', 'Grilled onions'] }]),
      ),
    ).toThrow('sides');
    // The same protein on two different plates is fine.
    expect(parseTicket(input([simple, simple])).plates).toHaveLength(2);
  });

  it.each([
    { lines: null },
    { lines: Array(1) },
    { lines: [null] },
    { lines: [{ protein: '', quantity: 1 }] },
    { lines: [{ protein: 'x'.repeat(41), quantity: 1 }] },
    { lines: [{ protein: 'Al\nPastor', quantity: 1 }] },
    { lines: [{ quantity: 1 }] },
    { sides: null },
    { sides: Array(1) },
    { sides: [7] },
    { sides: [''] },
    {
      sides: Array(51)
        .fill(0)
        .map((_, i) => `Side ${i}`),
    },
  ])('rejects malformed plate values %j', (extra) => {
    expect(() => parseTicket(input([{ ...simple, ...extra }]))).toThrow();
  });

  it('keeps toppings left off a line, in a fixed order, and only when there are some', () => {
    const t = parseTicket(
      input([
        {
          lines: [
            { protein: 'Asada', quantity: 2 },
            { protein: 'Asada', quantity: 1, without: ['Onion', 'Cilantro'] },
            { protein: 'Chicken', quantity: 1, without: [] },
          ],
          sides: [],
        },
      ]),
    );
    const [plain, noted, empty] = t.plates[0].lines;
    expect('without' in plain).toBe(false);
    expect(noted.without).toEqual(['Cilantro', 'Onion']);
    expect(Object.isFrozen(noted.without)).toBe(true);
    // An empty list is the same as every topping, so it is not stored.
    expect('without' in empty).toBe(false);
    for (const without of ['Onion', [''], ['Onion', 'Onion'], [7]])
      expect(() =>
        parseTicket(
          input([
            { lines: [{ protein: 'Asada', quantity: 1, without }], sides: [] },
          ]),
        ),
      ).toThrow('Invalid toppings');
    // The same protein with the same toppings must be one line.
    expect(() =>
      parseTicket(
        input([
          {
            lines: [
              { protein: 'Asada', quantity: 1, without: ['Onion'] },
              { protein: 'Asada', quantity: 2, without: ['Onion'] },
            ],
            sides: [],
          },
        ]),
      ),
    ).toThrow('only once per plate');
    // A retired topping name still parses and prints.
    expect(
      parseTicket(
        input([
          {
            lines: [{ protein: 'Asada', quantity: 1, without: ['Radish'] }],
            sides: [],
          },
        ]),
      ).plates[0].lines[0].without,
    ).toEqual(['Radish']);
  });

  it('describes left-off toppings as exceptions, or Plain when none are left', () => {
    expect(toppingNote()).toBe('');
    expect(toppingNote([])).toBe('');
    expect(toppingNote(['Onion'])).toBe('No onion');
    expect(toppingNote(['Cilantro', 'Cabbage'])).toBe(
      'No cilantro, no cabbage',
    );
    expect(toppingNote(['Cilantro', 'Cabbage', 'Onion'])).toBe('Plain');
  });

  it('accepts names that are not on the seeded menu, so retired and new choices parse', () => {
    const plate = parseTicket(
      input([
        {
          lines: [{ protein: 'Al Pastor', quantity: 2 }],
          sides: ['Grilled jalapeños'],
        },
      ]),
    ).plates[0];
    expect(plate).toEqual({
      lines: [{ protein: 'Al Pastor', quantity: 2 }],
      sides: ['Grilled jalapeños'],
    });
  });

  it.each([
    [],
    Array(maxPlates + 1).fill(simple),
    Array(1),
    null,
    undefined,
    [null],
  ])('rejects invalid plate lists', (plates) => {
    expect(() => parseTicket({ ...input(), plates })).toThrow();
  });

  it('enforces order-wide line and taco limits', () => {
    const line = (protein: string, quantity: number) => ({ protein, quantity });
    const plate = (...lines: { protein: string; quantity: number }[]) => ({
      lines,
      sides: [],
    });
    // 30 lines over 15 plates is the most an order may hold.
    const many = Array.from({ length: 15 }, () =>
      plate(line('Asada', 1), line('Chicken', 1)),
    );
    expect(parseTicket(input(many)).plates).toHaveLength(15);
    expect(() => parseTicket(input([...many, simple]))).toThrow(
      `at most ${maxLines} taco lines`,
    );
    const heavy = [
      plate(line('Asada', maxQuantity), line('Chicken', maxQuantity)),
    ];
    expect(totalTacos(parseTicket(input(heavy)).plates)).toBe(maxTacos);
    expect(() => parseTicket(input([...heavy, simple]))).toThrow(
      `at most ${maxTacos} tacos`,
    );
    expect(
      parseTicket(input(Array(maxPlates).fill(simple))).plates,
    ).toHaveLength(maxPlates);
  });

  it('keeps the chosen order of lines, sides and plates', () => {
    const a = {
      lines: [
        { protein: 'Chorizo', quantity: 2 },
        { protein: 'Asada', quantity: 1 },
      ],
      sides: [...SIDES].reverse(),
    };
    const parsed = parseTicket(input([a, simple])).plates;
    expect(parsed[0]).toEqual(a);
    expect(parsed[1]).toEqual(simple);
  });

  it.each([
    'yesterday',
    '2026-02-30T20:00:00.000Z',
    '2026-10-12T02:42:00Z',
    '2026-10-12T02:42:00.000+00:00',
  ])('rejects invalid UTC timestamp %s', (createdAt) => {
    expect(() => parseTicket({ ...input(), createdAt })).toThrow('timestamp');
  });

  it('rejects old schemas, ice cream servings and invalid IDs', () => {
    expect(() => parseTicket({ ...input(), schema: 1 })).toThrow('schema');
    expect(() => parseTicket({ ...input(), items: [] })).toThrow('schema');
    const { plates: _, ...servingsOnly } = input();
    expect(() =>
      parseTicket({ ...servingsOnly, servings: [{ flavors: [] }] }),
    ).toThrow('plates');
    for (const id of ['', 'A'.repeat(101), 'cut\x1b', null])
      expect(() => parseTicket({ ...input(), id })).toThrow();
  });

  it('cleans names, enforces 80 printable characters, and preserves stored display names', () => {
    const named = parseTicket({
      ...input(),
      customerName: '  María\n &\x1b Pat\u0085  ',
    });
    expect(named.customerName).toBe('María & Pat');
    expect(named.displayName).toBe('María & Pat');
    expect(
      parseTicket({ ...input(), customerName: '😀'.repeat(80) }).customerName,
    ).toHaveLength(160);
    expect(() =>
      parseTicket({ ...input(), customerName: 'A'.repeat(81) }),
    ).toThrow('80');
    for (const customerName of [null, 3, []])
      expect(() => parseTicket({ ...input(), customerName })).toThrow('Name');
    expect(parseTicket(JSON.parse(JSON.stringify(named)))).toEqual(named);
    expect(() =>
      parseTicket({ ...named, displayName: 'Someone else' }),
    ).toThrow('match');
    for (const displayName of ['', 'A'.repeat(81), 'cut\x1b'])
      expect(() => parseTicket({ ...input(), displayName })).toThrow();
  });

  it('names a blank-name order after its own number', () => {
    for (const customerName of [undefined, '', '  \n\x00 ']) {
      const blank = parseTicket({ ...input(), customerName });
      expect(blank.customerName).toBeUndefined();
      expect(blank.displayName).toBe('Order #0043');
    }
    expect(parseTicket({ ...input(), reference: '7' }).displayName).toBe(
      'Order #0007',
    );
    expect(orderNumberName('12345')).toBe('Order #12345');
    expect(
      parseTicket({ ...input(), displayName: 'Order #0042' }).displayName,
    ).toBe('Order #0042');
    expect(() => orderNumberName('Order')).toThrow('reference');
  });

  it('uses safe numeric references', () => {
    expect(parseReference('43')).toBe('0043');
    expect(parseReference('10000')).toBe('10000');
    expect(parseTicket({ ...input(), reference: '43' }).reference).toBe('0043');
    for (const reference of [
      '0',
      '-1',
      '1.5',
      '1e3',
      'Taco Tuesday',
      '9007199254740992',
      43,
      '',
    ])
      expect(() => parseTicket({ ...input(), reference })).toThrow('reference');
  });
});

describe('prep-ticket layouts', () => {
  it('formats local time explicitly and never prints UTC timestamps', () => {
    expect(localTicketTime(ticket.createdAt, 'America/Los_Angeles')).toBe(
      'Sun 10/11 · 7:42 PM',
    );
    expect(localTicketTime(ticket.createdAt, 'UTC')).toBe(
      'Mon 10/12 · 2:42 AM',
    );
    expect(ticketText(ticket)).not.toContain('UTC');
  });

  it('prints every field in order, grouped by plate with each plate’s sides', () => {
    const output = ticketText(ticket).replace(/\s+/g, ' ');
    const fields = [
      'PREP TICKET',
      'ORDER #0043',
      'MARIA',
      '7 TACOS | 3 PLATES',
      '3 ASADA, 1 CHORIZO, 1 CHICKEN, 2 ADOBADA',
      '='.repeat(42),
      'PLATE 1 OF 3 - 3 TACOS',
      'SIDES: Grilled onions, Grilled peppers',
      '2 x Asada',
      '1 x Chorizo',
      '-'.repeat(42),
      'PLATE 2 OF 3 - 1 TACO',
      'SIDES: No sides',
      '1 x Chicken',
      '-'.repeat(42),
      'PLATE 3 OF 3 - 3 TACOS',
      'SIDES: Grilled onions',
      '1 x Asada',
      '2 x Adobada',
      '='.repeat(42),
      'END OF TICKET',
      `Ticket ID: ${ticket.id}`,
    ];
    let position = 0;
    for (const field of fields) {
      const index = output.indexOf(field, position);
      expect(index, field).toBeGreaterThanOrEqual(position);
      position = index + field.length;
    }
    expect(formatTicket(ticket).every((line) => line.text.length <= 42)).toBe(
      true,
    );
    expect(formatTicket(ticket)[0].text).toHaveLength(42);
  });

  it('leaves plate headers and the name line off a one-plate, blank-name order', () => {
    const one = parseTicket(input());
    const text = ticketText(one);
    expect(text).toContain('ORDER #0043');
    expect(text).toContain('1 TACO\n1 ASADA');
    expect(text).toContain('SIDES: No sides\n1 x Asada');
    expect(text).not.toContain('PLATE');
    expect(text).not.toContain('ORDER #0043\nORDER #0043');
    expect(formatTicket(one).some((l) => l.role === 'name')).toBe(false);
    const layout = prepTicketLayout(one);
    expect(
      layout.nodes.some((n) => n.kind === 'text' && n.text.includes('PLATE')),
    ).toBe(false);
    expect(
      layout.nodes.some((n) => n.kind === 'text' && n.text.includes('ORDER #')),
    ).toBe(false);
  });

  it('prints each line’s toppings under its protein, exceptions louder than CON TODO', () => {
    const t = parseTicket(
      input([
        {
          lines: [
            { protein: 'Asada', quantity: 2 },
            { protein: 'Asada', quantity: 1, without: ['Onion'] },
            {
              protein: 'Chicken',
              quantity: 1,
              without: ['Cilantro', 'Cabbage', 'Onion'],
            },
          ],
          sides: [],
        },
      ]),
    );
    expect(ticketText(t)).toContain(
      '2 x Asada - CON TODO\n1 x Asada - NO ONION\n1 x Chicken - PLAIN',
    );
    const texts = prepTicketLayout(t).nodes.flatMap((n) =>
      n.kind === 'text' ? [n] : [],
    );
    const at = (value: string) => texts.find((n) => n.text === value)!;
    const asadas = texts.filter((n) => n.text === 'ASADA');
    expect(asadas).toHaveLength(2);
    // Each note sits under its own protein and above the next line.
    expect(at('CON TODO').y).toBeGreaterThan(asadas[0].y);
    expect(at('CON TODO').y).toBeLessThan(asadas[1].y);
    expect(at('NO ONION').y).toBeGreaterThan(asadas[1].y);
    expect(at('NO ONION').y).toBeLessThan(at('CHICKEN').y);
    // The default is quieter: smaller and regular weight.
    expect(at('CON TODO').bold).toBe(false);
    expect(at('NO ONION').bold).toBe(true);
    expect(at('CON TODO').size).toBeLessThan(at('NO ONION').size);
    expect(at('PLAIN').y).toBeGreaterThan(at('CHICKEN').y);
    // The tally line counts proteins, whatever their toppings.
    expect(ticketText(t)).toContain('3 ASADA, 1 CHICKEN');
  });

  it('lays out a customer copy with the number, name and totals but never the build', () => {
    const named = parseTicket({
      ...input([
        simple,
        { lines: [{ protein: 'Chicken', quantity: 2 }], sides: ['Rice'] },
      ]),
      customerName: 'Maria',
      displayName: 'Maria',
    });
    const texts = customerCopyLayout(named).nodes.flatMap((n) =>
      n.kind === 'text' ? [n.text] : [],
    );
    expect(texts).toEqual(
      expect.arrayContaining([
        'CUSTOMER COPY',
        '#0043',
        'MARIA',
        '3 TACOS · 2 PLATES',
      ]),
    );
    expect(texts.join(' ')).not.toMatch(/ASADA|CHICKEN|RICE|REPRINT/);
    // Without a name the number is the only identity, and one plate is not mentioned.
    const plain = customerCopyLayout(parseTicket(input()));
    const plainTexts = plain.nodes.flatMap((n) =>
      n.kind === 'text' ? [n.text] : [],
    );
    expect(plainTexts).toContain('1 TACO');
    expect(plainTexts.join(' ')).not.toMatch(/PLATE|ORDER #/);
    expect(plain.heightMm).toBeLessThan(prepTicketLayout(ticket).heightMm);
  });

  it('draws an inverse bar for each plate of a multi-plate order', () => {
    const layout = prepTicketLayout(ticket);
    const bars = layout.nodes.filter(
      (n) => n.kind === 'text' && n.inverse && n.text.startsWith('PLATE'),
    );
    expect(bars.map((n) => n.kind === 'text' && n.text)).toEqual([
      'PLATE 1 OF 3 · 3 TACOS',
      'PLATE 2 OF 3 · 1 TACO',
      'PLATE 3 OF 3 · 3 TACOS',
    ]);
    const texts = layout.nodes
      .flatMap((n) => (n.kind === 'text' ? [n.text] : []))
      .join(' ');
    expect(texts).toContain('GRILLED ONIONS + GRILLED PEPPERS');
    expect(texts).toContain('NO SIDES');
    expect(texts).toContain('3 PLATES');
    expect(texts).toContain('3 ASADA · 1 CHORIZO · 1 CHICKEN · 2 ADOBADA');
  });

  it('wraps long names and IDs without truncation and marks reprints without mutation', () => {
    const long = parseTicket({
      ...input(),
      customerName: 'A'.repeat(80),
      id: 'B'.repeat(100),
    });
    const lines = formatTicket(long);
    expect(
      lines
        .filter((l) => l.role === 'name')
        .map((l) => l.text)
        .join(''),
    ).toBe('A'.repeat(80));
    expect(
      lines
        .map((l) => l.text)
        .join('')
        .replace(/\s/g, ''),
    ).toContain('B'.repeat(100));
    expect(wrapText('😀'.repeat(50), 24).join('')).toBe('😀'.repeat(50));
    const before = JSON.stringify(long);
    expect(ticketText(long, true)).toMatch(
      /^REPRINT\nCheck for the first copy before building/,
    );
    expect(ticketText(long, true).replace(/\s/g, '')).toContain(long.id);
    expect(ticketText(long)).not.toContain('REPRINT');
    expect(JSON.stringify(long)).toBe(before);
    expect(() => formatTicket(long, false, 23)).toThrow('width');
  });

  it('shares geometry, escapes HTML and makes one PDF page with every plate', async () => {
    const escaped = parseTicket({
      ...input(),
      customerName: '<Pat & Sam> "Crème"',
    });
    const html = receiptHtml(escaped, true);
    expect(html).toContain('&lt;PAT &amp;');
    expect(html).toContain('&quot;CRÈME&quot;');
    expect(html).not.toContain('<Pat');
    expect(html).not.toMatch(/src=|https?:/);
    const layout = receiptLayout(ticket, true);
    expect(layout.nodes).toEqual(prepTicketLayout(ticket, true).nodes);
    expect(layout.nodes.some((n) => n.kind === 'box' && n.filled)).toBe(true);
    expect(layout.nodes.some((n) => n.kind === 'rule' && n.dashed)).toBe(true);
    for (const node of layout.nodes) {
      if (node.kind !== 'text' || !node.inverse) continue;
      expect(
        layout.nodes.some(
          (box) =>
            box.kind === 'box' &&
            box.filled &&
            box.x <= node.x &&
            box.y <= node.y &&
            box.x + box.width >= node.x + node.width &&
            box.y + box.height >= node.y + node.height,
        ),
      ).toBe(true);
    }
    const pdf = await receiptPdf(ticket, true, 'Courier', layout.heightMm);
    expect(pdf.toString('ascii')).toMatch(/^%PDF-/);
    expect(pdf.toString('ascii').match(/\/Type \/Page\b/g)).toHaveLength(1);
    await expect(
      receiptPdf(ticket, true, 'Courier', layout.heightMm - 1),
    ).rejects.toThrow('short');
  });

  it('prints the largest order the limits allow, with reprint space', () => {
    const long = (prefix: string, i: number) =>
      `${prefix} ${i}`.padEnd(40, 'x');
    // 20 plates and 30 lines with 40-character names, two long sides each and
    // the longest topping note on every line.
    const plates = Array.from({ length: maxPlates }, (_, i) => ({
      lines: Array.from({ length: i < 10 ? 2 : 1 }, (_, j) => ({
        protein: long('Protein', j),
        quantity: i === 0 && j === 0 ? 50 : 1,
        without: ['Cilantro', 'Cabbage'],
      })),
      sides: [long('Side', 0), long('Side', 1)],
    }));
    const valid = parseTicket(input(plates));
    expect(formatTicket(valid, true, 36).length).toBeLessThan(maxTicketLines);
    expect(prepTicketLayout(valid, true).heightMm).toBeLessThanOrEqual(2000);
    expect(
      passPrntUri(valid, true, 'attempt-id', 'https://pad.example/').length,
    ).toBeLessThanOrEqual(128 * 1024);
  });

  it('rejects tickets longer than the receipt allows before creation', () => {
    const wordy = {
      ...simple,
      sides: Array.from({ length: 50 }, (_, i) => `Side ${i}`.padEnd(40, 'x')),
    };
    expect(() => parseTicket(input(Array(maxPlates).fill(wordy)))).toThrow(
      /length limit/,
    );
    const valid = parseTicket(input());
    expect(() =>
      assertPrintable({
        ...valid,
        plates: Array(400).fill(simple),
      } as typeof valid),
    ).toThrow('length limit');
    expect(() =>
      prepTicketLayout(
        { ...valid, plates: Array(400).fill(simple) } as typeof valid,
        true,
      ),
    ).toThrow('2000 mm');
  });
});
