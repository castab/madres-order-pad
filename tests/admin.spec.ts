import { test as base, expect, type Page } from '@playwright/test';
import { adminCookieName, createAdminApp } from '../printer-service/admin-http';
import {
  AccessRefused,
  type AccessStatus,
  type MintedCode,
} from '../printer-service/access-admin';
import { MemoryAdminAuth } from './helpers/admin-auth';
import { defaultChoices, MemoryMenu } from './helpers/menu';
import { MemoryStationSettings } from './helpers/station-settings';

const codes = [
  'K7QM4XTD9A',
  'B3NR8PWX2C',
  'HJ5TZ7Q9MV',
  'D2F4G6H8JK',
  'M3P5R7T9VX',
];

type Admin = {
  url: string;
  cookie: { name: string; value: string };
  auth: MemoryAdminAuth;
  mints: number[];
  revokes: unknown[];
  posts: () => number;
  hold: () => () => void;
  failSlip: () => void;
  slips: string[];
  refuseMint: (message: string) => void;
  dropReplies: (count: number) => void;
  menu: MemoryMenu;
  station: MemoryStationSettings;
};
// Serves the real passkey admin app on http://localhost:<port> (a Chromium
// secure context so WebAuthn passkeys work end-to-end with a virtual authenticator).
const test = base.extend<{ admin: Admin }>({
  admin: async ({}, use) => {
    const origin = new URL('http://localhost');
    const auth = new MemoryAdminAuth(origin);
    const { token } = auth.seedSession('Owner phone');
    const mints: number[] = [];
    const revokes: unknown[] = [];
    const slips: string[] = [];
    let posts = 0;
    let gate: Promise<void> | undefined;
    let slipFails = false;
    let refusal = '';
    let dropReplies = 0;
    let unused: AccessStatus['unused'][number][] = [];
    let devices: AccessStatus['devices'][number][] = [
      {
        id: 'device-1',
        device: 'Safari on iPad',
        signedInAt: new Date(Date.now() - 3600000),
        expiresAt: new Date(Date.now() + 7 * 3600000),
      },
    ];
    let next = 0;
    const menu = new MemoryMenu();
    const station = new MemoryStationSettings();
    const server = createAdminApp({
      origin,
      auth,
      assets: 'static',
      menu,
      station,
      access: {
        status: async () => ({ unused: [...unused], devices: [...devices] }),
        mint: async (count) => {
          mints.push(count);
          await gate;
          if (refusal) throw new AccessRefused(refusal);
          const redeemBy = new Date(Date.now() + 3600000);
          const minted: MintedCode[] = Array.from({ length: count }, () => {
            const id = `code-${next}`;
            return { id, code: codes[next++ % codes.length], redeemBy };
          });
          unused.push(
            ...minted.map((m) => ({
              id: m.id,
              createdAt: new Date(),
              redeemBy,
            })),
          );
          return minted;
        },
        revoke: async (target) => {
          revokes.push(target);
          await gate;
          const hit = (id: string) => target === 'all' || target.id === id;
          const voided = unused.filter((c) => hit(c.id)).length;
          const signedOut = devices.filter((d) => hit(d.id)).length;
          unused = unused.filter((c) => !hit(c.id));
          devices = devices.filter((d) => !hit(d.id));
          return target !== 'all' && !voided && !signedOut
            ? { kind: 'gone' }
            : { kind: 'revoked', voided, signedOut };
        },
      },
      slip: async (code) => {
        slips.push(code);
        if (slipFails) throw new Error('Queue paused.');
        return `Star_TSP143-${code}`;
      },
      log: () => {},
    });
    server.prependListener('request', (req) => {
      if (req.method !== 'POST') return;
      posts++;
      if (dropReplies > 0) {
        dropReplies--;
        req.socket.destroy();
      }
    });
    await new Promise<void>((resolve) =>
      server.listen(0, '127.0.0.1', resolve),
    );
    origin.port = String((server.address() as { port: number }).port);
    await use({
      url: origin.origin + '/',
      cookie: { name: adminCookieName(origin), value: token },
      auth,
      mints,
      revokes,
      slips,
      posts: () => posts,
      menu,
      station,
      hold: () => {
        let release!: () => void;
        gate = new Promise((resolve) => (release = resolve));
        return () => {
          release();
          gate = undefined;
        };
      },
      failSlip: () => (slipFails = true),
      refuseMint: (message) => (refusal = message),
      dropReplies: (count) => (dropReplies = count),
    });
    await new Promise((resolve) => server.close(resolve));
  },
});
test.beforeEach(async ({ context, admin }) => {
  await context.addCookies([
    {
      name: admin.cookie.name,
      value: admin.cookie.value,
      url: admin.url,
      httpOnly: true,
      sameSite: 'Strict',
    },
  ]);
});

