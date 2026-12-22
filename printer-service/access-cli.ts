import { createOrderDatabase } from './order-database';
import {
  assertPrintPlatform,
  parseDatabaseUrl,
  parseFont,
  parseOptionalPrinterHost,
  parseOptionalPrinterPort,
  parsePrintMode,
} from './config';
import {
  accessStatus,
  mintCodes,
  printAccessSlip,
  revokeAccess,
} from './access-admin';
import {
  adminAuthStatus,
  createAdminEnrollment,
  revokeAdminAuth,
} from './admin-auth';
import { outputForSettings } from './station-settings';
import { resetOrderNumbers, resetTacoTally } from './numbering';
import { tallyDayStart } from '../src/lib/orders/tally';
import { PdfOutput } from './output';
import { accessExpiry } from './receipt';
import { formatAccessCode, MINT_LIMIT } from '../src/lib/auth/model';

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
let database: ReturnType<typeof createOrderDatabase> | undefined;
try {
  const args = process.argv.slice(2);
  const noPrint = args.includes('--no-print');
  const [command, ...extra] = args.filter((arg) => arg !== '--no-print');
  const usage = `Usage: npm run access -- <mint [1-${MINT_LIMIT}] [--no-print]|status|revoke|reset-numbers|reset-tally|admin-enroll [label]|admin-status|admin-revoke <id|all>>`;
  if (
    ![
      'mint',
      'status',
      'revoke',
      'reset-numbers',
      'reset-tally',
      'admin-enroll',
      'admin-status',
      'admin-revoke',
    ].includes(command) ||
    (command === 'mint'
      ? extra.length > 1 || (extra.length === 1 && !/^\d+$/.test(extra[0]))
      : command === 'admin-enroll'
        ? noPrint
        : command === 'admin-revoke'
          ? extra.length !== 1 || noPrint
          : extra.length || noPrint)
  )
    throw new Error(usage);
  const printMode = parsePrintMode(process.env.ORDER_PAD_PRINT_MODE);
  database = createOrderDatabase(parseDatabaseUrl(process.env.DATABASE_URL));
  if (command === 'admin-enroll') {
    const label = extra.join(' ').trim() || 'Admin device';
    const created = await createAdminEnrollment(database, label);
    console.log(
      `Admin passkey setup code for “${created.label}”, valid once until ${accessExpiry(created.expiresAt)} (${created.expiresAt.toISOString()}):\n` +
        `  ${formatAccessCode(created.code)}\n` +
        `Open your admin page, choose “Register this device”, enter the code and confirm with Face ID, Touch ID or your device passkey.`,
    );
  } else if (command === 'admin-status') {
    const { passkeys, sessions, pendingEnrollments } =
      await adminAuthStatus(database);
    console.log(
      [
        passkeys.length
          ? `${plural(passkeys.length, 'admin passkey')}:\n` +
            passkeys
              .map(
                (p) =>
                  `  ${p.id}  ${p.label} (added ${accessExpiry(p.createdAt)}${p.lastUsedAt ? `, last used ${accessExpiry(p.lastUsedAt)}` : ''})`,
              )
              .join('\n')
          : 'No admin passkeys registered. Run `npm run access -- admin-enroll "My Phone"`.',
        sessions.length
          ? `${plural(sessions.length, 'active admin session')}:\n` +
            sessions
              .map(
                (s) =>
                  `  ${s.label} (${s.device}), until ${accessExpiry(s.expiresAt)}`,
              )
              .join('\n')
          : 'No active admin sessions.',
        ...(pendingEnrollments.length
          ? [
              `${plural(pendingEnrollments.length, 'pending setup code')}:\n` +
                pendingEnrollments
                  .map(
                    (e) => `  ${e.label}, use by ${accessExpiry(e.expiresAt)}`,
                  )
                  .join('\n'),
            ]
          : []),
      ].join('\n'),
    );
  } else if (command === 'admin-revoke') {
    const target = extra[0] === 'all' ? 'all' : { id: extra[0] };
    const result = await revokeAdminAuth(database, target);
    console.log(
      result.passkeys || result.sessions || result.enrollments
        ? `Revoked ${plural(result.passkeys, 'passkey')}, ${plural(result.sessions, 'admin session')} and ${plural(result.enrollments, 'pending setup code')}.`
        : 'No matching admin passkeys, sessions or setup codes were found.',
    );
  } else if (command === 'mint') {
    const codes = await mintCodes(database, Number(extra[0] ?? 1));
    console.log(
      `${plural(codes.length, 'access code')}, each for one device, to use by ${accessExpiry(codes[0].redeemBy)} (${codes[0].redeemBy.toISOString()}):\n` +
        codes.map((c) => `  ${formatAccessCode(c.code)}`).join('\n'),
    );
    if (!noPrint) {
      // The codes are already valid; a slip failure only means staff copy one by hand.
      let output;
      let font = '';
      try {
        let activeMode = printMode;
        let activeHost = parseOptionalPrinterHost(
          process.env.ORDER_PAD_PRINTER_HOST,
        );
        let activePort = parseOptionalPrinterPort(
          process.env.ORDER_PAD_PRINTER_PORT,
        );
        if (printMode !== 'pdf') {
          const row = await database.station.findUnique({
            where: { id: 1 },
            select: { printerMode: true, printerHost: true, printerPort: true },
          });
          if (row?.printerMode === 'cups' || row?.printerMode === 'escpos')
            activeMode = row.printerMode;
          if (row?.printerHost) activeHost = row.printerHost;
          if (row?.printerPort) activePort = row.printerPort;
        }
        assertPrintPlatform(activeMode);
        font = parseFont(process.env.ORDER_PAD_FONT, activeMode);
        output =
          printMode === 'pdf'
            ? new PdfOutput(
                process.env.ORDER_PAD_PDF_DIR ?? '.receipt-pdfs',
                font,
              )
            : outputForSettings({
                mode: activeMode,
                host: activeHost ?? '',
                port: activePort,
                cupsQueue: process.env.ORDER_PAD_QUEUE ?? 'OrderPad',
              });
      } catch (error) {
        console.error(
          `No slips printed: ${(error as Error).message} The codes above still work, so write them down for staff.`,
        );
        process.exitCode = 1;
      }
      for (const { code, redeemBy } of output ? codes : []) {
        try {
          const job = await printAccessSlip(output!, code, redeemBy, font);
          console.log(
            printMode === 'pdf'
              ? `Slip for ${formatAccessCode(code)} saved as ${job}.`
              : `Slip for ${formatAccessCode(code)} submitted to the printer (${job}).`,
          );
        } catch (error) {
          console.error(
            `The slip for ${formatAccessCode(code)} didn’t print: ${(error as Error).message} The code still works, so write it down for staff.`,
          );
          process.exitCode = 1;
        }
      }
    }
  } else if (command === 'reset-numbers') {
    const { last, completedOpen } = await resetOrderNumbers(database);
    const closedNote = completedOpen
      ? ` Closed ${plural(completedOpen, 'uncompleted order')} recorded while the queue was off.`
      : '';
    console.log(
      `Order numbers start over: the next order is #0001 (the last was #${String(last).padStart(4, '0')}).${closedNote} Today’s taco tally, printed tickets and order history are unchanged.`,
    );
  } else if (command === 'reset-tally') {
    const { previousTacos } = await resetTacoTally(
      database,
      tallyDayStart(new Date()).toISOString(),
    );
    console.log(
      `Today’s taco tally starts over at 0 (it was ${plural(previousTacos, 'taco')}). Order numbers, printed tickets and order history are unchanged.`,
    );
  } else if (command === 'revoke') {
    const result = await revokeAccess(database, 'all');
    console.log(
      result.kind === 'revoked' && (result.voided || result.signedOut)
        ? `Voided ${plural(result.voided, 'unused code')} and signed out ${plural(result.signedOut, 'device')}.`
        : 'No codes were unused and no devices were signed in, so nothing changed.',
    );
  } else {
    const { unused, devices } = await accessStatus(database);
    console.log(
      [
        unused.length
          ? `${plural(unused.length, 'unused code')}:\n` +
            unused
              .map(
                (c) =>
                  `  minted ${accessExpiry(c.createdAt)}, use by ${accessExpiry(c.redeemBy)}`,
              )
              .join('\n')
          : 'No unused codes. Run `npm run access -- mint`.',
        devices.length
          ? `${plural(devices.length, 'signed-in device')}:\n` +
            devices
              .map(
                (d) =>
                  `  ${d.device}, signed in ${accessExpiry(d.signedInAt)}, until ${accessExpiry(d.expiresAt)}`,
              )
              .join('\n')
          : 'No devices are signed in.',
      ].join('\n'),
    );
  }
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
} finally {
  await database?.$disconnect();
}
