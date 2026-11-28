import { defineConfig } from '@playwright/test'

// E2E runs against the local stack (./scripts/dev.sh). If nothing is listening, Playwright starts it.
// PW_CHANNEL=chrome uses an installed Chrome instead of Playwright's bundled Chromium.
export default defineConfig({
  testDir: '../../tests/e2e',
  timeout: 120_000,
  expect: { timeout: 20_000 },
  workers: 1,
  reporter: [['list']],
  outputDir: '../../var/test-results',
  use: {
    baseURL: process.env.BASE_URL ?? 'http://localhost:5173',
    viewport: { width: 1440, height: 900 },
    channel: process.env.PW_CHANNEL || undefined,
    launchOptions: { args: ['--use-gl=angle', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--ignore-gpu-blocklist'] },
    acceptDownloads: true,
    trace: 'retain-on-failure',
  },
  webServer: {
    command: '../../scripts/dev.sh',
    url: 'http://localhost:5173',
    reuseExistingServer: true,
    timeout: 180_000,
  },
})
