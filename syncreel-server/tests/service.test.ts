import { once } from 'node:events'
import { afterEach, expect, it, vi } from 'vitest'
import WebSocket from 'ws'
import { Session } from '@syncreel/shared/client'
import { info, serverMessage, type Hello, type ServerMessage } from '@syncreel/shared/protocol'
import { createService, createOutbox } from '../src/service.ts'
import type { Store, Checkpoint } from '../src/store.ts'

const origin = 'https://web.test'
const hello = { version: 2, client: 'extension', capabilities: ['play', 'seek'] }
const create = { ...hello, type: 'CREATE', url: 'https://video.test/film.mp4' }
const cleanup: (() => void)[] = []

it('prioritizes control frames and retains only the newest snapshot during congestion', async () => {
  const base = await start()
  const a = await connect(base)
  a.send(create)
  const { state } = await a.read('WELCOME')
  const frames: ServerMessage[] = []
  const wire = {
    bufferedAmount: 70000, readyState: WebSocket.OPEN,
    send: (data: string) => frames.push(JSON.parse(data)), terminate: vi.fn(),
  }
  const outbox = createOutbox(wire)
  for (let revision = 2; revision <= 50; revision++) {
    outbox.send({ type: 'SNAPSHOT', state: { ...state, revision } })
  }
  outbox.send({ type: 'REJECT', code: 'STALE', fatal: false })
  expect(frames.map(f => f.type)).toEqual(['REJECT'])
  wire.bufferedAmount = 0
  outbox.flush()
  expect(frames).toHaveLength(2)
  expect(frames[1]).toMatchObject({ type: 'SNAPSHOT', state: { revision: 50, mediaId: state.mediaId } })
  wire.bufferedAmount = 300000
  outbox.send({ type: 'SNAPSHOT', state })
  expect(wire.terminate).toHaveBeenCalledOnce()
})
afterEach(() => {
  for (const stop of cleanup.splice(0).reverse()) stop()
})

async function start(options: { store?: Store; saved?: Checkpoint[] } = {}) {
  const service = createService({ origins: [origin], basePath: '/test/', ...options })
  service.listen(0, '127.0.0.1')
  await once(service, 'listening')
  cleanup.push(() => service.close())
  const address = service.address()
  if (!address || typeof address === 'string') throw new Error('no port')
  return `http://127.0.0.1:${address.port}/test/`
}

it('does not publish a failed commit; restart keeps the checkpoint but invalidates the old session', async () => {
  let saved: Checkpoint | undefined
  const save = vi.fn(async (data: Checkpoint) => { saved = data })
  const store = { save, remove: vi.fn(), healthy: async () => true }
  const base = await start({ store })
  const a = await connect(base)
  a.send(create)
  const { roomId, inviteKey: key, state, resumeKey } = await a.read('WELCOME')
  const b = await connect(base)
  b.send({ ...hello, type: 'JOIN', roomId, key })
  await b.read('WELCOME')
  const { mediaId, sessionId, round } = state
  const edit = { type: 'QUEUE_OP', opId: crypto.randomUUID(), mediaId, sessionId,
    queueRevision: 0, action: { type: 'ADD', url: create.url } }
  save.mockRejectedValueOnce(new Error('failed write'))
  a.send(edit)
  expect((await a.read('REJECT')).code).toBe('STORAGE')
  expect(saved!.queue.items).toHaveLength(1)
  a.send(edit)
  expect((await b.read('SNAPSHOT')).state.queue!.items).toHaveLength(2)
  a.send({ type: 'READY', mediaId, sessionId, round, duration: 180 })
  await a.read('SNAPSHOT')
  await a.read('SNAPSHOT')
  a.send({ type: 'INTENT', mediaId, sessionId, opId: crypto.randomUUID(), action: { type: 'SEEK', value: 70 } })
  await a.read('SNAPSHOT')
  expect(JSON.stringify(saved)).not.toContain(key!)
  expect(JSON.stringify(saved)).not.toContain(resumeKey)
  const restart = await start({ store, saved: [saved!] })
  const old = await connect(restart)
  old.send({ ...hello, type: 'RESUME', roomId, resumeKey })
  expect((await old.read('REJECT')).code).toBe('REJOIN')
  const fresh = await connect(restart)
  fresh.send({ ...hello, type: 'JOIN', roomId, key })
  const restored = await fresh.read('WELCOME')
  expect(restored.state).toMatchObject({ itemId: state.itemId, phase: 'paused', positionSec: 70 })
  expect(restored.state.sessionId).not.toBe(sessionId)
  expect(restored.state.mediaId).not.toBe(mediaId)
  expect(restored.state.queue!.items).toHaveLength(2)
})