const count = (page: Page) =>
  page.getByRole('textbox', {
    name: 'How many access codes would you like to mint?',
  });
const newCodes = (page: Page) =>
  page.getByRole('region', { name: 'New access codes' });
async function mint(page: Page, n: number) {
  await count(page).fill(String(n));
  await page
    .getByRole('button', { name: `Mint ${n} code${n === 1 ? '' : 's'}` })
    .click();
}

test('caps the count at 5, mints that many once and shows every code', async ({
  page,
  admin,
}) => {
  await page.goto(admin.url);
  await expect(
    page.getByRole('heading', { name: 'Mint access codes' }),
  ).toBeVisible();
  await expect(count(page)).toHaveValue('1');
  await expect(page.getByRole('button', { name: 'Mint 1 code' })).toBeEnabled();
  await count(page).fill('9');
  await expect(count(page)).toHaveValue('5');
  await expect(
    page.getByRole('button', { name: 'Mint 5 codes' }),
  ).toBeVisible();
  await count(page).fill('');
  await expect(page.getByRole('button', { name: 'Mint codes' })).toBeDisabled();
  await count(page).fill('x');
  await expect(count(page)).toHaveValue('');
  await count(page).fill('0');
  await expect(count(page)).toHaveValue('1');
  expect(admin.posts()).toBe(0);

  const release = admin.hold();
  await mint(page, 3);
  await expect(page.locator('#badge')).toHaveText('Minting');
  await expect(page.getByRole('button', { name: 'Minting…' })).toBeDisabled();
  await expect(count(page)).toBeDisabled();
  release();
  const shown = newCodes(page);
  for (const code of ['K7QM4-XTD9A', 'B3NR8-PWX2C', 'HJ5TZ-7Q9MV'])
    await expect(shown.getByText(code)).toBeVisible();
  await expect(shown.getByRole('listitem')).toHaveCount(3);
  await expect(
    shown.getByText('Slip submitted to the printer (Star_TSP143-K7QM4XTD9A).'),
  ).toBeVisible();
  await expect(shown.getByText(/^Use by /)).toHaveCount(3);
  await expect(
    page.getByRole('button', { name: 'Copy code B3NR8-PWX2C' }),
  ).toBeVisible();
  expect(admin.posts()).toBe(1);
  expect(admin.mints).toEqual([3]);
  await expect(page.locator('#unused-count')).toHaveText('3');
  await expect(page.locator('#unused').getByRole('listitem')).toHaveCount(3);
  await expect(page.locator('#badge')).toHaveText('1 device signed in');

  await page.getByRole('button', { name: 'Hide codes' }).click();
  await expect(page.getByText('K7QM4-XTD9A')).toHaveCount(0);
});

