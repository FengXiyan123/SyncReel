import { defineConfig } from '@playwright/test'

const site = process.env.TEST_SITE ?? 'http://127.0.0.1:4173'
const serve = (port: number, path: string) => ({
  command: 'node ../syncreel-server/src/main.ts',
  env: { PORT: String(port), BASE_PATH: path, WEB_ORIGINS: site },
  url: `http://127.0.0.1:${port}${path}healthz`,
})

export default defineConfig({
  testDir: './tests',
  timeout: 60000,
  expect: { timeout: 15000 },
  webServer: [
    ...process.env.TEST_SITE ? [] : [{
      command: 'npm run preview -- --host 127.0.0.1 --port 4173 --strictPort', url: site,
    }],
    ...process.env.TEST_SERVER ? [] : [serve(8788, '/one/'), serve(8789, '/two/')],
  ],
  use: { channel: 'chrome', trace: 'off', ignoreHTTPSErrors: !!process.env.LOCAL_TLS },
})