async function connect(url: string, source = origin) {
  const socket = new WebSocket(url.replace('http:', 'ws:') + 'ws', { origin: source })
  cleanup.push(() => socket.terminate())
  const queue: ServerMessage[] = []
  socket.on('message', raw => queue.push(serverMessage.parse(JSON.parse(raw.toString()))))
  await once(socket, 'open')
  async function read<T extends ServerMessage['type']>(type: T) {
    let result: ServerMessage
    do {
      while (!queue.length) await once(socket, 'message')
      result = queue.shift()!
    } while (type !== 'MEMBERS' && result.type === 'MEMBERS')
    expect(result.type).toBe(type)
    return result as Extract<ServerMessage, { type: T }>
  }
  return { socket, read, queue, send: (message: unknown) => socket.send(JSON.stringify(message)) }
}

it('serves discovery and enforces origin for both HTTP and upgrades', async () => {
  const base = await start()
  expect((await fetch(base + 'healthz')).status).toBe(200)
  const result = await fetch(base + 'api/info', { headers: { origin } })
  expect(result.headers.get('access-control-allow-origin')).toBe(origin)
  expect(await result.json()).toEqual(info)
  expect((await fetch(base + 'api/info', { headers: { origin: 'https://other.test' } })).status).toBe(403)
  await expect(connect(base, 'https://other.test')).rejects.toThrow(/403/)
})

it('isolates services and rejects bad versions, invalid invitations and full rooms', async () => {
  const base = await start()
  const a = await connect(base)
  a.send(create)
  const { roomId, inviteKey: key } = await a.read('WELCOME')
  const join = { ...hello, type: 'JOIN', roomId, key }
  for (const [server, request, code] of [
    [await start(), join, 'EXPIRED'], [base, { ...join, version: 1 }, 'VERSION'],
    [base, { ...join, key: 'a'.repeat(64) }, 'DENIED'], [base, null, 'INVALID'],
  ] as const) {
    const peer = await connect(server)
    peer.send(request)
    expect((await peer.read('REJECT')).code).toBe(code)
  }
  const b = await connect(base)
  b.send(join)
  const guest = await b.read('WELCOME')
  expect(guest.host).toBe(false)
  expect(guest.inviteKey).toBeUndefined()
  for (let count = 3; count <= 5; count++) {
    const member = await connect(base)
    member.send(join)
    expect((await member.read('WELCOME')).count).toBe(count)
  }
  const c = await connect(base)
  c.send(join)
  expect((await c.read('REJECT')).code).toBe('FULL')
  const replacement = await connect(base)
  replacement.send({ ...hello, type: 'RESUME', roomId, resumeKey: guest.resumeKey })
  const resumed = await replacement.read('WELCOME')
  expect(resumed.memberId).toBe(guest.memberId)
  expect(resumed.resumeKey).not.toBe(guest.resumeKey)
  expect(resumed.count).toBe(5)
  const replay = await connect(base)
  replay.send({ ...hello, type: 'RESUME', roomId, resumeKey: guest.resumeKey })
  expect((await replay.read('REJECT')).code).toBe('DENIED')
  expect((await b.read('REJECT')).code).toBe('REPLACED')
})

it('keeps invite and resume credentials isolated even for identical room IDs', async () => {
  const first = await start()
  const second = await start()
  const a = await connect(first)
  const b = await connect(second)
  a.send(create)
  const { roomId, inviteKey, resumeKey } = await a.read('WELCOME')
  const ids = vi.spyOn(crypto, 'randomUUID').mockReturnValueOnce(roomId as ReturnType<Crypto['randomUUID']>)
  try {
    b.send(create)
    expect((await b.read('WELCOME')).roomId).toBe(roomId)
  } finally {
    ids.mockRestore()
  }
  for (const request of [{ type: 'JOIN', key: inviteKey }, { type: 'RESUME', resumeKey }]) {
    const stranger = await connect(second)
    stranger.send({ ...hello, ...request, roomId })
    expect((await stranger.read('REJECT')).code).toBe('DENIED')
  }
})

it('isolates concurrent rooms on the same service', async () => {
  const base = await start()
  const a = await connect(base)
  const other = await connect(base)
  a.send(create)
  other.send({ ...create, url: 'https://video.test/other.mp4' })
  const first = await a.read('WELCOME')
  const second = await other.read('WELCOME')
  const { sessionId, mediaId, round } = first.state
  a.send({ type: 'READY', sessionId, mediaId, round, duration: 480 })
  await a.read('SNAPSHOT')
  a.send({ type: 'INTENT', sessionId, mediaId, opId: crypto.randomUUID(), action: { type: 'SEEK', value: 200 } })
  await a.read('SNAPSHOT')
  expect((await a.read('MEMBERS')).roster.members.map(m => m.id)).toEqual([first.memberId])
  const guest = await connect(base)
  guest.send({ ...hello, type: 'JOIN', roomId: second.roomId, key: second.inviteKey })
  const joined = await guest.read('WELCOME')
  expect(joined.state).toEqual(second.state)
  expect(joined.roster.members.map(m => m.id)).toEqual([second.memberId, joined.memberId])
  expect((await other.read('MEMBERS')).count).toBe(2)
  expect(a.queue).toHaveLength(0)
})

