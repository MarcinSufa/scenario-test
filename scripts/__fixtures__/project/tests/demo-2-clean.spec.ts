import { expect, test } from '@playwright/test';
import { app } from './app';

test.describe('clean cart', { tag: '@DEMO-2' }, () => {
  test('R1 total after removing a line', { annotation: [{ type: 'requirement', description: 'R1' }] }, async () => {
    expect(app.page).toBe('cart');
    await test.step('expected: total is 5', async () => {
      expect(app.total).toBe('5');
    });
  });

  test('R2 empty cart message', { annotation: [{ type: 'requirement', description: 'R2' }] }, async () => {
    await test.step('expected: empty cart message', async () => {
      expect(app.emptyMessage).toBe('Your cart is empty');
    });
  });

  test.fixme('R3 e-mail receipt arrives', { annotation: [{ type: 'requirement', description: 'R3' }, { type: 'gap', description: 'needs a mailbox the tests cannot read' }] }, async () => {});
});