test('shows the codes without printing slips when the option is off', async ({
  page,
  admin,
}) => {
  await page.goto(admin.url);
  const option = page.getByRole('checkbox', {
    name: 'Print a slip for each code',
  });
  await expect(option).toBeChecked();
  await option.uncheck();
  await mint(page, 2);
  const shown = newCodes(page);
  await expect(shown.getByText('K7QM4-XTD9A')).toBeVisible();
  await expect(shown.getByText('B3NR8-PWX2C')).toBeVisible();
  await expect(shown.getByText('No slip printed, as you chose.')).toHaveCount(
    2,
  );
  await expect(shown.getByText(/Slip submitted/)).toHaveCount(0);
  await expect(page.getByRole('alert')).toHaveCount(0);
  expect(admin.mints).toEqual([2]);
  expect(admin.slips).toEqual([]);
});

test('prints slips by default', async ({ page, admin }) => {
  await page.goto(admin.url);
  await mint(page, 1);
  await expect(page.getByText('K7QM4-XTD9A')).toBeVisible();
  expect(admin.slips).toEqual(['K7QM4XTD9A']);
});

test('keeps every valid code visible when a slip fails', async ({
  page,
  admin,
}) => {
  admin.failSlip();
  await page.goto(admin.url);
  await mint(page, 2);
  await expect(page.getByText('K7QM4-XTD9A')).toBeVisible();
  await expect(page.getByText('B3NR8-PWX2C')).toBeVisible();
  await expect(page.getByRole('alert')).toHaveText([
    'The slip didn’t print: Queue paused. This code still works, so write it down for staff.',
    'Not printed, because an earlier slip failed. This code still works, so write it down for staff.',
  ]);
});

test('shows a refusal that minted nothing', async ({ page, admin }) => {
  admin.refuseMint(
    '9 unused codes are still out, and at most 10 can be. Void some or let them expire first. Nothing was minted.',
  );
  await page.goto(admin.url);
  await mint(page, 2);
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('Check before trying again');
  await expect(alert).toContainText('Nothing was minted.');
  await expect(newCodes(page)).toBeHidden();
});

// Chromium transparently resends a POST whose reused connection closed before
// any reply bytes; the request ID makes the station refuse that resend.
test('refuses a browser resend of a mint', async ({ page, admin }) => {
  await page.goto(admin.url);
  admin.dropReplies(1);
  await mint(page, 2);
  await expect(page.getByRole('alert')).toContainText(
    'The station already received this request, so it wasn’t repeated. Check the printer and the lists before trying again.',
  );
  expect(admin.posts()).toBe(2);
  expect(admin.mints).toEqual([2]);
});

test('reports a lost reply as possibly minted and never retries', async ({
  page,
  admin,
}) => {
  await page.goto(admin.url);
  admin.dropReplies(Infinity);
  await mint(page, 1);
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('The station didn’t answer');
  await expect(alert).toContainText(
    'Some codes may already be valid. Nothing was retried. Check the printer and the unused codes before minting again.',
  );
  const posts = admin.posts();
  await page.waitForTimeout(500);
  expect(admin.posts()).toBe(posts);
  expect(admin.mints).toEqual([1]);
  await alert.getByRole('button', { name: 'Check status' }).click();
  await expect(alert).toBeHidden();
  await expect(page.locator('#unused-count')).toHaveText('1');
});

