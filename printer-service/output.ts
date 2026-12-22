import {
  access,
  mkdir,
  open,
  readFile,
  rename,
  rm,
  stat,
} from 'node:fs/promises';
import { constants } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { OrderTicket } from '../src/lib/tickets/ticket';
import type { PrintMode } from './config';

/** The dispatch journal owns retries and claims; outputs only perform one send. */
export interface PrintOutput {
  readonly mode?: PrintMode;
  readonly queue: string;
  /** Resolves the currently active output snapshot for one check or print job. */
  resolve?(): Promise<PrintOutput>;
  check(): Promise<unknown>;
  waitUntilIdle(): Promise<void>;
  /** `cutPages`: the job has more than one page and each must be cut off. */
  prepare(
    heightMm: number,
    cutPages?: boolean,
  ): Promise<{
    media: string;
    heightMm: number;
    jobOptions: string[];
  }>;
  /** Optional native ticket payload renderer (used by ESC/POS; PDF/CUPS use receiptPdf). */
  renderTicket?(
    ticket: OrderTicket,
    reprint: boolean,
    customerCopy?: boolean,
  ): Buffer;
  /** Optional native access-code slip renderer (used by ESC/POS; PDF/CUPS use accessCodePdf). */
  renderAccessSlip?(code: string, redeemBy: Date): Buffer;
  submit(
    payload: Buffer,
    media: string,
    attemptId: string,
    jobOptions: string[],
  ): Promise<string>;
}

/** Resolves a live-switchable output to one concrete output snapshot. */
export async function resolveOutput(output: PrintOutput): Promise<PrintOutput> {
  return output.resolve ? output.resolve() : output;
}

/** Delegates each check or print job to the currently configured station output. */
export class SwitchableOutput implements PrintOutput {
  readonly queue = 'Station printer';
  constructor(private readonly pick: () => Promise<PrintOutput>) {}
  resolve(): Promise<PrintOutput> {
    return this.pick();
  }
  async check() {
    return (await this.pick()).check();
  }
  async waitUntilIdle() {
    return (await this.pick()).waitUntilIdle();
  }
  async prepare(heightMm: number, cutPages?: boolean) {
    return (await this.pick()).prepare(heightMm, cutPages);
  }
  async submit(
    payload: Buffer,
    media: string,
    attemptId: string,
    jobOptions: string[],
  ) {
    return (await this.pick()).submit(payload, media, attemptId, jobOptions);
  }
}

export interface PrinterHardwareStatus {
  readonly online: boolean;
  readonly coverOpen: boolean;
  readonly paperLow: boolean;
  readonly paperOut: boolean;
  readonly error: boolean;
}

export interface PrinterProbeStatus {
  readonly ready: boolean;
  readonly mode: PrintMode;
  readonly queue: string;
  readonly message: string;
  readonly hardware?: PrinterHardwareStatus;
}

function toHardwareStatus(value: unknown): PrinterHardwareStatus | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const s = value as Record<string, unknown>;
  const paperLow =
    typeof s.paperLow === 'boolean'
      ? s.paperLow
      : typeof s.paperNearEnd === 'boolean'
        ? s.paperNearEnd
        : undefined;
  if (
    typeof s.online !== 'boolean' ||
    typeof s.coverOpen !== 'boolean' ||
    typeof paperLow !== 'boolean' ||
    typeof s.paperOut !== 'boolean' ||
    typeof s.error !== 'boolean'
  )
    return undefined;
  return Object.freeze({
    online: s.online,
    coverOpen: s.coverOpen,
    paperLow,
    paperOut: s.paperOut,
    error: s.error,
  });
}

