import { randomBytes } from 'node:crypto'
import {
  info, version, type ClientMessage, type ErrorCode, type Hello, type Management,
  type Roster, type ServerMessage, type Status,
} from '@syncreel/shared/protocol'
import { advance, loaded, positionAt, selectMedia, setWaiting, type Snapshot } from '@syncreel/shared/timeline'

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
  status: Status
  stallSince?: number
  capabilities: Hello['capabilities']
  seen: Set<string>
}

const secret = () => randomBytes(32).toString('hex')
const seatTTL = 60_000
const emptyTTL = 30 * 60_000
const stallDelay = 1500
const waitLimit = 30_000

export class Room {
  readonly id = crypto.randomUUID()
  private inviteKey = secret()
  // Map iteration preserves join order even when a seat reconnects.
  private members = new Map<string, Member>()
  private host?: Member
  private serial = 0
  private hostOnly = false
  private strict = false
  private waitUntil = Infinity
  private waitExpired = false
  private emptyUntil = Infinity
  private state: Snapshot
  private dispose: () => void

  constructor(url: string, now: number, dispose: () => void) {
    this.state = selectMedia(url, now)
    this.dispose = dispose
  }

  private roster(): Roster {
    return {
      hostOnly: this.hostOnly, strict: this.strict, waitExpired: this.waitExpired,
      members: Array.from(this.members.values(), m => ({
        id: m.id, name: m.name, status: m.status, host: m === this.host,
      })),
    }
  }

  private online() {
    return [...this.members.values()].filter(m => m.peer)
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
      if (!seat) return peer.reject('DENIED', true)
      seat.peer?.reject('REPLACED', true)
      member = seat
      member.resumeKey = secret()
      member.capabilities = hello.capabilities
    } else {
      if (hello.type === 'JOIN' && hello.key !== this.inviteKey) return peer.reject('DENIED', true)
      if (this.members.size >= info.capacity) return peer.reject('FULL', true)
      this.serial++
      member = {
        id: crypto.randomUUID(), name: hello.name ?? `观众 ${this.serial}`, resumeKey: secret(),
        expires: Infinity, seen: new Set(), capabilities: hello.capabilities, status: 'loading',
      }
      this.members.set(member.id, member)
    }
    member.expires = this.emptyUntil = Infinity
    member.duration = member.stallSince = undefined
    member.status = 'loading'
    this.host ??= member
    member.peer = undefined
    this.evaluateWait(now)
    member.peer = peer
    peer.send({
      type: 'WELCOME', version, roomId: this.id, memberId: member.id,
      host: member === this.host, inviteKey: member === this.host ? this.inviteKey : undefined,
      resumeKey: member.resumeKey, serverTimeMs: now, state: this.state,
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
    if (this.state.phase !== 'loading' || !this.host?.duration) return
    const duration = this.host.duration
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
      case 'KICK': {
        const target = this.members.get(action.memberId)
        if (!target || target === member) return member.peer?.reject('TARGET')
        if (action.type === 'TRANSFER') {
          if (!target.peer) return member.peer?.reject('TARGET')
          this.host = target
          this.loadIfReady(now)
        } else {
          this.members.delete(target.id)
          target.peer?.reject('REMOVED', true)
          this.inviteKey = secret()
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
    if (message.type === 'MANAGE') {
      this.remember(member, message.opId)
      return this.manage(member, message.action, now)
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
          member.status = 'ready'
          member.stallSince = undefined
          this.loadIfReady(now)
        }
      } else if (message.type === 'BLOCKED') {
        member.status = 'blocked'
        member.stallSince = undefined
      } else if (member.duration && member.status !== 'buffering') {
        member.status = 'buffering'
        member.stallSince = now
      } else return
      this.evaluateWait(now)
      return this.notify()
    }
    if (message.type === 'CHANGE') {
      if (member !== this.host) return peer.reject('FORBIDDEN')
      this.publish(selectMedia(message.url, now, state))
    } else {
      const { action } = message
      const capability = action.type === 'SEEK' ? 'seek' : action.type === 'RATE' ? 'rate' : 'play'
      if ((this.hostOnly && member !== this.host) || !member.capabilities.includes(capability)) {
        return peer.reject('FORBIDDEN')
      }
      if (!member.duration || !state.duration) return peer.reject('NOT_READY')
      this.publish(advance(state, action, now))
    }
    this.remember(member, message.opId)
    const newRound = this.state.round !== state.round
    if (newRound) {
      for (const m of this.members.values()) {
        m.stallSince = undefined
        if (message.type === 'CHANGE') m.duration = undefined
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
    if (this.state.phase === 'playing' && positionAt(this.state, now) >= this.state.duration) {
      this.publish(advance(this.state, null, now))
    }
  }

  leave(peer: Peer, explicit: boolean, now: number, successor?: string) {
    const member = this.online().find(m => m.peer === peer)
    if (!member) return
    member.peer = undefined
    member.status = 'offline'
    member.stallSince = member.duration = undefined
    member.expires = now + seatTTL
    if (explicit) this.members.delete(member.id)
    if (!this.online().length) this.emptyUntil = now + emptyTTL
    this.reconcile(now, successor)
  }

  private reconcile(now: number, successor?: string) {
    if (!this.host || !this.members.has(this.host.id)) {
      const requested = successor && this.members.get(successor)
      this.host = requested && requested.peer ? requested : this.online()[0]
      this.loadIfReady(now)
    }
    this.evaluateWait(now)
    this.notify()
  }

  tick(now: number) {
    if (now >= this.emptyUntil) return this.dispose()
    this.finishIfDue(now)
    let changed = false
    for (const m of this.members.values()) {
      if (m.expires <= now) {
        this.members.delete(m.id)
        changed = true
      }
    }
    if (changed) this.reconcile(now)
    else if (this.evaluateWait(now)) this.notify()
  }
}