test('voids an unused code and signs out a device only after confirming', async ({
  page,
  admin,
}) => {
  await page.goto(admin.url);
  await mint(page, 2);
  await expect(page.locator('#unused-count')).toHaveText('2');
  const unused = page.locator('#unused');
  await unused
    .getByRole('listitem')
    .first()
    .getByRole('button', { name: /^Void/ })
    .click();
  const voiding = page.getByRole('dialog', { name: 'Void this code?' });
  await expect(voiding).toContainText('Throw its slip away.');
  await voiding.getByRole('button', { name: 'Cancel' }).click();
  expect(admin.revokes).toEqual([]);
  await unused
    .getByRole('listitem')
    .first()
    .getByRole('button', { name: /^Void/ })
    .click();
  await voiding.getByRole('button', { name: 'Void code' }).click();
  await expect(page.getByText('Voided 1 unused code.')).toBeVisible();
  await expect(page.locator('#unused-count')).toHaveText('1');
  expect(admin.revokes).toEqual([{ id: 'code-0' }]);

  await page.getByRole('button', { name: 'Sign out: Safari on iPad' }).click();
  const signingOut = page.getByRole('dialog', {
    name: 'Sign out this device?',
  });
  await expect(signingOut).toContainText('Safari on iPad');
  await signingOut.getByRole('button', { name: 'Sign out' }).click();
  await expect(page.getByText('Signed out 1 device.')).toBeVisible();
  await expect(page.getByText('No devices are signed in.')).toBeVisible();
  await expect(page.locator('#badge')).toHaveText('0 devices signed in');
  expect(admin.revokes).toEqual([{ id: 'code-0' }, { id: 'device-1' }]);
});

test('signs out everyone after confirming what it ends', async ({
  page,
  admin,
}) => {
  await page.goto(admin.url);
  await mint(page, 1);
  await expect(page.locator('#unused-count')).toHaveText('1');
  await page.getByRole('button', { name: 'Sign out everyone' }).click();
  const dialog = page.getByRole('dialog', { name: 'Sign out everyone?' });
  await expect(dialog).toContainText(
    '1 unused code will be voided and 1 device signed out.',
  );
  await dialog.getByRole('button', { name: 'Sign out everyone' }).click();
  await expect(
    page.getByText('Voided 1 unused code. Signed out 1 device.'),
  ).toBeVisible();
  await expect(
    page.getByText('No unused codes.', { exact: false }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Sign out everyone' }),
  ).toBeHidden();
  expect(admin.revokes).toEqual(['all']);
});

test('shows the station header and lays out at phone and laptop widths', async ({
  page,
  admin,
}) => {
  for (const viewport of [
    { width: 390, height: 844 },
    { width: 1280, height: 800 },
  ]) {
    await page.setViewportSize(viewport);
    await page.goto(admin.url);
    await expect(page.locator('#unused-count')).toHaveText('None');
    await expect(
      page.getByRole('heading', { name: 'Access codes', level: 1 }),
    ).toBeVisible();
    expect(
      await page
        .getByRole('img', { name: 'Madres Taco Shop' })
        .evaluate((img: HTMLImageElement) => img.naturalWidth),
    ).toBeGreaterThan(0);
    await expect(page.getByText(new URL(admin.url).host)).toBeVisible({
      visible: viewport.width >= 640,
    });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      ),
    ).toBeLessThanOrEqual(0);
    for (const target of [
      count(page),
      page.getByRole('button', { name: 'Mint 1 code' }),
      page.getByRole('button', { name: 'Sign out: Safari on iPad' }),
    ])
      expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  }
});

test('enrolls a passkey with a one-time setup code, signs out, and signs back in with the passkey', async ({
  context,
  page,
  admin,
}) => {
  await context.clearCookies();
  const cdp = await context.newCDPSession(page);
  await cdp.send('WebAuthn.enable');
  await cdp.send('WebAuthn.addVirtualAuthenticator', {
    options: {
      protocol: 'ctap2',
      transport: 'internal',
      hasResidentKey: true,
      hasUserVerification: true,
      isUserVerified: true,
      automaticPresenceSimulation: true,
    },
  });

  await page.goto(admin.url);
  await expect(
    page.getByRole('heading', { name: 'Sign in with passkey' }),
  ).toBeVisible();
  await expect(page.getByText('How many access codes')).toHaveCount(0);

  const enrollment = admin.auth.mintEnrollment('Owner iPhone');
  await page.getByLabel('Setup code').fill(enrollment.code);
  await page.getByLabel('Device name (optional)').fill('Brian’s iPhone');
  await page.getByRole('button', { name: 'Register passkey' }).click();

  await expect(
    page.getByRole('heading', { name: 'Mint access codes' }),
  ).toBeVisible();

  // Sign out returns to the passkey sign-in page, and the same passkey signs back in.
  await page.getByRole('button', { name: 'Sign out', exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Sign in with passkey' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Sign in with passkey' }).click();
  await expect(
    page.getByRole('heading', { name: 'Mint access codes' }),
  ).toBeVisible();
});

