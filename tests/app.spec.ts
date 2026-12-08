import { expect, test, type Page, type BrowserContext } from '@playwright/test';
import type { OrderTicket, Plate } from '../src/lib/tickets/ticket';
import { countTally } from '../src/lib/orders/tally';
import { mockStationApi } from './helpers/station-api';
import { defaultChoices } from './helpers/menu';
import type { OrderDraft } from '../src/lib/tickets/order';

type PrintRequest = {
  ticket: OrderTicket;
  attemptId: string;
  reprint: boolean;
};
const printButton = (page: Page) =>
  page.getByRole('button', { name: /^Print order/ });
const addButton = (page: Page) =>
  page.getByRole('button', { name: 'Add tacos', exact: true });
const button = (page: Page, name: string) =>
  page.getByRole('button', { name, exact: true });
const plate = (lines: [string, number][], sides: string[] = []): Plate => ({
  lines: lines.map(([protein, quantity]) => ({ protein, quantity })),
  sides,
});

async function openTools(page: Page) {
  const tools = button(page, 'Order tools');
  if ((await tools.getAttribute('aria-expanded')) !== 'true')
    await tools.click();
}

/** Picks a protein and quantity in the editor without saving the line. */
async function chooseTacos(page: Page, protein = 'Asada', quantity = 1) {
  await button(page, protein).click();
  for (let n = 1; n < quantity; n++)
    await button(page, 'One more taco').click();
  await expect(page.getByLabel('Quantity', { exact: true })).toHaveText(
    String(quantity),
  );
}
async function addTacos(page: Page, protein = 'Asada', quantity = 1) {
  await chooseTacos(page, protein, quantity);
  await addButton(page).click();
}
async function readDraft(page: Page): Promise<OrderDraft> {
  return page.evaluate(
    async () => (await (await fetch('/api/station')).json()).draft,
  );
}

async function mockUsb(page: Page | BrowserContext, pdfMode = false) {
  const { station, fail } = await mockStationApi(page);
  await page.route('**/api/features', (route) =>
    route.fulfill({ json: { trackingEnabled: true } }),
  );
  const submitted: PrintRequest[] = [];
  const lockedDrafts: OrderDraft[] = [];
  await page.route('**/api/orders', (route) => {
    const ticket = route.request().postDataJSON() as OrderTicket;
    return route.fulfill({
      json: {
        created: true,
        order: { ticket, status: 'open', submittedAt: ticket.createdAt },
      },
    });
  });
  // Like the service, the tally counts each submitted order once, never reprints.
  await page.route('**/api/tally', (route) =>
    route.fulfill({
      json: countTally(
        submitted.filter((s) => !s.reprint).map((s) => s.ticket),
        '2026-01-01T12:00:00.000Z',
      ),
    }),
  );
  await page.route('**/api/printer', (route) =>
    route.fulfill({
      json: {
        ready: true,
        queue: pdfMode ? 'PDF files' : 'Star_TSP143',
        mode: pdfMode ? 'pdf' : 'cups',
        message: pdfMode
          ? 'PDF development mode — no physical printing.'
          : 'CUPS queue Star_TSP143 is configured for USB. Physical printer status is unverified.',
      },
    }),
  );
  await page.route('**/api/print', async (route) => {
    const body = route.request().postDataJSON() as PrintRequest;
    submitted.push(body);
    const saved = station.store.attempts.get(body.attemptId)!;
    expect(saved.id).toBe(body.attemptId);
    expect(saved.result).toBeUndefined();
    if (!body.reprint) {
      const draft = (await station.store.loadDraft())!;
      expect(draft.submittedTicketId).toBe(body.ticket.id);
      expect(draft.editor).toEqual({ protein: '', quantity: 1 });
      lockedDrafts.push(draft);
    }
    await route.fulfill({
      json: {
        attemptId: body.attemptId,
        result: {
          status: 'accepted',
          simulated: pdfMode,
          message: pdfMode
            ? 'Receipt PDF saved. Nothing was sent to a physical printer.'
            : 'CUPS accepted test job. Queue submission only.',
        },
      },
    });
  });
  return { submitted, lockedDrafts, station, fail, menu: station.menu };
}

test('USB is automatic, Print includes the current line, and the next order is immediately ready', async ({
  page,
}) => {
  const { submitted } = await mockUsb(page);
  await page.goto('/');
  await expect(printButton(page)).toBeDisabled();
  await expect(button(page, 'Reprint last order')).toBeDisabled();
  await expect(page.getByRole('combobox')).toHaveCount(0);
  await expect(page.getByText('Server setup', { exact: true })).toBeHidden();
  await expect(page.getByLabel('Quantity', { exact: true })).toHaveText('1');
  await expect(button(page, 'Asada')).toHaveAttribute('aria-pressed', 'false');
  await expect(button(page, 'One fewer taco')).toBeDisabled();
  await page
    .getByLabel('Customer name (optional)')
    .pressSequentially('  María & Pat  ');
  await chooseTacos(page, 'Chorizo', 3);
  await button(page, 'Grilled onions').click();
  await expect(page.getByRole('list', { name: 'Order tacos' })).toHaveCount(0);
  await expect(printButton(page)).toHaveText('Print order · 3 tacos');
  await expect(page.getByLabel('Preparation ticket preview')).toBeHidden();
  await openTools(page);
  await page.getByText('Ticket preview', { exact: true }).click();
  const preview = page.getByLabel('Preparation ticket preview');
  await expect(preview).toContainText('MARÍA & PAT');
  await expect(preview).toContainText('SIDES: Grilled onions');
  await expect(preview).toContainText('3 x Chorizo');
  await expect(preview).not.toContainText('PLATE');
  await printButton(page).click();
  await expect(page.getByLabel('Print notification')).toContainText(
    'Order #0001 sent to the printer',
  );
  await expect(page.getByLabel('Customer name (optional)')).toHaveValue('');
  await expect(page.getByLabel('Customer name (optional)')).toBeEnabled();
  await expect(page.getByRole('list', { name: 'Order tacos' })).toHaveCount(0);
  await expect(button(page, 'Chorizo')).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await expect(button(page, 'Grilled onions')).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await expect(page.getByLabel('Quantity', { exact: true })).toHaveText('1');
  await expect(printButton(page)).toBeDisabled();
  expect(submitted).toHaveLength(1);
  expect(submitted[0].ticket.reference).toBe('0001');
  expect(submitted[0].ticket.displayName).toBe('María & Pat');
  expect(submitted[0].ticket.plates).toEqual([
    plate([['Chorizo', 3]], ['Grilled onions']),
  ]);

  await openTools(page);
  await page.getByText('View last receipt', { exact: true }).click();
  await expect(page.getByLabel('Last submitted ticket preview')).toContainText(
    'MARÍA & PAT',
  );
  await expect(
    page.getByText('Print attempts (1)', { exact: true }),
  ).toBeVisible();
});

