import type { PrismaClient } from './generated/prisma/client';
import { tallyDayStart } from '../src/lib/orders/tally';
import type { PrintMode } from './config';
import { Cups } from './cups';
import {
  DEFAULT_ESCPOS_PORT,
  EscPosPrinter,
  parsePrinterHost,
  parsePrinterPort,
} from './escpos';
import type { Orders } from './orders';
import { SwitchableOutput, type PrintOutput } from './output';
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

export type PhysicalPrintMode = 'cups' | 'escpos';

/** Active receipt printer configuration shown on the admin Station tab. */
export interface PrinterSettings {
  readonly mode: PrintMode;
  readonly host: string;
  readonly port: number;
  readonly cupsQueue: string;
  readonly canSwitch: boolean;
  readonly cupsAvailable: boolean;
}

export interface PrinterUpdate {
  readonly mode: PhysicalPrintMode;
  readonly host?: string;
  readonly port?: number;
}

export interface PrinterDefaults {
  readonly mode?: PrintMode;
  readonly host?: string;
  readonly port?: number;
  readonly cupsQueue?: string;
  readonly platform?: NodeJS.Platform;
}

/** A printer-settings change refused before saving; its message explains why. */
export class PrinterSettingsRefused extends Error {}

/** Live station status shown on the admin Station tab. */
export interface StationAdminStatus {
  readonly trackingEnabled: boolean;
  readonly lastNumber: number;
  readonly nextNumber: number;
  readonly openOrders: number;
  readonly tacosToday: number;
  readonly printer: PrinterSettings;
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
  printerSettings(): Promise<PrinterSettings>;
  setPrinter(update: PrinterUpdate): Promise<StationAdminStatus>;
  resetNumbers(): Promise<ResetNumbersOutcome>;
  resetTally(): Promise<ResetTallyOutcome>;
}

/** Builds a concrete physical output (CUPS or direct TCP ESC/POS) from station settings. */
export function outputForSettings(
  settings: Pick<PrinterSettings, 'mode' | 'host' | 'port' | 'cupsQueue'>,
  cupsFactory: (queue: string) => PrintOutput = (queue) => new Cups(queue),
  escposFactory: (host: string, port: number) => PrintOutput = (host, port) =>
    new EscPosPrinter(host, port),
): PrintOutput {
  if (settings.mode === 'escpos') {
    if (!settings.host) {
      const missing = () => {
        throw new Error(
          'Network printer address is not set. Configure it in Admin → Station or set ORDER_PAD_PRINTER_HOST.',
        );
      };
      return {
        mode: 'escpos',
        queue: 'Not configured',
        check: async () => missing(),
        waitUntilIdle: async () => {},
        prepare: async () => missing(),
        submit: async () => missing(),
      };
    }
    return escposFactory(settings.host, settings.port);
  }
  return cupsFactory(settings.cupsQueue);
}

/** Creates a live-switchable PrintOutput backed by station settings. */
export function createStationOutput(
  readSettings: () => Promise<PrinterSettings>,
  cupsFactory?: (queue: string) => PrintOutput,
  escposFactory?: (host: string, port: number) => PrintOutput,
): PrintOutput {
  return new SwitchableOutput(async () =>
    outputForSettings(await readSettings(), cupsFactory, escposFactory),
  );
}

/**
 * Validates a printer-settings update against station capabilities and returns
 * the normalized values to persist.
 */
export function validatePrinterUpdate(
  update: PrinterUpdate,
  current: PrinterSettings,
): { mode: PhysicalPrintMode; host: string | null; port: number } {
  if (!current.canSwitch)
    throw new PrinterSettingsRefused(
      'PDF development mode is active. Restart with ORDER_PAD_PRINT_MODE=escpos or cups to switch physical printers.',
    );
  if (update.mode !== 'cups' && update.mode !== 'escpos')
    throw new PrinterSettingsRefused(
      'Choose either Network (ESC/POS) or USB (CUPS) printing. Nothing changed.',
    );
  if (update.mode === 'cups' && !current.cupsAvailable)
    throw new PrinterSettingsRefused(
      'USB (CUPS) printing requires Linux. Nothing changed.',
    );
  const rawHost = update.host !== undefined ? update.host.trim() : current.host;
  let host: string | null = null;
  if (update.mode === 'escpos') {
    if (!rawHost)
      throw new PrinterSettingsRefused(
        'Enter the network printer’s IP address or hostname. Nothing changed.',
      );
    try {
      host = parsePrinterHost(rawHost);
    } catch (error) {
      throw new PrinterSettingsRefused(
        `${(error as Error).message} Nothing changed.`,
      );
    }
  } else if (rawHost) {
    try {
      host = parsePrinterHost(rawHost);
    } catch (error) {
      throw new PrinterSettingsRefused(
        `${(error as Error).message} Nothing changed.`,
      );
    }
  }
  let port: number;
  try {
    port =
      update.port !== undefined
        ? parsePrinterPort(update.port)
        : current.port || DEFAULT_ESCPOS_PORT;
  } catch (error) {
    throw new PrinterSettingsRefused(
      `${(error as Error).message} Nothing changed.`,
    );
  }
  return { mode: update.mode, host, port };
}

