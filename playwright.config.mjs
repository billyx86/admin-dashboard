import { defineConfig } from '@playwright/test';

export default defineConfig({
  testDir: 'tests/visual',
  snapshotPathTemplate: '{testDir}/{arg}{ext}',
  reporter: [['list']],
  expect: {
    timeout: 60000,
  },
  use: {
    baseURL: 'http://127.0.0.1:8917',
    viewport: { width: 1280, height: 800 },
  },
  projects: [
    {
      name: 'chromium',
      use: { browserName: 'chromium' },
    },
  ],
  webServer: {
    command: 'python3 -m http.server 8917 --bind 127.0.0.1',
    url: 'http://127.0.0.1:8917',
    reuseExistingServer: !process.env.CI,
    timeout: 30000,
  },
});
