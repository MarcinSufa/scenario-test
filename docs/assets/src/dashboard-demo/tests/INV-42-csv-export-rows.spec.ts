import { readFile } from 'node:fs/promises';
import { expect, test, type Page } from '@playwright/test';

async function exportCsv(page: Page) {
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Export CSV' }).click();
  return (await readFile(await (await download).path(), 'utf8')).trim().split('\n');
}

test.describe('invoice CSV export', { tag: '@INV-42' }, () => {
  test('R1 the CSV holds every invoice in the list', { annotation: [{ type: 'requirement', description: 'R1' }] }, async ({ page }) => {
    await test.step('open the invoice list', async () => {
      await page.goto('/');
      await expect(page.getByRole('heading', { name: 'Invoices' })).toBeVisible();
      await expect(page.getByRole('table', { name: 'Invoices' }).locator('tbody tr')).toHaveCount(25);
    });
    const lines = await test.step('export the list as CSV', () => exportCsv(page));
    await test.step('expected: the CSV has 25 invoice rows', async () => {
      expect(lines.length - 1).toBe(25);
    });
  });

  test('R2 the CSV starts with the column names', { annotation: [{ type: 'requirement', description: 'R2' }] }, async ({ page }) => {
    await test.step('open the invoice list', async () => {
      await page.goto('/');
      await expect(page.getByRole('heading', { name: 'Invoices' })).toBeVisible();
    });
    const lines = await test.step('export the list as CSV', () => exportCsv(page));
    await test.step('expected: the first line names the four columns', async () => {
      expect(lines[0]).toBe('Number,Client,Due date,Amount');
    });
  });

  test.fixme('R3 the export is e-mailed to the account owner', { annotation: [{ type: 'requirement', description: 'R3' }, { type: 'gap', description: 'the tests cannot read a mailbox' }] }, async () => {});
});
