import { realpath } from 'node:fs/promises';
import { resolve, relative, isAbsolute, sep } from 'node:path';
import { Printing } from './printing';
import { PdfOutput, createPrinterProbe } from './output';
import { PostgresStationRepository } from './station-database';
import { PostgresMenu } from './menu-database';
import { Orders } from './orders';
import { PostgresOrderRepository, createOrderDatabase } from './order-database';
import { createApp } from './http';
import { PostgresAuth, parseAuthConfig } from './auth';
import {
  accessStatus,
  mintCodes,
  printAccessSlip,
  revokeAccess,
} from './access-admin';
import { createAdminApp, listenAdmin } from './admin-http';
import { PostgresAdminAuth } from './admin-auth';
import {
  PostgresStationSettings,
  createStationOutput,
} from './station-settings';
import {
  parseTrackingEnabled,
  parseDatabaseUrl,
  parseCaptureFrom,
  parsePrintMode,
  parseOptionalPrinterHost,
  parseOptionalPrinterPort,
  parseServiceOrigin,
  assertPrintPlatform,
  parseFont,
  parseAdminConfig,
} from './config';

const printMode = parsePrintMode(process.env.ORDER_PAD_PRINT_MODE);
assertPrintPlatform(printMode);
const origin = parseServiceOrigin(process.env.ORDER_PAD_ORIGIN, printMode);
const port = Number(process.env.ORDER_PAD_PORT ?? '4176');
if (!Number.isInteger(port) || port < 1024 || port > 65535)
  throw new Error('Invalid local port.');
const adminConfig = parseAdminConfig(process.env, origin, printMode, port);
parseTrackingEnabled(process.env.ORDER_PAD_TRACKING_ENABLED);
const root = await realpath(resolve('build'));
const font = parseFont(process.env.ORDER_PAD_FONT, printMode);
const pdfOutput =
  printMode === 'pdf'
    ? new PdfOutput(process.env.ORDER_PAD_PDF_DIR ?? '.receipt-pdfs', font)
    : undefined;
if (pdfOutput) {
  await pdfOutput.check();
  const location = relative(root, await realpath(pdfOutput.directory));
  if (
    location === '' ||
    (location !== '..' &&
      !location.startsWith(`..${sep}`) &&
      !isAbsolute(location))
  )
    throw new Error(
      'ORDER_PAD_PDF_DIR must be outside the static build directory.',
    );
}
const cupsQueue = process.env.ORDER_PAD_QUEUE ?? 'OrderPad';
const printerHost = parseOptionalPrinterHost(
  process.env.ORDER_PAD_PRINTER_HOST,
);
const printerPort = parseOptionalPrinterPort(
  process.env.ORDER_PAD_PRINTER_PORT,
);
const database = createOrderDatabase(
  parseDatabaseUrl(process.env.DATABASE_URL),
);
const captureFrom = parseCaptureFrom(process.env.ORDER_PAD_CAPTURE_FROM);
const authConfig = parseAuthConfig(process.env);
const auth = await new PostgresAuth(database, origin, authConfig).initialize();
const adminAuth = adminConfig
  ? await new PostgresAdminAuth(database, adminConfig.origin).initialize()
  : undefined;
const cleanup = setInterval(() => {
  void auth
    .cleanup()
    .catch(() => console.error('Authentication cleanup unavailable.'));
  void adminAuth
    ?.cleanup()
    .catch(() => console.error('Admin authentication cleanup unavailable.'));
}, 60000);
cleanup.unref();
const station = new PostgresStationRepository(database, captureFrom);
await station.check();
const menu = new PostgresMenu(database);
const orders = new Orders(new PostgresOrderRepository(database), captureFrom);
const stationSettings = new PostgresStationSettings(
  database,
  orders,
  undefined,
  {
    mode: printMode,
    host: printerHost,
    port: printerPort,
    cupsQueue,
  },
);
const output =
  pdfOutput ?? createStationOutput(() => stationSettings.printerSettings());
const printing = new Printing(output, station, font);
const checkPrinter = createPrinterProbe({
  output,
  pdfOutput,
  isBusy: () => printing.isBusy,
});
const server = createApp({
  origin,
  port,
  root,
  cups: output,
  printing,
  orders,
  trackingEnabled: () => stationSettings.trackingEnabled(),
  station,
  menu,
  auth,
  proxy: authConfig.proxy,
  checkPrinter,
  pdfOutput,
});
await new Promise<void>((resolve) => server.listen(port, '127.0.0.1', resolve));
console.log(
  `Order Pad service (${printMode} output) listening on 127.0.0.1:${port}; open ${origin.origin}`,
);
// Started after the main port binds, so a second instance exits before touching the admin listener.
const admin =
  adminConfig && adminAuth
    ? createAdminApp({
        origin: adminConfig.origin,
        auth: adminAuth,
        access: {
          status: () => accessStatus(database),
          mint: (count) => mintCodes(database, count),
          revoke: (target) => revokeAccess(database, target),
        },
        menu,
        station: stationSettings,
        checkPrinter: () => checkPrinter(true),
        slip: (code, redeemBy) => printAccessSlip(output, code, redeemBy, font),
        slipMode: printMode,
        assets: root,
      })
    : undefined;
if (admin && adminConfig) {
  await listenAdmin(admin, adminConfig);
  const where = adminConfig.socket ?? `127.0.0.1:${adminConfig.port}`;
  console.log(
    `Passkey admin listening on ${where} for ${adminConfig.origin.origin}`,
  );
}

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => {
    clearInterval(cleanup);
    admin?.close();
    server.close(() => {
      void database.$disconnect();
    });
    // A job already handed to lp records its outcome first; open keep-alive sockets must not hold the exit.
    void printing.close().then(() => {
      setTimeout(() => server.closeAllConnections(), 1000).unref();
    });
  });
}
