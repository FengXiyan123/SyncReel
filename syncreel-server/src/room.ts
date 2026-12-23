import { createHash, randomBytes } from 'node:crypto'
import {
  info, version, type ClientMessage, type ErrorCode, type Hello, type Management,
  type Controls, type Roster, type ServerMessage, type Status,
} from '@syncreel/shared/protocol'
import { advance, loaded, positionAt, rates, selectMedia, setWaiting, type Snapshot } from '@syncreel/shared/timeline'
import { historyLifetime, historyLimit, since, type Entry, type History, type Post } from '@syncreel/shared/messages'
import { edit, selectItem } from './queue.ts'
import type { Checkpoint } from './store.ts'

export type Peer = {
  send: (message: ServerMessage) => void
  reject: (code: ErrorCode, fatal?: boolean) => void
}

type Member = {
  id: string
  name: string
  resumeKey: string
  peer?: Peer
  expires: number
  duration?: number
  controls?: Controls
  status: Status
  stallSince?: number
  capabilities: Hello['capabilities']
  client: Hello['client']
  seen: Set<string>
  subscribed: boolean
  muted: boolean
  sent: number[]
}

const secret = () => randomBytes(32).toString('hex')
const digest = (key: string) => createHash('sha256').update(key).digest('hex')
const seatTTL = 60_000
const emptyTTL = 30 * 60_000
const stallDelay = 1500
const waitLimit = 30_000

export class Room {
  readonly id: string
  private inviteKey = secret()
  private restoredDigest?: string
  // Map iteration preserves join order even when a seat reconnects.
  private members = new Map<string, Member>()
  private host?: Member
  private serial = 0
  private history: History = { cursor: 0, entries: [] }
  private hostOnly = false
  private strict = false
  private waitUntil = Infinity
  private waitExpired = false
  private emptyUntil = Infinity
  private state: Snapshot
  private dispose: () => void

  constructor(url: string, now: number, dispose: () => void, saved?: Checkpoint) {
    this.id = saved?.id ?? crypto.randomUUID()
    this.state = selectMedia(url, now)
    const { itemId } = this.state
    this.state.queue = { items: itemId ? [{ itemId, url }] : [], queueRevision: 0, autoplay: false }
    this.dispose = dispose
    if (saved) {
      if (saved.history) this.history = saved.history
      this.restoredDigest = saved.inviteDigest
      this.hostOnly = saved.hostOnly
      this.strict = saved.strict
      this.emptyUntil = now + Math.min(emptyTTL, saved.expiresAt - Date.now())
      this.state = selectItem(this.state, saved.queue, saved.itemId, now)
      if (saved.duration) this.state = { ...this.state, duration: saved.duration,
        positionSec: saved.positionSec, rate: saved.rate, phase: 'paused' }
    }
  }

  // Peer objects are stable handles. Copy mutable seat state; snapshots are immutable.
  fork(): Room {
    const draft: Room = Object.assign(Object.create(Room.prototype), this)
    draft.members = new Map([...this.members].map(([id, m]) => [id, { ...m, seen: new Set(m.seen) }]))
    draft.host = this.host && draft.members.get(this.host.id)
    return draft
  }

  checkpoint(now: number): Checkpoint {
    const { queue, itemId, duration, rate } = this.state
    return { id: this.id, inviteDigest: this.restoredDigest ?? digest(this.inviteKey),
      history: this.history,
      hostOnly: this.hostOnly, strict: this.strict, itemId, rate, duration,
      queue: { ...queue!, items: queue!.items.map(({ itemId, url }) => ({ itemId, url })) },
      positionSec: positionAt(this.state, now),
      expiresAt: Date.now() + Math.min(emptyTTL, this.emptyUntil - now) }
  }

  differsFrom(previous: Room) {
    return this.state !== previous.state || this.inviteKey !== previous.inviteKey ||
      this.hostOnly !== previous.hostOnly || this.strict !== previous.strict ||
      this.emptyUntil !== previous.emptyUntil || this.history !== previous.history
  }

  private controls(): Controls {
    const active = this.online().filter(m => m.status === 'ready' || m.status === 'buffering')
    return {
      seek: active.every(m => m.capabilities.includes('seek') && m.controls?.seek !== false),
      rates: rates.filter(rate => active.every(m => m.capabilities.includes('rate')
        ? !m.controls || m.controls.rates.includes(rate) : rate === 1)),
    }
  }

