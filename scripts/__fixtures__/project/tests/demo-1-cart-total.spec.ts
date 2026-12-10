import { expect, test } from '@playwright/test';
import { app } from './app';

test.describe('cart totals', { tag: '@DEMO-1' }, () => {
  test('R1 total after removing a line', { annotation: [{ type: 'requirement', description: 'R1' }] }, async () => {
    expect(app.page).toBe('cart');
    await test.step('expected: total is 5', async () => {
      expect(app.total).toBe('5');
    });
  });

  test('R2 quantity badge', { annotation: [{ type: 'requirement', description: 'R2' }] }, async () => {
    await test.step('open the cart', async () => {
      await test.step('expected: badge shows 3', async () => {
        expect(app.badge).toBe('3');
      });
    });
  });

  test('R3 discount line', { annotation: [{ type: 'requirement', description: 'R3' }] }, async () => {
    expect(app.page).toBe('checkout');
    await test.step('expected: discount line is shown', async () => {
      expect(app.total).toBe('5');
    });
  });

  test('R4 empty cart message', { annotation: [{ type: 'requirement', description: 'R4' }] }, async () => {
    console.log('FIXTURE-LEAK-TOKEN');
    await test.step('expected: empty cart message', async () => {
      expect(app.emptyMessage).toBe('Your cart is empty');
    });
  });

  test.fixme('R5 e-mail receipt arrives', { annotation: [{ type: 'requirement', description: 'R5' }, { type: 'gap', description: 'needs a mailbox the tests cannot read' }] }, async () => {});

  test('R6 export button', { annotation: [{ type: 'requirement', description: 'R6' }] }, async () => {
    await test.step('new: click Export', async () => {
      throw new Error('locator.click: Timeout 100ms exceeded');
    });
    await test.step('expected: a file is offered', async () => {
      expect(app.page).toBe('cart');
    });
  });

  test('R7 passes only on a retry', { annotation: [{ type: 'requirement', description: 'R7' }] }, async ({}, testInfo) => {
    await test.step('expected: first attempt', async () => {
      expect(testInfo.retry).toBe(1);
    });
  });
});
