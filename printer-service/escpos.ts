import { isIP, Socket, connect as netConnect } from 'node:net';
import {
  defaultToppings,
  localTicketTime,
  reprintWarning,
  wrapText,
} from '../src/lib/tickets/format';
import {
  parseTicket,
  tacosByProtein,
  toppingNote,
  totalTacos,
  type OrderTicket,
} from '../src/lib/tickets/ticket';
import { formatAccessCode, SESSION_HOURS } from '../src/lib/auth/model';
import { accessExpiry } from './receipt';
import type { PrintOutput } from './output';

export const DEFAULT_ESCPOS_PORT = 9100;
const FONT_A_COLS = 42;
const FONT_B_COLS = 56;
const CONNECT_TIMEOUT_MS = 3000;
const STATUS_TIMEOUT_MS = 2500;
const WRITE_TIMEOUT_MS = 15000;

const ESC = 0x1b;
const GS = 0x1d;
const DLE = 0x10;
const EOT = 0x04;
const LF = 0x0a;

const CMD_INIT = Buffer.from([ESC, 0x40]);
/** Select Windows-1252 code page (table 16 on Epson TM-T88V) for English + Spanish accents. */
const CMD_CODEPAGE_WPC1252 = Buffer.from([ESC, 0x74, 0x10]);
const CMD_FONT_A = Buffer.from([ESC, 0x4d, 0x00]);
const CMD_FONT_B = Buffer.from([ESC, 0x4d, 0x01]);
const CMD_BOLD_ON = Buffer.from([ESC, 0x45, 0x01]);
const CMD_BOLD_OFF = Buffer.from([ESC, 0x45, 0x00]);
const CMD_ALIGN_LEFT = Buffer.from([ESC, 0x61, 0x00]);
const CMD_ALIGN_CENTER = Buffer.from([ESC, 0x61, 0x01]);
const CMD_INVERSE_ON = Buffer.from([GS, 0x42, 0x01]);
const CMD_INVERSE_OFF = Buffer.from([GS, 0x42, 0x00]);
/** Feed to cutter position with minimal margin and perform a partial cut. */
const CMD_PARTIAL_CUT = Buffer.from([LF, GS, 0x56, 0x42, 0x10]);
/** Tightest safe partial cut for compact customer pickup slips. */
const CMD_COMPACT_CUT = Buffer.from([GS, 0x56, 0x42, 0x10]);
/** Real-time status queries: printer status (1), offline cause (2), roll paper sensor (4). */
const CMD_STATUS_QUERY = Buffer.from([
  DLE,
  EOT,
  0x01,
  DLE,
  EOT,
  0x02,
  DLE,
  EOT,
  0x04,
]);

function cmdSize(width: number, height: number): Buffer {
  const w = Math.max(1, Math.min(8, width)) - 1;
  const h = Math.max(1, Math.min(8, height)) - 1;
  return Buffer.from([GS, 0x21, (w << 4) | h]);
}

const ASCII_REPLACEMENTS: Record<string, string> = {
  '\u2018': "'",
  '\u2019': "'",
  '\u201c': '"',
  '\u201d': '"',
  '\u2013': '-',
  '\u2014': '-',
  '\u2026': '...',
  '\u00a0': ' ',
  '\u2022': '\u00b7',
};

/**
 * Encodes printable text as WPC1252 bytes and strips all control characters so
 * untrusted order text can never inject ESC/POS control sequences.
 */