  private roster(): Roster {
    return {
      controls: this.controls(),
      hostOnly: this.hostOnly, strict: this.strict, waitExpired: this.waitExpired,
      members: Array.from(this.members.values(), m => ({
        id: m.id, name: m.name, status: m.status, host: m === this.host, muted: m.muted, client: m.client,
      })),
    }
  }

  private online() {
    return [...this.members.values()].filter(m => m.peer)
  }

  // Immutable history and rate windows keep a failed database draft isolated.
  private record(content: string | Post) {
    const seq = this.history.cursor + 1
    const item: Entry = { id: crypto.randomUUID(), seq, sentAt: Date.now(),
      ...typeof content === 'string' ? { kind: 'system' as const, text: content } : content }
    this.history = { cursor: seq, entries: [...this.history.entries, item].slice(-historyLimit) }
    this.broadcastMessages(seq - 1)
  }

  private broadcastMessages(after: number) {
    const history = since(this.history, after)
    for (const m of this.online()) {
      if (m.subscribed) m.peer?.send({ type: 'MESSAGE', sessionId: this.state.sessionId, history })
    }
  }

  private post(member: Member, message: Extract<ClientMessage, { type: 'CHAT' | 'DANMAKU' }>, now: number) {
    if (!member.subscribed) return member.peer?.reject('VERSION')
    if (member.muted) return member.peer?.reject('MUTED')
    const sent = member.sent.filter(at => now - at < 5000)
    if (sent.length >= 5) return member.peer?.reject('SLOW_DOWN')
    const author = { memberId: member.id, name: member.name, text: message.text }
    if (message.type === 'DANMAKU') {
      const state = this.state
      if (message.mediaId !== state.mediaId || message.itemId !== state.itemId || message.round !== state.round) {
        return member.peer?.reject('STALE')
      }
      if (!state.duration || member.status !== 'ready') return member.peer?.reject('NOT_READY')
      if (message.positionSec > state.duration || Math.abs(message.positionSec - positionAt(state, now)) > 3) {
        return member.peer?.reject('STALE')
      }
      this.record({ ...author, kind: 'danmaku', itemId: message.itemId, positionSec: message.positionSec })
    } else this.record({ ...author, kind: 'chat' })
    member.sent = [...sent, now]
    this.remember(member, message.opId)
  }

  private notify(except?: Peer) {
    const roster = this.roster()
    const online = this.online()
    for (const m of online) {
      if (m.peer !== except) m.peer?.send({
        type: 'MEMBERS', roster, count: online.length, inviteKey: m === this.host ? this.inviteKey : undefined,
      })
    }
  }

  enter(peer: Peer, hello: Hello, now: number) {
    this.tick(now)
    if (now >= this.emptyUntil) return peer.reject('EXPIRED', true)
    let member: Member
    if (hello.type === 'RESUME') {
      const seat = [...this.members.values()].find(m => m.resumeKey === hello.resumeKey)
      if (!seat) return peer.reject(this.restoredDigest ? 'REJOIN' : 'DENIED', true)
      seat.peer?.reject('REPLACED', true)
      member = seat
      member.resumeKey = secret()
      member.capabilities = hello.capabilities
    } else {
      if (hello.type === 'JOIN') {
        if (this.restoredDigest && digest(hello.key) === this.restoredDigest) {
          this.inviteKey = hello.key
          this.restoredDigest = undefined
        } else if (hello.key !== this.inviteKey) return peer.reject('DENIED', true)
      }
      if (this.members.size >= info.capacity) return peer.reject('FULL', true)
      this.serial++
      member = {
        id: crypto.randomUUID(), name: hello.name ?? `观众 ${this.serial}`, resumeKey: secret(),
        expires: Infinity, seen: new Set(), capabilities: hello.capabilities, status: 'loading',
        subscribed: false, muted: false, sent: [], client: hello.client,
      }
      this.members.set(member.id, member)
    }
    member.expires = this.emptyUntil = Infinity
    member.client = hello.client
    member.duration = member.stallSince = undefined
    member.status = 'loading'
    this.host ??= member
    if (member === this.host) member.muted = false
    member.peer = undefined
    member.subscribed = hello.after !== undefined
    if (hello.type !== 'RESUME') this.record(`${member.name} 加入了房间`)
    this.evaluateWait(now)
    member.peer = peer
    peer.send({
      type: 'WELCOME', version, roomId: this.id, memberId: member.id,
      host: member === this.host, inviteKey: member === this.host ? this.inviteKey : undefined,
      resumeKey: member.resumeKey, serverTimeMs: now, state: this.state,
      history: hello.after === undefined ? undefined : since(this.history, hello.after),
      count: this.online().length, roster: this.roster(), capabilities: member.capabilities,
    })
    this.notify(peer)
  }