/** Checks active printer readiness and returns operator-facing status copy. */
export async function probePrinterStatus(
  output: Pick<PrintOutput, 'check' | 'queue' | 'mode' | 'resolve'>,
  pdfOutput?: Pick<PdfOutput, 'check'>,
): Promise<PrinterProbeStatus> {
  if (pdfOutput) {
    try {
      await pdfOutput.check();
      return {
        ready: true,
        mode: 'pdf',
        queue: 'PDF files',
        message:
          'PDF development mode — no physical printing. Receipt PDFs are saved on this server.',
      };
    } catch (error) {
      return {
        ready: false,
        mode: 'pdf',
        queue: 'PDF files',
        message: `${(error as Error).message} Check the PDF directory and font.`,
      };
    }
  }
  let active: Pick<PrintOutput, 'check' | 'queue' | 'mode'> = output;
  try {
    active = output.resolve ? await output.resolve() : output;
    const result = await active.check();
    const mode: PrintMode = active.mode ?? 'cups';
    if (mode === 'escpos') {
      const hardware = toHardwareStatus(result);
      const low = hardware?.paperLow === true;
      return {
        ready: true,
        mode: 'escpos',
        queue: active.queue,
        message: low
          ? `Network printer at ${active.queue} is online and ready (paper low).`
          : `Network printer at ${active.queue} is online and ready.`,
        ...(hardware ? { hardware } : {}),
      };
    }
    return {
      ready: true,
      mode: 'cups',
      queue: active.queue,
      message: `CUPS queue ${active.queue} is configured for USB. Physical printer status is unverified.`,
    };
  } catch (error) {
    const mode: PrintMode = active.mode ?? 'cups';
    const hardware =
      mode === 'escpos' &&
      typeof error === 'object' &&
      error !== null &&
      'status' in error
        ? toHardwareStatus((error as { status?: unknown }).status)
        : undefined;
    const hint =
      mode === 'escpos'
        ? hardware?.coverOpen
          ? 'Close the printer cover.'
          : hardware?.paperOut
            ? 'Load a new roll of 80 mm thermal paper.'
            : 'Check the printer’s power, paper and IP address.'
        : 'Check CUPS on Mint.';
    return {
      ready: false,
      mode,
      queue: active.queue,
      message: `${(error as Error).message} ${hint}`,
      ...(hardware ? { hardware } : {}),
    };
  }
}

/**
 * Coalesces concurrent printer status probes, caches results briefly so
 * multiple tablets don't contend on TCP port 9100, and avoids probing while a
 * print job is actively using the printer.
 */
export function createPrinterProbe({
  output,
  pdfOutput,
  isBusy = () => false,
  cacheMs = 4000,
  now = () => Date.now(),
}: {
  output: Pick<PrintOutput, 'check' | 'queue' | 'mode' | 'resolve'>;
  pdfOutput?: Pick<PdfOutput, 'check'>;
  isBusy?: () => boolean;
  cacheMs?: number;
  now?: () => number;
}) {
  let cached: { status: PrinterProbeStatus; at: number } | undefined;
  let inflight: Promise<PrinterProbeStatus> | undefined;
  return (fresh = false): Promise<PrinterProbeStatus> => {
    if (inflight) return inflight;
    if (isBusy() && cached) return Promise.resolve(cached.status);
    if (!fresh && cached && now() - cached.at < cacheMs)
      return Promise.resolve(cached.status);
    inflight = probePrinterStatus(output, pdfOutput)
      .then((status) => {
        cached = { status, at: now() };
        return status;
      })
      .finally(() => {
        inflight = undefined;
      });
    return inflight;
  };
}

export class PdfOutput implements PrintOutput {
  readonly mode = 'pdf' as const;
  readonly queue = 'PDF files';
  readonly directory: string;
  constructor(
    directory: string,
    private readonly font: string,
  ) {
    this.directory = resolve(directory);
  }
  async check(): Promise<void> {
    if (!this.font || !/\.ttf$/i.test(this.font))
      throw new Error(
        'PDF mode requires ORDER_PAD_FONT pointing to a readable TTF file.',
      );
    await access(this.font, constants.R_OK);
    if (!(await stat(this.font)).isFile())
      throw new Error('ORDER_PAD_FONT must be a readable TTF file.');
    await mkdir(this.directory, { recursive: true });
    await access(this.directory, constants.R_OK | constants.W_OK);
  }
  async waitUntilIdle(): Promise<void> {}
  async prepare(heightMm: number) {
    if (!Number.isFinite(heightMm) || heightMm <= 0 || heightMm > 2000)
      throw new Error(
        'No suitable receipt size: height must be within 2000 mm.',
      );
    await this.check();
    return { media: 'pdf', heightMm: Math.max(30, heightMm), jobOptions: [] };
  }
  private path(attemptId: string): string {
    if (!/^[A-Za-z0-9_-]{1,100}$/.test(attemptId))
      throw new Error('Invalid attempt ID.');
    return resolve(this.directory, `${attemptId}.pdf`);
  }
  async submit(
    pdf: Buffer,
    _media: string,
    attemptId: string,
  ): Promise<string> {
    const destination = this.path(attemptId);
    const temporary = `${destination}.${randomUUID()}.tmp`;
    try {
      // Do not replace an artifact belonging to an existing attempt.
      try {
        await access(destination);
        throw new Error('Receipt PDF already exists.');
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
      const file = await open(temporary, 'wx', 0o600);
      try {
        await file.writeFile(pdf);
        await file.sync();
      } finally {
        await file.close();
      }
      await rename(temporary, destination);
      return `${attemptId}.pdf`;
    } finally {
      await rm(temporary, { force: true });
    }
  }
  async read(attemptId: string): Promise<Buffer> {
    return readFile(this.path(attemptId));
  }
}
