import {
  endpoint, errors, serverMessage, socketUrl, type ClientMessage, type Hello,
  type Controls, type Management, type QueueAction, type Welcome,
} from './protocol.ts'
import { advance, Clock, isNewer, loaded, positionAt, selectMedia, type Action, type Snapshot } from './timeline.ts'
import { plainText, receive, type History } from './messages.ts'

type Online = { server: string; hello: Hello; open?: (url: string) => WebSocket }
type View = {
  state?: Snapshot
  welcome?: Welcome
  count: number
  reconnecting: boolean
  error?: string
  notice?: string
  history: History
}
const retryDelays = [500, 1000, 2000, 4000, 8000, 10000, 10000, 10000]
const unavailable = '无法连接房间服务，请检查地址、证书和服务器允许的网页来源。'

async function discover(server: string, signal: AbortSignal) {
  const response = await fetch(endpoint(server) + 'api/info', {
    signal, credentials: 'omit', redirect: 'error', cache: 'no-store', referrerPolicy: 'no-referrer',
  }).catch(() => { throw new Error(unavailable) })
  if (!response.ok) throw new Error(unavailable)
  const data: unknown = await response.json().catch(() => null)
  return socketUrl(server, data)
}

export async function testServer(server: string, cancel: AbortSignal) {
  const signal = AbortSignal.any([cancel, AbortSignal.timeout(10000)])
  const url = await discover(server, signal)
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted()
    const socket = new WebSocket(url)
    function finish(ok: boolean) {
      signal.removeEventListener('abort', abort)
      socket.close()
      if (ok) resolve()
      else reject(new Error(unavailable))
    }
    const abort = () => finish(false)
    signal.addEventListener('abort', abort)
    socket.onopen = () => finish(true)
    socket.onclose = abort
  })
}

export class Session {
  private view: View = { count: 1, reconnecting: false, history: { cursor: 0, entries: [] } }
  private listeners = new Set<() => void>()
  private closed = false
  private online?: Online
  private attempt?: AbortController
  private retry?: ReturnType<typeof setTimeout>
  private retries = 0
  private clock = new Clock()
  private socket?: WebSocket
  private timer?: ReturnType<typeof setInterval>
  private sequence = 0
  private sentAt = 0
  private lastPong = 0
  readonly solo: boolean

  constructor(options: Online | { url: string }) {
    this.solo = 'url' in options
    if ('url' in options) this.view.state = selectMedia(options.url, performance.now())
    else {
      this.online = options
      this.connect()
    }
  }

  get host() { return this.solo || !!this.view.welcome?.host }
  getView = () => this.view
  subscribe = (listener: () => void) => {
    this.listeners.add(listener)
    return () => this.listeners.delete(listener)
  }
  private update(patch: Partial<View>) {
    if (this.closed) return
    this.view = { ...this.view, ...patch }
    this.listeners.forEach(listener => listener())
  }

  private disconnect() {
    this.attempt?.abort()
    clearInterval(this.timer)
    clearTimeout(this.retry)
    this.socket?.close()
    this.socket = undefined
  }

  private interrupted(reason: string) {
    if (this.closed) return
    this.disconnect()
    // Never repeat CREATE or JOIN. Only a bound seat may reconnect automatically.
    if (!this.view.welcome && this.online?.hello.type !== 'RESUME') return this.fail(reason)
    const delay = retryDelays[this.retries++]
    if (delay === undefined) return this.fail('连接中断，自动重连已停止。请刷新或使用有效邀请重新加入。')
    this.update({ reconnecting: true })
    this.retry = setTimeout(() => this.connect(), delay)
  }

  // Browser lifecycle events can wake a throttled heartbeat or expedite a pending retry.
  wake() {
    if (this.closed || !this.online) return
    if (this.view.reconnecting && this.attempt?.signal.aborted) {
      clearTimeout(this.retry)
      this.connect()
    } else if (this.view.welcome && !this.view.reconnecting) {
      if (performance.now() - this.lastPong > 25000) this.interrupted('心跳中断')
      else {
        this.ping()
        // A suspended browser can pause its media while the room clock keeps running.
        if (this.view.state) this.update({ state: { ...this.view.state } })
      }
    }
  }

  offline() {
    if (!this.closed && this.view.welcome && !this.view.reconnecting) this.interrupted('网络中断')
  }

  private connect() {
    if (this.closed || !this.online) return
    this.attempt = new AbortController()
    const { signal } = this.attempt
    const { server, open, hello } = this.online
    const { welcome } = this.view
    const request: Hello = welcome ? {
      type: 'RESUME', version: hello.version, client: hello.client, capabilities: hello.capabilities,
      roomId: welcome.roomId, resumeKey: welcome.resumeKey,
    } : hello
    void this.handshake({ server, open, hello: request }, signal).catch(e => {
      if (!signal.aborted) this.interrupted(e instanceof Error ? e.message : unavailable)
    })
  }