it('orders intents, deduplicates retries, checks readiness, role and media identity', async () => {
  const base = await start()
  const a = await connect(base)
  a.send(create)
  const { roomId, inviteKey: key, state } = await a.read('WELCOME')
  const { sessionId, mediaId, round } = state
  const ready = { type: 'READY', sessionId, mediaId, round, duration: 480 }
  a.send(ready)
  expect((await a.read('SNAPSHOT')).state.phase).toBe('playing')
  const b = await connect(base)
  b.send({ ...hello, type: 'JOIN', roomId, key })
  await b.read('WELCOME')
  await a.read('MEMBERS')
  const pause = { type: 'INTENT', sessionId, mediaId, opId: crypto.randomUUID(), action: { type: 'PAUSE' } }
  b.send(pause)
  expect((await b.read('REJECT')).code).toBe('NOT_READY')
  b.send(ready)
  const change = { type: 'CHANGE', sessionId, mediaId, opId: crypto.randomUUID(), url: create.url }
  b.send(change)
  expect((await b.read('REJECT')).code).toBe('FORBIDDEN')
  b.send(pause)
  const paused = (await a.read('SNAPSHOT')).state
  expect(paused.phase).toBe('paused')
  await b.read('SNAPSHOT')
  b.send(pause)
  b.send({ ...pause, opId: crypto.randomUUID(), action: { type: 'SEEK', value: 120 } })
  expect((await a.read('SNAPSHOT')).state).toMatchObject({
    phase: 'paused', positionSec: 120, revision: paused.revision + 1,
  })
  await b.read('SNAPSHOT')
  a.send(change)
  expect((await b.read('SNAPSHOT')).state.mediaId).not.toBe(mediaId)
  b.send({ ...pause, opId: crypto.randomUUID() })
  expect((await b.read('REJECT')).code).toBe('STALE')
  a.send({ type: 'LEAVE' })
  await expect.poll(() => b.queue.find(m => m.type === 'MEMBERS' && m.count === 1 && m.inviteKey)).toBeTruthy()
})

it('limits frame size and floods', async () => {
  const base = await start()
  const a = await connect(base)
  a.send('x'.repeat(20000))
  expect((await once(a.socket, 'close'))[0]).toBe(1009)
  const b = await connect(base)
  b.send(create)
  const { state } = await b.read('WELCOME')
  for (let sequence = 1; sequence <= 100; sequence++) {
    b.send({ type: 'PING', sequence, sessionId: state.sessionId })
  }
  expect((await once(b.socket, 'close'))[0]).toBe(1008)
})

it('does not grant control to an early guest with a mismatched duration', async () => {
  const base = await start()
  const a = await connect(base)
  a.send(create)
  const { roomId, inviteKey: key, state } = await a.read('WELCOME')
  const b = await connect(base)
  b.send({ ...hello, type: 'JOIN', roomId, key })
  await b.read('WELCOME')
  await a.read('MEMBERS')
  const { sessionId, mediaId, round } = state
  const ready = { type: 'READY', sessionId, mediaId, round, duration: 480 }
  b.send({ ...ready, duration: 120 })
  b.send({ type: 'PING', sessionId, sequence: 1 })
  await b.read('PONG')
  a.send(ready)
  await b.read('SNAPSHOT')
  expect((await b.read('REJECT')).code).toBe('NOT_READY')
  b.send({ type: 'INTENT', sessionId, mediaId, opId: crypto.randomUUID(), action: { type: 'PAUSE' } })
  expect((await b.read('REJECT')).code).toBe('NOT_READY')
})

