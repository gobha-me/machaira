import { defineConfig, devices } from '@playwright/test'

const port = 4178
const baseURL = `http://127.0.0.1:${port}`

export default defineConfig({
  testDir: 'src/test/a11y',
  testMatch: '**/*.audit.ts',
  retries: 0,
  reporter: [
    ['list'],
    ['json', { outputFile: 'a11y-report/results.json' }],
    ['html', { outputFolder: 'a11y-report/html', open: 'never' }]
  ],
  use: { baseURL },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
  webServer: {
    command: `vite preview --host 127.0.0.1 --port ${port} --strictPort`,
    url: baseURL,
    reuseExistingServer: !process.env.CI
  }
})
