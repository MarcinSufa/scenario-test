import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  retries: 1,
  reporter: 'list',
  use: {
    baseURL: process.env.FIXTURE_BASE_URL || 'http://127.0.0.1:9/',
  },
  projects: [
    {
      name: 'setup',
      testMatch: /auth\.setup\.ts/,
    },
    {
      name: 'main',
      testIgnore: /auth\.setup\.ts/,
      dependencies: ['setup'],
    },
  ],
});
