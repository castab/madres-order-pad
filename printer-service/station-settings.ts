import type { PrismaClient } from './generated/prisma/client';
import { tallyDayStart } from '../src/lib/orders/tally';
import type { Orders } from './orders';
import {
  countOpenOrders,
  highestNumber,
  resetOrderNumbers,
  resetTacoTally,
} from './numbering';

/** Read-only source of whether the On the Grill queue screen is enabled. */
export interface TrackingSource {
  trackingEnabled(): Promise<boolean>;
}

/** Live station status shown on the admin Station tab. */
export interface StationAdminStatus {
  readonly trackingEnabled: boolean;
  readonly lastNumber: number;
  readonly nextNumber: number;
  readonly openOrders: number;
  readonly tacosToday: number;
}

/** Result of resetting order numbers. */
export interface ResetNumbersOutcome {
  readonly lastNumber: number;
  readonly completedOpen: number;
  readonly status: StationAdminStatus;
}

/** Result of resetting today's taco tally. */
export interface ResetTallyOutcome {
  readonly previousTacos: number;
  readonly status: StationAdminStatus;
}

/** What the passkey admin Station tab uses to view and update station settings. */
export interface StationAdmin extends TrackingSource {
  status(): Promise<StationAdminStatus>;
  setTracking(enabled: boolean): Promise<StationAdminStatus>;
  resetNumbers(): Promise<ResetNumbersOutcome>;
  resetTally(): Promise<ResetTallyOutcome>;
}

/**
 * Postgres-backed station settings (On the Grill queue toggle + independent
 * order-number and taco-tally resets). Defaults to tracking off.
 */
export class PostgresStationSettings implements StationAdmin {
  constructor(
    private database: PrismaClient,
    private orders: Pick<
      Orders,
      'tally' | 'stationChanged' | 'stationUncertain'
    >,
    private now: () => Date = () => new Date(),
  ) {}

  async trackingEnabled(): Promise<boolean> {
    const rows = await this.database.$queryRaw<
      { trackingEnabled: boolean | null }[]
    >`SELECT (SELECT tracking_enabled FROM station WHERE id = 1) AS "trackingEnabled"`;
    return rows[0]?.trackingEnabled ?? false;
  }

  async status(): Promise<StationAdminStatus> {
    const [summary, tally] = await Promise.all([
      this.database.$transaction(async (tx) => {
        const station = await tx.station.findUnique({
          where: { id: 1 },
          select: { trackingEnabled: true },
        });
        const [high, openOrders] = await Promise.all([
          highestNumber(tx),
          countOpenOrders(tx),
        ]);
        return {
          trackingEnabled: station?.trackingEnabled ?? false,
          lastNumber: Number(high),
          openOrders,
        };
      }),
      this.orders.tally(tallyDayStart(this.now()).toISOString()),
    ]);
    return Object.freeze({
      trackingEnabled: summary.trackingEnabled,
      lastNumber: summary.lastNumber,
      nextNumber: summary.lastNumber + 1,
      openOrders: summary.openOrders,
      tacosToday: tally.tacos,
    });
  }

  async setTracking(enabled: boolean): Promise<StationAdminStatus> {
    await this.database.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(721406)::text`;
      await tx.station.upsert({
        where: { id: 1 },
        create: { id: 1, trackingEnabled: enabled },
        update: { trackingEnabled: enabled },
      });
    });
    if (!enabled) {
      // Drop open SSE streams immediately so any open queue screen switches to off.
      this.orders.stationUncertain();
    }
    return this.status();
  }

  async resetNumbers(): Promise<ResetNumbersOutcome> {
    const { last, completedOpen } = await resetOrderNumbers(
      this.database,
      this.now,
    );
    try {
      await this.orders.stationChanged();
    } catch {
      this.orders.stationUncertain();
    }
    return Object.freeze({
      lastNumber: Number(last),
      completedOpen,
      status: await this.status(),
    });
  }

  async resetTally(): Promise<ResetTallyOutcome> {
    const { previousTacos } = await resetTacoTally(
      this.database,
      tallyDayStart(this.now()).toISOString(),
    );
    try {
      await this.orders.stationChanged();
    } catch {
      this.orders.stationUncertain();
    }
    return Object.freeze({
      previousTacos,
      status: await this.status(),
    });
  }
}
