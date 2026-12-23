import { defineConfig } from '@playwright/test'

const site = 'http://127.0.0.1:4175'
const origin = 'chrome-extension://fgmmapdjghhfaklmkohogiacbidahfdh'
function service(port: number, path: string) {
  return {
    command: 'node ../syncreel-server/src/main.ts',
    env: { PORT: String(port), BASE_PATH: path, WEB_ORIGINS: `${site},${origin}`, MYSQL_HOST: '', NODE_ENV: 'test' },
    url: `http://127.0.0.1:${port}${path}healthz`,
  }
}
export default defineConfig({
  testDir: './tests', timeout: 60000, workers: 1, expect: { timeout: 7500 },
  webServer: [
    { command: 'npm run preview -w @syncreel/web -- --host 127.0.0.1 --port 4175 --strictPort', url: site },
    service(8791, '/one/'), service(8792, '/two/'),
  ],
  use: { channel: 'chromium', trace: 'off', screenshot: 'off', video: 'off' },
})