export function encodeEscPosText(value: string): Buffer {
  const bytes: number[] = [];
  for (const ch of value) {
    const mapped = ASCII_REPLACEMENTS[ch] ?? ch;
    for (const c of mapped) {
      const code = c.codePointAt(0)!;
      if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff)) {
        bytes.push(code);
      } else if (code >= 0x20) {
        bytes.push(0x3f); // '?'
      }
      // Control characters (< 0x20) are dropped.
    }
  }
  return Buffer.from(bytes);
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 'S'}`;
const tacos = (n: number) => plural(n, 'TACO');

function padCenter(value: string, cols: number): string {
  const chars = Array.from(value);
  if (chars.length >= cols) return chars.slice(0, cols).join('');
  const left = Math.floor((cols - chars.length) / 2);
  const right = cols - chars.length - left;
  return ' '.repeat(left) + value + ' '.repeat(right);
}

function padSplit(left: string, right: string, cols: number): string[] {
  const gap = cols - Array.from(left).length - Array.from(right).length;
  if (gap >= 1) return [left + ' '.repeat(gap) + right];
  return [...wrapText(left, cols), ...wrapText(right, cols)];
}

class EscPosBuilder {
  private readonly chunks: Buffer[] = [CMD_INIT, CMD_CODEPAGE_WPC1252];
  raw(...buffers: Buffer[]) {
    this.chunks.push(...buffers);
  }
  text(value: string) {
    this.chunks.push(encodeEscPosText(value));
  }
  line(value = '') {
    if (value) this.chunks.push(encodeEscPosText(value));
    this.chunks.push(Buffer.from([LF]));
  }
  rule(char: string, cols = FONT_A_COLS) {
    this.line(char.repeat(cols));
  }
  cut(compact = false) {
    this.chunks.push(compact ? CMD_COMPACT_CUT : CMD_PARTIAL_CUT);
  }
  build(): Buffer {
    return Buffer.concat(this.chunks);
  }
}

function referenceScale(referenceText: string, maxScale = 3): number {
  const len = Array.from(referenceText).length;
  // 3x3 (36x72 dots on 180 dpi TM-T88V => ~10 mm tall): prominent without towering.
  return Math.max(
    1,
    Math.min(maxScale, Math.floor(FONT_A_COLS / Math.max(1, len))),
  );
}

function writeCustomerCopy(b: EscPosBuilder, ticket: OrderTicket) {
  const when = localTicketTime(ticket.createdAt)
    .replace(' \u00b7 ', ' ')
    .toUpperCase();
  b.raw(CMD_ALIGN_LEFT, CMD_FONT_B, CMD_BOLD_ON, cmdSize(1, 1));
  for (const row of padSplit('MADRES TACO SHOP', when, FONT_B_COLS))
    b.line(row);

  const ref = `#${ticket.reference}`;
  const combined = ticket.customerName
    ? `${ref}  ${ticket.displayName.toUpperCase()}`
    : ref;
  b.raw(CMD_FONT_A, CMD_ALIGN_CENTER, cmdSize(2, 2), CMD_BOLD_ON);
  if (Array.from(combined).length <= 21) {
    b.line(combined);
  } else {
    b.line(ref);
    if (ticket.customerName) {
      b.raw(cmdSize(1, 2));
      for (const row of wrapText(ticket.displayName.toUpperCase(), FONT_A_COLS))
        b.line(row);
    }
  }

  const summary = [
    tacos(totalTacos(ticket.plates)),
    ...(ticket.plates.length > 1
      ? [plural(ticket.plates.length, 'PLATE')]
      : []),
  ].join(' \u00b7 ');
  b.raw(CMD_FONT_A, CMD_ALIGN_CENTER, cmdSize(1, 1), CMD_BOLD_ON);
  b.line(summary);
  b.raw(CMD_FONT_B, CMD_BOLD_OFF);
  b.line('Keep this slip to pick up your order');
  b.raw(CMD_FONT_A, CMD_ALIGN_LEFT);
  b.cut(true);
}

