import { parseTicket, type OrderTicket } from '../src/lib/tickets/ticket';
import type { PrintAttemptResult } from '../src/lib/printing/port';
import type { PrintMode } from './config';
import { resolveOutput, type PrintOutput } from './output';
import { receiptHeightMm, receiptPdf } from './receipt';

export interface Request {
  attemptId: string;
  reprint: boolean;
  /** Present only when on, so requests stored before it compare unchanged. */
  customerCopy?: true;
  ticket: OrderTicket;
}
export interface PrintRecord {
  request: Request;
  result?: PrintAttemptResult;
}
export interface PrintJournal {
  get(id: string): Promise<PrintRecord | undefined>;
  begin(request: Request): Promise<void>;
  finish(request: Request, result: PrintAttemptResult): Promise<void>;
  assertPending(request: Request): Promise<void>;
}
const failed = (
  message: string,
  code: 'transport' | 'invalid-ticket' | 'printer-busy' = 'transport',
): PrintAttemptResult => ({
  status: 'failed',
  simulated: false,
  code,
  message,
});
const unknown = (mode: PrintMode | undefined): PrintAttemptResult => ({
  status: 'outcome-unknown',
  simulated: mode === 'pdf',
  code: 'transport',
  message:
    mode === 'pdf'
      ? 'PDF saving was interrupted or its outcome could not be saved. Inspect saved PDFs before deliberately reprinting. Nothing was sent to a physical printer.'
      : mode === 'escpos'
        ? 'Network printer transmission was interrupted or its outcome could not be saved. Check the printer paper before deliberately reprinting; this attempt will not be submitted again.'
        : 'CUPS submission was interrupted or its outcome could not be saved. Inspect paper and CUPS jobs before deliberately reprinting; this attempt will not be submitted again.',
});

export function parseRequest(value: unknown): Request {
  if (!value || typeof value !== 'object')
    throw new Error('Invalid print request.');
  const input = value as Request;
  if (
    typeof input.attemptId !== 'string' ||
    !/^[A-Za-z0-9_-]{1,100}$/.test(input.attemptId) ||
    typeof input.reprint !== 'boolean' ||
    (input.customerCopy !== undefined &&
      typeof input.customerCopy !== 'boolean')
  )
    throw new Error('Invalid attempt ID or reprint flag.');
  return Object.freeze({
    attemptId: input.attemptId,
    reprint: input.reprint,
    ...(input.customerCopy ? { customerCopy: true as const } : {}),
    ticket: parseTicket(input.ticket),
  });
}

/** Database dispatch intent precedes lp. Pending intent is never replayed. */
export class Printing {
  private busy = false;
  private blocked = false;
  private closing = false;
  private drained?: () => void;
  private readonly inflight = new Map<
    string,
    { request: Request; promise: Promise<PrintAttemptResult> }
  >();
  private readonly waiting: {
    run: () => void;
    expire: (message?: string) => void;
  }[] = [];
  constructor(
    private output: PrintOutput,
    private journal: PrintJournal,
    private font: string,
    private render = receiptPdf,
  ) {}
  private unknown(mode = this.output.mode): PrintAttemptResult {
    return unknown(mode);
  }
  private failed(
    message: string,
    code: 'transport' | 'invalid-ticket' | 'printer-busy' = 'transport',
    mode = this.output.mode,
  ): PrintAttemptResult {
    return mode === 'pdf'
      ? { ...failed(message, code), simulated: true }
      : failed(message, code);
  }
  async receipt(attemptId: string): Promise<PrintRecord | undefined> {
    return this.journal.get(attemptId);
  }
  /** True while a print job is actively communicating with the printer. */
  get isBusy(): boolean {
    return this.busy;
  }
  /** Refuses new prints and resolves once every submission already started has its outcome saved. */
  close(): Promise<void> {
    this.closing = true;
    for (const entry of [...this.waiting])
      entry.expire('The service is restarting. No job was submitted.');
    return new Promise((resolve) => {
      this.drained = resolve;
      this.settle();
    });
  }
  private settle() {
    if (this.closing && !this.inflight.size) this.drained?.();
  }
  print(value: Request): Promise<PrintAttemptResult> {
    const request = parseRequest(value);
    const existing = this.inflight.get(request.attemptId);
    if (existing)
      return JSON.stringify(existing.request) === JSON.stringify(request)
        ? existing.promise
        : Promise.resolve(
            this.failed(
              'Attempt ID was already used for different ticket content.',
              'invalid-ticket',
            ),
          );
    if (this.closing)
      return this.notSubmitted(
        request,
        'The service is restarting. No job was submitted.',
      );
    if (this.busy && this.waiting.length >= 8)
      return this.notSubmitted(
        request,
        'The submission queue is full. No job was submitted.',
      );
    let resolve!: (result: PrintAttemptResult) => void;
    const promise = new Promise<PrintAttemptResult>((done) => {
      resolve = done;
    });
    this.inflight.set(request.attemptId, { request, promise });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const entry = {
      run: () => {
        clearTimeout(timer);
        this.busy = true;
        void this.execute(request)
          .catch(() => this.unknown())
          .then((result) => {
            this.inflight.delete(request.attemptId);
            resolve(result);
            this.busy = false;
            this.waiting.shift()?.run();
            this.settle();
          });
      },
      expire: (
        message = 'The submission queue did not clear within 30 seconds. No job was submitted.',
      ) => {
        const index = this.waiting.indexOf(entry);
        if (index < 0) return;
        clearTimeout(timer);
        this.waiting.splice(index, 1);
        void this.notSubmitted(request, message).then((result) => {
          this.inflight.delete(request.attemptId);
          resolve(result);
          this.settle();
        });
      },
    };
    if (this.busy) {
      this.waiting.push(entry);
      timer = setTimeout(entry.expire, 30000);
    } else entry.run();
    return promise;
  }

