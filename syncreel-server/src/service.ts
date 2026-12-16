import { createServer } from 'node:http'
import { WebSocket, WebSocketServer } from 'ws'
import { clientMessage, info, version, type ServerMessage } from '@syncreel/shared/protocol'
import { Room, type Peer } from './room.ts'

type Options = { origins: string[]; basePath: string; now?: () => number }

type Wire = { bufferedAmount: number; readyState: number; send: (data: string) => void; terminate: () => void }

// Snapshots are self-contained, so no incremental updates need replaying after a stall.
export function createOutbox(socket: Wire) {
  let pending: Extract<ServerMessage, { type: 'SNAPSHOT' }> | undefined
  function send(message: ServerMessage) {
    if (socket.readyState !== WebSocket.OPEN) return
    if (socket.bufferedAmount > 256 * 1024) return socket.terminate()
    if (message.type === 'SNAPSHOT') {
      if (socket.bufferedAmount >= 64 * 1024) {
        pending = message
        return
      }
      pending = undefined
    }
    socket.send(JSON.stringify(message))
  }
  return { send, flush() { if (pending) send(pending) } }
}

export function createService({ origins, basePath, now = () => performance.now() }: Options) {
  if (!/^\/(?:[\w-]+\/)*$/.test(basePath)) throw new Error('BASE_PATH 应为 / 或 /rooms/ 等路径')
  const rooms = new Map<string, Room>()
  const outboxes = new Set<ReturnType<typeof createOutbox>>()
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024, perMessageDeflate: false })
  const server = createServer((request, response) => {
    const origin = request.headers.origin
    if (origin && !origins.includes(origin)) return response.writeHead(403).end()
    if (origin) response.setHeader('Access-Control-Allow-Origin', origin)
    response.setHeader('Vary', 'Origin')
    response.setHeader('Cache-Control', 'no-store')
    if (request.method !== 'GET') return response.writeHead(405).end()
    if (request.url === basePath + 'healthz') return response.end('ok')
    if (request.url !== basePath + 'api/info') return response.writeHead(404).end()
    response.setHeader('Content-Type', 'application/json')
    response.end(JSON.stringify(info))
  })
  server.on('upgrade', (request, socket, head) => {
    if (request.url !== basePath + info.ws || !origins.includes(request.headers.origin ?? '')) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n')
      return
    }
    if (sockets.clients.size >= 256) return socket.destroy()
    sockets.handleUpgrade(request, socket, head, attach)
  })

  function attach(socket: WebSocket) {
    let room: Room | undefined
    let deadline = now() + 10_000
    let windowStart = now()
    let count = 0
    const timeout = setInterval(() => {
      if (now() >= deadline) socket.terminate()
    }, 5000)
    const outbox = createOutbox(socket)
    outboxes.add(outbox)
    const peer: Peer = {
      send: outbox.send,
      reject(code, fatal = false) {
        peer.send({ type: 'REJECT', code, fatal })
        if (fatal) socket.close(1008, code)
      },
    }
    socket.on('error', () => socket.terminate())
    socket.on('close', () => {
      clearInterval(timeout)
      outboxes.delete(outbox)
      room?.leave(peer, false, now())
    })
    socket.on('message', (raw, binary) => {
      if (socket.readyState !== WebSocket.OPEN) return
      const time = now()
      if (time - windowStart >= 1000) {
        windowStart = time
        count = 0
      }
      if (++count > 40) return peer.reject('LIMIT', true)
      if (binary) return peer.reject('INVALID', true)
      let parsed: unknown
      try { parsed = JSON.parse(raw.toString()) } catch { return peer.reject('INVALID', true) }
      const result = clientMessage.safeParse(parsed)
      if (!result.success) return peer.reject('INVALID', true)
      const message = result.data
      deadline = time + 35_000
      if ('version' in message) {
        if (room) return peer.reject('INVALID', true)
        if (message.version !== version || (message.client === 'web' && !message.capabilities.includes('rate'))) {
          return peer.reject('VERSION', true)
        }
        if (message.type === 'CREATE') {
          if (rooms.size >= 100) return peer.reject('LIMIT', true)
          const created = new Room(message.url, time, () => rooms.delete(created.id))
          rooms.set(created.id, created)
          room = created
        } else {
          room = rooms.get(message.roomId)
          if (!room) return peer.reject('EXPIRED', true)
        }
        return room.enter(peer, message, time)
      }
      if (!room) return peer.reject('INVALID', true)
      if (message.type === 'LEAVE') {
        room.leave(peer, true, time, message.successor)
        socket.close(1000)
        return
      }
      room.handle(peer, message, time)
    })
  }
  const ticker = setInterval(() => {
    for (const room of rooms.values()) room.tick(now())
    for (const outbox of outboxes) outbox.flush()
  }, 500)
  server.on('close', () => {
    clearInterval(ticker)
    sockets.close()
  })
  return server
}
