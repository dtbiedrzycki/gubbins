import { test, expect } from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

test.use({ viewport: { width: 375, height: 812 } });

/** ADR-0026: CI blocks on serious and critical axe violations only. */
async function expectNoSeriousAxeViolations(page: import('@playwright/test').Page): Promise<void> {
  const scan = await new AxeBuilder({ page }).analyze();
  expect(scan.violations.filter((v) => v.impact === 'serious' || v.impact === 'critical')).toEqual([]);
}

test('a guest covers a group gift with Venmo, the owner changes the handle, and the gift details flag the old one', async ({ page, context }) => {
  await page.goto('/wishlists/new');
  await page.getByLabel('List title').fill('Baby Shower');
  await page.getByLabel('Create secret').fill('e2e-create-secret');
  await page.getByLabel('Venmo username').fill('my-venmo');
  await page.getByRole('button', { name: 'Create list' }).click();
  const guestLink = await page.getByTestId('guest-link').getAttribute('href');
  const ownerToken = (await page.getByTestId('owner-token').textContent())?.trim();

  const [manage] = await Promise.all([context.waitForEvent('page'), page.getByRole('link', { name: 'Manage your list' }).click()]);
  await manage.getByLabel('Owner token').fill(ownerToken!);
  await manage.getByRole('button', { name: 'Manage list' }).click();
  await manage.getByLabel('Group gift').check();
  await manage.getByLabel('Title').fill('Stand mixer');
  await manage.getByLabel('Price (USD)').fill('450');
  await manage.getByRole('button', { name: 'Add item' }).click();
  await expect(manage.getByRole('status')).toHaveText('Added "Stand mixer".');

  const guest = await context.newPage();
  await guest.goto(guestLink!);

  const mixer = guest.getByRole('listitem').filter({ has: guest.getByRole('heading', { name: 'Stand mixer' }) });
  await mixer.getByRole('button', { name: 'Chip in' }).click();
  await guest.getByLabel('Cover the rest ($450.00)').check();
  await guest.getByRole('button', { name: 'Continue' }).click();
  await expect(guest.getByRole('link', { name: 'Pay $450.00 with Venmo' })).toHaveAttribute('href', /^https:\/\/venmo\.com\/my-venmo\?txn=pay&amount=450\.00/);
  await guest.getByLabel('Gifter name(s)').fill('Amara');
  await guest.getByRole('button', { name: "I've sent it" }).click();

  await expect(mixer.getByText('$450.00 of $450.00 pledged · 100%')).toBeVisible();
  await expectNoSeriousAxeViolations(guest);

  await manage.getByRole('button', { name: 'Edit', exact: true }).click();
  await manage.getByLabel('Venmo username').fill('new-venmo');
  await expectNoSeriousAxeViolations(manage);
  await manage.getByRole('button', { name: 'Save' }).click();
  await expect(manage.getByRole('button', { name: 'Edit', exact: true })).toBeVisible();

  await manage.getByRole('button', { name: 'Show who gave what' }).click();
  await expect(manage.getByText('Venmo to @my-venmo (not your current handle)')).toBeVisible();
});
