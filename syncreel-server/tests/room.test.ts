import { expect, it, vi } from 'vitest'
import type { ClientMessage, Hello, Management, QueueAction, ServerMessage } from '@syncreel/shared/protocol'
import { Room, type Peer } from '../src/room.ts'

const url = 'https://video.test/test.mp4'
const hello = { version: 2, client: 'web', capabilities: ['play', 'seek', 'rate'], after: 0 } satisfies Omit<Hello, 'type'>

function peer() {
  const frames: ServerMessage[] = []
  const socket: Peer = {
    send: message => frames.push(message),
    reject: (code, fatal = false) => frames.push({ type: 'REJECT', code, fatal }),
  }
  function last<T extends ServerMessage['type']>(type: T) {
    const frame = frames.findLast(m => m.type === type)
    if (!frame) throw new Error(`Missing ${type}`)
    return frame as Extract<ServerMessage, { type: T }>
  }
  return { socket, frames, last }
}

function setup() {
  const dispose = vi.fn()
  const room = new Room(url, 0, dispose)
  const a = peer()
  room.enter(a.socket, { ...hello, type: 'CREATE', url, name: '甲' }, 0)
  const { roomId, inviteKey, state } = a.last('WELCOME')
  const { sessionId, mediaId, round } = state
  const send = (p: ReturnType<typeof peer>, message: Exclude<ClientMessage, Hello | {type:'LEAVE'}>, now: number) =>
    room.handle(p.socket, message, now)
  const manage = (p: ReturnType<typeof peer>, action: Management, now = 10) =>
    send(p, { type: 'MANAGE', sessionId, opId: crypto.randomUUID(), action }, now)
  const report = { sessionId, mediaId, round }
  const ready = { ...report, type: 'READY', duration: 480 } as const
  const join = { ...hello, type: 'JOIN', roomId, key: inviteKey! } as const
  const b = peer()
  send(a, ready, 1)
  room.enter(b.socket, { ...join, name: '乙' }, 2)
  send(b, ready, 3)
  return { room, dispose, a, b, send, manage, join, report, ready }
}

it('allows blocked players to chat; checks mute, time, media, round, and per-seat rate independently of control', () => {
  const { a, b, manage, send, report, ready } = setup()
  const { memberId } = b.last('WELCOME')
  const state = a.last('SNAPSHOT').state
  const post = { type: 'CHAT', sessionId: state.sessionId, text: '在吗', opId: crypto.randomUUID() } as const
  const cue = { ...report, type: 'DANMAKU', itemId: state.itemId!, positionSec: 0, text: '开场', opId: crypto.randomUUID() } as const
  manage(a, { type: 'POLICY', hostOnly: true })
  send(b, { ...report, type: 'BLOCKED' }, 11)
  send(b, post, 12)
  const entry = a.last('MESSAGE').history
  expect(entry.entries).toMatchObject([{ kind: 'chat', name: '乙', memberId, text: '在吗' }])
  send(b, post, 13)
  expect(a.last('MESSAGE').history.cursor).toBe(entry.cursor)
  send(b, cue, 14)
  expect(b.last('REJECT').code).toBe('NOT_READY')
  send(b, ready, 15)
  for (const invalid of [{ mediaId: crypto.randomUUID() }, { round: 2 }, { itemId: crypto.randomUUID() },
    { positionSec: 20 }, { positionSec: 481 }]) {
    send(b, { ...cue, ...invalid }, 16)
    expect(b.frames.at(-1)).toMatchObject({ code: 'STALE' })
  }
  manage(b, { type: 'MUTE', memberId: a.last('WELCOME').memberId, muted: true })
  expect(b.last('REJECT').code).toBe('FORBIDDEN')
  manage(a, { type: 'MUTE', memberId, muted: true })
  for (const message of [cue, { ...post, opId: crypto.randomUUID() }]) {
    send(b, message, 17)
    expect(b.frames.at(-1)).toMatchObject({ code: 'MUTED' })
  }
  manage(a, { type: 'MUTE', memberId, muted: false })
  send(b, cue, 18)
  expect(a.last('MESSAGE').history.entries).toMatchObject([{ kind: 'danmaku', itemId: state.itemId }])
  for (let i = 0; i < 4; i++) send(b, { ...post, opId: crypto.randomUUID() }, 19)
  expect(b.last('REJECT').code).toBe('SLOW_DOWN')
  expect(a.last('SNAPSHOT').state.revision).toBe(state.revision)
  send(a, { type: 'INTENT', sessionId: state.sessionId, mediaId: state.mediaId,
    action: { type: 'PAUSE' }, opId: crypto.randomUUID() }, 20)
  expect(b.last('SNAPSHOT').state.phase).toBe('paused')
  send(b, { ...post, opId: crypto.randomUUID() }, 5020)
  expect(b.frames.at(-1)?.type).toBe('MESSAGE')
})

