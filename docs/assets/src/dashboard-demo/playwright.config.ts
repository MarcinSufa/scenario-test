import { defineConfig } from '@playwright/test';

const port = Number(process.env.DEMO_PORT || 4317);

export default defineConfig({
  testDir: './tests',
  use: { baseURL: process.env.DEMO_BASE_URL || `http://127.0.0.1:${port}/`, viewport: { width: 1100, height: 720 }, launchOptions: { slowMo: 300 } },
  webServer: { command: 'node server.mjs', url: `http://127.0.0.1:${port}/`, reuseExistingServer: false },
  projects: [{ name: 'chromium' }],
});
