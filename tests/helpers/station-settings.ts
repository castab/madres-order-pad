import { NumberingRefused } from '../../printer-service/numbering';
import type {
  ResetNumbersOutcome,
  ResetTallyOutcome,
  StationAdmin,
  StationAdminStatus,
} from '../../printer-service/station-settings';

/** In-memory station settings double for admin unit and Playwright tests. */
export class MemoryStationSettings implements StationAdmin {
  private enabled: boolean;
  private last: number;
  private open: number;
  private tacos: number;
  constructor(
    initial: {
      trackingEnabled?: boolean;
      lastNumber?: number;
      openOrders?: number;
      tacosToday?: number;
    } = {},
  ) {
    this.enabled = initial.trackingEnabled ?? false;
    this.last = initial.lastNumber ?? 0;
    this.open = initial.openOrders ?? 0;
    this.tacos = initial.tacosToday ?? 0;
  }

  setState(next: {
    trackingEnabled?: boolean;
    lastNumber?: number;
    openOrders?: number;
    tacosToday?: number;
  }) {
    if (next.trackingEnabled !== undefined) this.enabled = next.trackingEnabled;
    if (next.lastNumber !== undefined) this.last = next.lastNumber;
    if (next.openOrders !== undefined) this.open = next.openOrders;
    if (next.tacosToday !== undefined) this.tacos = next.tacosToday;
  }

  async trackingEnabled(): Promise<boolean> {
    return this.enabled;
  }

  async status(): Promise<StationAdminStatus> {
    return Object.freeze({
      trackingEnabled: this.enabled,
      lastNumber: this.last,
      nextNumber: this.last + 1,
      openOrders: this.open,
      tacosToday: this.tacos,
    });
  }

  async setTracking(enabled: boolean): Promise<StationAdminStatus> {
    this.enabled = enabled;
    return this.status();
  }

  async resetNumbers(): Promise<ResetNumbersOutcome> {
    if (this.open > 0 && this.enabled)
      throw new NumberingRefused(
        `${this.open} ${this.open === 1 ? 'order is' : 'orders are'} still open on the grill. Mark ${this.open === 1 ? 'it' : 'them'} done first. Numbers were not reset.`,
      );
    if (this.last === 0 && this.open === 0)
      throw new NumberingRefused(
        'No order has taken a number since the last reset, so the next order is already #0001. Nothing changed.',
      );
    const lastNumber = this.last;
    const completedOpen = this.open;
    this.last = 0;
    this.open = 0;
    return Object.freeze({
      lastNumber,
      completedOpen,
      status: await this.status(),
    });
  }

  async resetTally(): Promise<ResetTallyOutcome> {
    if (this.tacos === 0)
      throw new NumberingRefused(
        'Today’s taco tally is already 0. Nothing changed.',
      );
    const previousTacos = this.tacos;
    this.tacos = 0;
    return Object.freeze({
      previousTacos,
      status: await this.status(),
    });
  }
}
