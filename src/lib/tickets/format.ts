import {
  tacosByProtein,
  toppingNote,
  totalTacos,
  type OrderTicket,
} from './ticket';

export const maxTicketLines = 300;
/** Printed under a taco that keeps every topping; exceptions print in English. */
export const defaultToppings = 'CON TODO';
export const maxReceiptHeightMm = 2000;
export const receiptWidth = 576;
export const pixelsPerMm = 8; // 72 mm printable width on an 80 mm roll.
export const reprintWarning = 'Check for the first copy before building';
export interface TicketLine {
  readonly text: string;
  readonly role: 'heading' | 'reference' | 'reprint' | 'name' | 'body' | 'end';
}
export function localTicketTime(createdAt: string, timeZone?: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    weekday: 'short',
    month: '2-digit',
    day: '2-digit',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
    ...(timeZone ? { timeZone } : {}),
  }).formatToParts(new Date(createdAt));
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)!.value;
  return `${part('weekday')} ${part('month')}/${part('day')} · ${part('hour')}:${part('minute')} ${part('dayPeriod')}`;
}

/** Wrap words, including uninterrupted names, without splitting Unicode code points. */
export function wrapText(value: string, columns: number): string[] {
  if (!Number.isInteger(columns) || columns < 1)
    throw new Error('Invalid line width.');
  const lines: string[] = [];
  let line = '';
  for (const word of value.split(/\s+/).filter(Boolean)) {
    const chars = Array.from(word);
    if (line && Array.from(line).length + chars.length + 1 > columns) {
      lines.push(line);
      line = '';
    }
    while (chars.length > columns) {
      lines.push(chars.splice(0, columns).join(''));
    }
    if (chars.length) line += (line ? ' ' : '') + chars.join('');
  }
  if (line) lines.push(line);
  return lines;
}
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 'S'}`;
const tacos = (n: number) => plural(n, 'TACO');
/** "3 ASADA · 1 CHORIZO": the grill's per-protein count for the whole order. */
const breakdown = (ticket: OrderTicket, separator: string) =>
  tacosByProtein(ticket.plates)
    .map(({ protein, count }) => `${count} ${protein.toUpperCase()}`)
    .join(separator);
const totals = (ticket: OrderTicket) =>
  ticket.plates.length > 1
    ? `${tacos(totalTacos(ticket.plates))} | ${plural(ticket.plates.length, 'PLATE')}`
    : tacos(totalTacos(ticket.plates));

/** Printer-neutral ASCII layout. Times are in the station's local timezone. */
export function formatTicket(
  ticket: OrderTicket,
  reprint = false,
  columns = 42,
): readonly TicketLine[] {
  if (columns < 24 || !Number.isInteger(columns))
    throw new Error('Invalid line width.');
  const lines: TicketLine[] = [];
  const add = (
    value: string,
    role: TicketLine['role'] = 'body',
    indent = '',
  ) => {
    lines.push(
      ...wrapText(value, columns - indent.length).map((text) => ({
        text: indent + text,
        role,
      })),
    );
  };
  const rule = (char: string) =>
    lines.push({ text: char.repeat(columns), role: 'body' });
  if (reprint) {
    add('REPRINT', 'reprint');
    add(reprintWarning);
  }
  const date = localTicketTime(ticket.createdAt)
    .replace(' · ', ' ')
    .toUpperCase();
  const gap = columns - 'PREP TICKET'.length - date.length;
  if (gap >= 1)
    lines.push({
      text: 'PREP TICKET' + ' '.repeat(gap) + date,
      role: 'heading',
    });
  else {
    add('PREP TICKET', 'heading');
    add(date);
  }
  add(`ORDER #${ticket.reference}`, 'reference');
  // A blank-name order is named after its number, which is already printed.
  if (ticket.customerName) add(ticket.displayName.toUpperCase(), 'name');
  add(totals(ticket));
  add(breakdown(ticket, ', '));
  rule('=');
  const multi = ticket.plates.length > 1;
  ticket.plates.forEach((plate, i) => {
    if (multi)
      add(
        `PLATE ${i + 1} OF ${ticket.plates.length} - ${tacos(totalTacos([plate]))}`,
      );
    add(
      `SIDES: ${plate.sides.join(', ') || 'No sides'}`,
      'body',
      multi ? '    ' : '',
    );
    plate.lines.forEach((line) => {
      const note = toppingNote(line.without).toUpperCase() || defaultToppings;
      add(
        `${line.quantity} x ${line.protein} - ${note}`,
        'body',
        multi ? '    ' : '',
      );
    });
    rule(i === ticket.plates.length - 1 ? '=' : '-');
  });
  add('END OF TICKET', 'end');
  add(`Ticket ID: ${ticket.id}`);
  if (lines.length > maxTicketLines)
    throw new Error(
      'Ticket exceeds the 300-line length limit. Remove a taco line or plate before printing.',
    );
  return Object.freeze(lines.map((line) => Object.freeze(line)));
}
export function ticketText(ticket: OrderTicket, reprint = false): string {
  return formatTicket(ticket, reprint)
    .map((line) => line.text)
    .join('\n');
}