function writePrepTicket(
  b: EscPosBuilder,
  ticket: OrderTicket,
  reprint: boolean,
) {
  b.raw(CMD_FONT_A, CMD_ALIGN_LEFT, CMD_BOLD_OFF, cmdSize(1, 1));
  if (reprint) {
    b.raw(CMD_ALIGN_CENTER, CMD_INVERSE_ON, CMD_BOLD_ON, cmdSize(2, 2));
    b.line(padCenter('REPRINT', 21));
    b.raw(cmdSize(1, 1), CMD_FONT_B);
    b.line(padCenter(reprintWarning, FONT_B_COLS));
    b.raw(CMD_INVERSE_OFF, CMD_FONT_A, CMD_ALIGN_LEFT, CMD_BOLD_OFF);
    b.line();
  }

  const when = localTicketTime(ticket.createdAt)
    .replace(' \u00b7 ', ' ')
    .toUpperCase();
  b.raw(CMD_BOLD_ON);
  for (const row of padSplit('PREP TICKET', when, FONT_A_COLS)) b.line(row);

  const ref = `#${ticket.reference}`;
  const scale = referenceScale(ref);
  b.raw(cmdSize(scale, scale), CMD_BOLD_ON);
  b.line(ref);

  if (ticket.customerName) {
    b.raw(cmdSize(2, 2), CMD_BOLD_ON);
    for (const row of wrapText(ticket.displayName.toUpperCase(), 21))
      b.line(row);
  }

  const multi = ticket.plates.length > 1;
  const totalSummary = multi
    ? `${tacos(totalTacos(ticket.plates))}  |  ${plural(ticket.plates.length, 'PLATE')}`
    : tacos(totalTacos(ticket.plates));
  b.raw(cmdSize(1, 1), CMD_BOLD_ON);
  b.rule('-');
  b.raw(cmdSize(1, 2));
  for (const row of wrapText(totalSummary, FONT_A_COLS)) b.line(row);
  b.raw(cmdSize(1, 1));
  b.rule('-');

  const breakdown = tacosByProtein(ticket.plates)
    .map(({ protein, count }) => `${count} ${protein.toUpperCase()}`)
    .join(' \u00b7 ');
  for (const row of wrapText(breakdown, FONT_A_COLS)) b.line(row);
  b.rule('=');

  ticket.plates.forEach((plate, index) => {
    if (multi) {
      const header = `PLATE ${index + 1} OF ${ticket.plates.length} \u00b7 ${tacos(totalTacos([plate]))}`;
      b.raw(CMD_INVERSE_ON, CMD_BOLD_ON, cmdSize(1, 1));
      b.line(padCenter(header, FONT_A_COLS));
      b.raw(CMD_INVERSE_OFF);
    }

    const sides = plate.sides.join(' + ').toUpperCase() || 'NO SIDES';
    const sideLines = wrapText(sides, FONT_A_COLS - 7);
    sideLines.forEach((row, i) => {
      b.raw(CMD_BOLD_ON, cmdSize(1, 1));
      b.text(i === 0 ? 'SIDES: ' : '       ');
      if (!plate.sides.length) b.raw(CMD_BOLD_OFF);
      b.line(row);
    });
    b.raw(CMD_BOLD_OFF);
    b.rule('-');

    for (const line of plate.lines) {
      const qty = ` ${line.quantity} `;
      const proteinCols = Math.max(8, 21 - qty.length - 1);
      const proteinLines = wrapText(line.protein.toUpperCase(), proteinCols);
      b.raw(cmdSize(2, 2), CMD_BOLD_ON);
      b.raw(CMD_INVERSE_ON);
      b.text(qty);
      b.raw(CMD_INVERSE_OFF);
      b.line(` ${proteinLines[0]}`);
      const pad = ' '.repeat(qty.length + 1);
      for (let i = 1; i < proteinLines.length; i++) {
        b.line(`${pad}${proteinLines[i]}`);
      }

      const note = toppingNote(line.without).toUpperCase();
      if (note) {
        // Topping exceptions print bold and double-height so they stand out on the grill.
        b.raw(cmdSize(1, 2), CMD_BOLD_ON);
        for (const row of wrapText(note, FONT_A_COLS - 6))
          b.line(`      ${row}`);
      } else {
        b.raw(cmdSize(1, 1), CMD_FONT_B, CMD_BOLD_OFF);
        b.line(`        ${defaultToppings}`);
        b.raw(CMD_FONT_A);
      }
      b.raw(cmdSize(1, 1), CMD_BOLD_OFF);
      b.line();
    }

    if (index === ticket.plates.length - 1) {
      b.raw(CMD_BOLD_ON);
      b.rule('=');
    } else {
      b.raw(CMD_BOLD_OFF);
      b.line('- '.repeat(21));
    }
  });

  b.raw(CMD_ALIGN_CENTER, CMD_BOLD_ON, cmdSize(1, 1));
  b.line('END OF TICKET');
  b.raw(CMD_FONT_B, CMD_BOLD_OFF);
  for (const row of wrapText(`Ticket ID: ${ticket.id}`, FONT_B_COLS))
    b.line(row);
  b.raw(CMD_FONT_A, CMD_ALIGN_LEFT);
  b.cut();
}

/**
 * Encodes an order ticket (and optional customer copy separated by a partial cut)
 * into one atomic ESC/POS byte stream for the Epson TM-T88V.
 */
export function escPosTicket(
  ticket: OrderTicket,
  reprint: boolean,
  customerCopy = false,
): Buffer {
  const valid = parseTicket(ticket);
  const b = new EscPosBuilder();
  if (customerCopy) {
    writeCustomerCopy(b, valid);
    // Re-initialize before the prep ticket page inside the same TCP payload.
    b.raw(CMD_INIT, CMD_CODEPAGE_WPC1252);
  }
  writePrepTicket(b, valid, reprint);
  return b.build();
}