it('orders five concurrent chat bursts without losing pause and seek or changing playback revisions', async () => {
  const server = await start()
  const open = (hello: Hello) => {
    const client = new Session({ server, hello, open: url => new WebSocket(url, { origin }) as unknown as globalThis.WebSocket })
    cleanup.push(() => client.leave())
    return client
  }
  const options = { client: 'extension', version: 2, capabilities: ['play', 'seek'] } satisfies Omit<Hello, 'type'>
  const host = open({ ...options, type: 'CREATE', url: create.url })
  await expect.poll(() => host.getView().welcome?.host).toBe(true)
  const { roomId, inviteKey, state } = host.getView().welcome!
  const group = [host, ...Array.from({ length: 4 }, () => open({ ...options, type: 'JOIN', roomId, key: inviteKey! }))]
  await expect.poll(() => group.every(c => c.getView().count === 5)).toBe(true)
  for (const client of group) client.ready(state.mediaId, 480)
  await expect.poll(() => host.getView().welcome!.roster.members.every(m => m.status === 'ready')).toBe(true)
  const before = host.getView().state!.revision
  for (const client of group) client.post('画面', true)
  await expect.poll(() => group.every(c => c.getView().history.cursor === 10)).toBe(true)
  for (let i = 0; i < 4; i++) {
    for (const client of group) client.post(`消息 ${i}`, false)
    if (i === 0) host.control({ type: 'PAUSE' })
    if (i === 2) host.control({ type: 'SEEK', value: 42 })
  }
  await expect.poll(() => group.every(c => c.getView().history.cursor === 30 &&
    c.getView().state?.positionSec === 42)).toBe(true)
  for (const client of group) {
    expect(client.getView().state).toMatchObject({ phase: 'paused', revision: before + 2 })
    expect(client.getView().history).toEqual(host.getView().history)
  }
})

it('commits before delivering chat, then fills just the gap on a shared client reconnect', async () => {
  const save = vi.fn<Store['save']>().mockResolvedValue(undefined)
  const remove = vi.fn<Store['remove']>().mockResolvedValue(undefined)
  const server = await start({ store: { save, remove, healthy: async () => true } })
  const host = await connect(server)
  host.send({ ...create, after: 0 })
  const { roomId, inviteKey, state } = await host.read('WELCOME')
  const cursors: number[] = []
  const client = new Session({ server, hello: {
    type: 'JOIN', roomId, key: inviteKey!, client: 'extension', capabilities: ['play'], version: 2,
  }, open: url => {
    const ws = new WebSocket(url, { origin })
    ws.on('message', data => {
      const message = serverMessage.parse(JSON.parse(data.toString()))
      if (message.type === 'WELCOME') cursors.push(message.history!.entries.length)
    })
    return ws as unknown as globalThis.WebSocket
  } })
  cleanup.push(() => client.leave())
  await expect.poll(() => client.getView().history.cursor).toBe(2)
  await host.read('MESSAGE')
  const post = { type: 'CHAT', opId: crypto.randomUUID(), text: '先保存', sessionId: state.sessionId }
  save.mockRejectedValueOnce(new Error('failed write'))
  host.send(post)
  expect((await host.read('REJECT')).code).toBe('STORAGE')
  host.send(post)
  expect((await host.read('MESSAGE')).history.cursor).toBe(3)
  await expect.poll(() => client.getView().history.cursor).toBe(3)
  client.offline()
  expect(client.post('离线不重放', false)).toBe(false)
  host.send({ ...post, opId: crypto.randomUUID(), text: '掉线期间' })
  await host.read('MESSAGE')
  await expect.poll(() => client.getView().history.cursor, { timeout: 4000 }).toBe(4)
  expect(cursors).toEqual([2, 1])
  expect(client.getView().history.entries.slice(2).map(m => m.text)).toEqual(['先保存', '掉线期间'])
  host.send({ type: 'MANAGE', opId: crypto.randomUUID(), sessionId: state.sessionId, action: { type: 'CLOSE' } })
  expect((await host.read('REJECT')).code).toBe('CLOSED')
  expect(remove).toHaveBeenCalledWith(roomId)
})

it('runs the shared client without a DOM, follows snapshots and detects service loss', async () => {
  const server = await start()
  let socket: WebSocket
  const client = new Session({ server, hello: {
    type: 'CREATE', client: 'extension', capabilities: ['play', 'seek'], version: 2, url: create.url,
  }, open: url => {
    socket = new WebSocket(url, { origin })
    return socket as unknown as globalThis.WebSocket
  } })
  cleanup.push(() => client.leave())
  const view = client.getView
  await expect.poll(() => view().welcome?.host).toBe(true)
  const mediaId = view().state!.mediaId
  client.ready(mediaId, 480)
  await expect.poll(() => view().state?.phase).toBe('playing')
  client.control({ type: 'PAUSE' })
  await expect.poll(() => view().state?.phase).toBe('paused')
  client.control({ type: 'SEEK', value: 120 })
  await expect.poll(() => client.position(view().state!)).toBe(120)
  const before = view().welcome!
  socket!.terminate()
  await expect.poll(() => view().reconnecting).toBe(true)
  client.control({ type: 'PLAY' })
  await expect.poll(() => view().welcome?.resumeKey, { timeout: 4000 }).not.toBe(before.resumeKey)
  expect(view().welcome?.memberId).toBe(before.memberId)
  expect(view().state?.phase).toBe('paused')
  expect(view().reconnecting).toBe(false)
})