it('bounds retained history, persists the cursor, and prunes expired text on idle ticks', () => {
  const { room, a, b, report, send, join } = setup()
  for (let i = 0; i < 105; i++) send(b, { type: 'CHAT', sessionId: report.sessionId,
    opId: crypto.randomUUID(), text: `消息${i}` }, 1000 * (i + 1))
  const saved = room.checkpoint(105000)
  expect(saved.history?.entries).toHaveLength(100)
  expect(saved.history?.entries[0].text).toBe('消息5')
  const restored = new Room('', 0, () => {}, saved)
  const fresh = peer()
  restored.enter(fresh.socket, join, 1)
  expect(fresh.last('WELCOME').history?.entries.at(-2)).toMatchObject({ text: '消息104' })
  const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 86_400_001)
  try {
    room.tick(106000)
    expect(room.checkpoint(106000).history?.entries).toHaveLength(0)
    expect(a.last('MESSAGE').history.first).toBe(saved.history!.cursor + 1)
  } finally { clock.mockRestore() }
})

it('serializes conflicting edits by ID, requires confirmation and keeps duplicate URLs distinct', () => {
  const { a, b, report, send } = setup()
  const edit = (p: typeof a, queueRevision: number, action: QueueAction) => send(p, {
    type: 'QUEUE_OP', mediaId: report.mediaId, sessionId: report.sessionId,
    opId: crypto.randomUUID(), action, queueRevision,
  }, 10)
  edit(b, 0, { type: 'ADD', url })
  const [first, second] = a.last('SNAPSHOT').state.queue!.items
  expect(first.itemId).not.toBe(second.itemId)
  edit(b, 1, { type: 'REMOVE', itemId: first.itemId, confirmCurrent: true })
  expect(b.last('REJECT').code).toBe('FORBIDDEN')
  edit(a, 1, { type: 'MOVE', itemId: second.itemId, targetId: first.itemId })
  edit(b, 1, { type: 'REMOVE', itemId: second.itemId })
  expect(b.last('REJECT').code).toBe('CONFLICT')
  expect(b.last('SNAPSHOT').state.queue!.items).toEqual([second, first])
  edit(b, 2, { type: 'REMOVE', itemId: second.itemId })
  edit(a, 3, { type: 'REMOVE', itemId: first.itemId })
  expect(a.last('REJECT').code).toBe('FORBIDDEN')
  edit(a, 3, { type: 'REMOVE', itemId: first.itemId, confirmCurrent: true })
  expect(b.last('SNAPSHOT').state).toMatchObject({ phase: 'empty', itemId: null, queue: { items: [] } })
})

it('advances once for five simultaneous ends, rejects stale playback and stops at the last item', () => {
  const { room, a, b, join, report, send, ready } = setup()
  const group = [a, b, peer(), peer(), peer()]
  for (const p of group.slice(2)) {
    room.enter(p.socket, join, 4)
    send(p, ready, 5)
  }
  const operation = { type: 'QUEUE_OP', sessionId: report.sessionId, mediaId: report.mediaId } as const
  send(a, { ...operation, opId: crypto.randomUUID(), queueRevision: 0, action: { type: 'ADD', url } }, 10)
  send(a, { ...operation, opId: crypto.randomUUID(), queueRevision: 1, action: { type: 'AUTOPLAY', enabled: true } }, 20)
  send(b, { type: 'ENDED', ...report }, 30)
  expect(a.last('SNAPSHOT').state.mediaId).toBe(report.mediaId)
  for (const p of group) send(p, { type: 'ENDED', ...report }, 480001)
  const next = a.last('SNAPSHOT').state
  expect(next).toMatchObject({ intent: 'play', phase: 'loading', queue: { queueRevision: 3 } })
  expect(next.itemId).toBe(next.queue!.items[1].itemId)
  send(b, { ...operation, type: 'INTENT', action: { type: 'PAUSE' }, opId: crypto.randomUUID() }, 480002)
  expect(b.last('REJECT').code).toBe('STALE')
  send(a, { ...ready, mediaId: next.mediaId, round: next.round }, 480003)
  room.tick(960004)
  expect(a.last('SNAPSHOT').state.phase).toBe('ended')
})

