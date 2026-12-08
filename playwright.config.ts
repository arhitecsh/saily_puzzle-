import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: true,
  reporter: 'list',
  use: { baseURL: 'http://127.0.0.1:5175', trace: 'retain-on-failure' },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'] } },
    { name: 'mobile', use: { ...devices['iPhone 13'], defaultBrowserType: 'chromium' } },
  ],
  webServer: { command: 'node scripts/dev.mjs', url: 'http://127.0.0.1:5175', reuseExistingServer: false,
    env:{WEB_PORT:'5175',API_PORT:'3002',APP_ORIGIN:'http://127.0.0.1:5175',DATA_DIR:'memory://',
      BOT_TOKEN:'123456789:only-a-local-test-fixture',DEMO_AUTH:'1'},timeout:60000 },
});