/** Encodes a one-time access code slip into an ESC/POS byte stream. */
export function escPosAccessSlip(code: string, redeemBy: Date): Buffer {
  const b = new EscPosBuilder();
  b.raw(CMD_ALIGN_CENTER, CMD_FONT_A, CMD_BOLD_ON, cmdSize(1, 1));
  b.line('ORDER PAD ACCESS CODE');
  b.line();
  b.raw(cmdSize(2, 2), CMD_BOLD_ON);
  b.line(formatAccessCode(code));
  b.raw(cmdSize(1, 1), CMD_BOLD_OFF);
  b.line();
  b.line(`Use by ${accessExpiry(redeemBy)}`);
  b.raw(CMD_FONT_B);
  b.line(`Works once, on one device, for ${SESSION_HOURS} hours.`);
  b.raw(CMD_FONT_A, CMD_ALIGN_LEFT);
  b.cut();
  return b.build();
}

export interface EscPosStatus {
  readonly online: boolean;
  readonly coverOpen: boolean;
  readonly paperOut: boolean;
  readonly paperNearEnd: boolean;
  readonly error: boolean;
}

/** Parses the 3-byte reply to `DLE EOT 1`, `DLE EOT 2`, `DLE EOT 4`. */
export function parseEscPosStatus(reply: Buffer): EscPosStatus {
  if (reply.length < 3)
    throw new Error('Network printer did not return a complete status reply.');
  const [printer, offline, paper] = [reply[0], reply[1], reply[2]];
  // Every ESC/POS DLE EOT status byte sets fixed bits: bit 4 = 1, bit 1 = 1, bits 7 & 0 = 0.
  if (
    (printer & 0x93) !== 0x12 ||
    (offline & 0x93) !== 0x12 ||
    (paper & 0x93) !== 0x12
  )
    throw new Error(
      'Device did not return an ESC/POS status reply. Check the printer IP and port.',
    );
  const coverOpen = (offline & 0x04) !== 0;
  const paperOut = (paper & 0x60) === 0x60 || (offline & 0x20) !== 0;
  const paperNearEnd = (paper & 0x0c) === 0x0c;
  const error = (offline & 0x40) !== 0;
  const online = (printer & 0x08) === 0;
  return Object.freeze({
    online,
    coverOpen,
    paperOut,
    paperNearEnd,
    error,
  });
}

const HOSTNAME_PATTERN =
  /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;

