import { readFile } from 'node:fs/promises'
import { createPool, type Pool, type RowDataPacket } from 'mysql2/promise'
import { checkpoint } from '@syncreel/shared/timeline'

export type Checkpoint = ReturnType<typeof checkpoint.parse>
export type Store = {
  save: (value: Checkpoint) => Promise<void>
  remove: (id: string) => Promise<void>
  healthy: () => Promise<boolean>
}

async function migrate(pool: Pool) {
  await pool.query(`CREATE TABLE IF NOT EXISTS syncreel_migrations (
    version INT PRIMARY KEY, applied_at TIMESTAMP DEFAULT CURRENT_TIMESTAMP
  ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`)
  const [rows] = await pool.query<RowDataPacket[]>('SELECT version FROM syncreel_migrations')
  const files = ['001-rooms.sql']
  if (rows.some(r => r.version > files.length)) throw new Error('数据库版本高于服务版本')
  for (const [index, file] of files.entries()) {
    if (rows.some(r => r.version === index + 1)) continue
    // MySQL DDL implicitly commits. Each migration must be safe to repeat.
    await pool.query(await readFile(new URL(`./migrations/${file}`, import.meta.url), 'utf8'))
    await pool.execute('INSERT INTO syncreel_migrations (version) VALUES (?)', [index + 1])
  }
}

export async function openStore(env: NodeJS.ProcessEnv) {
  if (!env.MYSQL_HOST || !env.MYSQL_USER || !env.MYSQL_DATABASE || !env.MYSQL_PASSWORD) {
    throw new Error('MySQL 配置不完整')
  }
  const pool = createPool({
    host: env.MYSQL_HOST, port: Number(env.MYSQL_PORT ?? 3306), socketPath: env.MYSQL_SOCKET,
    user: env.MYSQL_USER, password: env.MYSQL_PASSWORD, database: env.MYSQL_DATABASE,
    charset: 'utf8mb4', connectionLimit: 5, queueLimit: 100, connectTimeout: 5000,
    ssl: env.MYSQL_TLS === 'true' ? { rejectUnauthorized: true, verifyIdentity: true } : undefined,
  })
  try {
    await migrate(pool)
    await pool.execute('DELETE FROM syncreel_rooms WHERE expires_at <= ?', [Date.now()])
    const [rows] = await pool.query<RowDataPacket[]>('SELECT checkpoint FROM syncreel_rooms')
    const saved = rows.map(row => checkpoint.parse(row.checkpoint))
    const store: Store = {
      async save(value) {
        // One InnoDB row per bounded room. The single statement is one atomic transaction.
        const data = JSON.stringify(checkpoint.parse(value))
        await pool.execute(`INSERT INTO syncreel_rooms (id, expires_at, checkpoint) VALUES (?, ?, ?)
          ON DUPLICATE KEY UPDATE expires_at = ?, checkpoint = ?`,
        [value.id, value.expiresAt, data, value.expiresAt, data])
      },
      async remove(id) {
        await pool.execute('DELETE FROM syncreel_rooms WHERE id = ?', [id])
      },
      async healthy() {
        try { await pool.query({ sql: 'SELECT 1', timeout: 2500 }); return true }
        catch { return false }
      },
    }
    return { saved, store, close: () => pool.end() }
  } catch (error) {
    await pool.end()
    throw error
  }
}