export type ReceiptNode =
  | {
      readonly kind: 'text';
      readonly text: string;
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly size: number;
      readonly height: number;
      readonly align: 'left' | 'center' | 'right';
      readonly inverse: boolean;
      readonly bold: boolean;
    }
  | {
      readonly kind: 'box';
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly filled: boolean;
      readonly stroke: number;
    }
  | {
      readonly kind: 'rule';
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly stroke: number;
      readonly dashed: boolean;
    };
export interface PrepTicketLayout {
  readonly nodes: readonly ReceiptNode[];
  readonly height: number;
  readonly heightMm: number;
}

/** Node builders in receipt pixels, shared by every receipt layout. */
function canvas() {
  const nodes: ReceiptNode[] = [];
  const box = (
    x: number,
    top: number,
    width: number,
    height: number,
    filled = false,
    stroke = 3,
  ) => nodes.push({ kind: 'box', x, y: top, width, height, filled, stroke });
  const rule = (
    top: number,
    stroke: number,
    dashed = false,
    x = 24,
    width = 528,
  ) => nodes.push({ kind: 'rule', x, y: top, width, stroke, dashed });
  const text = (
    value: string,
    x: number,
    top: number,
    width: number,
    size: number,
    height: number,
    align: 'left' | 'center' | 'right' = 'left',
    inverse = false,
    bold = true,
  ) => {
    const lines = wrapText(
      value,
      Math.max(1, Math.floor((width + 0.001) / (size * 0.65))),
    );
    lines.forEach((text, i) =>
      nodes.push({
        kind: 'text',
        text,
        x,
        y: top + i * height,
        width,
        size,
        height,
        align,
        inverse,
        bold,
      }),
    );
    return lines.length * height;
  };
  const done = (y: number): PrepTicketLayout => {
    const heightMm = Math.ceil(y / pixelsPerMm);
    if (heightMm > maxReceiptHeightMm)
      throw new Error(
        'Ticket exceeds the 2000 mm receipt length limit. Remove a taco line or plate before printing.',
      );
    return Object.freeze({
      nodes: Object.freeze(nodes.map((node) => Object.freeze(node))),
      height: heightMm * pixelsPerMm,
      heightMm,
    });
  };
  return { box, rule, text, done };
}

