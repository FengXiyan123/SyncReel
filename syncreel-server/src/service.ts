import { createServer } from 'node:http'
import { WebSocket, WebSocketServer } from 'ws'
import { clientMessage, info, version, type ServerMessage } from '@syncreel/shared/protocol'
import type { Peer } from './room.ts'
import { Channel } from './channel.ts'
import type { Checkpoint, Store } from './store.ts'

type Options = { origins: string[]; basePath: string; now?: () => number; store?: Store; saved?: Checkpoint[] }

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

export function createService({ origins, basePath, now = () => performance.now(), store, saved }: Options) {
  if (!/^\/(?:[\w-]+\/)*$/.test(basePath)) throw new Error('BASE_PATH 应为 / 或 /rooms/ 等路径')
  const rooms = new Map<string, Channel>()
  function register(url: string, data?: Checkpoint) {
    const channel = new Channel(url, now, () => rooms.delete(channel.id), store, data)
    rooms.set(channel.id, channel)
    return channel
  }
  for (const data of saved ?? []) register('', data)
  const outboxes = new Set<ReturnType<typeof createOutbox>>()
  const sockets = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024, perMessageDeflate: false })
  const server = createServer((request, response) => {
    const origin = request.headers.origin
    if (origin && !origins.includes(origin)) return response.writeHead(403).end()
    if (origin) response.setHeader('Access-Control-Allow-Origin', origin)
    response.setHeader('Vary', 'Origin')
    response.setHeader('Cache-Control', 'no-store')
    if (request.method !== 'GET') return response.writeHead(405).end()
    if (request.url === basePath + 'healthz') {
      if (!store) return response.end('ok')
      void store.healthy().then(ok => response.writeHead(ok ? 200 : 503).end(ok ? 'ok' : 'unavailable'))
      return
    }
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
    let room: Channel | undefined
    let deadline = now() + 10_000
    let windowStart = now()
    let count = 0
    const timeout = setInterval(() => {
      if (now() >= deadline) socket.terminate()
    }, 5000)
    const outbox = createOutbox(socket)
    outboxes.add(outbox)
    function emit(send: () => void) {
      if (room) room.emit(send)
      else send()
    }
    const peer: Peer = {
      send: message => emit(() => outbox.send(message)),
      reject(code, fatal = false) {
        emit(() => {
          outbox.send({ type: 'REJECT', code, fatal })
          if (fatal) socket.close(1008, code)
        })
      },
    }
    socket.on('error', () => socket.terminate())
    socket.on('close', () => {
      clearInterval(timeout)
      outboxes.delete(outbox)
      room?.run((draft, time) => draft.leave(peer, false, time), undefined, false, true)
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
          room = register(message.url ?? '')
        } else {
          room = rooms.get(message.roomId)
          if (!room) return peer.reject('EXPIRED', true)
        }
        return room.run((draft, at) => draft.enter(peer, message, at), peer, true)
      }
      if (!room) return peer.reject('INVALID', true)
      if (message.type === 'LEAVE') {
        room.run((draft, at) => draft.leave(peer, true, at, message.successor), undefined, false, true)
        socket.close(1000)
        return
      }
      room.run((draft, at) => draft.handle(peer, message, at), peer)
    })
  }
  const ticker = setInterval(() => {
    for (const room of rooms.values()) room.tick()
    for (const outbox of outboxes) outbox.flush()
  }, 500)
  server.on('close', () => {
    clearInterval(ticker)
    sockets.close()
  })
  return server
}
