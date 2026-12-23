import { createConnection } from 'mysql2/promise'
import { it, expect } from 'vitest'
import { openStore } from '../src/store.ts'
import { Room, type Peer } from '../src/room.ts'

// Explicit opt-in: a disposable socket-only server. Never use the application's database.
it.skipIf(!process.env.TEST_MYSQL_SOCKET)('migrates MySQL twice, persists, rolls back and expires rooms', async () => {
  const socketPath = process.env.TEST_MYSQL_SOCKET!
  const root = await createConnection({ socketPath, user: 'root' })
  const name = 'sr_' + crypto.randomUUID().replaceAll('-', '').slice(0, 20)
  const password = crypto.randomUUID()
  const env = { MYSQL_HOST: 'localhost', MYSQL_SOCKET: socketPath, MYSQL_USER: name,
    MYSQL_DATABASE: name, MYSQL_PASSWORD: password }
  await root.query(`CREATE DATABASE ${name} CHARACTER SET utf8mb4`)
  try {
    await root.query(`CREATE USER '${name}'@'localhost' IDENTIFIED BY ?`, [password])
    await root.query(`GRANT ALL ON ${name}.* TO '${name}'@'localhost'`)
    const db = await openStore(env)
    const room = new Room('https://video.test/测试.mp4', 0, () => {})
    let sessionId = ''
    const peer: Peer = {
      send(message) { if (message.type === 'WELCOME') sessionId = message.state.sessionId },
      reject() { throw new Error('unexpected rejection') },
    }
    room.enter(peer, { type: 'CREATE', client: 'web', version: 2, capabilities: ['play', 'rate'], after: 0 }, 0)
    // Use actual room posts to exercise utf8mb4, nested JSON and history ordering.
    room.handle(peer, { type: 'CHAT', sessionId, text: '开始啦 🎬', opId: crypto.randomUUID() }, 1)
    const value = room.checkpoint(1)
    try {
      await db.store.save({ ...value, history: undefined })
      await db.store.save({ ...value, duration: 120, positionSec: 60 })
      await root.query(`CREATE TRIGGER ${name}.fail_write BEFORE UPDATE ON ${name}.syncreel_rooms
        FOR EACH ROW SIGNAL SQLSTATE '45000' SET MESSAGE_TEXT='test failure'`)
      await expect(db.store.save(value)).rejects.toThrow('test failure')
      await db.store.save({ ...value, id: crypto.randomUUID(), expiresAt: 1 })
    } finally { await db.close() }
    const second = await openStore(env)
    try {
      expect(second.saved).toEqual([{ ...value, duration: 120, positionSec: 60 }])
      await second.store.remove(value.id)
      expect(await second.store.healthy()).toBe(true)
    } finally { await second.close() }
  } finally {
    await root.query(`DROP DATABASE ${name}`)
    await root.query(`DROP USER IF EXISTS '${name}'@'localhost'`)
    await root.end()
  }
})