const addForm = (page: Page) =>
  page.getByRole('region', { name: 'Add a choice' });
const names = (page: Page, list: string) =>
  page
    .getByRole('region', { name: list })
    .locator('.item .name')
    .allTextContents();

test('switches between the access-code and menu pages', async ({
  page,
  admin,
}) => {
  await page.goto(admin.url);
  const tabs = page.getByRole('navigation', { name: 'Admin pages' });
  await expect(
    tabs.getByRole('link', { name: 'Access codes' }),
  ).toHaveAttribute('aria-current', 'page');
  await tabs.getByRole('link', { name: 'Menu' }).click();
  await expect(page).toHaveURL(admin.url + 'menu');
  await expect(
    page.getByRole('heading', { name: 'Menu', level: 1 }),
  ).toBeVisible();
  await expect(tabs.getByRole('link', { name: 'Menu' })).toHaveAttribute(
    'aria-current',
    'page',
  );
  expect(await names(page, 'Proteins')).toEqual([...defaultChoices.protein]);
  expect(await names(page, 'Sides')).toEqual([...defaultChoices.side]);
  await expect(page.locator('#badge')).toHaveText('6 choices');
});

test('adds, edits, reorders and removes menu choices, each once', async ({
  page,
  admin,
}) => {
  await page.goto(admin.url + 'menu');
  const add = page.getByRole('button', { name: 'Add choice' });
  await expect(add).toBeDisabled();
  await page.getByLabel('Category').selectOption('side');
  await addForm(page).getByLabel('Name').fill('Grilled jalapeños');
  await addForm(page)
    .getByLabel(/Description/)
    .fill('Served hot.');
  await add.click();
  await expect(page.getByText('Grilled jalapeños added.')).toBeVisible();
  await expect(addForm(page).getByLabel('Name')).toHaveValue('');
  expect((await names(page, 'Sides')).at(-1)).toBe('Grilled jalapeños');
  await expect(page.getByText('Served hot.')).toBeVisible();
  expect(admin.menu.menu.revision).toBe(1);

  await page.getByRole('button', { name: 'Edit Chicken' }).click();
  const dialog = page.getByRole('dialog', { name: 'Edit choice' });
  await dialog.getByLabel('Name').fill('Pollo');
  await dialog.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Pollo saved.')).toBeVisible();

  await page.getByRole('button', { name: 'Move Adobada up' }).click();
  await expect(page.getByText('Adobada moved up.')).toBeVisible();
  expect(await names(page, 'Proteins')).toEqual([
    'Asada',
    'Pollo',
    'Adobada',
    'Chorizo',
  ]);
  await expect(
    page.getByRole('button', { name: 'Move Asada up' }),
  ).toBeDisabled();

  await page.getByRole('button', { name: 'Remove Chorizo' }).click();
  const confirm = page.getByRole('dialog', { name: 'Remove Chorizo?' });
  await confirm.getByRole('button', { name: 'Cancel' }).click();
  expect(await names(page, 'Proteins')).toContain('Chorizo');
  await page.getByRole('button', { name: 'Remove Chorizo' }).click();
  await confirm.getByRole('button', { name: 'Remove protein' }).click();
  await expect(page.getByText('Chorizo removed.')).toBeVisible();
  expect(await names(page, 'Proteins')).not.toContain('Chorizo');
  expect(admin.menu.menu.revision).toBe(4);
  expect(admin.posts()).toBe(4);
});

