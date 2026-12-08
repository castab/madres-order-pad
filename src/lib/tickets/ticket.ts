import { assertPrintable } from './format';
import { maxChoicesPerCategory, parseChoiceName } from './menu';

// Menu names come from the database; tickets keep whatever name was chosen.
export type Protein = string;
export type Side = string;
export const maxPlates = 20;
export const maxLines = 30;
export const maxTacos = 100;
export const maxQuantity = 50;
/** Every taco comes with these unless its line leaves some off, in this order. */
export const toppings: readonly string[] = Object.freeze([
  'Cilantro',
  'Cabbage',
  'Onion',
]);
export interface TacoLine {
  readonly protein: Protein;
  readonly quantity: number;
  /** Toppings left off these tacos; absent when they have every topping. */
  readonly without?: readonly string[];
}
/** Tacos served together; sides modify the whole plate, not single tacos. */
export interface Plate {
  readonly lines: readonly TacoLine[];
  readonly sides: readonly Side[];
}
export interface LineEditor {
  readonly protein: Protein | '';
  readonly quantity: number;
}
export interface OrderTicket {
  readonly schema: 2;
  readonly id: string;
  readonly createdAt: string;
  readonly reference: string;
  readonly customerName?: string;
  readonly displayName: string;
  readonly plates: readonly Plate[];
}
const controls = /[\p{Cc}\u2028\u2029]/u;

function text(value: unknown, label: string, limit: number): string {
  if (typeof value !== 'string') throw new Error(`${label} must be text.`);
  const clean = value.trim();
  if (!clean || Array.from(clean).length > limit || controls.test(clean))
    throw new Error(`${label} must contain 1–${limit} printable characters.`);
  return clean;
}
export function cleanCustomerName(value: unknown, trim = true): string {
  if (typeof value !== 'string') throw new Error('Name must be text.');
  const sanitized = value.replace(/[\p{Cc}\u2028\u2029]/gu, '');
  const clean = trim ? sanitized.trim() : sanitized;
  if (Array.from(clean).length > 80)
    throw new Error('Name must contain at most 80 printable characters.');
  return clean;
}
export function parseReference(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^\d+$/.test(value) ||
    !Number.isSafeInteger(Number(value)) ||
    Number(value) < 1
  )
    throw new Error('Order reference must be a positive safe integer.');
  return String(Number(value)).padStart(4, '0');
}
/** The name shown for an order without a customer name: its own number. */
export function orderNumberName(reference: string): string {
  return `Order #${parseReference(reference)}`;
}
export function totalTacos(plates: readonly Pick<Plate, 'lines'>[]): number {
  return plates.reduce(
    (total, plate) =>
      total + plate.lines.reduce((n, line) => n + line.quantity, 0),
    0,
  );
}
/** Taco counts per protein in first-seen order across plates. */
export function tacosByProtein(
  plates: readonly Pick<Plate, 'lines'>[],
): readonly { readonly protein: Protein; readonly count: number }[] {
  const counts = new Map<Protein, number>();
  for (const plate of plates)
    for (const line of plate.lines)
      counts.set(line.protein, (counts.get(line.protein) ?? 0) + line.quantity);
  return [...counts].map(([protein, count]) => ({ protein, count }));
}

/** Toppings in their fixed order; names no longer offered keep theirs, last. */
export function sortToppings(names: readonly string[]): string[] {
  const rank = (name: string) => {
    const index = toppings.indexOf(name);
    return index < 0 ? toppings.length : index;
  };
  return [...names].sort((a, b) => rank(a) - rank(b) || a.localeCompare(b));
}

/** What the grill needs to know: "" for every topping, "Plain" or "No onion". */
export function toppingNote(without: readonly string[] = []): string {
  if (!without.length) return '';
  if (toppings.every((name) => without.includes(name))) return 'Plain';
  return without
    .map((name, i) => `${i ? 'no' : 'No'} ${name.toLowerCase()}`)
    .join(', ');
}

/** Lines are the same tacos when protein and left-off toppings match. */
export function lineKey(line: Pick<TacoLine, 'protein' | 'without'>): string {
  return [line.protein, ...(line.without ?? [])].join('\u0000');
}

function parseWithout(value: unknown): readonly string[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value) || value.length > maxChoicesPerCategory)
    throw new Error('Invalid toppings.');
  const names = Array.from(value, (name: unknown) => {
    try {
      return parseChoiceName(name, 'Topping');
    } catch {
      throw new Error('Invalid toppings.');
    }
  });
  if (new Set(names).size !== names.length)
    throw new Error('Invalid toppings.');
  return names.length ? Object.freeze(sortToppings(names)) : undefined;
}

function parseQuantity(value: unknown): number {
  if (
    !Number.isInteger(value) ||
    (value as number) < 1 ||
    (value as number) > maxQuantity
  )
    throw new Error(
      `Taco quantities must be whole numbers from 1 to ${maxQuantity}.`,
    );
  return value as number;
}