  private publish(next: Snapshot) {
    if (this.state === next) return
    this.state = next
    for (const m of this.members.values()) m.peer?.send({ type: 'SNAPSHOT', state: next })
  }

  private evaluateWait(now: number) {
    const stalled = this.strict && this.online().some(m =>
      m.stallSince !== undefined && now - m.stallSince >= stallDelay)
    this.publish(setWaiting(this.state, stalled, now))
    if (this.state.phase !== 'waiting') this.waitUntil = Infinity
    else if (this.waitUntil === Infinity) this.waitUntil = now + waitLimit
    const expired = now >= this.waitUntil
    if (expired === this.waitExpired) return false
    this.waitExpired = expired
    return true
  }

  private loadIfReady(now: number) {
    if (this.state.phase !== 'loading') return
    const duration = this.host?.duration ?? (this.host?.status === 'blocked'
      ? this.online().find(m => m.status === 'ready')?.duration : undefined)
    if (!duration) return
    this.publish(loaded(this.state, duration, now))
    for (const m of this.members.values()) {
      if (m.duration && Math.abs(m.duration - duration) > 0.5) this.mismatch(m)
    }
  }

  private mismatch(member: Member) {
    member.status = 'blocked'
    member.duration = member.stallSince = undefined
    member.peer?.reject('NOT_READY')
  }

  private manage(member: Member, action: Management, now: number) {
    if (action.type === 'RENAME') member.name = action.name
    else if (member !== this.host) return member.peer?.reject('FORBIDDEN')
    else switch (action.type) {
      case 'POLICY':
        this.hostOnly = action.hostOnly ?? this.hostOnly
        this.strict = action.strict ?? this.strict
        break
      case 'TRANSFER':
      case 'MUTE':
      case 'KICK': {
        const target = this.members.get(action.memberId)
        if (!target || target === member) return member.peer?.reject('TARGET')
        if (action.type === 'TRANSFER') {
          if (!target.peer) return member.peer?.reject('TARGET')
          this.host = target
          target.muted = false
          this.record(`${target.name} 成为房主`)
          this.loadIfReady(now)
        } else if (action.type === 'MUTE') {
          if (target.muted === action.muted) return
          target.muted = action.muted
          this.record(`${target.name} ${action.muted ? '已被禁言' : '已解除禁言'}`)
        } else {
          this.members.delete(target.id)
          target.peer?.reject('REMOVED', true)
          this.inviteKey = secret()
          this.record(`${target.name} 已被移出房间`)
        }
        break
      }
      case 'REVOKE':
        this.inviteKey = secret()
        break
      case 'CLOSE':
        for (const m of this.members.values()) m.peer?.reject('CLOSED', true)
        this.members.clear()
        this.dispose()
        return
      case 'WAIT_MORE':
      case 'SKIP_WAIT':
        if (!this.waitExpired) return member.peer?.reject('STALE')
        if (action.type === 'WAIT_MORE') this.waitUntil = now + waitLimit
        else for (const m of this.members.values()) m.stallSince = undefined
        break
    }
    this.evaluateWait(now)
    this.notify()
  }