it('intersects effective controls and excludes a blocked player', () => {
  const { a, b, send, ready } = setup()
  const change = (p: typeof a) => send(p, { type: 'INTENT', opId: crypto.randomUUID(),
    sessionId: ready.sessionId, mediaId: ready.mediaId, action: { type: 'RATE', value: 2 } }, 10)
  change(a)
  send(b, { ...ready, controls: { seek: false, rates: [1] } }, 10)
  expect(a.last('MEMBERS').roster.controls).toEqual({ seek: false, rates: [1] })
  expect(a.last('SNAPSHOT').state.rate).toBe(1)
  change(a)
  expect(a.last('REJECT').code).toBe('FORBIDDEN')
  send(b, { type: 'BLOCKED', mediaId: ready.mediaId, sessionId: ready.sessionId, round: ready.round }, 10)
  change(a)
  expect(a.last('SNAPSHOT').state.rate).toBe(2)
  change(b)
  expect(b.last('REJECT').code).toBe('NOT_READY')
})

it('guards playback and administration independently and revokes old access on removal', () => {
  const { room, a, b, send, manage, join, report } = setup()
  const guest = b.last('WELCOME')
  const policy = { type: 'POLICY', hostOnly: true, strict: false } as const
  manage(b, policy)
  expect(b.last('REJECT').code).toBe('FORBIDDEN')
  manage(a, policy)
  manage(b, { type: 'RENAME', name: '小林' })
  expect(a.last('MEMBERS').roster.members[1].name).toBe('小林')
  send(b, { type: 'INTENT', opId: crypto.randomUUID(), sessionId: report.sessionId,
    mediaId: report.mediaId, action: { type: 'PAUSE' } }, 11)
  expect(b.frames.filter(m => m.type === 'REJECT')).toHaveLength(2)
  manage(a, { type: 'KICK', memberId: guest.memberId }, 12)
  expect(b.last('REJECT').code).toBe('REMOVED')
  const removed = peer()
  room.enter(removed.socket, join, 13)
  expect(removed.last('REJECT').code).toBe('DENIED')
  room.enter(removed.socket, { ...hello, type: 'RESUME', roomId: join.roomId, resumeKey: guest.resumeKey }, 14)
  expect(removed.frames.filter(m => m.type === 'REJECT')).toHaveLength(2)
})

it('independent policy updates do not overwrite a choice still in flight', () => {
  const { a, b, manage } = setup()
  manage(a, { type: 'POLICY', hostOnly: true })
  manage(a, { type: 'POLICY', strict: true })
  expect(b.last('MEMBERS').roster).toMatchObject({ hostOnly: true, strict: true })
})

it('holds a disconnected guest seat for the full grace period without blocking a free room', () => {
  const { room, a, b, join, ready, send } = setup()
  const guest = b.last('WELCOME')
  room.leave(b.socket, false, 100)
  room.tick(60099)
  expect(a.last('MEMBERS').roster.members[1].status).toBe('offline')
  room.tick(60100)
  expect(a.last('MEMBERS').roster.members).toHaveLength(1)
  const late = peer()
  room.enter(late.socket, { ...hello, type: 'RESUME', roomId: join.roomId, resumeKey: guest.resumeKey }, 60101)
  expect(late.last('REJECT').code).toBe('DENIED')
  const fresh = peer()
  room.enter(fresh.socket, join, 60102)
  send(fresh, ready, 60103)
  expect(fresh.last('WELCOME').state.phase).toBe('playing')
})

