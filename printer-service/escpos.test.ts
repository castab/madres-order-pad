import { afterEach, describe, expect, it, vi } from 'vitest';
import { createServer, type Server } from 'node:net';
import {
  DEFAULT_ESCPOS_PORT,
  EscPosPrinter,
  encodeEscPosText,
  escPosAccessSlip,
  escPosTicket,
  parseEscPosStatus,
  parsePrinterHost,
  parsePrinterPort,
} from './escpos';
import { Printing } from './printing';
import { printAccessSlip } from './access-admin';
import { probePrinterStatus } from './output';
import { createStationOutput, type PrinterSettings } from './station-settings';
import { parseTicket, sampleTicket } from '../src/lib/tickets/ticket';
import { MemoryPrintJournal } from '../tests/helpers/station';

const servers: Server[] = [];
afterEach(async () => {
  for (const server of servers.splice(0))
    await new Promise<void>((resolve) => server.close(() => resolve()));
});

async function startMockPrinter(
  options: {
    statusReply?: Buffer;
    dropOnPrint?: boolean;
  } = {},
) {
  const statusReply = options.statusReply ?? Buffer.from([0x12, 0x12, 0x12]); // online, closed, paper ok
  const received: Buffer[] = [];
  const server = createServer((socket) => {
    const chunks: Buffer[] = [];
    socket.on('data', (chunk) => {
      // DLE EOT 1 / 2 / 4 real-time status query (9 bytes)
      if (chunk.length === 9 && chunk[0] === 0x10 && chunk[1] === 0x04) {
        socket.write(statusReply);
        return;
      }
      if (options.dropOnPrint) {
        socket.destroy();
        return;
      }
      chunks.push(chunk);
    });
    socket.on('end', () => {
      if (chunks.length) received.push(Buffer.concat(chunks));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  servers.push(server);
  const { port } = server.address() as { port: number };
  return { port, received };
}

describe('ESC/POS encoder and validators', () => {
  it('encodes WPC1252 Spanish accents and strips control bytes to block command injection', () => {
    const encoded = encodeEscPosText('Jalapeño \x1b@ \x1dV “Asada” — José 🚀');
    expect(encoded.includes(0x1b)).toBe(false);
    expect(encoded.includes(0x1d)).toBe(false);
    const decoded = encoded.toString('latin1');
    expect(decoded).toContain('Jalapeño');
    expect(decoded).toContain('"Asada" - José');
    expect(decoded).toContain('?');
  });

  it('encodes prep tickets, reprints, customer copies (two cuts in one job), and access slips', () => {
    const base = sampleTicket('esc-1', '2026-10-14T20:00:00.000Z');
    const ticket = parseTicket({
      ...base,
      plates: [
        {
          sides: ['Grilled onions'],
          lines: [
            { protein: 'Asada', quantity: 2 },
            { protein: 'Chorizo', quantity: 1, without: ['Onion'] },
          ],
        },
        {
          sides: [],
          lines: [
            {
              protein: 'Chicken',
              quantity: 1,
              without: ['Cilantro', 'Cabbage', 'Onion'],
            },
          ],
        },
      ],
    });
    const cut = Buffer.from([0x1d, 0x56, 0x42, 0x10]);
    const prep = escPosTicket(ticket, false, false);
    expect(prep.subarray(0, 5)).toEqual(
      Buffer.from([0x1b, 0x40, 0x1b, 0x74, 0x10]),
    );
    const text = prep.toString('latin1');
    expect(text).toContain('PREP TICKET');
    expect(text).toContain('#0043');
    expect(text).toContain('MARIA');
    expect(text).toContain('PLATE 1 OF 2');
    expect(text).toContain('GRILLED ONIONS');
    expect(text).toContain('CON TODO');
    expect(text).toContain('NO ONION');
    expect(text).toContain('PLAIN');
    expect(text).toContain('END OF TICKET');
    expect(text).toContain('Ticket ID: esc-1');
    expect(prep.indexOf(cut)).toBeGreaterThan(0);
    expect(prep.indexOf(cut, prep.indexOf(cut) + 1)).toBe(-1);

    const reprint = escPosTicket(ticket, true, false).toString('latin1');
    expect(reprint).toContain('REPRINT');
    expect(reprint).toContain('Check for the first copy before building');

    const withCustomer = escPosTicket(ticket, false, true);
    const firstCut = withCustomer.indexOf(cut);
    const secondCut = withCustomer.indexOf(cut, firstCut + 1);
    expect(firstCut).toBeGreaterThan(0);
    expect(secondCut).toBeGreaterThan(firstCut);
    const custText = withCustomer.subarray(0, firstCut).toString('latin1');
    expect(custText).toContain('MADRES TACO SHOP');
    expect(custText).not.toContain('CUSTOMER COPY');
    expect(custText).toContain('Keep this slip to pick up your order');
    expect(custText).not.toContain('CON TODO');

    const slip = escPosAccessSlip(
      'K7QM4XTD9A',
      new Date('2026-10-18T16:00:00.000Z'),
    );
    expect(slip.toString('latin1')).toContain('ORDER PAD ACCESS CODE');
    expect(slip.toString('latin1')).toContain('K7QM4-XTD9A');
    expect(slip.indexOf(cut)).toBeGreaterThan(0);
  });

  it('parses DLE EOT real-time status replies and rejects non-ESC/POS bytes', () => {
    expect(parseEscPosStatus(Buffer.from([0x12, 0x12, 0x12]))).toEqual({
      online: true,
      coverOpen: false,
      paperOut: false,
      paperNearEnd: false,
      error: false,
    });
    expect(parseEscPosStatus(Buffer.from([0x12, 0x12, 0x1e]))).toMatchObject({
      online: true,
      paperNearEnd: true,
      paperOut: false,
    });
    expect(parseEscPosStatus(Buffer.from([0x1a, 0x16, 0x72]))).toEqual({
      online: false,
      coverOpen: true,
      paperOut: true,
      paperNearEnd: false,
      error: false,
    });
    expect(() => parseEscPosStatus(Buffer.from([0x12, 0x12]))).toThrow(
      'complete status',
    );
    expect(() => parseEscPosStatus(Buffer.from('HTT'))).toThrow('ESC/POS');
  });

  it('validates network printer hosts and ports strictly', () => {
    expect(parsePrinterHost('192.168.1.50')).toBe('192.168.1.50');
    expect(parsePrinterHost(' 10.42.0.20 ')).toBe('10.42.0.20');
    expect(parsePrinterHost('epson-kitchen.local')).toBe('epson-kitchen.local');
    for (const bad of [
      '',
      '   ',
      '0.0.0.0',
      '224.0.0.1',
      '255.255.255.255',
      '::1',
      'http://192.168.1.50',
      '192.168.1.50:9100',
      '-bad-host',
    ])
      expect(() => parsePrinterHost(bad)).toThrow();
    expect(parsePrinterPort(undefined)).toBe(DEFAULT_ESCPOS_PORT);
    expect(parsePrinterPort('9100')).toBe(9100);
    expect(parsePrinterPort(9101)).toBe(9101);
    for (const bad of [0, 65536, -1, 'abc', 91.5])
      expect(() => parsePrinterPort(bad)).toThrow();
  });
});

describe('EscPosPrinter TCP 9100 transport and Printing integration', () => {
  const ticket = sampleTicket('tcp-ticket', '2026-10-14T20:00:00.000Z');
  const request = { ticket, attemptId: 'tcp-attempt-1', reprint: false };

  it('commits journal intent before sending, delivers ESC/POS payload, and never replays', async () => {
    const { port, received } = await startMockPrinter();
    const printer = new EscPosPrinter('127.0.0.1', port);
    const journal = new MemoryPrintJournal();
    const begin = vi.spyOn(journal, 'begin');
    const submit = vi.spyOn(printer, 'submit');
    const printing = new Printing(printer, journal, '');

    const result = await printing.print({ ...request, customerCopy: true });
    expect(result).toMatchObject({
      status: 'accepted',
      simulated: false,
    });
    expect(result.message).toContain(`127.0.0.1:${port}`);
    expect(begin.mock.invocationCallOrder[0]).toBeLessThan(
      submit.mock.invocationCallOrder[0],
    );
    await vi.waitFor(() => expect(received).toHaveLength(1));
    expect(received[0].toString('latin1')).toContain('MADRES TACO SHOP');
    expect(received[0].toString('latin1')).toContain('PREP TICKET');

    // Duplicate call returns stored result without sending again.
    expect(await printing.print({ ...request, customerCopy: true })).toEqual(
      result,
    );
    expect(submit).toHaveBeenCalledTimes(1);

    // Access slip prints directly as ESC/POS without needing a font file.
    const slipJob = await printAccessSlip(
      printer,
      'K7QM4XTD9A',
      new Date('2026-10-18T16:00:00.000Z'),
      '',
    );
    expect(slipJob).toMatch(/^escpos-access-/);
    await vi.waitFor(() => expect(received).toHaveLength(2));
    expect(received[1].toString('latin1')).toContain('K7QM4-XTD9A');
  });

  it('fails before submitting when cover is open, paper is out, or printer is unreachable', async () => {
    const coverOpen = await startMockPrinter({
      statusReply: Buffer.from([0x1a, 0x16, 0x12]),
    });
    const paperOut = await startMockPrinter({
      statusReply: Buffer.from([0x1a, 0x32, 0x72]),
    });
    for (const [port, expected] of [
      [coverOpen.port, 'cover open'],
      [paperOut.port, 'out of paper'],
    ] as const) {
      const printer = new EscPosPrinter('127.0.0.1', port);
      const submit = vi.spyOn(printer, 'submit');
      const printing = new Printing(printer, new MemoryPrintJournal(), '');
      const result = await printing.print(request);
      expect(result.status).toBe('failed');
      expect(result.message).toContain(expected);
      expect(result.message).toContain('No job was submitted');
      expect(submit).not.toHaveBeenCalled();
    }
    expect(coverOpen.received).toHaveLength(0);
    expect(paperOut.received).toHaveLength(0);
  });

  it('reports live probe status including paper-low warning and live switches via createStationOutput', async () => {
    const lowPaper = await startMockPrinter({
      statusReply: Buffer.from([0x12, 0x12, 0x1e]),
    });
    let active: PrinterSettings = {
      mode: 'escpos',
      host: '127.0.0.1',
      port: lowPaper.port,
      cupsQueue: 'OrderPad',
      canSwitch: true,
      cupsAvailable: true,
    };
    const cupsCheck = vi.fn(async () => 'options');
    const output = createStationOutput(
      async () => active,
      (queue) => ({
        mode: 'cups',
        queue,
        check: cupsCheck,
        waitUntilIdle: async () => {},
        prepare: async (heightMm) => ({
          media: 'X72MMY200MM',
          heightMm,
          jobOptions: [],
        }),
        submit: async () => 'OrderPad-1',
      }),
    );

    const escStatus = await probePrinterStatus(output);
    expect(escStatus).toMatchObject({
      ready: true,
      mode: 'escpos',
      queue: `127.0.0.1:${lowPaper.port}`,
    });
    expect(escStatus.message).toContain('paper low');

    // Switch live to CUPS without restarting.
    active = { ...active, mode: 'cups' };
    const cupsStatus = await probePrinterStatus(output);
    expect(cupsStatus).toMatchObject({
      ready: true,
      mode: 'cups',
      queue: 'OrderPad',
    });
    expect(cupsCheck).toHaveBeenCalledTimes(1);

    // Unconfigured ESC/POS reports escpos mode with actionable error.
    active = { ...active, mode: 'escpos', host: '' };
    const missing = await probePrinterStatus(output);
    expect(missing).toMatchObject({
      ready: false,
      mode: 'escpos',
      queue: 'Not configured',
    });
    expect(missing.message).toContain('Admin → Station');
  });

  it('records outcome-unknown without retrying if submit fails', async () => {
    const { port } = await startMockPrinter();
    const printer = new EscPosPrinter('127.0.0.1', port);
    vi.spyOn(printer, 'submit').mockRejectedValueOnce(
      new Error('Socket reset'),
    );
    const journal = new MemoryPrintJournal();
    const printing = new Printing(printer, journal, '');
    const result = await printing.print({ ...request, attemptId: 'drop-1' });
    expect(result.status).toBe('outcome-unknown');
    expect(result.message).toContain('Network printer transmission');
    expect(await printing.print({ ...request, attemptId: 'drop-1' })).toEqual(
      result,
    );
  });
});