  handle(peer: Peer, message: Exclude<ClientMessage, Hello | { type: 'LEAVE' }>, now: number) {
    const member = this.online().find(m => m.peer === peer)
    const state = this.state
    if (!member || message.sessionId !== state.sessionId) return peer.reject('STALE')
    if (message.type === 'PING') {
      return peer.send({ type: 'PONG', sessionId: state.sessionId, sequence: message.sequence, serverTimeMs: now })
    }
    if ('opId' in message && member.seen.has(message.opId)) return
    if (message.type === 'CHAT' || message.type === 'DANMAKU') return this.post(member, message, now)
    if (message.type === 'MANAGE') {
      this.remember(member, message.opId)
      return this.manage(member, message.action, now)
    }
    if (message.type === 'QUEUE_OP' && message.queueRevision !== state.queue!.queueRevision) {
      peer.send({ type: 'SNAPSHOT', state })
      return peer.reject('CONFLICT')
    }
    if (message.mediaId !== state.mediaId || ('round' in message && message.round !== state.round)) {
      return peer.reject('STALE')
    }
    if ('round' in message) {
      if (message.type === 'ENDED') return this.finishIfDue(now)
      if (message.type === 'READY') {
        if (state.duration && Math.abs(message.duration - state.duration) > 0.5) this.mismatch(member)
        else {
          member.duration = message.duration
          member.controls = message.controls
          member.status = 'ready'
          member.stallSince = undefined
          this.loadIfReady(now)
        }
      } else if (message.type === 'BLOCKED') {
        member.status = 'blocked'
        member.stallSince = undefined
        member.duration = undefined
        this.loadIfReady(now)
      } else if (member.duration && member.status !== 'buffering') {
        member.status = 'buffering'
        member.stallSince = now
      } else return
      if (this.state.duration && !this.controls().rates.includes(this.state.rate)) {
        this.publish(advance(this.state, { type: 'RATE', value: 1 }, now))
      }
      this.evaluateWait(now)
      return this.notify()
    }
    if (message.type === 'CHANGE' || message.type === 'QUEUE_OP') {
      const action = message.type === 'CHANGE' ? { type: 'REPLACE' as const, url: message.url } : message.action
      const next = edit(state, action, member.id, member === this.host, now)
      if (typeof next === 'string') return peer.reject(next)
      this.publish(next)
    } else {
      const { action } = message
      const capability = action.type === 'SEEK' ? 'seek' : action.type === 'RATE' ? 'rate' : 'play'
      if ((this.hostOnly && member !== this.host) || !member.capabilities.includes(capability)) {
        return peer.reject('FORBIDDEN')
      }
      if (!member.duration || !state.duration) return peer.reject('NOT_READY')
      const available = this.controls()
      if ((action.type === 'SEEK' && !available.seek) ||
        (action.type === 'RATE' && !available.rates.includes(action.value))) return peer.reject('FORBIDDEN')
      this.publish(advance(state, action, now))
    }
    this.remember(member, message.opId)
    this.refreshRound(state, now)
  }

  private refreshRound(state: Snapshot, now: number) {
    const newRound = this.state.round !== state.round
    if (newRound) {
      for (const m of this.members.values()) {
        m.stallSince = undefined
        if (this.state.mediaId !== state.mediaId) m.duration = undefined
        if (m.peer) m.status = m.duration ? 'ready' : 'loading'
      }
    }
    if (this.evaluateWait(now) || newRound) this.notify()
  }

  private remember(member: Member, id: string) {
    member.seen.add(id)
    if (member.seen.size > 256) member.seen.delete(member.seen.values().next().value!)
  }

  private finishIfDue(now: number) {
    const state = this.state
    if (state.phase === 'playing' && positionAt(state, now) >= state.duration) {
      const queue = state.queue!
      const next = queue.items[queue.items.findIndex(i => i.itemId === state.itemId) + 1]
      if (queue.autoplay && next) {
        this.publish(selectItem(state, { ...queue, queueRevision: queue.queueRevision + 1 }, next.itemId, now, true))
        this.refreshRound(state, now)
      } else this.publish(advance(state, null, now))
    }
  }

  leave(peer: Peer, explicit: boolean, now: number, successor?: string) {
    const member = this.online().find(m => m.peer === peer)
    if (!member) return
    member.peer = undefined
    member.status = 'offline'
    member.stallSince = member.duration = undefined
    member.expires = now + seatTTL
    if (explicit) {
      this.members.delete(member.id)
      this.record(`${member.name} 离开了房间`)
    }
    if (!this.online().length) {
      this.emptyUntil = now + emptyTTL
      if (this.state.intent === 'play') {
        this.publish(this.state.duration ? advance(this.state, { type: 'PAUSE' }, now) :
          { ...this.state, intent: 'pause', revision: this.state.revision + 1 })
      }
    }
    this.reconcile(now, successor)
  }

  private reconcile(now: number, successor?: string) {
    if (!this.host || !this.members.has(this.host.id)) {
      const requested = successor && this.members.get(successor)
      this.host = requested && requested.peer ? requested : this.online()[0]
      if (this.host) {
        this.host.muted = false
        this.record(`${this.host.name} 成为房主`)
      }
      this.loadIfReady(now)
    }
    this.evaluateWait(now)
    this.notify()
  }

  tick(now: number) {
    if (now >= this.emptyUntil) return this.dispose()
    const cutoff = Date.now() - historyLifetime
    if (this.history.entries.some(item => item.sentAt <= cutoff)) {
      this.history = { ...this.history, entries: this.history.entries.filter(item => item.sentAt > cutoff) }
      this.broadcastMessages(this.history.cursor)
    }
    this.finishIfDue(now)
    let changed = false
    for (const m of this.members.values()) {
      if (m.expires <= now) {
        this.members.delete(m.id)
        this.record(`${m.name} 离开了房间`)
        changed = true
      }
    }
    if (changed) this.reconcile(now)
    else if (this.evaluateWait(now)) this.notify()
  }
}
