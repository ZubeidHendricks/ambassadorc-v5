import { defineConfig, devices } from '@playwright/test'
import { execSync } from 'node:child_process'
import base from './playwright.config'

let executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE_PATH
if (!executablePath) {
  try {
    executablePath = execSync('which chromium', { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
  } catch {}
}

export default defineConfig({
  ...base,
  testMatch: /ui-audit\.spec\.ts/,
  workers: 1,
  retries: 0,
  use: {
    ...base.use,
    // Audit the compiled UI served by the normal preview, not only Vite's source.
    baseURL: process.env.SMOKE_BASE_URL || 'http://localhost:3001',
    trace: 'retain-on-failure',
    launchOptions: { executablePath, args: ['--no-sandbox', '--disable-dev-shm-usage'] },
  },
  projects: [
    { name: 'desktop', use: { ...devices['Desktop Chrome'], viewport: { width: 1440, height: 900 } } },
    { name: 'mobile', use: { ...devices['Desktop Chrome'], viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } },
  ],
})