test('builds plates with their own sides on one ticket and reprints the exact original', async ({
  page,
}) => {
  const { submitted } = await mockUsb(page);
  await page.goto('/');
  await expect(button(page, '+ New plate')).toBeDisabled();
  await expect(page.getByRole('heading', { name: 'Add tacos' })).toBeVisible();
  await addTacos(page, 'Asada', 2);
  await button(page, 'Grilled onions').click();
  await expect(page.locator('.plate-sides')).toHaveText(
    'Sides: Grilled onions',
  );
  await button(page, '+ New plate').click();
  await expect(
    page.getByRole('heading', { name: 'Add tacos to plate 2' }),
  ).toBeVisible();
  await expect(button(page, 'Plate 2 · 0')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(
    page.getByRole('group', {
      name: 'Sides for plate 2 Optional · whole plate',
    }),
  ).toBeVisible();
  // Each plate has its own sides.
  await expect(button(page, 'Grilled onions')).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await addTacos(page, 'Adobada', 1);
  await chooseTacos(page, 'Chorizo', 2);
  await button(page, 'Grilled peppers').click();
  await button(page, 'Grilled onions').click();
  await expect(page.getByLabel('Tacos in this order')).toHaveText(
    '5 tacos · 2 plates',
  );
  await expect(page.getByRole('list', { name: 'Plate 1 tacos' })).toHaveText(
    /2\s*Asada/,
  );
  await expect(page.locator('.plate-heading').nth(1)).toContainText(
    'Grilled onions + Grilled peppers',
  );
  await button(page, 'Plate 1 · 2').click();
  await expect(button(page, 'Grilled onions')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(button(page, 'Grilled peppers')).toHaveAttribute(
    'aria-pressed',
    'false',
  );
  await openTools(page);
  await page.getByText('Ticket preview', { exact: true }).click();
  const preview = page.getByLabel('Preparation ticket preview');
  await expect(preview).toContainText('5 TACOS | 2 PLATES');
  await expect(preview).toContainText('PLATE 2 OF 2 - 3 TACOS');
  await printButton(page).click();
  await expect(page.getByLabel('Print notification')).toContainText(
    '5 tacos · 2 plates',
  );
  // The pending Chorizo line joins plate 2, where it was being built.
  expect(submitted[0].ticket.plates).toEqual([
    plate([['Asada', 2]], ['Grilled onions']),
    plate(
      [
        ['Chorizo', 2],
        ['Adobada', 1],
      ],
      ['Grilled onions', 'Grilled peppers'],
    ),
  ]);
  await expect(button(page, '+ New plate')).toBeDisabled();
  await button(page, 'Reprint last order').click();
  await expect(page.getByLabel('Print notification')).toContainText(
    'Reprint of #0001 sent',
  );
  expect(submitted[1].ticket).toEqual(submitted[0].ticket);
  await openTools(page);
  await page.getByText('View last receipt', { exact: true }).click();
  await expect(page.getByLabel('Last submitted ticket preview')).toContainText(
    'REPRINT',
  );
  await expect(page.getByLabel('Last submitted ticket preview')).toContainText(
    'PLATE 1 OF 2',
  );
});

test('the tally shows totals first, breaks them down on tap, and counts today without reprints', async ({
  page,
}) => {
  await mockUsb(page);
  await page.goto('/');
  const order = page.getByRole('button', { name: /^This order/ });
  const today = page.getByRole('button', { name: /^Today/ });
  await expect(page.getByLabel('Tacos in this order')).toHaveText('0 tacos');
  await expect(page.getByLabel('Tacos in this order')).toHaveAttribute(
    'aria-live',
    'polite',
  );
  await expect(page.getByLabel('Tacos sent today')).toHaveText('0 sent');
  await addTacos(page, 'Chorizo', 2);
  await chooseTacos(page, 'Asada', 3);
  await expect(page.getByLabel('Tacos in this order')).toHaveText('5 tacos');
  await expect(order).toHaveAttribute('aria-expanded', 'false');
  await order.click();
  await expect(order).toHaveAttribute('aria-expanded', 'true');
  const breakdown = page.getByRole('region', { name: 'This order by protein' });
  // Menu order, not tap order.
  await expect(breakdown.locator('.tally-chip')).toHaveText([
    '3 Asada',
    '2 Chorizo',
  ]);
  await printButton(page).click();
  await expect(page.getByLabel('Print notification')).toContainText('sent');
  await expect(page.getByLabel('Tacos sent today')).toHaveText('5 sent');
  await expect(breakdown).toContainText('No tacos yet.');
  await today.click();
  await expect(order).toHaveAttribute('aria-expanded', 'false');
  await expect(today).toHaveAttribute('aria-expanded', 'true');
  await expect(
    page
      .getByRole('region', { name: 'Today by protein' })
      .locator('.tally-chip'),
  ).toHaveText(['3 Asada', '2 Chorizo']);
  await button(page, 'Reprint last order').click();
  await expect(page.getByLabel('Print notification')).toContainText(
    'Reprint of #0001 sent',
  );
  await expect(page.getByLabel('Tacos sent today')).toHaveText('5 sent');
  await today.click();
  await expect(
    page.getByRole('region', { name: 'Today by protein' }),
  ).toHaveCount(0);
  for (const target of [order, today])
    expect((await target.boundingBox())!.height).toBeGreaterThanOrEqual(44);
});

test('an unavailable station tally shows a dash and never blocks ordering', async ({
  page,
}) => {
  const { submitted } = await mockUsb(page);
  await page.route('**/api/tally', (route) =>
    route.fulfill({ status: 503, json: {} }),
  );
  await page.goto('/');
  await expect(page.getByLabel('Tacos sent today')).toHaveText('— sent');
  await page.getByRole('button', { name: /^Today/ }).click();
  await expect(
    page.getByRole('region', { name: 'Today by protein' }),
  ).toContainText('Today’s tally is unavailable right now.');
  await chooseTacos(page);
  await printButton(page).click();
  await expect(page.getByLabel('Print notification')).toContainText(
    'Order #0001 sent to the printer',
  );
  expect(submitted).toHaveLength(1);
});

test('the same protein merges on one plate, and quantities stay between 1 and 50', async ({
  page,
}) => {
  const { submitted } = await mockUsb(page);
  await page.goto('/');
  await addTacos(page, 'Asada', 2);
  await addTacos(page, 'Asada', 3);
  const lines = page.getByRole('list', { name: 'Order tacos' });
  await expect(lines.getByRole('listitem')).toHaveCount(1);
  await expect(button(page, 'Edit 5 Asada')).toBeVisible();
  await expect(page.getByText('1 of 30 lines', { exact: true })).toBeVisible();
  await chooseTacos(page, 'Chicken');
  await expect(button(page, 'One fewer taco')).toBeDisabled();
  await button(page, 'One more taco').click();
  await expect(button(page, 'One fewer taco')).toBeEnabled();
  await button(page, 'One fewer taco').click();
  await expect(page.getByLabel('Quantity', { exact: true })).toHaveText('1');
  await page.evaluate(() => {
    const more = [...document.querySelectorAll('button')].find(
      (b) => b.getAttribute('aria-label') === 'One more taco',
    )!;
    for (let n = 0; n < 60; n++) more.click();
  });
  await expect(page.getByLabel('Quantity', { exact: true })).toHaveText('50');
  await expect(button(page, 'One more taco')).toBeDisabled();
  await printButton(page).click();
  await expect(page.getByLabel('Print notification')).toContainText('sent');
  expect(submitted[0].ticket.plates).toEqual([
    plate([
      ['Asada', 5],
      ['Chicken', 50],
    ]),
  ]);
});

test('orders work without any browser persistence APIs', async ({ page }) => {
  const { submitted } = await mockUsb(page);
  await page.addInitScript(() => {
    for (const key of ['indexedDB', 'localStorage', 'sessionStorage'])
      Object.defineProperty(window, key, {
        get: () => {
          throw new Error('Browser persistence must not be used');
        },
      });
  });
  await page.goto('/');
  await page.getByLabel('Customer name (optional)').fill('Server draft');
  await chooseTacos(page);
  await expect
    .poll(async () => (await readDraft(page)).name)
    .toBe('Server draft');
  await page.reload();
  await expect(page.getByLabel('Customer name (optional)')).toHaveValue(
    'Server draft',
  );
  await printButton(page).click();
  await expect(page.getByLabel('Print notification')).toContainText(
    'sent to the printer',
  );
  expect(submitted).toHaveLength(1);
  await page.reload();
  await expect(
    page.getByRole('banner').getByText('New order', { exact: true }),
  ).toBeVisible();
});

test('tools preserve the draft, show the queue and support keyboard disclosure', async ({
  page,
}) => {
  let checks = 0;
  await mockUsb(page);
  await page.route('**/api/printer', (route) => {
    checks++;
    return route.fulfill({
      json: {
        ready: true,
        queue: 'Star_TSP143',
        message: 'Configured USB queue.',
      },
    });
  });
  await page.goto('/');
  await chooseTacos(page, 'Chicken', 2);
  await button(page, 'Grilled peppers').click();
  await page.getByLabel('Customer name (optional)').fill('Alex');
  const tools = button(page, 'Order tools');
  await tools.focus();
  await page.keyboard.press('Enter');
  await expect(tools).toHaveAttribute('aria-expanded', 'true');
  await expect(page.getByText('Star_TSP143', { exact: true })).toBeVisible();
  await expect(
    page.getByRole('link', { name: 'On the Grill', exact: true }),
  ).toBeVisible();
  await expect(button(page, 'Check printer')).toBeEnabled();
  await button(page, 'Check printer').click();
  await expect.poll(() => checks).toBe(3);
  await tools.focus();
  await page.keyboard.press('Space');
  await expect(tools).toBeFocused();
  await expect(tools).toHaveAttribute('aria-expanded', 'false');
  await expect(page.getByLabel('Customer name (optional)')).toHaveValue('Alex');
  await expect(button(page, 'Chicken')).toHaveAttribute('aria-pressed', 'true');
  await expect(button(page, 'Grilled peppers')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(page.getByLabel('Quantity', { exact: true })).toHaveText('2');
  await expect(printButton(page)).toBeEnabled();
});

test('edits replace rather than duplicate, and a half-built line blocks printing until cleared', async ({
  page,
}) => {
  const { submitted } = await mockUsb(page);
  await page.goto('/');
  await addTacos(page, 'Asada');
  await addTacos(page, 'Chorizo');
  await button(page, 'One more taco').click();
  await expect(printButton(page)).toBeDisabled();
  await expect(page.getByRole('status')).toContainText(
    'To add tacos: choose a protein.',
  );
  await button(page, 'Clear').click();
  await expect(printButton(page)).toBeEnabled();
  await button(page, 'Edit 1 Chorizo').click();
  await expect(page.getByRole('heading', { name: 'Edit tacos' })).toBeVisible();
  await expect(button(page, 'Edit 1 Chorizo')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(button(page, 'Save line')).toBeDisabled();
  await button(page, 'Adobada').click();
  await button(page, 'One more taco').click();
  await button(page, 'Save line').click();
  await expect(
    page.getByRole('list', { name: 'Order tacos' }).getByRole('listitem'),
  ).toHaveCount(2);
  await printButton(page).click();
  await expect(page.getByLabel('Print notification')).toContainText(
    'sent to the printer',
  );
  expect(submitted[0].ticket.plates).toEqual([
    plate([
      ['Asada', 1],
      ['Adobada', 2],
    ]),
  ]);
});

test('saved lines protect a started new line, switch edits, cancel changes and track removals', async ({
  page,
}) => {
  await mockUsb(page);
  await page.goto('/');
  await expect(
    page.getByRole('heading', { name: 'Tacos on this order', exact: true }),
  ).toHaveCount(0);
  await addTacos(page, 'Asada');
  await addTacos(page, 'Chicken', 2);
  await chooseTacos(page, 'Adobada');
  // A half-built new line is never lost by tapping a saved one.
  await button(page, 'Edit 1 Asada').click();
  expect((await readDraft(page)).editing).toBeUndefined();
  await expect(button(page, 'Adobada')).toHaveAttribute('aria-pressed', 'true');
  await button(page, 'Clear').click();
  await button(page, 'Edit 1 Asada').click();
  await expect(button(page, 'Save line')).toBeDisabled();
  await expect(printButton(page)).toHaveText('Print order · 3 tacos');
  await button(page, 'One more taco').click();
  await expect(button(page, 'Save line')).toBeEnabled();
  await expect(page.getByLabel('Tacos in this order')).toHaveText('4 tacos');
  await button(page, 'Edit 2 Chicken').click();
  await expect(page.getByLabel('Quantity', { exact: true })).toHaveText('2');
  await expect(button(page, 'Edit 2 Chicken')).toContainText('Editing now');
  await button(page, 'One more taco').click();
  await button(page, 'Cancel edit').click();
  await expect(button(page, 'Edit 2 Chicken')).toContainText('2 tacos');
  await button(page, 'Edit 2 Chicken').click();
  await button(page, 'Remove Asada').click();
  await expect(button(page, 'Edit 2 Chicken')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await button(page, 'Remove Chicken').click();
  await expect(
    page.getByRole('heading', { name: 'Tacos on this order', exact: true }),
  ).toHaveCount(0);
  await expect(button(page, 'Clear')).toBeDisabled();
});

test('plates can be removed after confirming, and lines move between plates', async ({
  page,
}) => {
  const { submitted } = await mockUsb(page);
  await page.goto('/');
  await addTacos(page, 'Asada', 2);
  await button(page, '+ New plate').click();
  await button(page, 'Grilled peppers').click();
  await addTacos(page, 'Chorizo', 1);
  await addTacos(page, 'Asada', 1);
  await page
    .getByLabel('Move Chorizo on plate 2 to another plate')
    .selectOption('0');
  await expect(page.getByRole('list', { name: 'Plate 1 tacos' })).toContainText(
    'Chorizo',
  );
  await page
    .getByLabel('Move Asada on plate 1 to another plate')
    .selectOption('1');
  // Moving merges with the same protein on the destination plate.
  await expect(button(page, 'Edit 3 Asada on plate 2')).toBeVisible();
  await button(page, 'Remove plate 2').click();
  await expect(page.getByRole('alert')).toContainText(
    'Remove plate 2 and its 3 tacos?',
  );
  await button(page, 'Keep').click();
  await expect(button(page, 'Edit 3 Asada on plate 2')).toBeVisible();
  await button(page, 'Remove plate 2').click();
  await button(page, 'Remove plate').click();
  await expect(page.getByRole('list', { name: 'Order tacos' })).toContainText(
    'Chorizo',
  );
  await expect(button(page, 'Plate 1 · 1')).toHaveCount(0);
  await button(page, '+ New plate').click();
  // An empty plate needs no confirmation and is dropped at print anyway.
  await button(page, 'Remove plate 2').click();
  await expect(page.getByRole('list', { name: 'Order tacos' })).toBeVisible();
  await button(page, '+ New plate').click();
  await printButton(page).click();
  await expect(page.getByLabel('Print notification')).toContainText(
    'Order #0001 sent',
  );
  expect(submitted[0].ticket.plates).toEqual([plate([['Chorizo', 1]])]);
});

test('New order in tools clears an active draft', async ({ page }) => {
  await mockUsb(page);
  await page.goto('/');
  await addTacos(page, 'Asada');
  await button(page, '+ New plate').click();
  await addTacos(page, 'Chorizo');
  await openTools(page);
  await button(page, 'New order').click();
  await expect(page.getByRole('list', { name: /tacos$/ })).toHaveCount(0);
  await expect(page.getByLabel('Tacos in this order')).toHaveText('0 tacos');
  await expect(button(page, 'Asada')).toHaveAttribute('aria-pressed', 'false');
});

test('reprints preserve original identity while a different incomplete draft is in progress', async ({
  page,
}) => {
  const { submitted } = await mockUsb(page);
  await page.goto('/');
  await page.getByLabel('Customer name (optional)').fill('First customer');
  await chooseTacos(page);
  await printButton(page).click();
  await expect(page.getByLabel('Print notification')).toContainText(
    'sent to the printer',
  );
  await page.getByLabel('Customer name (optional)').fill('Next customer');
  await button(page, 'One more taco').click();
  await button(page, 'Grilled onions').click();
  await button(page, 'Reprint last order').click();
  await expect(page.getByLabel('Print notification')).toContainText(
    'Reprint of #0001 sent',
  );
  expect(submitted).toHaveLength(2);
  expect(submitted[1].ticket).toEqual(submitted[0].ticket);
  expect(submitted[1].attemptId).not.toBe(submitted[0].attemptId);
  expect(submitted[1].reprint).toBe(true);
  await expect(page.getByLabel('Customer name (optional)')).toHaveValue(
    'Next customer',
  );
  await expect(page.getByLabel('Quantity', { exact: true })).toHaveText('2');
  await openTools(page);
  await page.getByText('View last receipt', { exact: true }).click();
  await expect(page.getByLabel('Last submitted ticket preview')).toContainText(
    'REPRINT',
  );
  await expect(page.getByLabel('Last submitted ticket preview')).toContainText(
    'FIRST CUSTOMER',
  );
  await page.reload();
  await expect(page.getByLabel('Customer name (optional)')).toHaveValue(
    'Next customer',
  );
  await expect(button(page, 'Grilled onions')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(button(page, 'Reprint last order')).toBeEnabled();
});

test('incomplete drafts reload, and a blank name prints as the order number through submit and reprint', async ({
  page,
}) => {
  const { submitted } = await mockUsb(page);
  await page.goto('/');
  await page.getByLabel('Customer name (optional)').fill('   ');
  await button(page, 'Grilled onions').click();
  await button(page, 'One more taco').click();
  await expect
    .poll(async () => (await readDraft(page)).plates[0].sides)
    .toEqual(['Grilled onions']);
  expect((await readDraft(page)).reference).toBeUndefined();
  await openTools(page);
  await page.reload();
  await expect(button(page, 'Order tools')).toHaveAttribute(
    'aria-expanded',
    'false',
  );
  await expect(page.getByLabel('Quantity', { exact: true })).toHaveText('2');
  await expect(button(page, 'Grilled onions')).toHaveAttribute(
    'aria-pressed',
    'true',
  );
  await expect(printButton(page)).toBeDisabled();
  await button(page, 'Chicken').click();
  await printButton(page).click();
  const toast = page.getByLabel('Print notification');
  await expect(toast).toContainText('Order #0001 sent to the printer');
  await expect(toast).toContainText('2 tacos');
  await expect(toast).not.toContainText('Order #0001 ·');
  await button(page, 'Reprint last order').click();
  await expect(toast).toContainText('Reprint of #0001 sent');
  expect(submitted[0].ticket.reference).toBe('0001');
  expect(submitted[1].ticket.reference).toBe('0001');
  expect(submitted[0].ticket.customerName).toBeUndefined();
  expect(submitted[0].ticket.displayName).toBe('Order #0001');
  expect(submitted[1].ticket.displayName).toBe('Order #0001');
});

test('unavailable USB service blocks printing and manual check restores readiness without setup confirmation', async ({
  page,
}) => {
  await mockUsb(page);
  let ready = false;
  await page.route('**/api/printer', (route) =>
    route.fulfill({
      json: {
        ready,
        queue: 'Star_TSP143',
        message: ready ? 'Configured.' : 'Service unavailable.',
      },
    }),
  );
  await page.goto('/');
  await chooseTacos(page);
  await expect(printButton(page)).toBeDisabled();
  await expect(page.getByRole('alert')).toContainText('Service unavailable');
  ready = true;
  await page
    .getByRole('alert')
    .getByRole('button', { name: 'Check printer', exact: true })
    .click();
  await expect(printButton(page)).toBeEnabled();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await printButton(page).click();
  await expect(page.getByLabel('Print notification')).toContainText(
    'sent to the printer',
  );
});

test('failed submissions retain their receipt until a deliberate successful reprint', async ({
  page,
}) => {
  const { submitted } = await mockUsb(page);
  let failed = true;
  await page.route('**/api/print', async (route) => {
    if (!failed) return route.fallback();
    const body = route.request().postDataJSON() as PrintRequest;
    await route.fulfill({
      json: {
        attemptId: body.attemptId,
        result: {
          status: 'failed',
          simulated: false,
          code: 'printer-busy',
          message: 'A CUPS job is pending. No job was submitted.',
        },
      },
    });
  });
  await page.goto('/');
  await page.getByLabel('Customer name (optional)').fill('Keep this order');
  await chooseTacos(page);
  await printButton(page).click();
  await expect(page.getByLabel('Print recovery')).toContainText(
    'Order submission failed',
  );
  await expect(page.getByLabel('Customer name (optional)')).toHaveValue(
    'Keep this order',
  );
  await expect(page.getByLabel('Customer name (optional)')).toBeDisabled();
  await expect(
    page.getByRole('heading', { name: 'Submitted order', exact: true }),
  ).toBeVisible();
  await expect(page.getByLabel('Tacos sent today')).toHaveText('0 sent');
  failed = false;
  await button(page, 'Reprint last order').click();
  await expect(page.getByLabel('Print notification')).toContainText(
    'Reprint of #0001 sent',
  );
  await expect(page.getByLabel('Customer name (optional)')).toHaveValue('');
  expect(submitted[0].reprint).toBe(true);
  expect(submitted[0].ticket.displayName).toBe('Keep this order');
});

test('lost responses never retry, remain unknown on reload and require acknowledgment', async ({
  page,
}) => {
  await mockUsb(page);
  let sends = 0;
  await page.route('**/api/print', (route) => {
    sends++;
    return route.abort();
  });
  await page.goto('/');
  await chooseTacos(page);
  await printButton(page).click();
  await expect(page.getByLabel('Print recovery')).toContainText(
    'Outcome unknown',
  );
  await expect(button(page, 'New order')).toBeDisabled();
  await expect(button(page, 'Reprint last order')).toBeDisabled();
  await page.reload();
  await expect(page.getByLabel('Print recovery')).toContainText(
    'Outcome unknown',
  );
  expect(sends).toBe(1);
  await page
    .getByLabel('I checked the output and am ready to continue.')
    .check();
  await openTools(page);
  await button(page, 'New order').click();
  await chooseTacos(page, 'Chorizo');
  await expect(printButton(page)).toBeEnabled();
  // The acknowledgment also survives tools disclosure in this session.
  await openTools(page);
  await button(page, 'Order tools').click();
  await expect(printButton(page)).toBeEnabled();
});

test('pending requests block repeated taps and tools disclosure preserve the running submission', async ({
  page,
}) => {
  await mockUsb(page);
  let sends = 0;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/print', async (route) => {
    sends++;
    await held;
    const body = route.request().postDataJSON();
    await route.fulfill({
      json: {
        attemptId: body.attemptId,
        result: { status: 'accepted', simulated: false, message: 'Accepted.' },
      },
    });
  });
  await page.goto('/');
  await chooseTacos(page);
  await printButton(page).click();
  await expect(button(page, 'Submitting…')).toBeDisabled();
  await openTools(page);
  await expect(button(page, 'Check printer')).toBeDisabled();
  await button(page, 'Order tools').click();
  release();
  await expect(page.getByLabel('Print notification')).toContainText(
    'sent to the printer',
  );
  expect(sends).toBe(1);
});

test('reload during a request recovers an unknown locked order without another send', async ({
  page,
}) => {
  await mockUsb(page);
  let sends = 0;
  let release!: () => void;
  const held = new Promise<void>((resolve) => {
    release = resolve;
  });
  await page.route('**/api/print', async (route) => {
    sends++;
    await held;
    await route.abort();
  });
  await page.goto('/');
  await chooseTacos(page);
  await printButton(page).click();
  await expect(page.getByRole('status')).toContainText('Submitting');
  await expect.poll(() => sends).toBe(1);
  await page.reload();
  release();
  await expect(page.getByLabel('Print recovery')).toContainText(
    'Outcome unknown',
  );
  await expect(button(page, 'Reprint last order')).toBeDisabled();
  expect(sends).toBe(1);
});

test('older accepted locked drafts advance on reload without resubmission', async ({
  page,
}) => {
  const { submitted, lockedDrafts, station } = await mockUsb(page);
  await page.goto('/');
  await addTacos(page);
  await printButton(page).click();
  await expect(page.getByLabel('Print notification')).toContainText(
    'sent to the printer',
  );
  await station.store.saveDraft(lockedDrafts[0]);
  await page.reload();
  await expect(page.getByRole('list', { name: 'Order tacos' })).toHaveCount(0);
  await expect(page.getByLabel('Customer name (optional)')).toBeEnabled();
  await expect(page.getByLabel('Print notification')).toHaveCount(0);
  await openTools(page);
  await expect(
    page.getByText(`Order submitted — ${submitted[0].ticket.displayName}`, {
      exact: true,
    }),
  ).toBeVisible();
  expect(submitted).toHaveLength(1);
});

test('overlength orders block printing with a clear message and recover after removing plates', async ({
  page,
}) => {
  const { submitted, station } = await mockUsb(page);
  await page.goto('/');
  await expect(page.getByLabel('Customer name (optional)')).toBeEnabled();
  const current = await readDraft(page);
  // Only very long side lists (no longer on the menu) can outgrow a receipt.
  const sides = Array.from({ length: 30 }, (_, i) =>
    `Retired side ${i}`.padEnd(40, '.'),
  );
  await station.store.saveDraft({
    ...current,
    plates: Array(8).fill(plate([['Asada', 1]], sides)),
  });
  await page.reload();
  await expect(page.locator('.plate-group')).toHaveCount(8);
  await expect(printButton(page)).toBeDisabled();
  await expect(page.getByRole('status')).toContainText('length limit');
  expect(submitted).toHaveLength(0);
  let plates = 8;
  while (await printButton(page).isDisabled()) {
    await button(page, `Remove plate ${plates}`).click();
    await button(page, 'Remove plate').click();
    await expect(page.locator('.plate-group')).toHaveCount(--plates);
  }
  expect(plates).toBeLessThan(8);
  await printButton(page).click();
  await expect(page.getByLabel('Print notification')).toContainText(
    'sent to the printer',
  );
  expect(submitted).toHaveLength(1);
  expect(submitted[0].ticket.plates).toHaveLength(plates);
});

test('cached app assets cannot recover orders without the required database', async ({
  page,
}) => {
  const { fail, submitted } = await mockUsb(page);
  await page.goto('/');
  await chooseTacos(page, 'Chorizo');
  await expect
    .poll(async () => (await readDraft(page)).editor.protein)
    .toBe('Chorizo');
  await openTools(page);
  await page.getByText('Connection and database', { exact: true }).click();
  await expect(page.getByText(/App assets cached/)).toBeVisible();
  fail(true);
  await page.reload();
  await expect(page.getByLabel('Print recovery')).toContainText(
    'Database unavailable',
  );
  await expect(page.getByLabel('Customer name (optional)')).toHaveCount(0);
  await expect(printButton(page)).toBeDisabled();
  expect(submitted).toHaveLength(0);
  fail(false);
  await page.reload();
  await expect(button(page, 'Chorizo')).toHaveAttribute('aria-pressed', 'true');
});

test('a database outage during editing blocks order work until it reconnects', async ({
  page,
}) => {
  const { fail, submitted } = await mockUsb(page);
  await page.clock.install();
  await page.goto('/');
  await chooseTacos(page, 'Chorizo');
  await expect(printButton(page)).toBeEnabled();
  fail(true);
  await page.clock.runFor(5001);
  await expect(page.getByLabel('Print recovery')).toContainText(
    'Database connection lost',
  );
  await expect(printButton(page)).toBeDisabled();
  await expect(page.getByLabel('Customer name (optional)')).toBeDisabled();
  await page.clock.runFor(5001);
  await expect(page.getByLabel('Print recovery')).toContainText(
    'Database connection lost',
  );
  fail(false);
  await page.clock.runFor(5001);
  await expect(page.getByLabel('Print recovery')).toHaveCount(0);
  await expect(printButton(page)).toBeEnabled();
  await expect(button(page, 'Chorizo')).toHaveAttribute('aria-pressed', 'true');
  expect(submitted).toHaveLength(0);
});

test('a sleeping page skips health checks and rechecks when it becomes visible', async ({
  page,
}) => {
  const { fail } = await mockUsb(page);
  await page.clock.install();
  await page.goto('/');
  await chooseTacos(page);
  await expect(printButton(page)).toBeEnabled();
  const setVisibility = (state: 'hidden' | 'visible') =>
    page.evaluate((value) => {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => value,
      });
      document.dispatchEvent(new Event('visibilitychange'));
    }, state);
  await setVisibility('hidden');
  fail(true);
  await page.clock.runFor(30_000);
  await expect(page.getByLabel('Print recovery')).toHaveCount(0);
  await setVisibility('visible');
  await expect(page.getByLabel('Print recovery')).toContainText(
    'Database connection lost',
  );
  fail(false);
  await page.clock.runFor(5001);
  await expect(page.getByLabel('Print recovery')).toHaveCount(0);
  await expect(printButton(page)).toBeEnabled();
});

test('a failed draft save recovers on demand without a reload', async ({
  page,
}) => {
  const { fail, submitted } = await mockUsb(page);
  await page.clock.install();
  await page.goto('/');
  await chooseTacos(page, 'Chorizo');
  await expect
    .poll(async () => (await readDraft(page)).editor.protein)
    .toBe('Chorizo');
  fail(true);
  await page.getByLabel('Customer name (optional)').fill('Alex');
  await expect(page.getByLabel('Print recovery')).toContainText(
    'Could not save the order draft',
  );
  await expect(printButton(page)).toBeDisabled();
  fail(false);
  await page.getByRole('button', { name: 'Reconnect now' }).click();
  await expect(page.getByLabel('Print recovery')).toHaveCount(0);
  await expect(printButton(page)).toBeEnabled();
  await expect(button(page, 'Chorizo')).toHaveAttribute('aria-pressed', 'true');
  expect(submitted).toHaveLength(0);
});

for (const viewport of [
  { width: 360, height: 780 },
  { width: 1024, height: 768 },
  { width: 768, height: 1024 },
  { width: 390, height: 844 },
  { width: 820, height: 1180 },
  { width: 1280, height: 800 },
]) {
  test(`responsive order and settings layout ${viewport.width}x${viewport.height}`, async ({
    page,
  }, testInfo) => {
    await mockUsb(page);
    await page.setViewportSize(viewport);
    await page.goto('/');
    await page.getByLabel('Customer name (optional)').fill('Alex');
    const emptyOrder = page.getByText(
      'Tacos you add show up here. For a single kind of taco, just press Print order.',
      { exact: true },
    );
    if (viewport.width >= 760) await expect(emptyOrder).toBeVisible();
    else await expect(emptyOrder).toBeHidden();
    await addTacos(page, 'Asada', 2);
    await button(page, 'Grilled onions').click();
    await button(page, '+ New plate').click();
    await chooseTacos(page, 'Chorizo', 3);
    await button(page, 'Grilled peppers').click();
    await expect(printButton(page)).toBeEnabled();
    const layout = await page.evaluate(() => {
      const app = document.querySelector('.builder-app')!;
      const tally = document.querySelector('.tally-bar')!;
      const order = document.querySelector('.order-panel')!;
      const editor = document.querySelector('.editor-pane')!;
      const actions = document.querySelector('.builder-actions')!;
      const rect = (element: Element) =>
        element.getBoundingClientRect().toJSON();
      const columns = (selector: string) =>
        getComputedStyle(
          document.querySelector(selector)!,
        ).gridTemplateColumns.split(' ').length;
      return {
        areas: getComputedStyle(app).gridTemplateAreas,
        tally: rect(tally),
        order: rect(order),
        editor: rect(editor),
        actions: rect(actions),
        proteinColumns: columns('.protein-grid'),
        sideColumns: columns('.side-grid'),
        domReadingOrder:
          !!(
            tally.compareDocumentPosition(order) &
            Node.DOCUMENT_POSITION_FOLLOWING
          ) &&
          !!(
            order.compareDocumentPosition(editor) &
            Node.DOCUMENT_POSITION_FOLLOWING
          ) &&
          !!(
            editor.compareDocumentPosition(actions) &
            Node.DOCUMENT_POSITION_FOLLOWING
          ),
      };
    });
    expect(layout.domReadingOrder).toBe(true);
    expect(layout.proteinColumns).toBe(viewport.width >= 1100 ? 4 : 2);
    expect(layout.sideColumns).toBe(2);
    // The tally sits under the header at every width.
    expect(layout.tally.top).toBeCloseTo(60, 0);
    if (viewport.width >= 760) {
      expect(layout.areas).toBe(
        '"header header" "tally tally" "editor order" "editor actions"',
      );
      expect(layout.editor.right).toBeLessThanOrEqual(layout.order.left);
      expect(layout.order.width).toBeGreaterThanOrEqual(340);
      expect(layout.order.width).toBeLessThanOrEqual(400);
      expect(layout.actions.x).toBe(layout.order.x);
      await expect(page.locator('.order-heading')).toContainText(
        '2 tacos · 2 plates',
      );
    } else {
      expect(layout.areas).toBe('"header" "tally" "content" "actions"');
      expect(layout.order.bottom).toBeLessThanOrEqual(layout.editor.top);
    }
    await expect(page.getByLabel('Tacos in this order')).toHaveText(
      '5 tacos · 2 plates',
    );
    const bounds = await printButton(page).boundingBox();
    expect(bounds!.y).toBeGreaterThanOrEqual(0);
    expect(bounds!.y + bounds!.height).toBeLessThanOrEqual(viewport.height);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    // Only the inner panels may scroll; a scrollable document shifts the app off-screen when installed.
    expect(
      await page.evaluate(() => {
        scrollTo(0, 500);
        return {
          overflow: document.documentElement.scrollHeight - innerHeight,
          scrollY,
        };
      }),
    ).toEqual({ overflow: 0, scrollY: 0 });
    const targets = await page
      .locator(
        '.builder-header button, .tally-bar button, .taco-card button, .saved-section button, .builder-actions button',
      )
      .evaluateAll((buttons) =>
        buttons.map((button) => {
          const bounds = button.getBoundingClientRect();
          return {
            label: button.getAttribute('aria-label') || button.textContent,
            width: bounds.width,
            height: bounds.height,
          };
        }),
      );
    for (const target of targets) {
      expect(target.width, `${target.label} width`).toBeGreaterThanOrEqual(44);
      expect(target.height, `${target.label} height`).toBeGreaterThanOrEqual(
        44,
      );
    }
    await page.evaluate(() => document.fonts.ready);
    expect(await page.evaluate(() => document.fonts.check('16px Jost'))).toBe(
      true,
    );
    await page.screenshot({
      path: testInfo.outputPath('order-screen.png'),
      fullPage: true,
    });
    await openTools(page);
    await page.getByText('Ticket preview', { exact: true }).click();
    await expect(page.getByLabel('Preparation ticket preview')).toContainText(
      'ALEX',
    );
    await openTools(page);
    await expect(button(page, 'Check printer')).toBeEnabled();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await page.screenshot({
      path: testInfo.outputPath('printer-settings.png'),
      fullPage: true,
    });
    await printButton(page).click();
    const toast = page.getByLabel('Print notification');
    await expect(toast).toContainText('Order #0001 sent to the printer');
    const toastBounds = (await toast.boundingBox())!;
    expect(toastBounds.y).toBe(68);
    if (viewport.width >= 760) {
      expect(toastBounds.width).toBe(380);
      expect(toastBounds.x + toastBounds.width).toBe(viewport.width - 16);
    } else {
      expect(toastBounds.x).toBe(12);
      expect(toastBounds.width).toBe(viewport.width - 24);
    }
    await toast.getByRole('button', { name: 'Reprint', exact: true }).click();
    await expect(toast).toContainText('Reprint of #0001 sent');
  });
}

test('30 taco lines print, additions stop at the cap and editing remains available', async ({
  page,
}) => {
  const { submitted, station } = await mockUsb(page);
  await page.goto('/');
  await expect(page.getByLabel('Customer name (optional)')).toBeEnabled();
  const proteins = defaultChoices.protein;
  // Seven plates of all four proteins and one of two: 30 lines.
  const plates = Array.from({ length: 8 }, (_, p) =>
    plate(
      proteins
        .slice(0, p === 7 ? 2 : 4)
        .map((protein) => [protein, 1] as [string, number]),
    ),
  );
  await station.store.saveDraft({
    ...(await readDraft(page)),
    plates,
    activePlate: 7,
  });
  await page.reload();
  await expect(page.getByText('30 of 30 lines', { exact: true })).toBeVisible();
  await expect(printButton(page)).toHaveText('Print order · 30 tacos');
  await expect(printButton(page)).toBeEnabled();
  if (page.viewportSize()!.width >= 760) {
    await openTools(page);
    const scrolling = await page.evaluate(() => {
      const order = document.querySelector('.order-panel')!;
      const editor = document.querySelector('.editor-pane')!;
      editor.scrollTop = 0;
      order.scrollTop = order.scrollHeight;
      const orderTop = order.scrollTop;
      const editorBefore = editor.scrollTop;
      editor.scrollTop = editor.scrollHeight;
      return {
        orderTop,
        editorBefore,
        editorAfter: editor.scrollTop,
        orderAfter: order.scrollTop,
      };
    });
    expect(scrolling.orderTop).toBeGreaterThan(0);
    expect(scrolling.editorBefore).toBe(0);
    expect(scrolling.editorAfter).toBeGreaterThan(0);
    expect(scrolling.orderAfter).toBe(scrolling.orderTop);
    await expect(printButton(page)).toBeInViewport();
    await button(page, 'Order tools').click();
  }

  await chooseTacos(page, 'Chorizo');
  await expect(addButton(page)).toBeDisabled();
  await expect(printButton(page)).toBeDisabled();
  await expect(page.getByRole('status')).toContainText(
    'An order can contain at most 30 taco lines.',
  );
  await button(page, 'Clear').click();
  await button(page, 'Edit 1 Chicken on plate 8').click();
  await button(page, 'One more taco').click();
  await expect(button(page, 'Save line')).toBeEnabled();
  await printButton(page).click();
  await expect(page.getByLabel('Print notification')).toContainText(
    '31 tacos · 8 plates',
  );
  expect(submitted[0].ticket.plates).toHaveLength(8);
  expect(submitted[0].ticket.plates[7].lines[1]).toEqual({
    protein: 'Chicken',
    quantity: 2,
  });
});

test('success toasts use ticket totals, dismiss and expire, and reprint resets the timer', async ({
  page,
}) => {
  const { submitted } = await mockUsb(page);
  await page.goto('/');
  await page.clock.install();
  await page.getByLabel('Customer name (optional)').fill('Maria');
  await addTacos(page, 'Chorizo');
  await button(page, '+ New plate').click();
  await chooseTacos(page, 'Asada');
  await printButton(page).click();
  const toast = page.getByLabel('Print notification');
  await expect(toast).toContainText('Order #0001 sent to the printer');
  await expect(toast).toContainText('Maria · 2 tacos · 2 plates');
  await expect(page.getByLabel('Customer name (optional)')).toHaveValue('');
  await expect(
    page.getByRole('banner').getByText('New order', { exact: true }),
  ).toBeVisible();
  await page.clock.fastForward(5000);
  await toast.getByRole('button', { name: 'Reprint', exact: true }).click();
  await expect(toast).toContainText('Reprint of #0001 sent');
  await expect(toast).toContainText('Marked REPRINT on the ticket');
  await expect(
    toast.getByRole('button', { name: 'Reprint', exact: true }),
  ).toHaveCount(0);
  expect(submitted[1].ticket).toEqual(submitted[0].ticket);
  expect(submitted[1].reprint).toBe(true);
  await page.clock.fastForward(1001);
  await expect(toast).toBeVisible();
  await page.clock.fastForward(5000);
  await expect(toast).toHaveCount(0);
  await button(page, 'Reprint last order').click();
  await expect(toast).toBeVisible();
  await toast.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect(toast).toHaveCount(0);
  await page.reload();
  await expect(page.getByLabel('Customer name (optional)')).toBeEnabled();
  await expect(toast).toHaveCount(0);
});

test('failed and unknown error toasts persist and focus recovery without hiding it on dismissal', async ({
  page,
}) => {
  await mockUsb(page);
  let sends = 0;
  await page.route('**/api/print', (route) => {
    sends++;
    const body = route.request().postDataJSON();
    return route.fulfill({
      json: {
        attemptId: body.attemptId,
        result: {
          status: sends === 1 ? 'failed' : 'outcome-unknown',
          code: 'printer-error',
          simulated: false,
          message: 'Inspect paper and physical output.',
        },
      },
    });
  });
  await page.goto('/');
  await page.clock.install();
  await chooseTacos(page);
  await printButton(page).click();
  const toast = page.getByLabel('Print notification');
  await expect(toast).toHaveAttribute('role', 'alert');
  await expect(toast).toContainText('Order submission failed');
  await page.clock.fastForward(10000);
  await expect(toast).toBeVisible();
  await toast
    .getByRole('button', { name: 'Review print', exact: true })
    .click();
  await expect(page.getByLabel('Print recovery')).toBeFocused();
  await toast.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect(page.getByLabel('Print recovery')).toBeVisible();
  await expect(
    page.getByRole('heading', { name: 'Submitted order', exact: true }),
  ).toBeVisible();
  await button(page, 'Reprint last order').click();
  await expect(toast).toContainText('Outcome unknown');
  await expect(button(page, 'Reprint last order')).toBeDisabled();
  await expect(button(page, 'New order')).toBeDisabled();
  await page.clock.fastForward(10000);
  await expect(toast).toBeVisible();
  await toast.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await page.reload();
  await expect(page.getByLabel('Print recovery')).toContainText(
    'Outcome unknown',
  );
  expect(sends).toBe(2);
});

test('blank-name hint, printable name limit and toggle semantics', async ({
  page,
}) => {
  await mockUsb(page);
  await page.goto('/');
  const name = page.getByLabel('Customer name (optional)');
  await expect(name).toHaveAttribute('placeholder', 'Assigned when printed');
  await expect(
    page.getByText('Left blank, the ticket uses the order number.', {
      exact: true,
    }),
  ).toBeVisible();
  await name.fill('A'.repeat(81));
  await expect(name).toHaveValue('A'.repeat(80));
  await name.pressSequentially('B');
  await expect(name).toHaveValue('A'.repeat(80));
  await expect
    .poll(async () => (await readDraft(page)).name)
    .toBe('A'.repeat(80));
  await name.fill('');
  await chooseTacos(page);
  await printButton(page).click();
  await page.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect(name).toHaveAttribute('placeholder', 'Assigned when printed');
  // Proteins are single-select; sides are independent toggles.
  for (const protein of defaultChoices.protein) {
    await button(page, protein).click();
    for (const other of defaultChoices.protein)
      await expect(button(page, other)).toHaveAttribute(
        'aria-pressed',
        String(other === protein),
      );
  }
  for (const sideName of defaultChoices.side) {
    const side = button(page, sideName);
    await side.click();
    await expect(side).toHaveAttribute('aria-pressed', 'true');
  }
  for (const sideName of defaultChoices.side) {
    const side = button(page, sideName);
    await side.click();
    await expect(side).toHaveAttribute('aria-pressed', 'false');
  }
});

test('failed intent-save transaction shows recovery and never sends or resets the order', async ({
  page,
}) => {
  const { submitted } = await mockUsb(page);
  await page.goto('/');
  await page.getByLabel('Customer name (optional)').fill('Preserve this draft');
  await chooseTacos(page, 'Adobada');
  await expect
    .poll(async () => (await readDraft(page)).editor.protein)
    .toBe('Adobada');
  let failIntent = true;
  await page.route('**/api/station', async (route) => {
    if (
      failIntent &&
      route.request().method() === 'POST' &&
      route.request().postDataJSON().operation === 'startOrder'
    )
      return route.fulfill({ status: 503, json: {} });
    return route.fallback();
  });
  await printButton(page).click();
  await expect(page.getByLabel('Print notification')).toContainText(
    'Printing needs attention',
  );
  await expect(page.getByLabel('Print recovery')).toContainText(
    'Could not save print intent. No job was sent by this browser.',
  );
  await expect(page.getByLabel('Customer name (optional)')).toHaveValue(
    'Preserve this draft',
  );
  await expect(printButton(page)).toBeDisabled();
  expect(submitted).toHaveLength(0);
  await page.getByRole('button', { name: 'Review print', exact: true }).click();
  await expect(page.getByLabel('Print recovery')).toBeFocused();
  await page.getByRole('button', { name: 'Dismiss', exact: true }).click();
  await expect(page.getByLabel('Print recovery')).toBeVisible();
  failIntent = false;
  await page.reload();
  await expect(page.getByLabel('Customer name (optional)')).toHaveValue(
    'Preserve this draft',
  );
  await expect(printButton(page)).toBeEnabled();
  expect(submitted).toHaveLength(0);
});

test('responsive layouts change at precisely 760 and 1100 pixels', async ({
  page,
}) => {
  await mockUsb(page);
  await page.goto('/');
  await expect(page.getByLabel('Customer name (optional)')).toBeVisible();
  for (const width of [759, 760, 1099, 1100]) {
    await page.setViewportSize({ width, height: 1180 });
    const columns = await page.evaluate(() => {
      const count = (selector: string) =>
        getComputedStyle(
          document.querySelector(selector)!,
        ).gridTemplateColumns.split(' ').length;
      return {
        shell: count('.builder-app'),
        proteins: count('.protein-grid'),
        sides: count('.side-grid'),
      };
    });
    expect(columns.shell).toBe(width >= 760 ? 2 : 1);
    expect(columns.proteins).toBe(width >= 1100 ? 4 : 2);
    expect(columns.sides).toBe(2);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
  }
});

test('unavailable tracking settings do not block printing or reprints', async ({
  page,
}) => {
  const { submitted } = await mockUsb(page);
  let publications = 0;
  await page.route('**/api/features', (route) =>
    route.fulfill({ status: 503, json: {} }),
  );
  await page.route('**/api/orders', (route) => {
    publications++;
    return route.fulfill({ status: 503, json: {} });
  });
  await page.goto('/');
  await chooseTacos(page);
  await printButton(page).click();
  await expect(page.getByLabel('Print notification')).toContainText(
    'Order #0001 sent to the printer',
  );
  await button(page, 'Reprint last order').click();
  await expect(page.getByLabel('Print notification')).toContainText(
    'Reprint of #0001 sent',
  );
  await openTools(page);
  await expect(
    page.getByRole('link', { name: 'On the Grill', exact: true }),
  ).toHaveCount(0);
  expect(submitted).toHaveLength(2);
  expect(publications).toBe(0);
});

test('tracking-disabled submissions use server state and do not publish from the browser', async ({
  page,
}) => {
  const { submitted, station } = await mockUsb(page);
  await page.route('**/api/features', (route) =>
    route.fulfill({ json: { trackingEnabled: false } }),
  );
  let publications = 0;
  await page.route('**/api/orders', (route) => {
    publications++;
    return route.fulfill({ status: 503, json: {} });
  });
  await page.goto('/');
  await chooseTacos(page);
  await printButton(page).click();
  await expect(page.getByLabel('Print notification')).toContainText(
    'Order #0001 sent',
  );
  // The station tally does not depend on order tracking.
  await expect(page.getByLabel('Tacos sent today')).toHaveText('1 sent');
  await page.reload();
  await expect(page.getByLabel('Customer name (optional)')).toBeEnabled();
  expect((await station.load()).saved?.ticket).toEqual(submitted[0].ticket);
  expect(submitted).toHaveLength(1);
  expect(publications).toBe(0);
  await openTools(page);
  await expect(
    page.getByRole('link', { name: 'On the Grill', exact: true }),
  ).toHaveCount(0);
});

test('tabs share a database draft and stale edits cannot overwrite newer station state', async ({
  page,
  context,
}) => {
  const { submitted } = await mockUsb(context);
  await page.goto('/');
  await page.getByLabel('Customer name (optional)').fill('Shared draft');
  await expect
    .poll(async () => (await readDraft(page)).name)
    .toBe('Shared draft');
  const second = await context.newPage();
  await second.goto('/');
  await expect(second.getByLabel('Customer name (optional)')).toHaveValue(
    'Shared draft',
  );
  await second.getByLabel('Customer name (optional)').fill('Newer saved draft');
  await expect
    .poll(async () => (await readDraft(second)).name)
    .toBe('Newer saved draft');
  await page.getByLabel('Customer name (optional)').fill('Stale change');
  await expect(page.getByLabel('Print recovery')).toContainText(
    'The station changed in another tab. Reload before continuing.',
  );
  await expect(page.getByLabel('Print recovery')).toContainText(
    'Open in another tab',
  );
  await expect(page.getByLabel('Print recovery')).not.toContainText(
    'Database needs attention',
  );
  await expect(printButton(page)).toBeDisabled();
  expect((await readDraft(second)).name).toBe('Newer saved draft');
  await page.reload();
  await expect(page.getByLabel('Customer name (optional)')).toHaveValue(
    'Newer saved draft',
  );
  expect(submitted).toHaveLength(0);
});

test('PDF mode saves an order, restores viewing after reload, and creates a separate reprint link', async ({
  page,
  context,
}) => {
  const { submitted } = await mockUsb(page, true);
  await context.route('**/api/receipts/*.pdf', (route) =>
    route.fulfill({ contentType: 'application/pdf', body: '%PDF-test' }),
  );
  await page.goto('/');
  await expect(
    page.getByText('PDF development mode — no physical printing', {
      exact: true,
    }),
  ).toBeVisible();
  await chooseTacos(page);
  await printButton(page).click();
  await expect(
    page
      .getByText('Receipt PDF saved. Nothing was sent to a physical printer.', {
        exact: true,
      })
      .first(),
  ).toBeVisible();
  await expect(printButton(page)).toBeDisabled();
  await openTools(page);
  const link = page.getByRole('link', { name: 'View PDF', exact: true });
  await expect(link).toHaveAttribute(
    'href',
    '/api/receipts/' + submitted[0].attemptId + '.pdf',
  );
  await expect(link).toHaveAttribute('target', '_blank');
  const contentType = await page.evaluate(
    async (url) => (await fetch(url)).headers.get('content-type'),
    (await link.getAttribute('href')) as string,
  );
  expect(contentType).toContain('application/pdf');
  await page.reload();
  await openTools(page);
  await expect(link).toHaveAttribute(
    'href',
    '/api/receipts/' + submitted[0].attemptId + '.pdf',
  );
  await button(page, 'Reprint last order').click();
  await expect.poll(() => submitted.length).toBe(2);
  await expect(link).toHaveAttribute(
    'href',
    '/api/receipts/' + submitted[1].attemptId + '.pdf',
  );
  expect(submitted[1].reprint).toBe(true);
  expect(submitted[1].ticket).toEqual(submitted[0].ticket);
});

test('presents the station’s menu and picks up changes within a few seconds', async ({
  page,
}) => {
  const { menu, submitted } = await mockUsb(page);
  await page.clock.install();
  await page.goto('/');
  await expect(button(page, 'Asada')).toBeVisible();
  await expect(button(page, 'Al Pastor')).toHaveCount(0);
  menu.set({
    protein: [...defaultChoices.protein, 'Al Pastor'],
    side: [
      'Grilled jalapeños',
      ...defaultChoices.side.filter((s) => s !== 'Grilled peppers'),
    ],
  });
  await page.clock.runFor(5001);
  await expect(button(page, 'Al Pastor')).toBeVisible();
  await expect(button(page, 'Grilled peppers')).toHaveCount(0);
  await expect(page.locator('.side-grid button').first()).toHaveAccessibleName(
    'Grilled jalapeños',
  );
  await chooseTacos(page, 'Al Pastor', 2);
  await button(page, 'Grilled jalapeños').click();
  await printButton(page).click();
  await expect.poll(() => submitted.length).toBe(1);
  expect(submitted[0].ticket.plates).toEqual([
    plate([['Al Pastor', 2]], ['Grilled jalapeños']),
  ]);
});

test('a selection taken off the menu stays removable and still prints', async ({
  page,
}) => {
  const { menu, submitted } = await mockUsb(page);
  await page.clock.install();
  await page.goto('/');
  await chooseTacos(page, 'Chorizo');
  await button(page, 'Grilled onions').click();
  await button(page, 'Grilled peppers').click();
  await expect
    .poll(async () => (await readDraft(page)).plates[0].sides)
    .toEqual(['Grilled onions', 'Grilled peppers']);
  menu.set({
    protein: defaultChoices.protein.filter((p) => p !== 'Chorizo'),
    side: defaultChoices.side.filter((s) => s !== 'Grilled peppers'),
  });
  await page.clock.runFor(5001);
  await expect(page.getByText('Chorizo · off menu')).toBeVisible();
  const retired = button(page, 'Grilled peppers · off menu');
  await expect(retired).toHaveAttribute('aria-pressed', 'true');
  expect((await retired.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await retired.click();
  await expect(retired).toHaveCount(0);
  await expect
    .poll(async () => (await readDraft(page)).plates[0].sides)
    .toEqual(['Grilled onions']);
  await printButton(page).click();
  await expect.poll(() => submitted.length).toBe(1);
  expect(submitted[0].ticket.plates).toEqual([
    plate([['Chorizo', 1]], ['Grilled onions']),
  ]);
});

test('picks follow menu order whichever is tapped first', async ({ page }) => {
  const { submitted } = await mockUsb(page);
  await page.goto('/');
  await button(page, 'Grilled peppers').click();
  await button(page, 'Grilled onions').click();
  await addTacos(page, 'Adobada');
  await addTacos(page, 'Chicken', 2);
  await chooseTacos(page, 'Asada');
  await printButton(page).click();
  await expect.poll(() => submitted.length).toBe(1);
  expect(submitted[0].ticket.plates).toEqual([
    plate(
      [
        ['Asada', 1],
        ['Chicken', 2],
        ['Adobada', 1],
      ],
      ['Grilled onions', 'Grilled peppers'],
    ),
  ]);
});