  private async handshake({ server, hello, open }: Online, signal: AbortSignal) {
    const timeout = setTimeout(() => this.interrupted('连接房间超时，请检查网络或服务器地址。'), 12000)
    signal.addEventListener('abort', () => clearTimeout(timeout), { once: true })
    const url = await discover(server, signal)
    if (signal.aborted) return
    const socket = this.socket = open ? open(url) : new WebSocket(url)
    let joined = false
    socket.onopen = () => {
      if (signal.aborted) return
      this.sentAt = performance.now()
      socket.send(JSON.stringify({ ...hello, after: this.view.history.cursor }))
    }
    socket.onclose = () => {
      if (!signal.aborted) this.interrupted(unavailable)
    }
    socket.onmessage = event => {
      if (signal.aborted) return
      let raw: unknown
      try { raw = JSON.parse(event.data) } catch { return this.fail(errors.INVALID) }
      const result = serverMessage.safeParse(raw)
      if (!result.success) return this.fail(errors.INVALID)
      const message = result.data
      const { state } = this.view
      const now = performance.now()
      if (message.type === 'REJECT') {
        if (message.fatal) this.fail(errors[message.code])
        else this.update({ notice: errors[message.code] })
      } else if (message.type === 'WELCOME') {
        if (joined || (hello.type !== 'CREATE' && message.roomId !== hello.roomId) ||
          (this.view.welcome && (message.memberId !== this.view.welcome.memberId ||
            message.state.sessionId !== state?.sessionId))) return this.fail(errors.INVALID)
        joined = true
        clearTimeout(timeout)
        this.retries = this.sequence = 0
        this.clock = new Clock()
        this.clock.sample(this.sentAt, now, message.serverTimeMs)
        this.lastPong = now
        if (!message.history) return this.fail(errors.VERSION)
        if (!message.roster.members.some(m => m.id === message.memberId)) return this.fail(errors.INVALID)
        this.update({ welcome: { ...message, history: undefined }, state: message.state,
          history: receive(this.view.history, message.history), count: message.count, reconnecting: false, notice: undefined })
        this.ping()
        this.timer = setInterval(() => {
          if (performance.now() - this.lastPong > 25000) return this.interrupted('心跳中断')
          this.ping()
        }, 5000)
      } else if (joined && state) {
        if (message.type === 'MESSAGE' && message.sessionId === state.sessionId) {
          this.update({ history: receive(this.view.history, message.history) })
        }
        if (message.type === 'MEMBERS') {
          const current = this.view.welcome!
          const self = message.roster.members.find(m => m.id === current.memberId)
          if (!self) return this.fail(errors.INVALID)
          this.update({ count: message.count, welcome: {
            ...current, count: message.count, host: self.host, roster: message.roster, inviteKey: message.inviteKey,
          } })
        }
        if (message.type === 'SNAPSHOT' && isNewer(state, message.state)) {
          this.update({ state: message.state, notice: undefined })
        }
        if (message.type === 'PONG' && message.sessionId === state.sessionId && message.sequence === this.sequence) {
          this.clock.sample(this.sentAt, now, message.serverTimeMs)
          this.lastPong = now
          if (this.sequence < 4) this.ping()
        }
      }
    }
  }

  private ping() {
    this.sentAt = performance.now()
    this.send({ type: 'PING', sessionId: this.view.state!.sessionId, sequence: ++this.sequence })
  }

  private send(message: ClientMessage) {
    if (!this.closed && !this.view.reconnecting && this.socket?.readyState === 1) this.socket.send(JSON.stringify(message))
  }

  position(state: Snapshot) {
    const now = performance.now()
    return positionAt(state, this.solo ? now : this.clock.at(now))
  }

  ready(mediaId: string, duration: number, controls?: Controls) {
    const state = this.view.state!
    if (state.mediaId !== mediaId) return
    if (this.solo) this.update({ state: loaded(state, duration, performance.now()) })
    else this.send({ type: 'READY', sessionId: state.sessionId, mediaId, round: state.round, duration, controls })
  }

  report(mediaId: string, round: number, type: 'BUFFERING' | 'BLOCKED') {
    const state = this.view.state
    if (state?.mediaId !== mediaId || state.round !== round) return
    this.send({ type, mediaId, round, sessionId: state.sessionId })
  }

  manage(action: Management) {
    const { state } = this.view
    if (state) this.send({ type: 'MANAGE', action, sessionId: state.sessionId, opId: crypto.randomUUID() })
  }

  post(text: string, danmaku: boolean) {
    const { state, welcome, reconnecting } = this.view
    const parsed = plainText.safeParse(text)
    if (!state || !welcome || reconnecting || this.closed || this.socket?.readyState !== 1 || !parsed.success) return false
    const base = { sessionId: state.sessionId, opId: crypto.randomUUID(), text: parsed.data }
    if (danmaku) {
      if (!state.itemId || !state.duration) return false
      this.send({ ...base, type: 'DANMAKU', itemId: state.itemId, mediaId: state.mediaId,
        round: state.round, positionSec: this.position(state) })
    } else this.send({ ...base, type: 'CHAT' })
    this.update({ notice: undefined })
    return true
  }

  ended(mediaId: string) {
    const state = this.view.state!
    if (state.mediaId !== mediaId) return
    if (this.solo) this.update({ state: advance(state, { type: 'SEEK', value: state.duration }, performance.now()) })
    else this.send({ type: 'ENDED', sessionId: state.sessionId, mediaId, round: state.round })
  }

  control(action: Action) {
    const state = this.view.state!
    if (this.solo) this.update({ state: advance(state, action, performance.now()) })
    else this.send({ type: 'INTENT', sessionId: state.sessionId, mediaId: state.mediaId, opId: crypto.randomUUID(), action })
  }

  editQueue(action: QueueAction, expected = this.view.state) {
    if (!expected?.queue) return
    this.send({ type: 'QUEUE_OP', sessionId: expected.sessionId, mediaId: expected.mediaId,
      queueRevision: expected.queue.queueRevision, action, opId: crypto.randomUUID() })
  }

  change(url: string, expected = this.view.state) {
    const state = this.view.state!
    if (this.solo) this.update({ state: selectMedia(url, performance.now(), state) })
    else this.editQueue({ type: 'REPLACE', url }, expected)
  }

  private fail(error: string) {
    this.update({ error })
    this.leave(false)
  }

  leave(explicit = true, successor?: string) {
    if (this.closed) return
    if (explicit && this.view.welcome) this.send({ type: 'LEAVE', successor })
    this.closed = true
    this.disconnect()
  }
}
