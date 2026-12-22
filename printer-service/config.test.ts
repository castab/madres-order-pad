import { describe, expect, it } from 'vitest';
import {
  parseTrackingEnabled,
  parsePrintMode,
  parseOptionalPrinterHost,
  parseOptionalPrinterPort,
  parseServiceOrigin,
  assertPrintPlatform,
  parseFont,
  parseAdminConfig,
} from './config';

it('supports cups, escpos, and pdf modes and keeps CUPS Linux-only', () => {
  expect(parsePrintMode(undefined)).toBe('cups');
  expect(parsePrintMode('cups')).toBe('cups');
  expect(parsePrintMode('escpos')).toBe('escpos');
  expect(parsePrintMode('pdf')).toBe('pdf');
  for (const value of ['', 'PDF', 'ESCPOS', 'false', ' pdf '])
    expect(() => parsePrintMode(value)).toThrow();
  for (const platform of ['win32', 'darwin', 'linux'] as const) {
    expect(() => assertPrintPlatform('pdf', platform)).not.toThrow();
    expect(() => assertPrintPlatform('escpos', platform)).not.toThrow();
    if (platform !== 'linux')
      expect(() => assertPrintPlatform('cups', platform)).toThrow();
  }
  expect(parseOptionalPrinterHost(undefined)).toBeUndefined();
  expect(parseOptionalPrinterHost('')).toBeUndefined();
  expect(parseOptionalPrinterHost('192.168.1.50')).toBe('192.168.1.50');
  expect(() => parseOptionalPrinterHost('http://192.168.1.50')).toThrow();
  expect(parseOptionalPrinterPort(undefined)).toBe(9100);
  expect(parseOptionalPrinterPort('9101')).toBe(9101);
  expect(() => parseOptionalPrinterPort('70000')).toThrow();
  expect(parseFont(undefined, 'escpos', 'win32')).toBe('');
  expect(parseFont(undefined, 'escpos', 'linux')).toContain('DejaVuSansMono');
});

it('allows loopback HTTP origins only in PDF and ESC/POS modes', () => {
  for (const host of ['localhost', '127.0.0.1', '[::1]']) {
    expect(parseServiceOrigin(`http://${host}:4174`, 'pdf').protocol).toBe(
      'http:',
    );
    expect(parseServiceOrigin(`http://${host}:4174`, 'escpos').protocol).toBe(
      'http:',
    );
    expect(() => parseServiceOrigin(`http://${host}:4174`, 'cups')).toThrow();
  }
  expect(parseServiceOrigin('https://mint.test', 'cups').origin).toBe(
    'https://mint.test',
  );
  expect(parseServiceOrigin('https://mint.test', 'escpos').origin).toBe(
    'https://mint.test',
  );
  for (const origin of [
    undefined,
    'http://remote.test',
    'http://localhost.evil.test',
    'https://mint.test/path',
    'https://user@mint.test',
    'https://mint.test/?q=1',
  ]) {
    expect(() => parseServiceOrigin(origin, 'pdf')).toThrow();
    expect(() => parseServiceOrigin(origin, 'escpos')).toThrow();
  }
});

it.each([
  [undefined, false],
  ['true', true],
  ['false', false],
] as const)('reads the tracking setting %s as %s', (value, enabled) => {
  expect(parseTrackingEnabled(value)).toBe(enabled);
});
it.each(['', 'TRUE', 'False', '0', '1', 'yes', ' false '])(
  'rejects ambiguous tracking setting %s',
  (value) => {
    expect(() => parseTrackingEnabled(value)).toThrow(
      'ORDER_PAD_TRACKING_ENABLED must be true or false.',
    );
  },
);

it('validates database URLs without echoing credentials in errors', async () => {
  const { parseDatabaseUrl } = await import('./config');
  expect(parseDatabaseUrl('postgresql://user:secret@localhost/order_pad')).toBe(
    'postgresql://user:secret@localhost/order_pad',
  );
  for (const url of [
    undefined,
    '',
    'https://host/db',
    'postgresql://host/',
    'postgresql://remote.example/db',
    'postgresql://127.0.0.1/db?host=remote.example',
    'postgresql://127.0.0.1/db?hostaddr=192.0.2.1',
  ])
    expect(() => parseDatabaseUrl(url)).toThrow('DATABASE_URL');
});

it('requires a stable canonical capture cutoff', async () => {
  const { parseCaptureFrom } = await import('./config');
  expect(parseCaptureFrom('2026-10-13T00:00:00.000Z')).toBe(
    '2026-10-13T00:00:00.000Z',
  );
  for (const date of [
    undefined,
    '',
    '2026-10-13',
    '2026-10-13T00:00:00Z',
    '2026-02-30T00:00:00.000Z',
  ])
    expect(() => parseCaptureFrom(date)).toThrow('ORDER_PAD_CAPTURE_FROM');
});

