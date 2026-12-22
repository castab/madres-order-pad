import type {
  TicketStore,
  SavedSession,
  StationSnapshot,
} from '../../src/lib/storage/ticket-store';
import { parseTicket, type OrderTicket } from '../../src/lib/tickets/ticket';
import {
  newDraft,
  draftTicket,
  prepareDraftForPrint,
  parseDraft,
  type OrderDraft,
} from '../../src/lib/tickets/order';
import {
  parseAttempt,
  parseStartOrderAttempt,
  type PrintAttempt,
  type StartOrderAttempt,
} from '../../src/lib/printing/port';

/** Generates an RFC 9562 time-ordered UUIDv7 for in-memory test doubles. */
function uuidv7(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const ms = BigInt(Date.now());
  bytes[0] = Number((ms >> 40n) & 0xffn);
  bytes[1] = Number((ms >> 32n) & 0xffn);
  bytes[2] = Number((ms >> 24n) & 0xffn);
  bytes[3] = Number((ms >> 16n) & 0xffn);
  bytes[4] = Number((ms >> 8n) & 0xffn);
  bytes[5] = Number(ms & 0xffn);
  bytes[6] = (bytes[6] & 0x0f) | 0x70;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(
    '',
  );
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Test double; real transaction and durability guarantees are covered with Postgres. */
export class MemoryTicketStore implements TicketStore {
  readonly tickets = new Map<string, OrderTicket>();
  readonly attempts = new Map<string, PrintAttempt>();
  private latest?: string;
  private draft?: OrderDraft;
  private high = 0;
  constructor(private allocate?: () => string) {}
  async load(): Promise<SavedSession | undefined> {
    if (!this.latest) return undefined;
    return {
      ticket: this.tickets.get(this.latest)!,
      attempts: [...this.attempts.values()]
        .filter((a) => a.ticketId === this.latest)
        .sort(
          (a, b) =>
            a.startedAt.localeCompare(b.startedAt) || a.id.localeCompare(b.id),
        ),
    };
  }
  async loadDraft() {
    return this.draft;
  }
  async saveDraft(value: OrderDraft) {
    this.draft = parseDraft(value);
  }
  async saveTicket(value: OrderTicket) {
    const ticket = parseTicket(value);
    const before = this.tickets.get(ticket.id);
    if (before && JSON.stringify(before) !== JSON.stringify(ticket))
      throw new Error('Immutable ticket.');
    this.tickets.set(ticket.id, ticket);
    this.latest = ticket.id;
    this.high = Math.max(this.high, Number(ticket.reference));
  }
  async startAttempt(value: PrintAttempt) {
    const attempt = parseAttempt(value);
    if (
      !this.tickets.has(attempt.ticketId) ||
      this.attempts.has(attempt.id) ||
      attempt.result
    )
      throw new Error('Invalid pending attempt.');
    this.attempts.set(attempt.id, attempt);
  }
  async startOrder(value: StartOrderAttempt): Promise<StationSnapshot> {
    const attempt = parseStartOrderAttempt(value);
    const current = this.draft ?? newDraft();
    const ticketId = uuidv7();
    if (
      current.submittedTicketId ||
      this.tickets.has(ticketId) ||
      this.attempts.has(attempt.id)
    )
      throw new Error('Invalid first intent.');
    const reference = this.allocate?.() ?? String(this.high + 1);
    const prepared = prepareDraftForPrint(current);
    const ticket = draftTicket(
      prepared,
      ticketId,
      attempt.startedAt,
      reference,
    );
    const committedAttempt = parseAttempt({
      ...attempt,
      ticketId: ticket.id,
    });
    const draft = parseDraft({
      ...prepared,
      reference: ticket.reference,
      submittedTicketId: ticket.id,
    });
    await this.saveTicket(ticket);
    await this.saveDraft(draft);
    await this.startAttempt(committedAttempt);
    return { revision: 0, draft, saved: (await this.load())! };
  }
  async finishAttempt(value: PrintAttempt, next?: OrderDraft) {
    const attempt = parseAttempt(value);
    const before = this.attempts.get(attempt.id);
    if (
      !before ||
      before.result ||
      !attempt.result ||
      JSON.stringify({
        ...attempt,
        result: undefined,
        completedAt: undefined,
      }) !== JSON.stringify(before) ||
      (next &&
        (next.submittedTicketId ||
          attempt.result.status !== 'accepted' ||
          this.draft?.submittedTicketId !== attempt.ticketId))
    )
      throw new Error('Invalid final outcome.');
    this.attempts.set(attempt.id, attempt);
    if (next) await this.saveDraft(next);
    else if (
      attempt.result?.status === 'accepted' &&
      this.draft?.submittedTicketId === attempt.ticketId
    )
      await this.saveDraft(newDraft());
    return attempt;
  }
}