/** Validates a LAN IPv4 address or hostname for a raw-TCP network receipt printer. */
export function parsePrinterHost(value: unknown): string {
  if (typeof value !== 'string')
    throw new Error('Enter a valid printer IP address or hostname.');
  const host = value.trim();
  if (!host || host.length > 253 || /[\s/\\:?#@[\]]/.test(host))
    throw new Error('Enter a valid printer IP address or hostname.');
  const ipVersion = isIP(host);
  if (ipVersion === 6)
    throw new Error('Use an IPv4 address or local hostname for the printer.');
  if (ipVersion === 4) {
    const octets = host.split('.').map(Number);
    if (
      octets[0] === 0 ||
      octets[0] >= 224 ||
      (octets[0] === 255 &&
        octets[1] === 255 &&
        octets[2] === 255 &&
        octets[3] === 255)
    )
      throw new Error('Enter a unicast IPv4 address for the printer.');
    return host;
  }
  if (!HOSTNAME_PATTERN.test(host))
    throw new Error('Enter a valid printer IP address or hostname.');
  return host;
}

/** Validates a TCP port number for a network receipt printer (default 9100). */
export function parsePrinterPort(value: unknown): number {
  if (value === undefined || value === null || value === '')
    return DEFAULT_ESCPOS_PORT;
  const num =
    typeof value === 'number'
      ? value
      : typeof value === 'string' && /^\d+$/.test(value.trim())
        ? Number(value.trim())
        : NaN;
  if (!Number.isInteger(num) || num < 1 || num > 65535)
    throw new Error('Printer port must be a whole number from 1 to 65535.');
  return num;
}

/** Error carrying parsed ESC/POS hardware status flags when the printer answered DLE EOT. */
export class EscPosStatusError extends Error {
  constructor(
    message: string,
    readonly status: EscPosStatus,
  ) {
    super(message);
  }
}

export type EscPosConnect = (options: { host: string; port: number }) => Socket;

/**
 * Direct TCP port 9100 ESC/POS output for an Epson TM-T88V network printer.
 * Performs live DLE EOT status checks before printing and never retries writes.
 */
export class EscPosPrinter implements PrintOutput {
  readonly mode = 'escpos' as const;
  readonly host: string;
  readonly port: number;
  readonly queue: string;
  constructor(
    host: string,
    port = DEFAULT_ESCPOS_PORT,
    private readonly openSocket: EscPosConnect = ({ host, port }) =>
      netConnect({ host, port }),
    private readonly timeouts: {
      connectMs?: number;
      statusMs?: number;
      writeMs?: number;
    } = {},
  ) {
    this.host = parsePrinterHost(host);
    this.port = parsePrinterPort(port);
    this.queue = `${this.host}:${this.port}`;
  }

  private open(): Promise<Socket> {
    const connectMs = this.timeouts.connectMs ?? CONNECT_TIMEOUT_MS;
    return new Promise((resolve, reject) => {
      const socket = this.openSocket({ host: this.host, port: this.port });
      let settled = false;
      const done = (error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.off('connect', onConnect);
        socket.off('error', onError);
        if (error) {
          socket.destroy();
          reject(error);
        } else resolve(socket);
      };
      const onConnect = () => done();
      const onError = () =>
        done(new Error(`Cannot reach network printer at ${this.queue}.`));
      const timer = setTimeout(
        () =>
          done(
            new Error(
              `Timed out connecting to network printer at ${this.queue}.`,
            ),
          ),
        connectMs,
      );
      socket.once('connect', onConnect);
      socket.once('error', onError);
    });
  }

  async check(): Promise<EscPosStatus> {
    const statusMs = this.timeouts.statusMs ?? STATUS_TIMEOUT_MS;
    const socket = await this.open();
    const reply = await new Promise<Buffer>((resolve, reject) => {
      const chunks: Buffer[] = [];
      let total = 0;
      let settled = false;
      const done = (error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        socket.destroy();
        if (error) reject(error);
        else resolve(Buffer.concat(chunks, total));
      };
      const timer = setTimeout(
        () =>
          done(
            new Error(
              `Network printer at ${this.queue} did not answer a status check.`,
            ),
          ),
        statusMs,
      );
      socket.on('data', (chunk: Buffer) => {
        chunks.push(chunk);
        total += chunk.length;
        if (total >= 3) done();
      });
      socket.once('error', () =>
        done(new Error(`Lost connection to network printer at ${this.queue}.`)),
      );
      socket.once('close', () => {
        if (total < 3)
          done(
            new Error(
              `Network printer at ${this.queue} closed before reporting status.`,
            ),
          );
      });
      socket.write(CMD_STATUS_QUERY, (error) => {
        if (error)
          done(new Error(`Could not query network printer at ${this.queue}.`));
      });
    });
    const status = parseEscPosStatus(reply);
    if (status.coverOpen)
      throw new EscPosStatusError(
        `Network printer at ${this.queue} has its cover open.`,
        status,
      );
    if (status.paperOut)
      throw new EscPosStatusError(
        `Network printer at ${this.queue} is out of paper.`,
        status,
      );
    if (status.error)
      throw new EscPosStatusError(
        `Network printer at ${this.queue} reported a hardware error.`,
        status,
      );
    if (!status.online)
      throw new EscPosStatusError(
        `Network printer at ${this.queue} is offline.`,
        status,
      );
    return status;
  }

  async waitUntilIdle(): Promise<void> {}

  async prepare(heightMm: number) {
    if (!Number.isFinite(heightMm) || heightMm <= 0 || heightMm > 2000)
      throw new Error(
        'No suitable receipt size: height must be within 2000 mm.',
      );
    await this.check();
    return {
      media: 'escpos-80mm',
      heightMm: Math.max(30, heightMm),
      jobOptions: [],
    };
  }

  renderTicket(
    ticket: OrderTicket,
    reprint: boolean,
    customerCopy = false,
  ): Buffer {
    return escPosTicket(ticket, reprint, customerCopy);
  }

  renderAccessSlip(code: string, redeemBy: Date): Buffer {
    return escPosAccessSlip(code, redeemBy);
  }

  async submit(
    payload: Buffer,
    _media: string,
    attemptId: string,
  ): Promise<string> {
    const writeMs = this.timeouts.writeMs ?? WRITE_TIMEOUT_MS;
    const socket = await this.open();
    await new Promise<void>((resolve, reject) => {
      let settled = false;
      const done = (error?: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (error) {
          socket.destroy();
          reject(error);
        } else resolve();
      };
      const timer = setTimeout(
        () =>
          done(
            new Error(
              `Timed out sending print data to network printer at ${this.queue}.`,
            ),
          ),
        writeMs,
      );
      socket.once('error', () =>
        done(
          new Error(
            `Network printer connection dropped while sending to ${this.queue}.`,
          ),
        ),
      );
      socket.once('finish', () => done());
      socket.end(payload);
    });
    return `escpos-${attemptId}`;
  }
}