describe('passkey admin configuration', () => {
  const publicOrigin = new URL('https://orders.madrestacoshop.com');
  const valid = {
    ORDER_PAD_ADMIN_ORIGIN: 'https://orders-admin.madrestacoshop.com',
  };

  it('stays disabled when unset and defaults to loopback port 4178', () => {
    expect(parseAdminConfig({}, publicOrigin)).toBeUndefined();
    const config = parseAdminConfig(valid, publicOrigin)!;
    expect(config.origin.host).toBe('orders-admin.madrestacoshop.com');
    expect(config.port).toBe(4178);
    expect(Object.isFrozen(config)).toBe(true);
    const customPort = parseAdminConfig(
      { ...valid, ORDER_PAD_ADMIN_PORT: '4180' },
      publicOrigin,
    )!;
    expect(customPort.port).toBe(4180);
    const withSocket = parseAdminConfig(
      { ...valid, ORDER_PAD_ADMIN_SOCKET: '/run/madres-order-pad/admin.sock' },
      publicOrigin,
    )!;
    expect(withSocket.socket).toBe('/run/madres-order-pad/admin.sock');
    const pdfLocal = parseAdminConfig(
      { ORDER_PAD_ADMIN_ORIGIN: 'http://localhost:4178' },
      new URL('http://localhost:4176'),
      'pdf',
    )!;
    expect(pdfLocal.origin.origin).toBe('http://localhost:4178');
    const escposLocal = parseAdminConfig(
      { ORDER_PAD_ADMIN_ORIGIN: 'http://localhost:4178' },
      new URL('http://localhost:4176'),
      'escpos',
    )!;
    expect(escposLocal.origin.origin).toBe('http://localhost:4178');
  });

  it('refuses setting both port and socket or missing origin', () => {
    expect(() =>
      parseAdminConfig(
        {
          ...valid,
          ORDER_PAD_ADMIN_PORT: '4178',
          ORDER_PAD_ADMIN_SOCKET: '/run/madres-order-pad/admin.sock',
        },
        publicOrigin,
      ),
    ).toThrow('not both');
    expect(() =>
      parseAdminConfig({ ORDER_PAD_ADMIN_PORT: '4178' }, publicOrigin),
    ).toThrow('ORDER_PAD_ADMIN_ORIGIN');
  });

  it.each([
    'http://orders-admin.madrestacoshop.com',
    'https://orders-admin.madrestacoshop.com/admin',
    'https://user@orders-admin.madrestacoshop.com',
    'not a url',
  ])('refuses admin origin %s', (origin) => {
    expect(() =>
      parseAdminConfig({ ORDER_PAD_ADMIN_ORIGIN: origin }, publicOrigin),
    ).toThrow('ORDER_PAD_ADMIN_ORIGIN');
  });

  it('refuses the public origin as the admin origin', () => {
    expect(() =>
      parseAdminConfig(
        { ORDER_PAD_ADMIN_ORIGIN: publicOrigin.origin },
        publicOrigin,
      ),
    ).toThrow('differs from ORDER_PAD_ORIGIN');
  });

  it.each(['80', '4176', '70000', 'abc'])('refuses admin port %j', (port) => {
    expect(() =>
      parseAdminConfig(
        { ...valid, ORDER_PAD_ADMIN_PORT: port },
        publicOrigin,
        'cups',
        4176,
      ),
    ).toThrow('ORDER_PAD_ADMIN_PORT');
  });

  it.each(['admin.sock', './run/admin.sock', '', `/${'a'.repeat(107)}`])(
    'refuses socket path %j',
    (socket) => {
      expect(() =>
        parseAdminConfig(
          { ...valid, ORDER_PAD_ADMIN_SOCKET: socket },
          publicOrigin,
        ),
      ).toThrow('ORDER_PAD_ADMIN_SOCKET');
    },
  );

  it('refuses retired Tailscale capability and login allowlist env vars', () => {
    expect(() =>
      parseAdminConfig(
        { ...valid, ORDER_PAD_ADMIN_LOGINS: 'owner@example.com' },
        publicOrigin,
      ),
    ).toThrow('ORDER_PAD_ADMIN_LOGINS is no longer used');
    expect(() =>
      parseAdminConfig(
        {
          ...valid,
          ORDER_PAD_ADMIN_CAPABILITY: 'madrestacoshop.com/cap/admin',
        },
        publicOrigin,
      ),
    ).toThrow('ORDER_PAD_ADMIN_CAPABILITY is no longer used');
  });
});