/**
 * Postgres-backed station settings (On the Grill queue toggle, active receipt
 * printer mode/target, and independent order-number and taco-tally resets).
 */
export class PostgresStationSettings implements StationAdmin {
  private readonly defaultMode: PrintMode;
  private readonly defaultHost: string;
  private readonly defaultPort: number;
  private readonly cupsQueue: string;
  private readonly platform: NodeJS.Platform;
  constructor(
    private database: PrismaClient,
    private orders: Pick<
      Orders,
      'tally' | 'stationChanged' | 'stationUncertain'
    >,
    private now: () => Date = () => new Date(),
    printerDefaults: PrinterDefaults = {},
  ) {
    this.defaultMode = printerDefaults.mode ?? 'cups';
    this.defaultHost = printerDefaults.host ?? '';
    this.defaultPort = printerDefaults.port ?? DEFAULT_ESCPOS_PORT;
    this.cupsQueue = printerDefaults.cupsQueue ?? 'OrderPad';
    this.platform = printerDefaults.platform ?? process.platform;
  }

  private resolvePrinter(
    row?: {
      printerMode: string | null;
      printerHost: string | null;
      printerPort: number | null;
    } | null,
  ): PrinterSettings {
    const canSwitch = this.defaultMode !== 'pdf';
    const cupsAvailable = this.platform === 'linux';
    const storedMode =
      row?.printerMode === 'cups' || row?.printerMode === 'escpos'
        ? row.printerMode
        : undefined;
    const mode: PrintMode = canSwitch
      ? (storedMode ?? this.defaultMode)
      : 'pdf';
    return Object.freeze({
      mode,
      host: row?.printerHost ?? this.defaultHost,
      port: row?.printerPort ?? this.defaultPort,
      cupsQueue: this.cupsQueue,
      canSwitch,
      cupsAvailable,
    });
  }

  async trackingEnabled(): Promise<boolean> {
    const rows = await this.database.$queryRaw<
      { trackingEnabled: boolean | null }[]
    >`SELECT (SELECT tracking_enabled FROM station WHERE id = 1) AS "trackingEnabled"`;
    return rows[0]?.trackingEnabled ?? false;
  }

  async printerSettings(): Promise<PrinterSettings> {
    const row = await this.database.station.findUnique({
      where: { id: 1 },
      select: { printerMode: true, printerHost: true, printerPort: true },
    });
    return this.resolvePrinter(row);
  }

  async status(): Promise<StationAdminStatus> {
    const [summary, tally] = await Promise.all([
      this.database.$transaction(async (tx) => {
        const station = await tx.station.findUnique({
          where: { id: 1 },
          select: {
            trackingEnabled: true,
            printerMode: true,
            printerHost: true,
            printerPort: true,
          },
        });
        const [high, openOrders] = await Promise.all([
          highestNumber(tx),
          countOpenOrders(tx),
        ]);
        return {
          trackingEnabled: station?.trackingEnabled ?? false,
          printer: this.resolvePrinter(station),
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
      printer: summary.printer,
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

  async setPrinter(update: PrinterUpdate): Promise<StationAdminStatus> {
    await this.database.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT pg_advisory_xact_lock(721406)::text`;
      const existing = await tx.station.findUnique({
        where: { id: 1 },
        select: { printerMode: true, printerHost: true, printerPort: true },
      });
      const validated = validatePrinterUpdate(
        update,
        this.resolvePrinter(existing),
      );
      await tx.station.upsert({
        where: { id: 1 },
        create: {
          id: 1,
          printerMode: validated.mode,
          printerHost: validated.host,
          printerPort: validated.port,
        },
        update: {
          printerMode: validated.mode,
          printerHost: validated.host,
          printerPort: validated.port,
        },
      });
    });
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
