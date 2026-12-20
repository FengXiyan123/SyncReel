import { createService } from './service.ts'
import { openStore } from './store.ts'

const host = process.env.HOST ?? '127.0.0.1'
const port = Number(process.env.PORT ?? 8787)
const basePath = process.env.BASE_PATH ?? '/'
const origins = (process.env.WEB_ORIGINS ?? 'http://localhost:5173,http://127.0.0.1:5173')
  .split(',').map(s => s.trim()).filter(Boolean)
if (!origins.length || origins.includes('*') || origins.includes('null')) throw new Error('请配置明确的 WEB_ORIGINS')
const persistent = process.env.MYSQL_HOST || process.env.NODE_ENV === 'production'
const database = persistent ? await openStore(process.env).catch(() => {
  console.error('MySQL 初始化失败，请核对连接配置、数据库版本和迁移权限。')
  process.exit(1)
}) : undefined
const server = createService({ origins, basePath, ...database })
server.on('close', () => { void database?.close() })
server.listen(port, host, () => console.log(`SyncReel :${port}${basePath}`))
