import { defineConfig, devices } from '@playwright/test'
import { e2eOrigin, e2ePort } from './tests/e2e/support/origin.js'

export default defineConfig({
  testDir: './tests/e2e',
  fullyParallel: false,
  forbidOnly: true,
  retries: 0,
  reporter: 'line',
  use: {
    baseURL: e2eOrigin,
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure'
  },
  webServer: {
    command: `pnpm preview --host 127.0.0.1 --port ${e2ePort}`,
    url: e2eOrigin,
    reuseExistingServer: false,
    timeout: 120_000
  },
  projects: [
    {
      name: 'desktop-chrome',
      testIgnore: /baidu-provider-gate\.spec\.ts/,
      use: { ...devices['Desktop Chrome'], channel: 'chrome' }
    },
    {
      name: 'desktop-edge',
      testIgnore: /baidu-provider-gate\.spec\.ts/,
      use: { ...devices['Desktop Edge'], channel: 'msedge' }
    },
    {
      name: 'mobile-chrome',
      testIgnore: /baidu-provider-gate\.spec\.ts/,
      use: { ...devices['Pixel 7'], channel: 'chrome' }
    },
    {
      name: 'real-baidu',
      testMatch: /baidu-provider-gate\.spec\.ts/,
      use: {
        ...devices['Desktop Chrome'],
        channel: 'chrome',
        baseURL: process.env.REAL_FRAME_INDEX_URL || e2eOrigin,
        headless: process.env.RUN_REAL_BAIDU === '1' ? false : true,
        trace: 'off',
        screenshot: 'off',
      }
    }
  ]
})