test('keeps the last protein and reports a menu changed elsewhere', async ({
  page,
  admin,
}) => {
  admin.menu.set({ protein: ['Asada'], side: [] });
  await page.goto(admin.url + 'menu');
  await expect(
    page.getByRole('button', { name: 'Remove Asada' }),
  ).toBeDisabled();
  await expect(page.getByText('No sides on the menu.')).toBeVisible();
  admin.menu.set({ protein: ['Asada', 'Chicken'], side: [] });
  await addForm(page).getByLabel('Name').fill('Carnitas');
  await page.getByRole('button', { name: 'Add choice' }).click();
  await expect(page.getByRole('alert')).toContainText(
    'The menu changed on another device. Nothing changed',
  );
  await expect(addForm(page).getByLabel('Name')).toHaveValue('Carnitas');
  // The page reloads the menu after a refusal, so a second try succeeds.
  expect(await names(page, 'Proteins')).toEqual(['Asada', 'Chicken']);
  await page.getByRole('button', { name: 'Add choice' }).click();
  await expect(page.getByText('Carnitas added.')).toBeVisible();
});

test('refuses a browser resend of a menu change', async ({ page, admin }) => {
  await page.goto(admin.url + 'menu');
  await expect(page.locator('#badge')).toHaveText('6 choices');
  admin.dropReplies(1);
  await page.getByRole('button', { name: 'Move Asada down' }).click();
  await expect(page.getByRole('alert')).toContainText(
    'The station already received this request, so it wasn’t repeated. Check the menu before trying again.',
  );
  expect(admin.posts()).toBe(2);
  await expect
    .poll(() => names(page, 'Proteins'))
    .toEqual(['Chicken', 'Asada', 'Chorizo', 'Adobada']);
});

test('reports a lost menu reply as possibly applied and never retries', async ({
  page,
  admin,
}) => {
  await page.goto(admin.url + 'menu');
  await expect(page.locator('#badge')).toHaveText('6 choices');
  admin.dropReplies(Infinity);
  await page.getByRole('button', { name: 'Move Asada down' }).click();
  const alert = page.getByRole('alert');
  await expect(alert).toContainText('The station didn’t answer');
  await expect(alert).toContainText(
    'The change may already have happened. Nothing was retried. Check the menu before trying again.',
  );
  const posts = admin.posts();
  await page.waitForTimeout(500);
  expect(admin.posts()).toBe(posts);
  expect(admin.menu.menu.revision).toBe(1);
});

test('lays out the menu page at phone width with touch-sized controls', async ({
  page,
  admin,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(admin.url + 'menu');
  await expect(page.locator('#badge')).toHaveText('6 choices');
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    ),
  ).toBeLessThanOrEqual(0);
  for (const target of [
    page.getByRole('link', { name: 'Menu' }),
    page.getByLabel('Category'),
    addForm(page).getByLabel('Name'),
    page.getByRole('button', { name: 'Move Asada up' }),
    page.getByRole('button', { name: 'Edit Asada' }),
    page.getByRole('button', { name: 'Remove Asada' }),
  ])
    expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
});

