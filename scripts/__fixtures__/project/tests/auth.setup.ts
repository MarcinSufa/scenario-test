import { test } from '@playwright/test';

test('authenticate', async () => {
  if (process.env.FIXTURE_LOGIN === 'fail') throw new Error(`fixture login failed for ${process.env.FIXTURE_USER}\nCall log:\n  typed ${process.env.FIXTURE_USER}`);
  if (process.env.FIXTURE_LOGIN === 'timeout') {
    test.setTimeout(1);
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
});
