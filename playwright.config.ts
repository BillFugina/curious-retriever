import { defineConfig, devices } from '@playwright/test'
import { API_PORT, APP_PORT, APP_URL, MODEL_PORT, serverEnv } from './e2e/settings.js'

const env = serverEnv()
// Nothing already listening is reused: it could be pointed at a real database.
const server = { env, reuseExistingServer: false, stdout: 'ignore', stderr: 'pipe' } as const

export default defineConfig({
  testDir: 'e2e',
  globalSetup: './e2e/global-setup.ts',
  // One database between them.
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  reporter: process.env.CI ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: { baseURL: APP_URL, trace: 'retain-on-failure', screenshot: 'only-on-failure' },
  projects: [
    { name: 'phone', use: { ...devices['Desktop Chrome'], viewport: { width: 390, height: 844 }, hasTouch: true } },
    { name: 'laptop', use: { ...devices['Desktop Chrome'], viewport: { width: 1280, height: 800 } } },
  ],
  webServer: [
    { ...server, command: 'npx tsx e2e/stand-in.ts', url: `http://127.0.0.1:${MODEL_PORT}` },
    { ...server, command: 'npx tsx scripts/dev-api.ts', port: API_PORT },
    {
      ...server,
      command: `npx vite build && npx vite preview --port ${APP_PORT} --strictPort`,
      url: APP_URL,
      timeout: 120_000,
    },
  ],
})
