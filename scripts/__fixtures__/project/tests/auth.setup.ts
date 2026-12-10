import { test } from '@playwright/test';

test('authenticate', async () => {
  if (process.env.FIXTURE_LOGIN === 'fail') throw new Error('fixture login failed');
});
