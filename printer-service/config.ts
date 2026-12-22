import { isAbsolute } from 'node:path';
import {
  DEFAULT_ESCPOS_PORT,
  parsePrinterHost,
  parsePrinterPort,
} from './escpos';

export type PrintMode = 'cups' | 'escpos' | 'pdf';

/** Optional legacy env check; queue tracking defaults to off and is managed in the admin console. */
export function parseTrackingEnabled(value: string | undefined): boolean {
  if (value === undefined || value === 'false') return false;
  if (value === 'true') return true;
  throw new Error('ORDER_PAD_TRACKING_ENABLED must be true or false.');
}

export function parseDatabaseUrl(value: string | undefined): string {
  try {
    const url = new URL(value ?? '');
    if (
      !['postgres:', 'postgresql:'].includes(url.protocol) ||
      !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) ||
      [...url.searchParams.keys()].some(
        (key) =>
          ![
            'schema',
            'sslmode',
            'connection_limit',
            'connect_timeout',
            'pool_timeout',
          ].includes(key),
      ) ||
      url.pathname.length < 2
    )
      throw new Error();
    return value!;
  } catch {
    throw new Error(
      'DATABASE_URL must be a loopback Postgres connection URL with a database name; the app service and database must run on the same machine.',
    );
  }
}

export function parseCaptureFrom(value: string | undefined): string {
  if (
    !value ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) ||
    !Number.isFinite(Date.parse(value)) ||
    new Date(value).toISOString() !== value
  )
    throw new Error(
      'ORDER_PAD_CAPTURE_FROM must be a fixed UTC timestamp with milliseconds.',
    );
  return value;
}
export function parsePrintMode(value: string | undefined): PrintMode {
  if (value === undefined || value === 'cups') return 'cups';
  if (value === 'escpos' || value === 'pdf') return value;
  throw new Error('ORDER_PAD_PRINT_MODE must be cups, escpos, or pdf.');
}

/** Optional startup default for the network ESC/POS printer IP/hostname. */
export function parseOptionalPrinterHost(
  value: string | undefined,
): string | undefined {
  if (value === undefined || value === '') return undefined;
  return parsePrinterHost(value);
}

/** Startup default TCP port for the network ESC/POS printer (default 9100). */
export function parseOptionalPrinterPort(value: string | undefined): number {
  if (value === undefined || value === '') return DEFAULT_ESCPOS_PORT;
  return parsePrinterPort(value);
}

export function parseServiceOrigin(
  value: string | undefined,
  mode: PrintMode,
): URL {
  try {
    const origin = new URL(value ?? '');
    if (
      !(
        origin.protocol === 'https:' ||
        ((mode === 'pdf' || mode === 'escpos') &&
          origin.protocol === 'http:' &&
          ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname))
      ) ||
      origin.pathname !== '/' ||
      origin.username ||
      origin.password ||
      origin.search ||
      origin.hash
    )
      throw new Error();
    return origin;
  } catch {
    throw new Error(
      'ORDER_PAD_ORIGIN must be a root HTTPS origin, or a loopback HTTP origin in PDF or ESC/POS mode.',
    );
  }
}

export function assertPrintPlatform(
  mode: PrintMode,
  platform = process.platform,
): void {
  if (mode === 'cups' && platform !== 'linux')
    throw new Error(
      'The CUPS service requires Linux. Set ORDER_PAD_PRINT_MODE=escpos for a network printer or pdf for development on other systems.',
    );
}

/** CUPS has a Linux default; PDF mode must name a font explicitly; ESC/POS needs no font. */
export function parseFont(
  value: string | undefined,
  mode: PrintMode,
  platform = process.platform,
) {
  if (value !== undefined) return value;
  if (mode === 'cups' || (mode === 'escpos' && platform === 'linux'))
    return '/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf';
  return '';
}

export type AdminConfig = Readonly<
  | { origin: URL; port: number; socket?: undefined }
  | { origin: URL; socket: string; port?: undefined }
>;
/** The separate passkey-authenticated admin listener; disabled when unset. */
export function parseAdminConfig(
  env: NodeJS.ProcessEnv,
  publicOrigin: URL,
  mode: PrintMode = 'cups',
  mainPort = 4176,
): AdminConfig | undefined {
  const {
    ORDER_PAD_ADMIN_ORIGIN: originValue,
    ORDER_PAD_ADMIN_PORT: portValue,
    ORDER_PAD_ADMIN_SOCKET: socket,
  } = env;
  if (env.ORDER_PAD_ADMIN_LOGINS !== undefined)
    throw new Error(
      'ORDER_PAD_ADMIN_LOGINS is no longer used. Enroll admin passkeys with `admin-enroll` instead.',
    );
  if (env.ORDER_PAD_ADMIN_CAPABILITY !== undefined)
    throw new Error(
      'ORDER_PAD_ADMIN_CAPABILITY is no longer used. The admin page now uses WebAuthn passkeys on ORDER_PAD_ADMIN_ORIGIN.',
    );
  if (
    originValue === undefined &&
    portValue === undefined &&
    socket === undefined
  )
    return undefined;
  let origin: URL;
  try {
    origin = new URL(originValue ?? '');
    const allowedProtocol =
      origin.protocol === 'https:' ||
      ((mode === 'pdf' || mode === 'escpos') &&
        origin.protocol === 'http:' &&
        ['localhost', '127.0.0.1', '[::1]'].includes(origin.hostname));
    if (
      !allowedProtocol ||
      origin.pathname !== '/' ||
      origin.username ||
      origin.password ||
      origin.search ||
      origin.hash ||
      origin.origin === publicOrigin.origin
    )
      throw new Error();
  } catch {
    throw new Error(
      'ORDER_PAD_ADMIN_ORIGIN must be a root HTTPS origin (or loopback HTTP in PDF or ESC/POS mode) that differs from ORDER_PAD_ORIGIN.',
    );
  }
  if (socket !== undefined && portValue !== undefined)
    throw new Error(
      'Set either ORDER_PAD_ADMIN_PORT or ORDER_PAD_ADMIN_SOCKET, not both.',
    );
  if (socket !== undefined) {
    // Linux socket addresses hold at most 107 bytes plus a terminator.
    if (
      !socket ||
      !isAbsolute(socket) ||
      /[\p{Cc}]/u.test(socket) ||
      Buffer.byteLength(socket) > 107
    )
      throw new Error(
        'ORDER_PAD_ADMIN_SOCKET must be an absolute socket path of at most 107 bytes.',
      );
    return Object.freeze({ origin, socket });
  }
  const port = Number(portValue ?? '4178');
  if (
    !Number.isInteger(port) ||
    port < 1024 ||
    port > 65535 ||
    port === mainPort
  )
    throw new Error(
      'ORDER_PAD_ADMIN_PORT must be a local port from 1024 to 65535 that differs from ORDER_PAD_PORT.',
    );
  return Object.freeze({ origin, port });
}