/** Absolute geometry shared by raster HTML and PDF. No DOM, font lookup or transport. */
export function prepTicketLayout(
  ticket: OrderTicket,
  reprint = false,
): PrepTicketLayout {
  const { box, rule, text, done } = canvas();
  let y = 28;
  if (reprint) {
    box(24, y, 528, 106, true, 0);
    text('REPRINT', 42, y + 10, 492, 44, 50, 'center', true);
    text(reprintWarning, 42, y + 66, 492, 18, 26, 'center', true);
    y += 128;
  }
  text('PREP TICKET', 24, y, 150, 20, 26);
  text(localTicketTime(ticket.createdAt), 182, y, 370, 18, 26, 'right');
  y += 32;
  const referenceSize = Math.min(
    156,
    528 / (Array.from(`#${ticket.reference}`).length * 0.65),
  );
  text(`#${ticket.reference}`, 24, y, 528, referenceSize, 172);
  y += 172;
  if (ticket.customerName)
    y += text(ticket.displayName.toUpperCase(), 24, y, 528, 54, 64);
  y += 18;
  const multi = ticket.plates.length > 1;
  box(24, y, 528, 60);
  if (multi) {
    box(288, y, 0, 60, false, 3);
    text(tacos(totalTacos(ticket.plates)), 38, y + 12, 236, 26, 36);
    text(plural(ticket.plates.length, 'PLATE'), 302, y + 12, 236, 26, 36);
  } else text(tacos(totalTacos(ticket.plates)), 38, y + 12, 500, 26, 36);
  y += 72;
  y += text(breakdown(ticket, ' · '), 24, y, 528, 24, 32);
  y += 14;
  rule(y, 8);
  y += 28;
  ticket.plates.forEach((plate, i) => {
    if (multi) {
      box(24, y, 528, 48, true, 0);
      text(
        `PLATE ${i + 1} OF ${ticket.plates.length} · ${tacos(totalTacos([plate]))}`,
        24,
        y + 7,
        528,
        26,
        36,
        'center',
        true,
      );
      y += 64;
    }
    text('SIDES', 24, y + 4, 110, 20, 32);
    y += Math.max(
      40,
      text(
        plate.sides.join(' + ').toUpperCase() || 'NO SIDES',
        132,
        y,
        420,
        30,
        41,
        'left',
        false,
        plate.sides.length > 0,
      ),
    );
    y += 10;
    rule(y, 2);
    y += 16;
    plate.lines.forEach((line) => {
      box(24, y, 72, 58, true, 0);
      text(String(line.quantity), 24, y + 3, 72, 46, 52, 'center', true);
      const protein = line.protein.toUpperCase();
      const used = text(
        protein,
        110,
        y + 4,
        442,
        Math.min(44, 442 / (Array.from(protein).length * 0.65)),
        50,
      );
      // Every line states its toppings; exceptions are larger and bold so
      // they stand out from the default.
      const note = toppingNote(line.without).toUpperCase();
      const noted = note
        ? text(note, 110, y + 4 + used, 442, 30, 38)
        : text(
            defaultToppings,
            110,
            y + 4 + used,
            442,
            24,
            32,
            'left',
            false,
            false,
          );
      y += Math.max(58, used + noted + 4);
      y += 14;
    });
    y += 10;
    rule(
      y,
      i === ticket.plates.length - 1 ? 8 : 3,
      i !== ticket.plates.length - 1,
    );
    y += 28;
  });
  y += text('END OF TICKET', 24, y, 528, 22, 30, 'center');
  y +=
    text(
      `Ticket ID: ${ticket.id}`,
      24,
      y + 6,
      528,
      18,
      26,
      'center',
      false,
      false,
    ) + 46;
  return done(y);
}

/**
 * The slip a customer keeps: who and which order, never the build. It prints
 * just before the prep ticket in the same job. A second slip can't cause a
 * second build, so it needs no reprint banner.
 */
export function customerCopyLayout(ticket: OrderTicket): PrepTicketLayout {
  const { box, text, done } = canvas();
  let y = 28;
  y += text('MADRES TACO SHOP', 24, y, 528, 26, 34, 'center') + 10;
  text('CUSTOMER COPY', 24, y, 190, 20, 26);
  text(localTicketTime(ticket.createdAt), 214, y, 338, 18, 26, 'right');
  y += 32;
  const referenceSize = Math.min(
    156,
    528 / (Array.from(`#${ticket.reference}`).length * 0.65),
  );
  text(`#${ticket.reference}`, 24, y, 528, referenceSize, 172, 'center');
  y += 172;
  if (ticket.customerName)
    y += text(ticket.displayName.toUpperCase(), 24, y, 528, 54, 64, 'center');
  y += 18;
  box(24, y, 528, 60);
  text(
    [
      tacos(totalTacos(ticket.plates)),
      ...(ticket.plates.length > 1
        ? [plural(ticket.plates.length, 'PLATE')]
        : []),
    ].join(' · '),
    38,
    y + 12,
    500,
    26,
    36,
    'center',
  );
  y += 84;
  y +=
    text(
      'Keep this slip to pick up your order',
      24,
      y,
      528,
      20,
      28,
      'center',
      false,
      false,
    ) + 46;
  return done(y);
}

/** Reserve the warning space so every accepted ticket can also be reprinted. */
export function assertPrintable(ticket: OrderTicket): void {
  formatTicket(ticket, true);
  formatTicket(ticket, true, 36);
  prepTicketLayout(ticket, true);
  customerCopyLayout(ticket);
}