/** A taco line, or the line editor when `partial` (no protein chosen yet). */
export function parseLine(value: unknown, partial: true): LineEditor;
export function parseLine(value: unknown, partial?: false): TacoLine;
export function parseLine(value: unknown, partial = false): LineEditor {
  if (!value || typeof value !== 'object')
    throw new Error('Invalid taco line.');
  const raw = value as Record<string, unknown>;
  let protein: Protein | '' = '';
  if (!(partial && raw.protein === '')) {
    try {
      protein = parseChoiceName(raw.protein, 'Protein');
    } catch {
      throw new Error('Choose a protein.');
    }
  }
  const quantity = parseQuantity(raw.quantity);
  if (partial) return Object.freeze({ protein, quantity });
  const without = parseWithout(raw.without);
  return Object.freeze(
    without ? { protein, quantity, without } : { protein, quantity },
  );
}

/**
 * Shared plate validation. It checks shape, not the current menu, so stored
 * tickets with retired names still parse, and it keeps the order given.
 * Only a draft (`partial`) may hold a plate with no tacos yet.
 */
export function parsePlate(value: unknown, partial = false): Plate {
  if (!value || typeof value !== 'object') throw new Error('Invalid plate.');
  const raw = value as Record<string, unknown>;
  if (
    !Array.isArray(raw.lines) ||
    raw.lines.length > maxLines ||
    (!partial && !raw.lines.length)
  )
    throw new Error('Add at least one taco to each plate.');
  const lines = Array.from(raw.lines, (line: unknown) => parseLine(line));
  if (new Set(lines.map(lineKey)).size !== lines.length)
    throw new Error(
      'Each protein and toppings combination can appear only once per plate.',
    );
  if (!Array.isArray(raw.sides) || raw.sides.length > maxChoicesPerCategory)
    throw new Error('Invalid sides.');
  const sides = Array.from(raw.sides, (side: unknown) => {
    try {
      return parseChoiceName(side, 'Side');
    } catch {
      throw new Error('Invalid sides.');
    }
  });
  if (new Set(sides).size !== sides.length) throw new Error('Invalid sides.');
  return Object.freeze({
    lines: Object.freeze(lines),
    sides: Object.freeze(sides),
  });
}

/** Order-wide limits shared by tickets and drafts. */
export function checkOrderSize(plates: readonly Plate[]): void {
  if (plates.length > maxPlates)
    throw new Error(`An order can contain at most ${maxPlates} plates.`);
  if (plates.reduce((n, p) => n + p.lines.length, 0) > maxLines)
    throw new Error(`An order can contain at most ${maxLines} taco lines.`);
  if (totalTacos(plates) > maxTacos)
    throw new Error(`An order can contain at most ${maxTacos} tacos.`);
}

/** Single ticket entry point for input and storage; resolves names once and freezes deeply. */
export function parseTicket(value: unknown): OrderTicket {
  if (!value || typeof value !== 'object') throw new Error('Invalid ticket.');
  const v = value as Record<string, unknown>;
  if (v.schema !== 2 || 'items' in v)
    throw new Error('Unsupported ticket schema.');
  const id = text(v.id, 'Ticket ID', 100);
  const reference = parseReference(v.reference);
  const createdAt = text(v.createdAt, 'Timestamp', 40);
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(createdAt) ||
    !Number.isFinite(Date.parse(createdAt)) ||
    new Date(createdAt).toISOString() !== createdAt
  )
    throw new Error('Invalid ticket timestamp.');
  if (
    !Array.isArray(v.plates) ||
    v.plates.length < 1 ||
    v.plates.length > maxPlates
  )
    throw new Error(`A ticket needs 1–${maxPlates} plates.`);
  const customerName =
    v.customerName === undefined
      ? undefined
      : cleanCustomerName(v.customerName) || undefined;
  const displayName =
    v.displayName === undefined
      ? (customerName ?? orderNumberName(reference))
      : text(v.displayName, 'Display name', 80);
  if (customerName && displayName !== customerName)
    throw new Error('Display name must match the customer name.');
  const ticket: OrderTicket = Object.freeze({
    schema: 2,
    id,
    createdAt,
    reference,
    customerName,
    displayName,
    plates: Object.freeze(Array.from(v.plates, (p) => parsePlate(p))),
  });
  checkOrderSize(ticket.plates);
  assertPrintable(ticket);
  return ticket;
}
export function sampleTicket(id: string, createdAt: string): OrderTicket {
  return parseTicket({
    schema: 2,
    id,
    createdAt,
    reference: '0043',
    customerName: 'Maria',
    plates: [
      {
        lines: [
          { protein: 'Asada', quantity: 2 },
          { protein: 'Chorizo', quantity: 1 },
        ],
        sides: ['Grilled onions', 'Grilled peppers'],
      },
      { lines: [{ protein: 'Chicken', quantity: 1 }], sides: [] },
      {
        lines: [
          { protein: 'Asada', quantity: 1 },
          { protein: 'Adobada', quantity: 2 },
        ],
        sides: ['Grilled onions'],
      },
    ],
  });
}
