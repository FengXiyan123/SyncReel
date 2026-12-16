import { createService } from './service.ts'

const host = process.env.HOST ?? '127.0.0.1'
const port = Number(process.env.PORT ?? 8787)
const basePath = process.env.BASE_PATH ?? '/'
const origins = (process.env.WEB_ORIGINS ?? 'http://localhost:5173,http://127.0.0.1:5173')
  .split(',').map(s => s.trim()).filter(Boolean)
if (!origins.length || origins.includes('*') || origins.includes('null')) throw new Error('请配置明确的 WEB_ORIGINS')
const server = createService({ origins, basePath })
server.listen(port, host, () => console.log(`SyncReel :${port}${basePath}`))