test('toggles the queue and resets taco tally and order numbers separately from the Station tab', async ({
  page,
  admin,
}) => {
  admin.station.setState({
    trackingEnabled: false,
    lastNumber: 7,
    openOrders: 3,
    tacosToday: 24,
  });
  await page.goto(admin.url);
  await page.getByRole('link', { name: 'Station' }).click();
  await expect(page.locator('#badge')).toHaveText('Ready');
  await expect(page.locator('#queue-badge')).toHaveText('Off');
  await expect(page.locator('#metric-next')).toHaveText('#0008');
  await expect(page.locator('#metric-tacos')).toHaveText('24');
  await expect(page.locator('#metric-open')).toHaveText('3');

  // Turning the queue on blocks resetting order numbers while open orders exist,
  // but resetting the taco tally stays available independently.
  await page.getByRole('button', { name: 'Turn queue on' }).click();
  await expect(page.getByText('On the Grill queue turned on.')).toBeVisible();
  await expect(page.locator('#queue-badge')).toHaveText('On');
  await expect(
    page.getByRole('button', { name: 'Reset order numbers' }),
  ).toBeDisabled();
  await expect(page.locator('#reset-note')).toContainText(
    '3 orders are still open on the grill',
  );
  await expect(
    page.getByRole('button', { name: 'Reset taco tally' }),
  ).toBeEnabled();

  // Resetting today's taco tally leaves order numbers and open orders untouched.
  await page.getByRole('button', { name: 'Reset taco tally' }).click();
  const dialog = page.getByRole('dialog');
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('Order numbers, printed tickets');
  await dialog.getByRole('button', { name: 'Reset tally to 0' }).click();
  await expect(
    page.getByText('Today’s taco tally reset to 0 (it was 24 tacos).'),
  ).toBeVisible();
  await expect(page.locator('#metric-tacos')).toHaveText('0');
  await expect(page.locator('#metric-next')).toHaveText('#0008');
  await expect(page.locator('#metric-open')).toHaveText('3');
  await expect(
    page.getByRole('button', { name: 'Reset taco tally' }),
  ).toBeDisabled();

  // Turning the queue back off allows resetting order numbers with confirmation.
  await page.getByRole('button', { name: 'Turn queue off' }).click();
  await expect(page.getByText('On the Grill queue turned off.')).toBeVisible();
  await expect(page.locator('#queue-badge')).toHaveText('Off');
  await page.getByRole('button', { name: 'Reset order numbers' }).click();
  await expect(dialog).toBeVisible();
  await expect(dialog).toContainText('3 uncompleted orders');
  await dialog.getByRole('button', { name: 'Reset to #0001' }).click();
  await expect(
    page.getByText('Order numbers reset to #0001 (last was #0007).'),
  ).toBeVisible();
  await expect(page.locator('#metric-next')).toHaveText('#0001');
  await expect(page.locator('#metric-open')).toHaveText('0');
  await expect(
    page.getByRole('button', { name: 'Reset order numbers' }),
  ).toBeDisabled();
});

test('switches between Network (Epson ESC/POS) and USB (CUPS) printers on the Station tab', async ({
  page,
  admin,
}) => {
  await page.goto(admin.url + 'station');
  await expect(page.locator('#badge')).toHaveText('Ready');
  await expect(page.locator('#printer-badge')).toHaveText('USB (CUPS)');

  await page.getByRole('button', { name: 'Network (Epson ESC/POS)' }).click();
  await page.getByLabel('Printer IP address or hostname').fill('192.168.1.50');
  await page.getByLabel('TCP port').fill('9100');
  await page.getByRole('button', { name: 'Save printer settings' }).click();

  await expect(
    page.getByText(
      'Switched receipt printer to Network (ESC/POS) at 192.168.1.50:9100.',
    ),
  ).toBeVisible();
  await expect(page.locator('#printer-badge')).toHaveText('Network (ESC/POS)');
  expect((await admin.station.printerSettings()).mode).toBe('escpos');
  expect((await admin.station.printerSettings()).host).toBe('192.168.1.50');

  // Switch back to USB (CUPS) and confirm the saved network IP is preserved.
  await page.getByRole('button', { name: 'USB (CUPS)' }).click();
  await page.getByRole('button', { name: 'Save printer settings' }).click();
  await expect(
    page.getByText('Switched receipt printer to USB (CUPS) queue “OrderPad”.'),
  ).toBeVisible();
  await expect(page.locator('#printer-badge')).toHaveText('USB (CUPS)');
  await page.getByRole('button', { name: 'Network (Epson ESC/POS)' }).click();
  await expect(page.getByLabel('Printer IP address or hostname')).toHaveValue(
    '192.168.1.50',
  );
});