it('reserves the host for 60 seconds then elects only the earliest online member', () => {
  const { room, a, b, join, manage, dispose } = setup()
  const c = peer()
  room.enter(c.socket, join, 5)
  room.leave(a.socket, false, 10)
  room.tick(60009)
  expect(b.last('MEMBERS').roster.members[0]).toMatchObject({ host: true, status: 'offline' })
  room.tick(60010)
  const roster = c.last('MEMBERS').roster
  expect(roster.members.filter(m => m.host).map(m => m.name)).toEqual(['乙'])
  expect(c.last('MEMBERS').inviteKey).toBeUndefined()
  manage(b, { type: 'TRANSFER', memberId: c.last('WELCOME').memberId }, 61000)
  expect(b.last('MEMBERS').inviteKey).toBeUndefined()
  manage(c, { type: 'REVOKE' }, 62000)
  expect(c.last('MEMBERS').inviteKey).not.toBe(join.key)
  manage(c, { type: 'CLOSE' }, 63000)
  expect(b.last('REJECT').code).toBe('CLOSED')
  expect(dispose).toHaveBeenCalledOnce()
})

it('hands off on explicit exit and reaps empty rooms after 30 minutes', () => {
  const { room, a, b, dispose, join } = setup()
  const c = peer()
  room.enter(c.socket, join, 5)
  room.leave(a.socket, true, 10, c.last('WELCOME').memberId)
  expect(c.last('MEMBERS').inviteKey).toBeTruthy()
  room.leave(c.socket, true, 15)
  room.leave(b.socket, true, 20)
  room.tick(1800019)
  expect(dispose).not.toHaveBeenCalled()
  room.tick(1800020)
  expect(dispose).toHaveBeenCalledOnce()
})

it('ignores brief stalls, freezes strict playback and never undoes an explicit pause', () => {
  const { room, a, b, send, manage, report, ready } = setup()
  const buffering = { type: 'BUFFERING', ...report } as const
  send(b, buffering, 10)
  room.tick(3000)
  expect(a.last('SNAPSHOT').state.phase).toBe('playing')
  send(b, ready, 3100)
  manage(a, { type: 'POLICY', hostOnly: false, strict: true }, 3200)
  send(b, buffering, 3300)
  room.tick(4000)
  expect(a.last('SNAPSHOT').state.phase).toBe('playing')
  room.tick(5500)
  const wait = a.last('SNAPSHOT').state
  expect(wait.phase).toBe('waiting')
  send(a, { type: 'INTENT', opId: crypto.randomUUID(), mediaId: wait.mediaId,
    sessionId: wait.sessionId, action: { type: 'PAUSE' } }, 7000)
  send(b, ready, 8000)
  expect(a.last('SNAPSHOT').state).toMatchObject({ phase: 'paused', positionSec: wait.positionSec })
})

it('offers the host a bounded wait or a one-stall skip, ignoring stale reports', () => {
  const { room, a, b, send, manage, report, ready } = setup()
  manage(a, { type: 'POLICY', hostOnly: false, strict: true })
  send(b, { type: 'BUFFERING', ...report }, 100)
  room.tick(2200)
  room.tick(32200)
  expect(a.last('MEMBERS').roster.waitExpired).toBe(true)
  manage(a, { type: 'WAIT_MORE' }, 32300)
  expect(a.last('MEMBERS').roster.waitExpired).toBe(false)
  room.tick(63000)
  manage(a, { type: 'SKIP_WAIT' }, 63100)
  room.tick(66000)
  expect(a.last('SNAPSHOT').state.phase).toBe('playing')
  send(b, ready, 66100)
  send(b, { type: 'BUFFERING', ...report, round: 99 }, 66200)
  expect(b.last('REJECT').code).toBe('STALE')
  send(b, { type: 'BUFFERING', ...report }, 66300)
  room.tick(69000)
  expect(a.last('SNAPSHOT').state.phase).toBe('waiting')
  room.leave(b.socket, false, 69100)
  expect(a.last('SNAPSHOT').state.phase).toBe('playing')
})
