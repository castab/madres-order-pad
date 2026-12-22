import { authFetch } from '../../auth/client';
import type { OrderTicket } from '../../tickets/ticket';
import {
  parseAttemptResult,
  type PrintAttemptResult,
  type PrintOptions,
  type TicketPrinter,
} from '../port';

export interface PrinterHardwareStatus {
  readonly online: boolean;
  readonly coverOpen: boolean;
  readonly paperLow: boolean;
  readonly paperOut: boolean;
  readonly error: boolean;
}

export interface LinuxPrinterStatus {
  readonly mode?: 'cups' | 'escpos' | 'pdf';
  readonly ready: boolean;
  readonly message: string;
  readonly queue?: string;
  readonly hardware?: PrinterHardwareStatus;
}

function parseHardwareStatus(
  value: unknown,
): PrinterHardwareStatus | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const hw = value as Record<string, unknown>;
  if (
    typeof hw.online !== 'boolean' ||
    typeof hw.coverOpen !== 'boolean' ||
    typeof hw.paperLow !== 'boolean' ||
    typeof hw.paperOut !== 'boolean' ||
    typeof hw.error !== 'boolean'
  )
    return undefined;
  return Object.freeze({
    online: hw.online,
    coverOpen: hw.coverOpen,
    paperLow: hw.paperLow,
    paperOut: hw.paperOut,
    error: hw.error,
  });
}

export async function linuxPrinterStatus(
  options: { fresh?: boolean } = {},
): Promise<LinuxPrinterStatus> {
  try {
    const response = await authFetch('/api/printer', {
      cache: 'no-store',
      headers: options.fresh ? { 'X-Printer-Refresh': '1' } : undefined,
      signal: AbortSignal.timeout(15000),
    });
    const data = await response.json();
    if (
      response.ok &&
      typeof data.ready === 'boolean' &&
      typeof data.message === 'string'
    ) {
      const hardware = parseHardwareStatus(data.hardware);
      return {
        mode:
          data.mode === 'pdf'
            ? 'pdf'
            : data.mode === 'escpos'
              ? 'escpos'
              : 'cups',
        ready: data.ready,
        message: data.message,
        queue: typeof data.queue === 'string' ? data.queue : undefined,
        ...(hardware ? { hardware } : {}),
      };
    }
  } catch {
    /* A static host has no Linux printing service. */
  }
  return {
    ready: false,
    message:
      'Linux printing service unavailable. Open Order Pad at the Mint machine’s HTTPS address and check that its service is running.',
  };
}

/** Same-origin service only; no CUPS or device commands enter the UI. */
export class LinuxCupsPrinter implements TicketPrinter {
  readonly mode = 'linux-cups' as const;
  readonly label = 'Star USB via Linux CUPS';
  // Native fetch needs its global receiver when called in a browser.
  constructor(
    private send: typeof fetch = (input, init) => authFetch(input, init),
  ) {}

  async print(
    ticket: OrderTicket,
    options: PrintOptions,
  ): Promise<PrintAttemptResult> {
    try {
      const response = await this.send('/api/print', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ticket, ...options }),
        cache: 'no-store',
        signal: AbortSignal.timeout(240000),
      });
      const data = await response.json();
      if (
        !response.ok &&
        data?.attemptId === undefined &&
        data?.result === undefined
      ) {
        if (response.status === 401 && data?.code === 'authentication-required')
          return {
            status: 'failed',
            code: 'permission-denied',
            simulated: false,
            message: 'Sign in again. No job was submitted.',
          };
        if (response.status === 409)
          return {
            status: 'failed',
            code: 'invalid-ticket',
            simulated: false,
            message:
              'Workspace or print intent changed. No job was submitted. Reload before continuing.',
          };
        if (response.status === 503 && data?.code === 'database-unavailable')
          return {
            status: 'failed',
            code: 'transport',
            simulated: false,
            message:
              'Database unavailable. No new job was submitted. Restore Postgres on this machine and reload.',
          };
        if (
          response.status === 403 &&
          [
            'Unrecognized host.',
            'Use the configured same-origin application.',
          ].includes(data?.error)
        )
          return {
            status: 'failed',
            code: 'permission-denied',
            simulated: false,
            message:
              'The service rejected this address. Open the configured HTTPS address. No job was submitted.',
          };
        if (
          response.status === 400 &&
          [
            'Invalid ticket or attempt metadata. No data sent.',
            'Invalid JSON request.',
          ].includes(data?.error)
        )
          return {
            status: 'failed',
            code: 'invalid-ticket',
            simulated: false,
            message:
              'The service rejected the ticket. Reload the app to match the service. No job was submitted.',
          };
        if (response.status === 413 && data?.error === 'Request too large.')
          return {
            status: 'failed',
            code: 'invalid-ticket',
            simulated: false,
            message:
              'The service rejected the request because it is too large. No job was submitted.',
          };
      }
      if (response.ok && data.attemptId === options.attemptId)
        return parseAttemptResult(data.result);
    } catch {
      /* Lost responses are ambiguous; never resend automatically. */
    }
    return {
      status: 'outcome-unknown',
      simulated: false,
      code: 'transport',
      message:
        'The service did not return a matching result. Inspect the receipt output (saved PDFs in PDF mode, or the printer and CUPS jobs) before deliberately reprinting.',
    };
  }
}