  private async notSubmitted(
    request: Request,
    message: string,
  ): Promise<PrintAttemptResult> {
    try {
      const record = await this.journal.get(request.attemptId);
      if (record) {
        if (
          JSON.stringify(parseRequest(record.request)) !==
          JSON.stringify(request)
        )
          return this.failed(
            'Attempt ID was already used for different ticket content.',
            'invalid-ticket',
          );
        return record.result ?? this.unknown();
      }
      return this.failed(message, 'printer-busy');
    } catch {
      return this.unknown();
    }
  }

  private async execute(request: Request): Promise<PrintAttemptResult> {
    request = parseRequest(request);
    try {
      const existing = await this.journal.get(request.attemptId);
      if (existing) {
        if (
          JSON.stringify(parseRequest(existing.request)) !==
          JSON.stringify(request)
        )
          return this.failed(
            'Attempt ID was already used for different ticket content.',
            'invalid-ticket',
          );
        return existing.result ?? this.unknown();
      }
    } catch {
      return this.failed(
        'Database unavailable. No new job was submitted. Restore Postgres and reload.',
      );
    }
    if (this.blocked)
      return this.failed(
        this.output.mode === 'pdf'
          ? 'Print history needs recovery. Restart the service and inspect saved PDFs before reprinting. Nothing was sent to a physical printer.'
          : 'Print history needs recovery. Restart the service and inspect CUPS jobs before printing.',
      );
    try {
      await this.journal.begin(request);
    } catch {
      return this.failed(
        'Could not save exclusive print intent. No job was submitted; inspect existing attempt history before trying again.',
      );
    }
    let active = this.output;
    let payload: Buffer;
    let media: string;
    let jobOptions: string[];
    try {
      active = await resolveOutput(this.output);
      await active.waitUntilIdle();
      const customerCopy = request.customerCopy === true;
      // One job either way: a customer copy is an extra page, cut off by the printer.
      const paper = await active.prepare(
        receiptHeightMm(request.ticket, request.reprint, customerCopy),
        customerCopy,
      );
      media = paper.media;
      jobOptions = paper.jobOptions;
      payload = active.renderTicket
        ? active.renderTicket(request.ticket, request.reprint, customerCopy)
        : await this.render(
            request.ticket,
            request.reprint,
            this.font,
            paper.heightMm,
            customerCopy,
          );
    } catch (error) {
      const result = this.failed(
        `${(error as Error).message} No job was submitted.`,
        'transport',
        active.mode,
      );
      try {
        await this.journal.finish(request, result);
      } catch {
        this.blocked = true;
        return this.unknown(active.mode);
      }
      return result;
    }
    try {
      await this.journal.assertPending(request);
    } catch {
      // Recovery may finalize a waiting attempt. It must never reach the printer afterward.
      return this.unknown(active.mode);
    }
    let result: PrintAttemptResult;
    try {
      const job = await active.submit(
        payload,
        media,
        request.attemptId,
        jobOptions,
      );
      result =
        active.mode === 'pdf'
          ? {
              status: 'accepted',
              simulated: true,
              message:
                'Receipt PDF saved. Nothing was sent to a physical printer.',
            }
          : active.mode === 'escpos'
            ? {
                status: 'accepted',
                simulated: false,
                message: `Sent to network printer (${active.queue}). Check the physical ticket and cut.`,
              }
            : {
                status: 'accepted',
                simulated: false,
                message: `CUPS accepted job ${job}. This confirms queue submission only. Check the physical ticket and cut; a pending job may print later.`,
              };
    } catch {
      result = this.unknown(active.mode);
    }
    try {
      await this.journal.finish(request, result);
    } catch {
      this.blocked = true;
      return this.unknown(active.mode);
    }
    return result;
  }
}
